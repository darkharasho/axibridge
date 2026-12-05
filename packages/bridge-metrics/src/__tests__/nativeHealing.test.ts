/**
 * Two traps: (1) `outgoing_total`/`outgoing_allies`/`barrier_out` are not
 * EI's allies sums — `detail.by_ally` is (37/37); (2) incoming `hits` is
 * `outcomes.attempt_hits`, falling back to `hits` on the 8 rows with no
 * `outcomes` (skill 23279), for 1391/1391.
 */
import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { parseFile, parseFileEi } from '@axiapps/axilog';
import { getEntityAllyOutput, getEntityBarrierOut, getEntityHealingSkillRows, hasHealingBlock } from '../nativeHealing';
import { getEntityDamageTakenTotal, getEntityIncomingSkillRows } from '../nativeDamage';

const FIXTURE = path.resolve(__dirname, '../../../../test-fixtures/axilog/wvw-small.anon.zevtc');
const native: any = parseFile(FIXTURE, { everything: true } as any);
const ei: any = parseFileEi(FIXTURE, { everything: true } as any);
const details = { native };
const pairs = ei.players
    .filter((p: any) => !p.notInSquad)
    .map((p: any) => [p, native.entities.find((e: any) => e.instid === p.instanceID)] as const);
const sumPhases = (arr: any[] | undefined, f: string) =>
    (arr ?? []).reduce((s, ph) => s + (ph ?? []).reduce((t: number, x: any) => t + Number(x?.[f] ?? 0), 0), 0);

describe('nativeHealing oracle', () => {
    it('matches EI outgoing healing and barrier to allies for every squad player', () => {
        for (const [p, e] of pairs as any) {
            expect(getEntityAllyOutput(details, e.id)).toEqual({
                healing: sumPhases(p.extHealingStats?.outgoingHealingAllies, 'healing'),
                barrier: sumPhases(p.extBarrierStats?.outgoingBarrierAllies, 'barrier'),
            });
        }
    });

    it('matches EI per-skill healing (197 rows)', () => {
        let rows = 0;
        for (const [p, e] of pairs as any) {
            const native = new Map(getEntityHealingSkillRows(details, e.id).map((r) => [r.skillId, r]));
            const eiRows = p.extHealingStats?.totalHealingDist?.[0] ?? [];
            expect(native.size).toBe(eiRows.length);
            for (const r of eiRows) {
                rows += 1;
                expect(native.get(r.id)).toEqual({ skillId: r.id, total: r.totalHealing, hits: r.hits });
            }
        }
        expect(rows).toBe(197);
    });

    it('matches EI damage taken and per-skill incoming damage (1391 rows)', () => {
        let rows = 0;
        for (const [p, e] of pairs as any) {
            expect(getEntityDamageTakenTotal(details, e.id)).toBe(p.defenses[0].damageTaken);
            const native = new Map(getEntityIncomingSkillRows(details, e.id).map((r) => [r.skillId, r]));
            for (const phase of p.totalDamageTaken ?? []) for (const r of phase ?? []) {
                rows += 1;
                expect(native.get(r.id)).toEqual({ skillId: r.id, total: r.totalDamage, hits: r.hits });
            }
        }
        expect(rows).toBe(1391);
    });

    it('does not use the scalars that look like the answer', () => {
        const h = native.blocks.healing.by_entity['21'];
        expect(getEntityAllyOutput(details, 21)).toEqual({ healing: 74373, barrier: 70931 });
        expect(h.outgoing_total).toBe(88169);
        expect(getEntityBarrierOut(details, 21)).toBe(70931);
    });
});

describe('nativeHealing sentinels', () => {
    it('reports not-measured, not zero, when the healing addon did not run (coverage unsupported)', () => {
        const { healing: _omitted, ...blocks } = native.blocks;
        const unsupported = { native: { ...native, blocks, coverage: { ...native.coverage, healing: 'unsupported' } } };
        expect(hasHealingBlock(unsupported)).toBe(false);
        expect(getEntityAllyOutput(unsupported, 21)).toBeNull();
        expect(getEntityHealingSkillRows(unsupported, 21)).toEqual([]);
        // Incoming damage lives on blocks.damage and must survive it.
        expect(getEntityDamageTakenTotal(unsupported, 14)).toBe(51762);
    });

    it('treats a row without `detail` as not measured instead of substituting outgoing_total', () => {
        const row = { ...native.blocks.healing.by_entity['21'] };
        delete row.detail;
        const noDetail = { native: { blocks: { healing: { by_entity: { 21: row } } } } };
        expect(getEntityAllyOutput(noDetail, 21)).toBeNull();
    });

    it('falls back to `hits` on an incoming row that carries no outcomes', () => {
        const row = getEntityIncomingSkillRows(details, 14).find((r) => r.skillId === 23279);
        expect(native.blocks.damage.by_entity['14'].by_skill_taken['23279'].outcomes).toBeUndefined();
        expect(row).toEqual({ skillId: 23279, total: 2, hits: 2 });
    });
});
