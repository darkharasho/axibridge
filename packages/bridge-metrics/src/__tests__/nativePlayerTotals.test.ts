/**
 * Oracle + sentinels for nativePlayerTotals (unit 8a). Raw EI on the committed
 * fixture, 37 squad players joined instanceID <-> instid. The load-bearing
 * rules: three support times are EI seconds (native ms / 1000); per_target
 * must be filtered to curated targets; absent block -> null, present block
 * without a row -> zeros.
 */
import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { parseFile, parseFileEi } from '@axiapps/axilog';
import {
    getEntityDefenseTotals, getEntitySupportTotals, getEntityTargetStats, getEntityMinionDamageTaken,
    computeEntityCleansesArcdps, computeEntityStrips, getEntityVindicatorDodgeCasts, getEntityTargetSkillHits,
    normalizeMinionName, getEntityOutgoingDamage, getEntityDamageModTotals, getEntitySelfEffectRows,
} from '../nativePlayerTotals';
import { getEntityAllyRows } from '../nativeHealing';
import { getPlayerCleansesArcdps, getPlayerStrips } from '../dashboardMetrics';

const FIXTURE = path.resolve(__dirname, '../../../../test-fixtures/axilog/wvw-small.anon.zevtc');
const native: any = parseFile(FIXTURE, { everything: true } as any);
const ei: any = parseFileEi(FIXTURE, { everything: true } as any);
const details = { native };
const pairs: Array<[any, any]> = ei.players
    .filter((p: any) => !p.notInSquad)
    .map((p: any) => [p, native.entities.find((e: any) => e.instid === p.instanceID)]);
const without = (block: string) => {
    const { [block]: _omitted, ...blocks } = native.blocks;
    return { native: { ...native, blocks } };
};

const DEFENSE_FIELDS = [
    'blockedCount', 'evadedCount', 'dodgeCount', 'missedCount', 'interruptedCount', 'invulnedCount',
    'damageBarrier', 'damageBarrierCount', 'conditionDamageTaken', 'conditionDamageTakenCount',
    'powerDamageTaken', 'powerDamageTakenCount', 'strikeDamageTaken', 'strikeDamageTakenCount',
    'lifeLeechDamageTaken', 'lifeLeechDamageTakenCount', 'breakbarDamageTaken', 'breakbarDamageTakenCount',
    'downCount', 'deadCount', 'receivedCrowdControl', 'receivedCrowdControlDuration', 'boonStrips',
    'boonStripsTime', 'damageTaken',
];
const SUPPORT_FIELDS = [
    'condiCleanse', 'condiCleanseSelf', 'condiCleanseMinions', 'condiCleanseArcdps', 'condiCleanseArcdpsByMinion',
    'condiCleanseArcdpsOnMinion', 'boonStrips', 'boonStripsArcdps', 'boonStripsArcdpsByMinion',
    'boonStripsArcdpsOnMinion', 'boonStripsTime', 'boonStripDownContribution', 'boonStripDownContributionTime',
    'stunBreak', 'removedStunDuration', 'resurrects',
];
const TARGET_FIELDS = [
    'connectedDamageCount', 'connectedDmg', 'connectedDirectDamageCount', 'directDmg', 'criticalRate',
    'criticalDmg', 'flankingRate', 'glanceRate', 'againstDownedCount', 'againstDownedDamage', 'missed',
    'evaded', 'blocked', 'invulned', 'interrupts', 'killed', 'downed', 'downContribution',
    'appliedCrowdControl', 'appliedCrowdControlDuration', 'appliedCrowdControlDownContribution',
    'appliedCrowdControlDurationDownContribution',
];

