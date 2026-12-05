import { describe, expect, it } from 'vitest';
import {
    getEntitySkillRows, getEntityDamageSeries, getEntityDownContribution, resolveSkillMeta,
    getEntityTargetDamageSeries, curatedTargetPredicate,
} from '../nativeDamage';

const rle = (pairs: Array<[number, number]>, len: number) =>
    ({ data: pairs, enc: 'rle', interval_ms: 1000, len });

const details = {
    native: {
        catalogs: { skills: { 100: { name: 'Fireball', icon: 'fb.png' }, 736: { name: 'Bleeding' } } },
        blocks: {
            damage: {
                by_entity: {
                    7: {
                        total: 900,
                        by_skill: {
                            100: { total: 700, hits: 10, connected_hits: 9, outcomes: { indirect: false } },
                            736: { total: 200, hits: 20, connected_hits: 20, outcomes: { indirect: true } },
                        },
                        per_target: {
                            42: { by_skill: { 100: { total: 400, hits: 6 }, 736: { total: 200, hits: 20 } } },
                            43: { by_skill: { 100: { total: 300, hits: 4 } } },
                        },
                    },
                },
            },
            series: { by_entity: { 7: { damage: rle([[0, 2], [900, 2]], 4) } } },
            contribution: { by_entity: { 7: { downs_contribution: { damage: 321 } } } },
        },
    },
};

describe('nativeDamage', () => {
    it('resolves skill names and icons from the catalog', () => {
        expect(resolveSkillMeta(details, 100)).toEqual({ name: 'Fireball', icon: 'fb.png' });
        // Unknown ids get a stable placeholder, never `undefined` in the UI.
        expect(resolveSkillMeta(details, 999)).toEqual({ name: 'Skill 999', icon: undefined });
    });

    it('decodes the cumulative per-entity damage series', () => {
        expect(getEntityDamageSeries(details, 7)).toEqual([0, 0, 900, 900]);
    });

    it('reads down contribution from the contribution block', () => {
        expect(getEntityDownContribution(details, 7)).toBe(321);
    });

    it('joins the indirect flag onto per-target skill rows', () => {
        // per_target.by_skill carries no `outcomes`, so `indirect` can only come
        // from the same entity's top-level by_skill. Without the join every
        // condition tick would be counted as strike damage.
        const rows = getEntitySkillRows(details, 7, { perTarget: true });
        const bleed = rows.find((r) => r.skillId === 736)!;
        const fireball = rows.find((r) => r.skillId === 100)!;
        expect(bleed.indirect).toBe(true);
        expect(fireball.indirect).toBe(false);
        // Summed across both targets.
        expect(fireball.damage).toBe(700);
    });

    it('defaults indirect to false when the entity has no outcomes at all', () => {
        // Enemies and npcs carry no `outcomes` anywhere in the real container.
        const noOutcomes = {
            native: {
                ...details.native,
                blocks: {
                    ...details.native.blocks,
                    damage: {
                        by_entity: {
                            9: { total: 5, by_skill: { 100: { total: 5, hits: 1 } }, per_target: {} },
                        },
                    },
                },
            },
        };
        expect(getEntitySkillRows(noOutcomes, 9)[0].indirect).toBe(false);
    });

    it('returns empty rather than throwing for an unknown entity', () => {
        expect(getEntitySkillRows(details, 12345)).toEqual([]);
        expect(getEntityDamageSeries(details, 12345)).toEqual([]);
        expect(getEntityDownContribution(details, 12345)).toBe(0);
    });
});

/**
 * Sentinel for the per-target NPC leak. Native `per_target` keys every entity
 * a member hit; EI's `targetDamageDist`/`targetDamage1S` covered only enemy
 * players. A per_target row on an NPC must contribute nothing to the
 * per-target readers.
 */
