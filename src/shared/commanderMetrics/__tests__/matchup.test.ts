import { describe, it, expect } from 'vitest';
import { computeMatchup } from '../matchup';
import { squadMembers, allyMembers } from '../shared';

/**
 * Unit 11c: the matchup reads the native report. Each test builds a native
 * roster: squad / friendly / enemy entities with a team COLOUR, and
 * `encounter.teams` for the team ids. An entity with no stat rows counts as an
 * active member (as EI counted a row with no combat surface).
 */
type Ent = { account?: string; team?: string; role?: string; elite_spec?: string };
const details = (opts: { squad?: Ent[]; allies?: Ent[]; enemies?: Ent[]; teams?: Array<{ color: string; team_id: number }> }) => {
  let id = 1;
  const entities = [
    ...(opts.squad ?? []).map((e) => ({ id: id++, role: 'squad', elite_spec: 'Firebrand', ...e })),
    ...(opts.allies ?? []).map((e) => ({ id: id++, role: 'friendly_player', elite_spec: 'Scrapper', ...e })),
    ...(opts.enemies ?? []).map((e) => ({ id: id++, role: 'enemy_player', elite_spec: 'Tempest', ...e })),
  ];
  return { native: { encounter: { duration_ms: 10000, kind: 'wvw', ...(opts.teams ? { teams: opts.teams } : {}) }, entities, blocks: {} } };
};
const run = (d: any, tracks: any[] = []) => computeMatchup(
  d, d.native.entities.filter((e: any) => e.role === 'enemy_player'), squadMembers(d), allyMembers(d), tracks, 300, 10, null,
);

describe('computeMatchup team colors', () => {
  it('groups enemies by native team colour, with the team ids from encounter.teams', () => {
    const d = details({
      squad: [{ account: 'A.1', team: 'blue' }],
      enemies: [{ team: 'red' }, { team: 'green' }, { team: 'green' }],
      teams: [{ color: 'red', team_id: 60 }, { color: 'green', team_id: 70 }, { color: 'blue', team_id: 50 }],
    });
    const m = run(d);
    expect(m.enemyByTeam).toEqual([{ teamID: 70, count: 2, color: 'green' }, { teamID: 60, count: 1, color: 'red' }]);
    expect(m.squadColor).toBe('blue');
  });

  it('puts enemies with no team colour in one unknown row (id 0)', () => {
    const d = details({ squad: [{ account: 'A.1', team: 'blue' }], enemies: [{ team: 'unknown' }, {}] });
    expect(run(d).enemyByTeam).toEqual([{ teamID: 0, count: 2, color: 'unknown' }]);
  });

  it('returns null squadColor when the squad has no team colour', () => {
    const d = details({ squad: [{ account: 'A.1' }], enemies: [{ team: 'red' }] });
    const m = run(d);
    expect(m.squadColor).toBeNull();
    expect(m.enemyByTeam[0].color).toBe('red');
  });
});

describe('computeMatchup distinct-player counts', () => {
  // arcdps emits a new entity per agent instance, so one person who relogs
  // mid-fight can appear as several entities. squadCount/alliesCount count
  // distinct people (the shared roster helpers), not raw entries.
  it('collapses duplicate-account squad entries to distinct people', () => {
    const d = details({ squad: [{ account: 'Alice.1111' }, { account: 'Alice.1111' }, { account: 'Bob.2222' }], enemies: [{}] });
    expect(run(d).squadCount).toBe(2);
  });

  it('collapses duplicate-account pug (ally) entries to distinct people', () => {
    const d = details({ allies: [{ account: 'Carol.3333' }, { account: 'Carol.3333' }, { account: 'Dave.4444' }], enemies: [{}] });
    expect(run(d).alliesCount).toBe(2);
  });

  it('effectiveRatio uses distinct-person squad+allies counts, not raw entry counts', () => {
    const d = details({ squad: [{ account: 'Alice.1111' }, { account: 'Alice.1111' }], enemies: [{}, {}] });
    const m = run(d);
    expect(m.squadCount).toBe(1);
    expect(m.effectiveRatio).toBeCloseTo(0.5, 5); // 1/2, not 2/2
  });

  it('does not change enemy counts', () => {
    const d = details({ squad: [{ account: 'Alice.1111' }, { account: 'Alice.1111' }], enemies: [{}, {}, {}] });
    const m = run(d);
    expect(m.enemyCount).toBe(3);
    expect(m.enemyPeak).toBe(3);
  });

  it('reads enemy classes from the elite spec', () => {
    const d = details({ squad: [{ account: 'A.1' }], enemies: [{ elite_spec: 'Druid' }, { elite_spec: 'Druid' }, { elite_spec: 'Herald' }] });
    expect(run(d).enemyComp).toEqual([{ profession: 'Druid', count: 2 }, { profession: 'Herald', count: 1 }]);
  });
});

describe('computeMatchup inTagBubbleAtEngage', () => {
  // `tagPct` = inTagBubbleAtEngage / squadCount, so the numerator must be a
  // distinct-person count. Native tracks are one per entity and keyed by
  // account, so the dedupe is the Set.
  // Engage is sampled at t = min(2, duration) = 2s; the track must cover it.
  const trackAt = (key: string, x: number, y: number) => ({
    key,
    track: {
      entityId: 0,
      samples: Array.from({ length: 11 }, (_, i) => [i * 300, x, y] as [number, number, number]),
      down: [], dead: [], dc: [],
    },
  });

  it('counts each distinct member once', () => {
    const d = details({ squad: [{ account: 'Alice.1111' }, { account: 'Alice.1111' }, { account: 'Bob.2222' }] });
    const m = run(d, [trackAt('Alice.1111', 0, 0), trackAt('Bob.2222', 100, 0)]);
    expect(m.squadCount).toBe(2);
    expect(m.inTagBubbleAtEngage).toBe(2);
  });

  it('excludes a member outside the 600u tag bubble', () => {
    // Two members stacked at the origin, one 4000u east. Centroid sits at
    // x≈1333, leaving the stragglers 1333u out and the far one 2667u out —
    // so nobody is within 600u and the count is 0, not 3.
    const d = details({ squad: [{ account: 'A.1' }, { account: 'B.2' }, { account: 'C.3' }] });
    const m = run(d, [trackAt('A.1', 0, 0), trackAt('B.2', 0, 0), trackAt('C.3', 4000, 0)]);
    expect(m.inTagBubbleAtEngage).toBe(0);
  });

  it('counts the stacked members when the outlier is close enough to keep the centroid on them', () => {
    // The third member is only 900u out: centroid at x=300, so the two
    // stacked members are 300u from it and the outlier exactly 600u away.
    const d = details({ squad: [{ account: 'A.1' }, { account: 'B.2' }, { account: 'C.3' }] });
    const m = run(d, [trackAt('A.1', 0, 0), trackAt('B.2', 0, 0), trackAt('C.3', 900, 0)]);
    expect(m.inTagBubbleAtEngage).toBe(3);
  });
});
