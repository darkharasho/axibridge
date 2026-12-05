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
});