describe('nativePlayerTotals oracle', () => {
    it('joins all 37 squad players', () => {
        expect(pairs).toHaveLength(37);
        expect(pairs.every(([, e]) => e)).toBe(true);
    });

    it('defense totals equal EI defenses[0] on every field (37 x 25)', () => {
        for (const [p, e] of pairs) {
            const row = getEntityDefenseTotals(details, e.id)!;
            for (const f of DEFENSE_FIELDS) expect([f, row[f]]).toEqual([f, Number(p.defenses[0][f] ?? 0)]);
            for (const f of ['damageTakenCount', 'downedDamageTaken', 'downedDamageTakenCount', 'conditionCleanses']) {
                expect(p.defenses[0][f]).toBeUndefined();
                expect(row[f]).toBeUndefined();
            }
        }
    });

    it('support totals equal EI support[0] on every field, times in seconds (37 x 16)', () => {
        for (const [p, e] of pairs) {
            const row = getEntitySupportTotals(details, e.id)!;
            for (const f of SUPPORT_FIELDS) expect([f, row[f]]).toEqual([f, Number(p.support[0][f] ?? 0)]);
        }
    });

    it('curated per-target stats equal EI statsTargets summed (37 x 22)', () => {
        for (const [p, e] of pairs) {
            const { totals, targets } = getEntityTargetStats(details, e.id)!;
            for (const f of TARGET_FIELDS) {
                const eiSum = p.statsTargets.reduce((s: number, t: any) => s + Number(t?.[0]?.[f] ?? 0), 0);
                expect([f, totals[f]]).toEqual([f, eiSum]);
            }
            expect(targets).toBeLessThanOrEqual(32);
        }
    });

    it('outgoing damage equals EI dpsAll; dps is unrounded (|delta| < 0.5)', () => {
        for (const [p, e] of pairs) {
            const row = getEntityOutgoingDamage(details, e.id)!;
            expect(row.damage).toBe(p.dpsAll[0].damage);
            expect(row.breakbarDamage).toBe(p.dpsAll[0].breakbarDamage);
            expect(Math.round(row.dps)).toBe(p.dpsAll[0].dps);
            expect(Math.abs(row.dps - p.dpsAll[0].dps)).toBeLessThan(0.5);
        }
        expect(getEntityOutgoingDamage(without('damage'), 17)).toBeNull();
    });

    it('damage modifiers equal EI damageModifiers / incomingDamageModifiers phase 0 (728 rows)', () => {
        let rows = 0;
        for (const [p, e] of pairs) {
            const { outgoing, incoming } = getEntityDamageModTotals(details, e.id)!;
            const asEi = (list: any[]) => Object.fromEntries((list ?? []).map((m: any) => [`d${m.id}`, {
                damageGain: m.damageModifiers[0].damageGain, hitCount: m.damageModifiers[0].hitCount,
                totalHitCount: m.damageModifiers[0].totalHitCount, totalDamage: m.damageModifiers[0].totalDamage,
            }]));
            expect(outgoing).toEqual(asEi(p.damageModifiers));
            expect(incoming).toEqual(asEi(p.incomingDamageModifiers));
            rows += Object.keys(outgoing).length + Object.keys(incoming).length;
        }
        expect(rows).toBe(728);
        expect(getEntityDamageModTotals(without('damage_mods'), 17)).toBeNull();
        expect(getEntityDamageModTotals(details, 999_999)).toEqual({ outgoing: {}, incoming: {} });
    });

    it('self effects are the conditions EI never put in squad buffUptimes (absent -> present)', () => {
        const eiConditionRows = pairs.reduce((s, [p]) => s + (p.buffUptimes ?? [])
            .filter((b: any) => native.catalogs.buffs[String(b.id)]?.kind === 'condition').length, 0);
        expect(eiConditionRows).toBe(0);
        let rows = 0;
        for (const [, e] of pairs) {
            for (const r of getEntitySelfEffectRows(details, e.id)!) {
                rows += 1;
                const raw = native.blocks.self_effects.by_entity[String(e.id)][String(r.buffId)];
                expect(r.uptimePct).toBe(raw.uptime_pct);
                expect(r.avgStacks).toBe(raw.avg_stacks);
            }
        }
        expect(rows).toBeGreaterThan(0);
        expect(getEntitySelfEffectRows(without('self_effects'), 17)).toBeNull();
        expect(getEntitySelfEffectRows(details, 999_999)).toEqual([]);
    });

    it('reads breakbar dealt in points: native counts tenths (EI == native / 10)', () => {
        // The committed fixture deals no breakbar damage; on the 184-fight
        // corpus EI's dpsAll[0].breakbarDamage was native / 10 for every player.
        expect(pairs.every(([p]) => p.dpsAll[0].breakbarDamage === 0)).toBe(true);
        const stub = { native: { blocks: { damage: { by_entity: { 3: { total: 1, dps: 1, taken: 0, breakbar_damage_dealt: 31941 } } } } } };
        expect(getEntityOutgoingDamage(stub, 3)!.breakbarDamage).toBeCloseTo(3194.1, 9);
    });

    it('carries the per-target Critical Rate denominator EI never did', () => {
        const [p, e] = pairs[0];
        expect(p.statsTargets.some((t: any) => t?.[0] && 'critableDirectDamageCount' in t[0])).toBe(false);
        const { totals } = getEntityTargetStats(details, e.id)!;
        expect(totals.critableDirectDamageCount).toBe(131);
        expect(totals.criticalRate).toBe(131);
        // EI's whole-fight pair, which the old rate fallback substituted:
        expect([p.statsAll[0].criticalRate, p.statsAll[0].critableDirectDamageCount]).toEqual([224, 226]);
    });

    it('minion damage taken by normalized name equals EI minions[] (37/37)', () => {
        let withMinions = 0;
        for (const [p, e] of pairs) {
            const eiByName: Record<string, number> = {};
            for (const m of p.minions ?? []) {
                for (const r of m.totalDamageTakenDist?.[0] ?? []) {
                    const n = normalizeMinionName(m.name);
                    eiByName[n] = (eiByName[n] ?? 0) + Number(r.totalDamage ?? 0);
                }
            }
            const got = getEntityMinionDamageTaken(details, e.id)!;
            expect(got).toEqual(eiByName);
            if (Object.keys(got).length) withMinions += 1;
        }
        expect(withMinions).toBe(15);
    });

    it('ally rows reproduce EI positional ally sums per category (37/37)', () => {
        const ent = new Map(native.entities.map((x: any) => [x.id, x]));
        for (const [p, e] of pairs) {
            const pi = ei.players.indexOf(p);
            const eiCats: Record<string, number> = {};
            const add = (k: string, v: number) => { eiCats[k] = (eiCats[k] ?? 0) + v; };
            const cat = (src: any[] | undefined, field: string) => (src ?? []).forEach((phases, idx) => {
                const v = (phases ?? []).reduce((s: number, ph: any) => s + Number(ph?.[field] ?? 0), 0);
                if (!(v > 0)) return;
                const ally = ei.players[idx];
                add(field, v);
                if (!ally?.notInSquad) add(`squad.${field}`, v);
                if (!ally?.notInSquad && ally?.group === p.group) add(`group.${field}`, v);
                if (idx === pi) add(`self.${field}`, v);
                if (ally?.notInSquad) add(`off.${field}`, v);
            });
            cat(p.extHealingStats?.outgoingHealingAllies, 'healing');
            cat(p.extHealingStats?.outgoingHealingAllies, 'downedHealing');
            cat(p.extBarrierStats?.outgoingBarrierAllies, 'barrier');
            const nat: Record<string, number> = {};
            const nadd = (k: string, v: number) => { nat[k] = (nat[k] ?? 0) + v; };
            for (const row of getEntityAllyRows(details, e.id)!) {
                const ally: any = ent.get(row.allyId);
                for (const field of ['healing', 'downedHealing', 'barrier'] as const) {
                    const v = row[field];
                    if (!(v > 0)) continue;
                    const squad = ally?.role === 'squad';
                    nadd(field, v);
                    if (squad) nadd(`squad.${field}`, v);
                    if (squad && ally.subgroup === e.subgroup) nadd(`group.${field}`, v);
                    if (row.allyId === e.id) nadd(`self.${field}`, v);
                    if (!squad) nadd(`off.${field}`, v);
                }
            }
            expect(nat).toEqual(eiCats);
        }
    });

    it('cleanses and strips match the EI helpers; duration strips are ms natively (follow-up 8)', () => {
        for (const [p, e] of pairs) {
            expect(computeEntityCleansesArcdps(details, e.id)).toBe(getPlayerCleansesArcdps(p));
            expect(computeEntityStrips(details, e.id, 'count')).toBe(getPlayerStrips(p, 'count'));
            expect(computeEntityStrips(details, e.id, 'duration')).toBeCloseTo(getPlayerStrips(p, 'duration') * 1000, 6);
        }
        expect(pairs.some(([, e]) => computeEntityStrips(details, e.id, 'duration') > 0)).toBe(true);
    });

    it('per-skill hits on curated targets equal EI targetDamageDist hits', () => {
        let rows = 0;
        for (const [p, e] of pairs) {
            const eiHits = new Map<number, number>();
            for (const t of p.targetDamageDist ?? []) for (const l of t ?? []) for (const r of l ?? []) eiHits.set(r.id, (eiHits.get(r.id) ?? 0) + r.hits);
            for (const [id, hits] of eiHits) {
                rows += 1;
                expect([id, getEntityTargetSkillHits(details, e.id, id)]).toEqual([id, hits]);
            }
        }
        expect(rows).toBe(383);
    });

    it('counts Vindicator dodges from casts (none on this fixture)', () => {
        for (const [p, e] of pairs) {
            const eiCasts = p.rotation?.find((r: any) => r.id === 62730)?.skills?.length ?? 0;
            expect(getEntityVindicatorDodgeCasts(details, e.id)).toBe(eiCasts);
        }
        const stub = { native: { blocks: { rotation: { by_entity: { 7: { casts: [
            { skill_id: 62730, cast_time_ms: 1, duration_ms: 0, time_gained_ms: 0, quickness: 0 },
            { skill_id: 62730, cast_time_ms: 9, duration_ms: 0, time_gained_ms: 0, quickness: 0 },
            { skill_id: 5928, cast_time_ms: 5, duration_ms: 0, time_gained_ms: 0, quickness: 0 },
        ] } } } } } };
        expect(getEntityVindicatorDodgeCasts(stub, 7)).toBe(2);
    });
});

