import { describe, it, expect } from 'vitest';
import { finalizeAbove90, ingestLogAbove90 } from '../computeAbove90';

type Player = {
    account?: string;
    hit?: Record<string, number>;
    health?: Array<[number, number]>;
    replay?: Record<string, unknown>;
};

const makeLog = (players: Player[], withHitStats = true) => {
    const table = (pick: (p: Player) => unknown) =>
        Object.fromEntries(players.map((p, id) => [id, pick(p)]).filter(([, v]) => v !== undefined));
    return {
        details: {
            native: {
                axilog: { schema: '1.0' },
                encounter: { duration_ms: 10000 },
                entities: players.map((p, id) => ({ id, role: 'squad', account: p.account ?? `p${id}.1234`, elite_spec: 'Firebrand' })),
                blocks: {
                    ...(withHitStats ? { hit_stats: { by_entity: table((p) => p.hit) } } : {}),
                    series: { by_entity: table((p) => p.health && { health_percents: p.health }) },
                    replay: { by_entity: table((p) => ({ start_ms: 0, end_ms: 10000, down: [], dead: [], dc: [], ...p.replay })) },
                },
            },
        },
    };
};

const hit = (hits: number, power: number, condition: number) => ({
    connected_count: hits, connected_damage: hits * 100,
    above90_power_count: power, above90_power_damage: power * 100,
    above90_condition_count: condition, above90_condition_damage: condition * 100,
});

const rowsOf = (...logs: any[]) => finalizeAbove90(logs.map(ingestLogAbove90)).rows;

describe('computeAbove90', () => {
    it('sums power and condition hits over connected hits', () => {
        const [row] = rowsOf(makeLog([{ hit: hit(10, 3, 2) }]));
        expect(row).toMatchObject({ hitsAbove90: 5, damageAbove90: 500, hitShare: 0.5, damageShare: 0.5 });
    });

    it('holds each health value until the next, and does not count exactly 90%', () => {
        const [row] = rowsOf(makeLog([{ hit: hit(1, 1, 0), health: [[0, 100], [4000, 90], [8000, 95]] }]));
        expect(row.uptime).toBeCloseTo(0.6);
    });

    it('leaves downed, dead and disconnected time out of uptime, even when they overlap', () => {
        const [row] = rowsOf(makeLog([{
            hit: hit(1, 1, 0),
            health: [[0, 100], [2000, 50], [4000, 100]],
            replay: { down: [[4000, 6000]], dead: [[5000, 8000]], dc: [[9000, 10000]] },
        }]));
        expect(row.upMs).toBe(5000);
        expect(row.uptime).toBeCloseTo(3 / 5);
    });

    it('counts only the time a late joiner was present', () => {
        const [row] = rowsOf(makeLog([{ hit: hit(1, 1, 0), health: [[0, 100], [7000, 40]], replay: { start_ms: 6000 } }]));
        expect(row.upMs).toBe(4000);
        expect(row.uptime).toBeCloseTo(0.25);
    });

    it('pools across fights instead of averaging percentages', () => {
        const player = (h: any) => makeLog([{ account: 'a.1', hit: h }]);
        const [row] = rowsOf(player(hit(100, 0, 0)), player(hit(10, 10, 0)));
        expect(row.fightCount).toBe(2);
        expect(row.hitShare).toBeCloseTo(10 / 110);
    });

    it('merges a relogged player into one row counted as one fight', () => {
        const rows = rowsOf(makeLog([{ account: 'a.1', hit: hit(4, 1, 0) }, { account: 'a.1', hit: hit(6, 2, 0) }]));
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ fightCount: 1, hits: 10, hitsAbove90: 3 });
    });

    it('reports missing data as unknown, never as 0%', () => {
        const [row] = rowsOf(makeLog([{ hit: hit(0, 0, 0) }]));
        expect(row).toMatchObject({ hitShare: null, damageShare: null, uptime: null });

        const result = finalizeAbove90([ingestLogAbove90(makeLog([{}], false)), ingestLogAbove90({})]);
        expect(result).toEqual({ rows: [], measuredFightCount: 0, unmeasuredFightCount: 2 });
    });
});
