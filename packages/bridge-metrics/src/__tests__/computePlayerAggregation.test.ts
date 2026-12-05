import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
    computePlayerAggregation,
    createPlayerAggregationAccumulators,
    ingestLogPlayerData,
    mergePlayerAggregationAccumulators,
} from '../computePlayerAggregation';
import { buildRollupData } from '../rollup';
import { withPlayerStatsNative } from '../../../../src/test/nativePlayerStubs';

const FIXTURES = path.resolve(__dirname, '../../../../test-fixtures/boon-trimmed');
// EI-shaped fixtures, restated as the native rows the aggregator reads.
const loadLog = (name: string) => ({
    details: withPlayerStatsNative(JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8')))
});

describe('computePlayerAggregation', () => {
    it('aggregates player stats across two trimmed fixture logs', () => {
        const validLogs = ['20260117-175120.json', '20260125-202439.json'].map(loadLog);
        const result = computePlayerAggregation({
            validLogs,
            method: 'count',
            skillDamageSource: 'target',
            splitPlayersByClass: false
        });
        expect(result.playerStats.size).toBeGreaterThan(0);
        const anyPlayer = [...result.playerStats.values()][0];
        expect(anyPlayer.account.length).toBeGreaterThan(0);
        expect(anyPlayer.logsJoined).toBeGreaterThanOrEqual(1);
        expect(result.wins + result.losses).toBe(2);
        expect(result.totalSquadSizeAccum).toBeGreaterThan(0);
    });
});

describe('buildRollupData', () => {
    it('rolls up attendance + commander rows from report payloads', () => {
        const source = {
            meta: { id: 'r1', dateStart: '2026-01-17T17:51:20Z', dateEnd: '2026-01-17T19:00:00Z', generatedAt: '2026-01-17T19:05:00Z' },
            stats: {
                commanderStats: { rows: [{ account: 'Cmdr.1234', characterNames: ['Cmdr'], profession: 'Firebrand', fights: 7, kills: 40, downs: 55, commanderDeaths: 1, alliesDead: 12, wins: 5, losses: 2 }] },
                attendanceData: [{ account: 'Player.5678', characterNames: ['Alt'], combatTimeMs: 1_200_000, squadTimeMs: 3_600_000, classTimes: [{ profession: 'Scourge', timeMs: 1_200_000 }] }]
            }
        };
        const rollup = buildRollupData([source]);
        expect(rollup.commanderRows[0].account).toBe('Cmdr.1234');
        expect(rollup.commanderRows[0].fightsLed).toBe(7);
        expect(rollup.playerRows[0].account).toBe('Player.5678');
        expect(rollup.playerRows[0].profession).toBe('Scourge');
        expect(rollup.uniqueRaids).toBe(1);
    });
});

describe('duplicate player entries (same account)', () => {
    const dupPlayer = (profession: string, activeMs: number, over: any = {}) => ({
        account: 'Dup.1234', name: 'Char A', profession, notInSquad: false,
        activeTimes: [activeMs],
        dpsAll: [{ damage: 1000 }],
        defenses: [{ downCount: 0, deadCount: 0, damageTaken: 100, dodgeCount: 0 }],
        statsAll: [{ distToCom: 100, saved: 0 }],
        statsTargets: [[{ downed: 0, killed: 0 }]],
        support: [{}],
        rotation: [],
        ...over
    });
    const dupLog = {
        details: withPlayerStatsNative({
            durationMS: 60000,
            success: true,
            players: [
                dupPlayer('Guardian', 45000, { defenses: [{ downCount: 1, deadCount: 1, damageTaken: 100, dodgeCount: 0 }] }),
                dupPlayer('Necromancer', 15000)
            ],
            targets: [],
            skillMap: {},
            buffMap: {}
        })
    };

    it('credits one logsJoined and one stackedLogCount per person per log', () => {
        const result = computePlayerAggregation({
            validLogs: [dupLog], method: 'count', skillDamageSource: 'target', splitPlayersByClass: false
        });
        const row = result.playerStats.get('Dup.1234');
        expect(row).toBeTruthy();
        expect(row!.logsJoined).toBe(1);
        expect(row!.stackedLogCount).toBe(1);
        // stat sums still cover every entry (disjoint time-slices)
        expect(row!.deaths).toBe(1);
        expect(row!.downs).toBe(1);
    });

    it('keeps per-build rows counting their own participation when split by class', () => {
        const result = computePlayerAggregation({
            validLogs: [dupLog], method: 'count', skillDamageSource: 'target', splitPlayersByClass: true
        });
        expect(result.playerStats.get('Dup.1234::Guardian')!.logsJoined).toBe(1);
        expect(result.playerStats.get('Dup.1234::Necromancer')!.logsJoined).toBe(1);
    });

    it('credits revivesCompleted once per key per log, not once per duplicate entry', () => {
        // Dup.1234 relogs mid-fight (Guardian -> Necromancer entry) and hand-revives
        // one ally. `reviveSummary.players` merges both entries under one key, so
        // the per-entry loop below must credit that merged total exactly once --
        // not once per `players[]` entry sharing the identity.
        const log = {
            details: withPlayerStatsNative({
                durationMS: 60000, success: true, targets: [], skillMap: {}, buffMap: {},
                players: [
                    dupPlayer('Guardian', 45000, {
                        rotation: [{ id: 1066, skills: [{ castTime: 3000, duration: 3000 }] }],
                        combatReplayData: { down: [], dead: [] },
                    }),
                    dupPlayer('Necromancer', 15000, { combatReplayData: { down: [], dead: [] } }),
                    {
                        account: 'Ally.9999', name: 'Ally', profession: 'Elementalist', notInSquad: false,
                        activeTimes: [60000], dpsAll: [{ damage: 0 }],
                        defenses: [{ downCount: 1, deadCount: 0, damageTaken: 0, dodgeCount: 0 }],
                        statsAll: [{ distToCom: 0, saved: 0 }], statsTargets: [[{ downed: 0, killed: 0 }]],
                        support: [{}], rotation: [],
                        combatReplayData: { down: [[1000, 5000]], dead: [] },
                    },
                ],
            }),
        };
        const result = computePlayerAggregation({
            validLogs: [log], method: 'count', skillDamageSource: 'target', splitPlayersByClass: false
        });
        const row = result.playerStats.get('Dup.1234');
        expect(row!.revivesCompleted).toBe(1);
        expect(row!.supportTotals.revivesCompleted).toBe(1);
    });
});

describe('revivesCompleted', () => {
    const revivePlayer = (over: any) => ({
        account: over.account, name: over.account, profession: over.profession || 'Guardian', notInSquad: false,
        activeTimes: [60000],
        dpsAll: [{ damage: 0 }],
        defenses: [{ downCount: over.downCount || 0, deadCount: 0, damageTaken: 0, dodgeCount: 0 }],
        statsAll: [{ distToCom: 0, saved: 0 }],
        statsTargets: [[{ downed: 0, killed: 0 }]],
        support: [{ resurrects: over.resurrects || 0 }],
        combatReplayData: { down: over.down || [], dead: over.dead || [] },
        rotation: over.rotation || [],
    });

    // Reviver channels the hand-resurrect skill (1066) once, covering the
    // moment the ally stands back up from their one down interval.
    const handResurrectDetails = () => ({
        durationMS: 60000, success: true, targets: [], skillMap: {}, buffMap: {},
        players: [
            revivePlayer({
                account: 'Reviver', resurrects: 1,
                rotation: [{ id: 1066, skills: [{ castTime: 3000, duration: 3000 }] }],
            }),
            revivePlayer({ account: 'Downed', downCount: 1, down: [[1000, 5000]] }),
        ],
    });

    // No rotation/combatReplayData on any roster member: the log predates (or
    // lacks) the replay data revive derivation depends on.
    const detailsWithoutRotation = () => ({
        durationMS: 60000, success: true, targets: [], skillMap: {}, buffMap: {},
        players: [
            {
                account: 'Reviver', name: 'Reviver', profession: 'Guardian', notInSquad: false,
                activeTimes: [60000], dpsAll: [{ damage: 0 }],
                defenses: [{ downCount: 0, deadCount: 0, damageTaken: 0, dodgeCount: 0 }],
                statsAll: [{ distToCom: 0, saved: 0 }], statsTargets: [[{ downed: 0, killed: 0 }]],
                support: [{}],
            },
        ],
    });

    const aggregateOneLog = (details: any) => computePlayerAggregation({
        validLogs: [{ details: withPlayerStatsNative(details) }], method: 'count', skillDamageSource: 'target', splitPlayersByClass: false
    }).playerStats.get('Reviver');

    it('accumulates completed revives separately from attempts', () => {
        const totals = aggregateOneLog(handResurrectDetails());
        expect(totals!.revives).toBe(1);          // attempts, unchanged behaviour
        expect(totals!.revivesCompleted).toBe(1);
    });

    it('leaves revivesCompleted null when the log has no rotation data', () => {
        const totals = aggregateOneLog(detailsWithoutRotation());
        expect(totals!.revives).toBe(0);
        expect(totals!.revivesCompleted).toBeNull();
    });

    describe('merging accumulators (the sumNullable merge rule)', () => {
        // This is the path the >8-log Web Worker and the fight-slice sidecar take:
        // per-fight accumulators are built independently, then merged. A plain
        // 'sum' rule would read `null` as 0 via `Number(null || 0)`, fabricating a
        // real zero the instant one fight-frame with no data merged into another.
        const OPTIONS = { method: 'count' as const, skillDamageSource: 'target' as const, splitPlayersByClass: false };
        const soloAcc = (details: any) => {
            const acc = createPlayerAggregationAccumulators();
            ingestLogPlayerData({ details: withPlayerStatsNative(details) }, acc, OPTIONS);
            return acc;
        };

        it('stays null when neither merged fight carried revive data', () => {
            const target = soloAcc(detailsWithoutRotation());
            mergePlayerAggregationAccumulators(target, soloAcc(detailsWithoutRotation()));
            expect(target.playerStats.get('Reviver')!.revivesCompleted).toBeNull();
        });

        it('sums a real value into a null side instead of dropping it', () => {
            const target = soloAcc(detailsWithoutRotation());
            mergePlayerAggregationAccumulators(target, soloAcc(handResurrectDetails()));
            expect(target.playerStats.get('Reviver')!.revivesCompleted).toBe(1);
        });
    });
});

describe('incoming skill damage: player-sourced split', () => {
    const takenPlayer = (rows: any[]) => ({
        account: 'Taker.1234', name: 'Taker', profession: 'Guardian', notInSquad: false,
        activeTimes: [60000],
        dpsAll: [{ damage: 0 }],
        defenses: [{ downCount: 0, deadCount: 0, damageTaken: 0, dodgeCount: 0 }],
        statsAll: [{ distToCom: 0, saved: 0 }],
        statsTargets: [[{ downed: 0, killed: 0 }]],
        support: [{}],
        rotation: [],
        totalDamageTaken: [rows]
    });
    const logWith = (rows: any[]) => ({
        details: withPlayerStatsNative({
            durationMS: 60000, success: true, targets: [], buffMap: {},
            skillMap: { s700: { name: 'Trebuchet', icon: 'treb.png' }, s701: { name: 'Meteor Shower', icon: 'meteor.png' } },
            players: [takenPlayer(rows)]
        })
    });
    const agg = (logs: any[]) => computePlayerAggregation({
        validLogs: logs, method: 'count', skillDamageSource: 'target', splitPlayersByClass: false
    }).incomingSkillDamageMap;

    it('sums playerTotal as a refinement of totalDamage, not a partition of it', () => {
        const map = agg([logWith([
            { id: 700, totalDamage: 1000, hits: 4, playerTotal: 250 },
            { id: 701, totalDamage: 500, hits: 2, playerTotal: 500 }
        ])]);
        // `damage` is untouched by the split -- a consumer summing it sees the
        // same number it saw before the field existed.
        expect(map[700].damage).toBe(1000);
        expect(map[700].playerDamage).toBe(250);
        expect(map[701].playerDamage).toBe(500);
        // Full coverage: every row that contributed `damage` also carried the
        // split, which is what makes the player figure trustworthy.
        expect(map[700].splitDamage).toBe(1000);
        expect(map[701].splitDamage).toBe(500);
    });

    it('leaves splitDamage short of damage when a log predates the field', () => {
        // Same skill across two logs, only one of which was parsed by an axilog
        // that emits `playerTotal`. Coverage must come out PARTIAL: reporting
        // 250 as "the player total" would understate it by whatever the older
        // log contributed, so the incomplete state has to stay visible.
        const map = agg([
            logWith([{ id: 700, totalDamage: 1000, hits: 4, playerTotal: 250 }]),
            logWith([{ id: 700, totalDamage: 400, hits: 1 }])
        ]);
        expect(map[700].damage).toBe(1400);
        expect(map[700].playerDamage).toBe(250);
        expect(map[700].splitDamage).toBe(1000);
        expect(map[700].splitDamage).toBeLessThan(map[700].damage);
    });

    it('distinguishes a measured zero from an unmeasured one', () => {
        // A skill entirely sourced from siege reports playerDamage 0 WITH full
        // coverage; the absent case above reports 0 with partial coverage. The
        // two must not look alike.
        const measured = agg([logWith([{ id: 700, totalDamage: 900, hits: 3, playerTotal: 0 }])]);
        expect(measured[700].playerDamage).toBe(0);
        expect(measured[700].splitDamage).toBe(900);

        const unmeasured = agg([logWith([{ id: 700, totalDamage: 900, hits: 3 }])]);
        expect(unmeasured[700].playerDamage).toBe(0);
        expect(unmeasured[700].splitDamage).toBe(0);
    });
});

/**
 * Unit 7: the player skill breakdown reads native (`blocks.damage`,
 * `blocks.contribution`, `blocks.rotation`, `catalogs.skills`), joined to EI
 * players by `instanceID` <-> `instid`. These hand-built cases are written in
 * EI's vocabulary; `withNative` restates each player's `totalDamageDist` as
 * `by_skill` (EI `connectedHits` -> native `hits`, EI `hits` ->
 * `outcomes.attempt_hits`), its `targetDamageDist` as an `enemy_player`
 * `per_target` row, any `npcTargetDamage` rows as an `npc` `per_target` row
 * (the trap the min/max rule exists for), and `rotation` as `casts`.
 */
const U32 = 2 ** 32;
const unsignedKey = (id: number) => String(id < 0 ? id + U32 : id);
const withNative = (details: any) => {
    const players: any[] = details.players ?? [];
    const ENEMY = 900;
    const NPC = 901;
    const bySkill = (rows: any[], native: 'total' | 'target') => Object.fromEntries((rows ?? []).map((r: any) => [
        unsignedKey(r.id),
        native === 'total'
            ? { total: r.totalDamage, hits: r.connectedHits ?? r.hits, outcomes: { attempt_hits: r.hits }, min: r.min, max: r.max }
            : { total: r.totalDamage, hits: r.hits, min: r.min, max: r.max },
    ]));
    players.forEach((p, i) => { p.instanceID = i + 1; });
    const damage: Record<string, any> = {};
    const rotation: Record<string, any> = {};
    players.forEach((p, i) => {
        const perTarget: Record<string, any> = {};
        const targetRows = (p.targetDamageDist ?? []).flatMap((g: any) => (g ?? []).flatMap((l: any) => l ?? []));
        if (targetRows.length > 0) perTarget[ENEMY] = { by_skill: bySkill(targetRows, 'target') };
        if (p.npcTargetDamage) perTarget[NPC] = { by_skill: bySkill(p.npcTargetDamage, 'target') };
        damage[i] = { by_skill: bySkill(p.totalDamageDist?.[0] ?? [], 'total'), per_target: perTarget };
        if (Array.isArray(p.rotation)) {
            rotation[i] = {
                casts: p.rotation.flatMap((r: any) => (r.skills ?? []).map((sk: any) => ({
                    skill_id: Number(unsignedKey(r.id)), cast_time_ms: sk.castTime ?? 0, duration_ms: 0, time_gained_ms: 0, quickness: 0,
                }))),
            };
        }
    });
    const skills = Object.fromEntries(Object.entries<any>(details.skillMap ?? {}).map(([k, v]) =>
        [unsignedKey(Number(k.slice(1))), { name: v.name, ...(v.icon ? { icon: v.icon } : {}) }]));
    return {
        ...details,
        native: {
            axilog: { schema: '1.0' },
            encounter: { duration_ms: details.durationMS },
            entities: [
                ...players.map((p, i) => ({ id: i, instid: i + 1, account: p.account, character: p.name, role: 'squad', elite_spec: p.profession })),
                { id: ENEMY, instid: 9000, role: 'enemy_player' },
                { id: NPC, instid: 9001, role: 'npc' },
            ],
            catalogs: { skills },
            blocks: { damage: { by_entity: damage }, rotation: { by_entity: rotation } },
            coverage: {},
        },
    };
};

describe('player skill breakdown: min/max hit', () => {
    // Ghastly Breach (42355) landed one 157,297 crit on an ambient Mosquito —
    // a real log. Only the total row sees it; the enemy-target rows do not.
    const player = (over: any = {}) => ({
        account: 'Hitter.1234', name: 'Hitter', profession: 'Reaper', notInSquad: false,
        activeTimes: [60000], dpsAll: [{ damage: 1000 }],
        defenses: [{ downCount: 0, deadCount: 0, damageTaken: 0, dodgeCount: 0 }],
        statsAll: [{ distToCom: 0, saved: 0 }], statsTargets: [[{ downed: 0, killed: 0 }]],
        support: [{}], rotation: [],
        totalDamageDist: [[
            { id: 42355, totalDamage: 157_297, hits: 1, connectedHits: 1, min: 157_297, max: 157_297 },
            { id: 29852, totalDamage: 12_000, hits: 2, connectedHits: 2, min: 3_000, max: 9_000 },
        ]],
        targetDamageDist: [[[
            { id: 29852, totalDamage: 12_000, hits: 2, connectedHits: 2, min: 3_000, max: 9_000 },
        ]]],
        npcTargetDamage: [
            { id: 42355, totalDamage: 157_297, hits: 1, min: 157_297, max: 157_297 },
        ],
        ...over,
    });
    const run = (p: any, skillDamageSource: string, others: any[] = []) => {
        const log = { details: withNative({ durationMS: 60000, success: true, players: [p, ...others], targets: [], skillMap: {}, buffMap: {} }) };
        const result = computePlayerAggregation({ validLogs: [log], method: 'count', skillDamageSource, splitPlayersByClass: false });
        return result.playerSkillBreakdownMap.get('Hitter.1234')!.skills;
    };

    it.each(['target', 'total'])('ignores hits only the total row saw (%s source)', (source) => {
        const skills = run(player(), source);
        expect(skills.get('s29852')!.max).toBe(9_000);
        expect(skills.get('s29852')!.min).toBe(3_000);
        expect(skills.get('s42355')?.max ?? 0).toBe(0);
    });

    it('gives a player who only hit NPCs no max when the log has enemy targets', () => {
        const skills = run(player({ targetDamageDist: [] }), 'target', [player({ account: 'Other.5678', name: 'Other' })]);
        expect(skills.get('s42355')?.max ?? 0).toBe(0);
    });

    it('keeps total-row hits in a log with no enemy-target rows at all', () => {
        // The NPC-target row is still there; it does not count as an enemy-target row.
        const skills = run(player({ targetDamageDist: [] }), 'total');
        expect(skills.get('s42355')!.max).toBe(157_297);
    });
});

describe('player skill breakdown: cast-only skills', () => {
    const player = {
        account: 'Swapper.1234', name: 'Swapper', profession: 'Reaper', notInSquad: false,
        activeTimes: [60000], dpsAll: [{ damage: 1000 }],
        defenses: [{ downCount: 0, deadCount: 0, damageTaken: 0, dodgeCount: 0 }],
        statsAll: [{ distToCom: 0, saved: 0 }], statsTargets: [[{ downed: 0, killed: 0 }]],
        support: [{}],
        rotation: [
            { id: 29852, skills: [{ castTime: 1000 }, { castTime: 2000 }] },
            { id: -2, skills: [{ castTime: 1500 }, { castTime: 3000 }, { castTime: 4500 }] },
        ],
        totalDamageDist: [[{ id: 29852, totalDamage: 12_000, hits: 2, connectedHits: 2, min: 3_000, max: 9_000 }]],
        targetDamageDist: [[[{ id: 29852, totalDamage: 12_000, hits: 2, connectedHits: 2, min: 3_000, max: 9_000 }]]],
    };
    const log = {
        details: withNative({
            durationMS: 60000, success: true, players: [player], targets: [], buffMap: {},
            skillMap: { 's-2': { name: 'Weapon Swap', icon: 'swap.png' } },
        }),
    };

    it('lists a skill that was cast but dealt no damage', () => {
        const result = computePlayerAggregation({ validLogs: [log], method: 'count', skillDamageSource: 'target', splitPlayersByClass: false });
        const skills = result.playerSkillBreakdownMap.get('Swapper.1234')!.skills;
        expect(skills.get('s29852')!.casts).toBe(2);
        const swap = skills.get('s-2')!;
        expect(swap).toMatchObject({ name: 'Weapon Swap', icon: 'swap.png', casts: 3, damage: 0, hits: 0 });
    });
});