describe('nativeDamage per-target curation', () => {
    // 7 = squad member. Targets: 42 enemy player, 50 npc, 51 entity without a
    // role, 52 id with no entity at all.
    const curated = {
        native: {
            catalogs: { skills: { 100: { name: 'Fireball' }, 200: { name: 'Axe' } } },
            entities: [
                { id: 7, role: 'squad' },
                { id: 42, role: 'enemy_player' },
                { id: 50, role: 'npc' },
                { id: 51 },
            ],
            blocks: {
                damage: {
                    by_entity: {
                        7: {
                            total: 1000,
                            by_skill: {
                                100: { total: 700, hits: 7, connected_hits: 7, outcomes: { indirect: false } },
                                200: { total: 300, hits: 3, connected_hits: 3, outcomes: { indirect: false } },
                            },
                            per_target: {
                                42: { by_skill: { 100: { total: 400, hits: 4 } } },
                                50: { by_skill: { 100: { total: 300, hits: 3 }, 200: { total: 100, hits: 1 } } },
                                51: { by_skill: { 200: { total: 150, hits: 1 } } },
                                52: { by_skill: { 200: { total: 50, hits: 1 } } },
                            },
                        },
                        // Hit nothing but an NPC.
                        8: {
                            total: 90,
                            by_skill: { 200: { total: 90, hits: 1, outcomes: { indirect: false } } },
                            per_target: { 50: { by_skill: { 200: { total: 90, hits: 1 } } } },
                        },
                    },
                },
                series: {
                    by_entity: {
                        7: {
                            per_target: {
                                42: { damage: rle([[0, 1], [400, 2]], 3) },
                                50: { damage: rle([[300, 3]], 3) },
                                51: { damage: rle([[0, 2], [150, 1]], 3) },
                            },
                        },
                        8: { per_target: { 50: { damage: rle([[90, 4]], 4) } } },
                    },
                },
            },
        },
    };
    const byId = (rows: ReturnType<typeof getEntitySkillRows>) =>
        Object.fromEntries(rows.map((r) => [r.skillId, { damage: r.damage, hits: r.hits }]));

    it('counts per_target rows on enemy players only', () => {
        // Skill 200 landed only on the npc, the role-less entity and the
        // unknown id: none are confirmed enemy players, so no row at all.
        expect(byId(getEntitySkillRows(curated, 7, { perTarget: true }))).toEqual({
            100: { damage: 400, hits: 4 },
        });
    });

    it('contributes nothing for a member whose only target is an NPC', () => {
        expect(getEntitySkillRows(curated, 8, { perTarget: true })).toEqual([]);
        // Zero series, not [] — the EI path had a zero targetDamage1S row and
        // never fell back to the entity total.
        expect(getEntityTargetDamageSeries(curated, 8)).toEqual([0, 0, 0, 0]);
    });

    it('routes NPC and uncurated damage into the supplement, as EI did', () => {
        // EI's supplement was totalDamageDist - targetDamageDist per skill, and
        // NPC damage sat in the former only. by_skill minus the curated sum.
        expect(byId(getEntitySkillRows(curated, 7, { perTarget: true, supplement: true }))).toEqual({
            100: { damage: 700, hits: 7 },
            200: { damage: 300, hits: 3 },
        });
    });

    it('sums only curated per-target series', () => {
        expect(getEntityTargetDamageSeries(curated, 7)).toEqual([0, 400, 400]);
    });

    it('treats a missing role as not an enemy player', () => {
        const isCurated = curatedTargetPredicate(curated);
        expect(isCurated(42)).toBe(true);
        expect(isCurated('42')).toBe(true);
        expect(isCurated(50)).toBe(false);
        expect(isCurated(51)).toBe(false);
        expect(isCurated(52)).toBe(false);
    });

    it('keeps every target when the report has no enemy players', () => {
        // Golem/PvE (EI's targets were the NPCs fought) and reports with no
        // roles at all: degrade to the unfiltered sum, never to zero.
        const noEnemies = {
            native: { ...curated.native, entities: curated.native.entities.filter((e) => e.role !== 'enemy_player') },
        };
        expect(byId(getEntitySkillRows(noEnemies, 7, { perTarget: true }))).toEqual({
            100: { damage: 700, hits: 7 },
            200: { damage: 300, hits: 3 },
        });
        expect(getEntityTargetDamageSeries(noEnemies, 7)).toEqual([300, 700, 850]);
        const noEntities = { native: { ...curated.native, entities: undefined } };
        expect(curatedTargetPredicate(noEntities)(50)).toBe(true);
        expect(curatedTargetPredicate(null)(50)).toBe(true);
    });

    it('counts nothing on a WvW log with no enemy players', () => {
        // A short WvW fight against guards or siege only: EI's targets[] was
        // empty, so targetDamageDist was all zero. The no-enemy fallback is
        // for golem/PvE, never for WvW.
        const wvwNoEnemies = {
            native: {
                ...curated.native,
                encounter: { kind: 'wvw' },
                entities: curated.native.entities.filter((e) => e.role !== 'enemy_player'),
            },
        };
        expect(getEntitySkillRows(wvwNoEnemies, 7, { perTarget: true })).toEqual([]);
        expect(getEntityTargetDamageSeries(wvwNoEnemies, 7)).toEqual([0, 0, 0]);
        expect(curatedTargetPredicate(wvwNoEnemies)(50)).toBe(false);
        // The NPC damage still reaches the supplement, as EI's remainder did.
        expect(byId(getEntitySkillRows(wvwNoEnemies, 7, { perTarget: true, supplement: true }))).toEqual({
            100: { damage: 700, hits: 7 },
            200: { damage: 300, hits: 3 },
        });
    });

    it('keeps the fallback on a non-WvW log with no enemy players', () => {
        const pve = {
            native: {
                ...curated.native,
                encounter: { kind: 'pve' },
                entities: curated.native.entities.filter((e) => e.role !== 'enemy_player'),
            },
        };
        expect(curatedTargetPredicate(pve)(50)).toBe(true);
    });
});
