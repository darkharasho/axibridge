/**
 * Numbers only, against raw EI (icons and labels need the parse shim, which
 * lives in src/main; the app-level oracle in Task 6 covers them). The traps:
 * per_target includes NPC targets (filter to enemy_player, 383/383 vs 165/383),
 * hits come from different fields per path, and special-buff uptime is
 * stacking-dependent.
 */
import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { parseFile, parseFileEi } from '@axiapps/axilog';
import { getEntityHealingBreakdown, getEntitySkillBreakdown, getEntitySpecialBuffRows } from '../nativeSkillBreakdown';
import { canonicalNativeSkillId } from '../nativeSkills';

const FIXTURE = path.resolve(__dirname, '../../../../test-fixtures/axilog/wvw-small.anon.zevtc');
const native: any = parseFile(FIXTURE, { everything: true } as any);
const ei: any = parseFileEi(FIXTURE, { everything: true } as any);
const details = { native };
const pairs = ei.players
    .filter((p: any) => !p.notInSquad)
    .map((p: any) => [p, native.entities.find((e: any) => e.instid === p.instanceID)] as const);
const canon = (id: number) => `s${canonicalNativeSkillId(details, id)}`;

describe('nativeSkillBreakdown oracle', () => {
    it('healing and barrier skill rows match EI including max (197 + 26 raw rows)', () => {
        for (const [p, e] of pairs as any) {
            const bd = getEntityHealingBreakdown(details, e.id)!;
            for (const [rows, map, field] of [
                [p.extHealingStats?.totalHealingDist?.[0] ?? [], bd.healingSkills, 'totalHealing'],
                [p.extBarrierStats?.totalBarrierDist?.[0] ?? [], bd.barrierSkills, 'totalBarrier'],
            ] as const) {
                const folded = new Map<string, { total: number; hits: number; max: number }>();
                for (const r of rows as any[]) {
                    if (!(r[field] > 0)) continue;
                    const f = folded.get(canon(r.id)) ?? { total: 0, hits: 0, max: 0 };
                    f.total += r[field]; f.hits += r.hits; f.max = Math.max(f.max, r.max);
                    folded.set(canon(r.id), f);
                }
                expect(Object.fromEntries([...(map as Map<string, any>)].map(([k, v]) => [k, { total: v.total, hits: v.hits, max: v.max }])))
                    .toEqual(Object.fromEntries(folded));
            }
        }
        expect(getEntityHealingBreakdown(details, 21)!.barrierSkills.get('s72008')).toMatchObject({ total: 42480, hits: 10, max: 4248 });
    });

    it('heal-addon flag matches EI usedExtensions (37/37)', () => {
        const running = new Set(ei.usedExtensions.find((x: any) => x.name === 'Healing Stats').runningExtension);
        for (const [p, e] of pairs as any) expect(getEntityHealingBreakdown(details, e.id)!.hasHealAddon).toBe(running.has(p.character_name));
    });

    it('the recorder has the heal addon even when their own addon reported no event (EI seeds the PoV)', () => {
        const recorder = details.native.encounter.recorded_by;
        const healing = details.native.blocks.healing;
        const quiet = {
            ...details,
            native: {
                ...details.native,
                blocks: {
                    ...details.native.blocks,
                    healing: { ...healing, by_entity: { ...healing.by_entity, [recorder]: { ...healing.by_entity[recorder], runs_extension: false } } },
                },
            },
        };
        expect(getEntityHealingBreakdown(quiet, recorder)!.hasHealAddon).toBe(true);
        const other = Number(Object.keys(healing.by_entity).find((k) => Number(k) !== recorder && healing.by_entity[k]?.runs_extension === false));
        expect(Number.isFinite(other)).toBe(true);
        expect(getEntityHealingBreakdown(quiet, other)!.hasHealAddon).toBe(false);
        // A block with no addon registration seeds nobody.
        const { extension: _x, ...unregistered } = quiet.native.blocks.healing;
        expect(getEntityHealingBreakdown({ ...quiet, native: { ...quiet.native, blocks: { ...quiet.native.blocks, healing: unregistered } } }, recorder)!.hasHealAddon).toBe(false);
        // No healing block (addon absent from the log): no flag for anyone, recorder included.
        const { healing: _h, ...noHealing } = details.native.blocks;
        expect(getEntityHealingBreakdown({ ...details, native: { ...details.native, blocks: noHealing } }, recorder)).toBeNull();
    });

    it('enemy-target per-skill damage matches EI targetDamageDist only when NPC targets are excluded', () => {
        for (const [p, e] of pairs as any) {
            const eiSum = new Map<number, number>();
            for (const tg of p.targetDamageDist ?? []) for (const l of tg ?? []) for (const r of l ?? []) eiSum.set(r.id, (eiSum.get(r.id) ?? 0) + r.totalDamage);
            const rows = getEntitySkillBreakdown(details, e.id, { source: 'target', supplement: false });
            const byCanon = new Map<string, number>();
            for (const [id, d] of eiSum) byCanon.set(canon(id), (byCanon.get(canon(id)) ?? 0) + d);
            for (const [k, d] of byCanon) expect(rows.get(k)?.damage).toBe(d);
        }
    });

    it('special-buff rows match EI non-boon buffUptimes cell for cell (899)', () => {
        let cells = 0;
        for (const [p, e] of pairs as any) {
            const rows = new Map(getEntitySpecialBuffRows(details, e.id)!.map((r) => [r.buffId, r]));
            for (const b of p.buffUptimes) {
                if (native.catalogs.buffs[String(b.id)]?.kind === 'boon') continue;
                cells += 1;
                const r = rows.get(b.id)!;
                expect(r.uptime).toBeCloseTo(b.buffData[0].uptime, 9);
                if (r.stacking) expect(r.presence).toBeCloseTo(b.buffData[0].presence, 9);
            }
        }
        expect(cells).toBe(899);
    });
});

