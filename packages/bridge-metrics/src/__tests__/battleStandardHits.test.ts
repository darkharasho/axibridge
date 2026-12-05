import { describe, expect, it } from 'vitest';
import { computePlayerAggregation } from '../computePlayerAggregation';

/**
 * Battle Standard Tracking counts hits of Warrior's Battle Standard on the
 * curated targets (enemy players). Since unit 8a it reads native
 * `blocks.damage.by_entity[id].per_target[t].by_skill[id].hits` — the value
 * axilog's EI `targetDamageDist` carried (its entries had `hits` only, which is
 * why reading `connectedHits` there once rendered a hard 0) — and finds the
 * skill id by catalog name.
 */

const BATTLE_STANDARD = 14419;

const aggregate = (perTarget: Record<string, any>, opts: { catalogName?: string; entities?: any[]; damage?: boolean } = {}) => {
    const entities = opts.entities ?? [
        { id: 1, instid: 101, account: 'TestPlayer.1234', character: 'TestCharacter', role: 'squad', elite_spec: 'Berserker' },
        { id: 900, role: 'enemy_player' },
        { id: 901, role: 'enemy_player' },
        { id: 950, role: 'npc' },
    ];
    const { playerStats } = computePlayerAggregation({
        validLogs: [{
            status: 'success',
            filePath: 'test-log',
            details: {
                durationMS: 60_000,
                success: true,
                players: [{ account: 'TestPlayer.1234', name: 'TestCharacter', profession: 'Berserker', notInSquad: false, instanceID: 101 }],
                targets: [],
                skillMap: {},
                buffMap: {},
                native: {
                    axilog: { schema: '1.0' },
                    encounter: { duration_ms: 60_000, kind: 'wvw' },
                    entities,
                    coverage: {},
                    catalogs: { skills: { [BATTLE_STANDARD]: { name: opts.catalogName ?? 'Battle Standard' }, 1234: { name: 'Other' } } },
                    blocks: opts.damage === false ? {} : { damage: { by_entity: { 1: { total: 100_000, dps: 1_667, taken: 0, per_target: perTarget } } } },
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

const row = (hits: number) => ({ total: hits * 100, hits, min: 100, max: 100, crit_hits: 0, flank_hits: 0 });

describe('battleStandardHits (native per_target)', () => {
    it('sums hits on enemy-player targets only', () => {
        const ps = aggregate({
            900: { total: 1, detail: {}, by_skill: { [BATTLE_STANDARD]: row(2), 1234: row(9) } },
            901: { total: 1, detail: {}, by_skill: { [BATTLE_STANDARD]: row(1) } },
            950: { total: 1, detail: {}, by_skill: { [BATTLE_STANDARD]: row(40) } },
        });
        expect(ps.offenseTotals.battleStandardHits).toBe(3);
    });

    it('keeps a real zero at zero when no hit landed', () => {
        const ps = aggregate({ 900: { total: 0, detail: {}, by_skill: { 1234: row(4) } } });
        expect(ps.offenseTotals.battleStandardHits).toBe(0);
    });

    it('writes no column when the catalog has no Battle Standard', () => {
        const ps = aggregate({ 900: { total: 1, detail: {}, by_skill: { [BATTLE_STANDARD]: row(2) } } }, { catalogName: 'Banner of Strength' });
        expect(ps.offenseTotals.battleStandardHits).toBeUndefined();
    });

    it('writes no column when blocks.damage is absent (not measured)', () => {
        const ps = aggregate({}, { damage: false });
        expect(ps.offenseTotals.battleStandardHits).toBeUndefined();
    });
});
