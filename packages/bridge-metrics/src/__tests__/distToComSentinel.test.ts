import { describe, it, expect } from 'vitest';
import { computePlayerAggregation } from '../computePlayerAggregation';

// Closest to Tag reads native `blocks.replay.by_entity[id].dist_to_com`, falling
// back to `stack_dist`. Native's sentinels: an ABSENT scalar means the position
// pass never ran, `-1` means it ran and nothing qualified (no commander for
// `dist_to_com`), and `>= 0` is a real measurement — `0` included, the
// commander's own distance. (EI's "Infinity" / -1 `statsAll` sentinels this test
// used to pin are no longer read: unit 8c.)

const makeLog = (account: string, replayRow: Record<string, any>) => ({
    details: {
        durationMS: 60000,
        success: true,
        players: [],
        targets: [],
        native: {
            entities: [{ id: 7, account, character: account.split('.')[0], role: 'squad', subgroup: 1, profession: 'Guardian', elite_spec: 'Firebrand' }],
            encounter: { duration_ms: 60000 },
            blocks: { replay: { by_entity: { 7: replayRow } } },
        },
    },
});

const statOf = (account: string, replayRow: Record<string, any>) =>
    computePlayerAggregation({
        validLogs: [makeLog(account, replayRow)],
        method: 'count',
        skillDamageSource: 'target',
        splitPlayersByClass: false,
    } as any).playerStats.get(account)!;

describe('native distance sentinels', () => {
    it('falls back to stack_dist when dist_to_com is -1 (no commander)', () => {
        const s = statOf('NoCmdr.0001', { dist_to_com: -1, stack_dist: 600 });
        expect(s.distCount).toBe(1);
        expect(s.totalDist).toBe(600);
    });

    it('uses dist_to_com when a commander is present', () => {
        expect(statOf('NearTag.0002', { dist_to_com: 350, stack_dist: 1200 }).totalDist).toBe(350);
    });

    it('keeps a measured 0 (the commander itself) as 0, not as "unknown"', () => {
        const s = statOf('Tag.0003', { dist_to_com: 0, stack_dist: 480 });
        expect(s.totalDist).toBe(0);
        expect(s.stackedLogCount).toBe(1);
    });

    it('scores 0 when both scalars are the -1 sentinel', () => {
        expect(statOf('Alone.0004', { dist_to_com: -1, stack_dist: -1 }).totalDist).toBe(0);
    });
});