describe('nativeSkillBreakdown sentinels', () => {
    it('healing breakdown is null — not empty maps — when coverage.healing is unsupported', () => {
        const { healing: _omitted, ...blocks } = native.blocks;
        expect(getEntityHealingBreakdown({ native: { ...native, blocks, coverage: { ...native.coverage, healing: 'unsupported' } } }, 21)).toBeNull();
    });

    it('special-buff rows are null when squad_buffs was not computed or carried', () => {
        const { squad_buffs: _omitted, ...blocks } = native.blocks;
        expect(getEntitySpecialBuffRows({ native: { ...native, blocks } }, 0)).toBeNull();
    });

    it('skill breakdown keeps damage rows with casts 0 when the cast gate never ran', () => {
        const { rotation: _omitted, ...blocks } = native.blocks;
        const rows = getEntitySkillBreakdown({ native: { ...native, blocks } }, 17, { source: 'target', supplement: true });
        expect(rows.size).toBeGreaterThan(0);
        expect([...rows.values()].every((r) => r.casts === 0)).toBe(true);
    });

    it('takes no min/max from an NPC-target row', () => {
        // Entity 17 keeps only its NPC-target rows; the rest of the log still
        // has enemy-target rows, so Min/Max Hit must come from those alone.
        const { rotation: _noCasts, ...blocks } = native.blocks;
        const npcOnly = { native: { ...native, blocks: { ...blocks, damage: { by_entity: {
            ...native.blocks.damage.by_entity,
            17: {
                ...native.blocks.damage.by_entity['17'],
                per_target: Object.fromEntries(Object.entries<any>(native.blocks.damage.by_entity['17'].per_target)
                    .filter(([t]) => native.entities[Number(t)].role === 'npc')),
            },
        } } } } };
        expect(getEntitySkillBreakdown(npcOnly, 17, { source: 'target', supplement: false }).size).toBe(0);
        const supplemented = [...getEntitySkillBreakdown(npcOnly, 17, { source: 'target', supplement: true }).values()];
        expect(supplemented.length).toBeGreaterThan(0);
        expect(supplemented.some((r) => r.damage > 0)).toBe(true);
        expect(supplemented.every((r) => r.min === Infinity && r.max === 0)).toBe(true);
    });
});