describe('nativePlayerTotals sentinels', () => {
    it('returns null — not zeros — when the block is absent', () => {
        expect(getEntityDefenseTotals(without('defenses'), 17)).toBeNull();
        expect(getEntitySupportTotals(without('support'), 17)).toBeNull();
        expect(getEntityTargetStats(without('damage'), 17)).toBeNull();
        expect(getEntityMinionDamageTaken(without('minions'), 17)).toBeNull();
        expect(getEntityAllyRows(without('healing'), 17)).toBeNull();
        expect(getEntityDefenseTotals({}, 17)).toBeNull();
    });

    it('returns a zero row when the block is present and the entity has no row', () => {
        const absentId = 999_999;
        expect(Object.values(getEntityDefenseTotals(details, absentId)!).every((v) => v === 0)).toBe(true);
        expect(Object.values(getEntitySupportTotals(details, absentId)!).every((v) => v === 0)).toBe(true);
        expect(getEntityTargetStats(details, absentId)).toMatchObject({ targets: 0, totals: { killed: 0 } });
        expect(getEntityMinionDamageTaken(details, absentId)).toEqual({});
        expect(getEntityAllyRows(details, absentId)).toEqual([]);
    });

    it('keeps an older axilog support row without the arcdps family free of those keys', () => {
        const old = { native: { blocks: { support: { by_entity: { 5: { cleanses: 3, cleanses_self: 1, strips: 2, strips_duration_ms: 4000, resurrects: 0 } } } } } };
        const row = getEntitySupportTotals(old, 5)!;
        expect('condiCleanseArcdps' in row).toBe(false);
        expect('condiCleanseMinions' in row).toBe(false);
        expect(row).toMatchObject({ condiCleanse: 3, condiCleanseSelf: 1, boonStrips: 2, boonStripsTime: 4 });
        expect(computeEntityCleansesArcdps(old, 5)).toBe(4);
    });

    it('a healing row without detail is "not measured", not "healed nobody"', () => {
        const stub = { native: { blocks: { healing: { by_entity: { 3: { outgoing_total: 10, runs_extension: false } } } } } };
        expect(getEntityAllyRows(stub, 3)).toBeNull();
    });

    it('counts no target stats on a WvW log with no enemy players (#92)', () => {
        const noEnemies = { native: { ...native, entities: native.entities.filter((x: any) => x.role !== 'enemy_player') } };
        const row = getEntityTargetStats(noEnemies, pairs[0][1].id)!;
        expect(row.targets).toBe(0);
        expect(Object.values(row.totals).every((v) => v === 0)).toBe(true);
    });

    it('Vindicator dodges are 0 when the cast gate never ran', () => {
        expect(getEntityVindicatorDodgeCasts(without('rotation'), 17)).toBe(0);
    });

    it('skill hits on curated targets are 0 on a WvW log with no enemy players', () => {
        const id = pairs[0][1].id;
        const noEnemies = { native: { ...native, entities: native.entities.filter((x: any) => x.role !== 'enemy_player') } };
        expect(getEntityTargetSkillHits(noEnemies, id, 5928)).toBe(0);
    });
});
