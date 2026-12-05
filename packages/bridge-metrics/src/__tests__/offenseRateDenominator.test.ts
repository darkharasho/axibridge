import { describe, expect, it } from 'vitest';
import { computePlayerAggregation } from '../computePlayerAggregation';

/**
 * Rate columns in Offense Detailed divide a per-target numerator by a
 * per-target denominator, summed over the curated targets (enemy players).
 *
 * Under EI the Critical Rate denominator (`critableDirectDamageCount`) was not
 * reported per target, so the aggregator substituted the whole-fight
 * `statsAll[0]` pair — NPC hits included. Since unit 8a both halves come from
 * native `per_target[t].detail` (`crit_count` / `critable_direct_count`), which
 * reports the denominator per target, and the substitution is gone.
 */

const detail = (over: any = {}) => ({
    connected_hits: 200,
    direct_count: 150,
    critable_direct_count: 120,
    crit_count: 40,
    flank_count: 20,
    glance_count: 0,
    downed: 0,
    killed: 0,
    ...over,
});

const aggregate = (perTarget: Record<string, any>, entities?: any[]) => {
    const { playerStats } = computePlayerAggregation({
        validLogs: [{
            status: 'success',
            filePath: 'test-log',
            details: {
                durationMS: 60_000,
                success: true,
                players: [{ account: 'TestPlayer.1234', name: 'TestCharacter', profession: 'Guardian', notInSquad: false, instanceID: 101 }],
                targets: [],
                skillMap: {},
                buffMap: {},
                native: {
                    axilog: { schema: '1.0' },
                    encounter: { duration_ms: 60_000, kind: 'wvw' },
                    entities: entities ?? [
                        { id: 1, instid: 101, account: 'TestPlayer.1234', character: 'TestCharacter', role: 'squad', elite_spec: 'Guardian' },
                        { id: 900, role: 'enemy_player' },
                        { id: 901, role: 'enemy_player' },
                        { id: 950, role: 'npc' },
                    ],
                    coverage: {},
                    catalogs: {},
                    blocks: { damage: { by_entity: { 1: { total: 100_000, dps: 1_667, taken: 0, per_target: perTarget } } } },
                },
            },
        }] as any,
        method: 'count' as const,
        skillDamageSource: 'target',
        splitPlayersByClass: false,
    });
    const ps = playerStats.get('TestPlayer.1234');
    expect(ps).toBeTruthy();
    return ps!;
};

describe('Offense rate denominators (native per-target)', () => {
    it('sums the per-target Critical Rate numerator and denominator over enemy players', () => {
        const ps = aggregate({ 900: { total: 1, detail: detail() }, 901: { total: 1, detail: detail() } });
        expect(ps.offenseTotals.criticalRate).toBe(80);
        expect(ps.offenseRateWeights.criticalRate).toBe(240);
    });

    it('excludes NPC targets from both halves of every rate', () => {
        const ps = aggregate({
            900: { total: 1, detail: detail() },
            950: { total: 1, detail: detail({ crit_count: 500, critable_direct_count: 600, flank_count: 300, direct_count: 700 }) },
        });
        expect([ps.offenseTotals.criticalRate, ps.offenseRateWeights.criticalRate]).toEqual([40, 120]);
        expect([ps.offenseTotals.flankingRate, ps.offenseRateWeights.flankingRate]).toEqual([20, 150]);
    });

    it('keeps a real per-target zero at zero', () => {
        const ps = aggregate({ 900: { total: 1, detail: detail({ crit_count: 0, critable_direct_count: 0 }) } });
        expect(ps.offenseTotals.criticalRate).toBe(0);
        expect(ps.offenseRateWeights.criticalRate ?? 0).toBe(0);
    });

    it('counts nothing on a WvW log with no enemy players (#92)', () => {
        const ps = aggregate({ 950: { total: 1, detail: detail() } }, [
            { id: 1, instid: 101, account: 'TestPlayer.1234', character: 'TestCharacter', role: 'squad', elite_spec: 'Guardian' },
            { id: 950, role: 'npc' },
        ]);
        expect(ps.offenseTotals.criticalRate).toBe(0);
        expect(ps.offenseRateWeights.criticalRate ?? 0).toBe(0);
    });

    it('a target row without detail (skillDamage gate off) contributes nothing', () => {
        const ps = aggregate({ 900: { total: 5000 } });
        expect(ps.offenseTotals.criticalRate).toBe(0);
        expect(ps.offenseTotals.damage).toBe(100_000);
    });
});
