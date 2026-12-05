import { describe, expect, it, vi } from 'vitest';

vi.mock('axios');
import { computeEnemyTeamBreakdown } from '../discord';

// Native since unit 10: entities carry a team COLOUR, resolved to a team id
// through `encounter.teams`; enemy damage is the enemy's own `damage.total`.
const details = (enemyTeams: string[]) => ({
    native: {
        encounter: { kind: 'wvw', teams: [{ color: 'unknown', team_id: 0 }, { color: 'green', team_id: 2767 }, { color: 'blue', team_id: 433 }, { color: 'red', team_id: 707 }] },
        entities: [
            { id: 1, role: 'squad', account: 'A.1', team: 'red' },
            ...enemyTeams.map((team, i) => ({ id: 10 + i, role: 'enemy_player', team, elite_spec: 'Firebrand' })),
        ],
        blocks: {
            damage: { by_entity: { 1: { total: 100, taken: 0 }, ...Object.fromEntries(enemyTeams.map((_, i) => [10 + i, { total: 1000 }])) } },
        },
    },
});

describe('computeEnemyTeamBreakdown', () => {
    it('splits enemies by team when every enemy has one', () => {
        const teams = computeEnemyTeamBreakdown(details(['green', 'green', 'blue']), 60, null);
        expect(teams.map((t) => t.count).sort()).toEqual([1, 2]);
        expect(teams.find((t) => t.count === 2)).toMatchObject({ dmg: 2000, classCounts: { Firebrand: 2 } });
    });

    // arcdps 20261018 stamps team 0 on non-squad players: 12 of 13 enemies had
    // none, and the split posted "Green team: 1" with the other 12 dropped.
    it('returns no split when any enemy has no team', () => {
        expect(computeEnemyTeamBreakdown(details(['green', ...Array.from({ length: 12 }, () => 'unknown')]), 60, null)).toEqual([]);
    });

    // Follow-up 21: axilog 1.26 gives each entity its raw team id, so a team the
    // WvW team table cannot colour still splits out (EI's "Unknown team").
    it('splits an uncoloured team out by its own team_id', () => {
        const d: any = details(['green', 'unknown', 'unknown']);
        d.native.entities[2].team_id = 999;
        d.native.entities[3].team_id = 999;
        const teams = computeEnemyTeamBreakdown(d, 60, null);
        expect(teams.map((t) => [t.teamId, t.count])).toEqual(expect.arrayContaining([[2767, 1], [999, 2]]));
        expect(teams).toHaveLength(2);
    });

    it('numbers several uncoloured teams so their fields stay apart', () => {
        const d: any = details(['green', 'unknown', 'unknown']);
        d.native.entities[2].team_id = 998;
        d.native.entities[3].team_id = 999;
        const teams = computeEnemyTeamBreakdown(d, 60, null);
        expect(teams.map((t) => t.label)).toEqual(['Green', 'Unknown 1', 'Unknown 2']);
    });

    it('still returns no split when an enemy has neither a team_id nor a colour', () => {
        const d: any = details(['green', 'unknown']);
        d.native.entities[1].team_id = 2767;
        expect(computeEnemyTeamBreakdown(d, 60, null)).toEqual([]);
    });

    it('prefers team_id over the colour', () => {
        const d: any = details(['blue']);
        d.native.entities[1].team_id = 1234;
        expect(computeEnemyTeamBreakdown(d, 60, null).map((t) => t.teamId)).toEqual([1234]);
    });
});
