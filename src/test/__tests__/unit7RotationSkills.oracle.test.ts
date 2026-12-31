/**
 * Unit 7 oracle. Old compute over SHIMMED EI (frozen copy) vs new compute
 * over native, on the committed fixture parsed both ways at one axilog version.
 */
import { describe, expect, it } from 'vitest';
import { type DivergenceAllowlist } from '../axilogOracle';
import { shimmedOracleFixture } from '../shimmedOracle';
import { computeSkillUsageData } from '../../renderer/stats/computeSkillUsageData';
import { computeSkillUsageDataEi } from '../legacy/computeSkillUsageDataEi';
import { createRotationTimelineAccumulator, ingestLogRotationTimeline, decodeRotation } from '../../renderer/stats/computeRotationTimeline';
import { ingestLogRotationTimelineEi } from '../legacy/computeRotationTimelineEi';
import { computePlayerAggregation } from '@axiapps/bridge-metrics';
import { computePlayerAggregation as computePlayerAggregationEi } from '../legacy/computePlayerAggregationEi';
import { computeSpecialTables } from '../../renderer/stats/computeSpecialTables';

const ALLOWLIST: DivergenceAllowlist = {
    'skillUsage.autoAttack': {
        reason: 'Native is right. EI skillMap never carried autoAttack (0/515), so APM fell back to a name '
            + 'heuristic that matched nothing; catalogs.skills.auto_attack marks 505/1715 squad casts.',
    },
    'skillUsage.mergedIcon': {
        reason: 'Native is right. A canonical-merged row took the art of whichever id EI pushed first; '
            + 'native uses the canonical id, else the lowest same-name id with art, else generic. s78312 only. '
            + 'Applies to computeSkillUsageData skill options and the computeRotationTimeline palette (and so '
            + 'its decoded casts) alike.',
    },
    'rotation.interruptSource': {
        reason: 'Native knows more. axilog 1.27 names the opposing skill that interrupted a cut-short cast, '
            + 'so native casts say cancelled vs interrupted (EI says neither) and the palette also holds those '
            + 'interrupting skills, which no player cast. Compared with both folded back to EI\'s view.',
    },
    'skillUsage.order': {
        reason: 'Neither is wrong. players[] follows EI player order vs entity order, and equal-total '
            + 'skillOptions follow insertion order (most of the 313 are in ties). Compared keyed.',
    },
};

const byKey = <T extends { key: string }>(rows: T[]) => Object.fromEntries(rows.map((r) => [r.key, r]));
const optionsById = (opts: any[], drop: string[]) =>
    Object.fromEntries(opts.map((o) => [o.id, Object.fromEntries(Object.entries(o).filter(([k]) => !drop.includes(k)))]));

describe('unit 7 oracle — skill usage', () => {
    const { ei, native } = shimmedOracleFixture();
    const next = computeSkillUsageData([{ filePath: 'f', details: { ...ei, native } }]);
    const prev = computeSkillUsageDataEi([{ filePath: 'f', details: ei }]);

    it('matches EI on players, keyed', () => {
        expect(ALLOWLIST['skillUsage.order']).toBeDefined();
        expect(byKey(next.players)).toEqual(byKey(prev.players));
        expect(next.players).toHaveLength(37);
    });

    it('matches EI on every skill option except the two allowlisted fields', () => {
        expect(optionsById(next.skillOptions, ['autoAttack', 'icon'])).toEqual(optionsById(prev.skillOptions, ['autoAttack', 'icon']));
        expect(next.skillOptions).toHaveLength(313);
        const totals = next.skillOptions.map((o) => o.total);
        expect(totals).toEqual([...totals].sort((a, b) => b - a));
        expect(next.skillOptions.reduce((s, o) => s + o.total, 0)).toBe(1715);
        expect(next.skillOptions[0]).toMatchObject({ id: 's-2', name: 'Weapon Swap', total: 134 });
        expect(next.resUtilitySkills).toEqual(prev.resUtilitySkills);
    });

    it('keeps explicit false proc flags on every option (EI parity)', () => {
        expect(next.skillOptions.every((o: any) => 'isTraitProc' in o && 'isGearProc' in o && 'isUnconditionalProc' in o)).toBe(true);
        expect(next.skillOptions.find((o) => o.id === 's-32')).toMatchObject({ isGearProc: true, total: 3 });
    });

    it('icons differ only on the allowlisted merged row', () => {
        const prevIcons = optionsById(prev.skillOptions, []);
        const diff = next.skillOptions.filter((o) => o.icon !== prevIcons[o.id].icon).map((o) => o.id);
        expect(diff).toEqual(['s78312']);
        expect(ALLOWLIST['skillUsage.mergedIcon']).toBeDefined();
    });

    it('fills auto-attack where EI never did (allowlisted)', () => {
        expect(prev.skillOptions.every((o) => o.autoAttack === undefined)).toBe(true);
        const autoCasts = next.skillOptions.filter((o) => o.autoAttack === true).reduce((s, o) => s + o.total, 0);
        expect(autoCasts).toBe(505);
        expect(ALLOWLIST['skillUsage.autoAttack']).toBeDefined();
    });

    it('matches the per-log record keyed', () => {
        expect(next.logRecords[0].durationSeconds).toBe(prev.logRecords[0].durationSeconds);
        expect(next.logRecords[0].playerActiveSeconds).toEqual(prev.logRecords[0].playerActiveSeconds);
        const strip = (e: any) => Object.fromEntries(Object.entries(e).map(([k, v]: any) => [k, { name: v.name, players: v.players }]));
        expect(strip(next.logRecords[0].skillEntries)).toEqual(strip(prev.logRecords[0].skillEntries));
    });
});

describe('unit 7 sentinels — skill usage', () => {
    const { ei, native } = shimmedOracleFixture();

    it('pushes the record but no players when the cast gate never ran (EI rotation still present)', () => {
        const byEntity = Object.fromEntries(Object.entries<any>(native.blocks.rotation.by_entity)
            .map(([id, row]) => [id, { aftercast: row.aftercast }]));
        const n = { ...native, blocks: { ...native.blocks, rotation: { by_entity: byEntity } } };
        const out = computeSkillUsageData([{ filePath: 'f', details: { ...ei, native: n } }]);
        expect(out.logRecords).toHaveLength(1);
        expect(out.players).toEqual([]);
        expect(out.skillOptions).toEqual([]);
    });

    it('reads nothing from EI fields when the native container is absent', () => {
        const out = computeSkillUsageData([{ filePath: 'f', details: {
            players: [{ account: 'a.1234', profession: 'Guardian', activeTimes: [1000], rotation: [{ id: 1, skills: [{}] }] }],
            skillMap: { s1: { name: 'X' } },
        } }]);
        expect(out.players).toEqual([]);
    });
});

describe('unit 7 oracle — rotation timeline', () => {
    const { ei, native } = shimmedOracleFixture();
    const run = (fn: any, details: any) => { const acc = createRotationTimelineAccumulator(); fn({ filePath: 'f', details }, acc); return acc; };
    const next = run(ingestLogRotationTimeline, { ...ei, native });
    const prev = run(ingestLogRotationTimelineEi, ei);
    const decoded = (acc: any, keepIcon: (skillId: number) => boolean = () => true) =>
        Object.fromEntries(acc.fights[0].players.map((p: any) => [p.key, {
            group: p.group, displayName: p.displayName, profession: p.profession, activeMs: p.activeMs,
            casts: decodeRotation(acc.fights[0], p).map((c) => {
                // rotation.interruptSource: fold the split back to EI's "cut short".
                const { interruptedBy: _by, ...rest } = c;
                const eiView = { ...rest, outcome: c.interrupted ? 'cut-short' : 'completed' };
                return keepIcon(c.skillId) ? eiView : { ...eiView, icon: undefined };
            }),
        }]));

    it('decodes to the same casts for every player (palette and player order allowlisted)', () => {
        // Icons compared everywhere except the allowlisted merged row s78312
        // (skillUsage.mergedIcon): EI's palette took that row's art from
        // whichever member id a player cast first.
        expect(ALLOWLIST['skillUsage.mergedIcon']).toBeDefined();
        const notMerged = (id: number) => id !== 78312;
        expect(decoded(next, notMerged)).toEqual(decoded(prev, notMerged));
        expect(next.fights[0].players).toHaveLength(37);
        const casts = next.fights[0].players.flatMap((p: any) => decodeRotation(next.fights[0], p));
        expect(casts).toHaveLength(1715);
        expect(casts.filter((c) => c.interrupted)).toHaveLength(142);
        expect(ALLOWLIST['rotation.interruptSource']).toBeDefined();
        const interrupted = casts.filter((c) => c.outcome === 'interrupted');
        expect(interrupted.length).toBeGreaterThan(0);
        expect(interrupted.every((c) => c.interruptedBy?.name && c.interruptedBy.name !== 'Unknown Skill')).toBe(true);
        expect(casts.filter((c) => c.outcome === 'cancelled')).toHaveLength(142 - interrupted.length);
    });

    it('matches the fight header and the palette as a set', () => {
        const { palette: np, players: _a, ...nh } = next.fights[0];
        const { palette: pp, players: _b, ...ph } = prev.fights[0];
        expect(nh).toEqual(ph);
        const byId = (p: any[]) => Object.fromEntries(p.map((s) => [s.id, s]));
        // rotation.interruptSource: native's palette also names interrupting
        // skills no player cast; compare only the slots a cast points at.
        const castSlots = new Set(next.fights[0].players.flatMap((p: any) => p.skill));
        const castPalette = np.filter((_s: any, slot: number) => castSlots.has(slot));
        expect(castPalette.length).toBeLessThan(np.length);
        expect(Object.keys(byId(castPalette)).sort()).toEqual(Object.keys(byId(pp)).sort());
        const iconDiff = castPalette.filter((s: any) => s.icon !== byId(pp)[s.id].icon || s.name !== byId(pp)[s.id].name).map((s: any) => s.id);
        expect(iconDiff).toEqual([78312]);
    });
});

describe('unit 7 sentinels — rotation timeline', () => {
    const { ei, native } = shimmedOracleFixture();

    it('omits the fight and stays unrecorded when no entity carries casts (EI rotation still present)', () => {
        const byEntity = Object.fromEntries(Object.entries<any>(native.blocks.rotation.by_entity)
            .map(([id, row]) => [id, { aftercast: row.aftercast }]));
        const acc = createRotationTimelineAccumulator();
        ingestLogRotationTimeline({ filePath: 'f', details: { ...ei, native: { ...native, blocks: { ...native.blocks, rotation: { by_entity: byEntity } } } } }, acc);
        expect(acc.fights).toEqual([]);
        expect(acc.recorded).toBe(false);
    });
});

const AGG_ALLOWLIST: DivergenceAllowlist = {
    'specialTables.rosterOrder': {
        reason: 'Neither is wrong. Since unit 8c the aggregator walks the native squad instead of EI players[], '
            + 'so special-buff tables and their rows come out in entity order (Map insertion order; '
            + 'computeSpecialTables does not sort them). Compared keyed by buff id and account.',
    },
    'breakdown.tieOrder': {
        reason: 'Neither is wrong. computeSpecialTables sorts skills by damage then casts; rows tied on both '
            + '(cast-only skills with equal casts) keep Map insertion order, which was EI rotation-list order '
            + 'and is first-cast order natively. Compared with ties broken by id; the sort keys are asserted.',
    },
    'breakdown.mergedIcon': {
        reason: 'Native is right; same rule as skillUsage.mergedIcon. EI took a merged row\'s art from the first id '
            + 'pushed, so s78312 showed generic art for one player and real art for another in one log. '
            + '2/948 player-breakdown entries (axilog 1.29.0) and 4/216 healing-breakdown entries, all on canonical-merged rows.',
    },
};

const withoutIcons = (m: Map<string, any>) => Object.fromEntries([...m].map(([k, v]) => [k, {
    ...v,
    skills: v.skills && Object.fromEntries([...v.skills].map(([sk, s]: any) => [sk, { ...s, icon: undefined }])),
    healingSkills: v.healingSkills && Object.fromEntries([...v.healingSkills].map(([sk, s]: any) => [sk, { ...s, icon: undefined }])),
    barrierSkills: v.barrierSkills && Object.fromEntries([...v.barrierSkills].map(([sk, s]: any) => [sk, { ...s, icon: undefined }])),
}]));

describe.each(['target', 'total'])('unit 7 oracle — computeSpecialTables inputs (skillDamageSource=%s)', (source) => {
    const { ei, native } = shimmedOracleFixture();
    const opts = { method: 'count' as any, skillDamageSource: source, splitPlayersByClass: false };
    const next = computePlayerAggregation({ validLogs: [{ details: { ...ei, native } }], ...opts });
    const prev = computePlayerAggregationEi({ validLogs: [{ details: ei }], ...opts });

    it('player skill breakdown matches EI on every numeric field and name (948 entries)', () => {
        expect(withoutIcons(next.playerSkillBreakdownMap)).toEqual(withoutIcons(prev.playerSkillBreakdownMap));
        expect([...next.playerSkillBreakdownMap.values()].reduce((s, p) => s + p.skills.size, 0)).toBe(948);
    });

    it('healing breakdown matches EI (216 entries)', () => {
        expect(withoutIcons(next.healingBreakdownMap)).toEqual(withoutIcons(prev.healingBreakdownMap));
    });

    it('special buffs match EI exactly; output stays empty on both sides (F3)', () => {
        expect(next.specialBuffAgg).toEqual(prev.specialBuffAgg);
        expect(next.specialBuffMeta).toEqual(prev.specialBuffMeta);
        expect(next.specialBuffAgg.size).toBe(155);
        expect(prev.specialBuffOutputAgg.size).toBe(0);
        expect(next.specialBuffOutputAgg.size).toBe(0);
    });

    it('icon differences are confined to canonical-merged rows (allowlisted)', () => {
        expect(AGG_ALLOWLIST['breakdown.mergedIcon']).toBeDefined();
        let diffs = 0;
        next.playerSkillBreakdownMap.forEach((bd, key) => bd.skills.forEach((s, sk) => {
            const p = prev.playerSkillBreakdownMap.get(key)!.skills.get(sk)!;
            if (s.icon !== p.icon) diffs += 1;
        }));
        // 7 before axilog 1.29.0; the other 5 were the Sigil of Fire merged into the engineer's Flame Blast.
        expect(diffs).toBe(2);
    });

    it('everything else the aggregator produces is untouched', () => {
        // playerStats and incomingCondiTotals moved to native in unit 8a and are
        // pinned, with their own allowlist, by unit8aPlayerAggregation.oracle.test.ts.
        // skillDamageMap moved in unit 8c (pinned by unit8cAggregatorLeftovers.oracle.test.ts).
        const strip = ({ playerSkillBreakdownMap: _a, healingBreakdownMap: _b, specialBuffAgg: _c, specialBuffMeta: _d, playerStats: _e, incomingCondiTotals: _f, skillDamageMap: _g, ...rest }: any) => rest;
        expect(strip(next)).toEqual(strip(prev));
    });

    it('computeSpecialTables output matches modulo merged-row icons', () => {
        const run = (r: any) => computeSpecialTables(r.specialBuffAgg, r.specialBuffOutputAgg, r.specialBuffMeta, r.playerStats,
            r.playerSkillBreakdownMap, true, r.healingBreakdownMap);
        const n = run(next); const p = run(prev);
        expect(AGG_ALLOWLIST['specialTables.rosterOrder']).toBeDefined();
        const keyed = (tables: any[]) => Object.fromEntries(tables.map((t: any) => [t.id, Object.fromEntries(
            Object.entries(t).map(([k, v]) => [k, Array.isArray(v) && v.every((r: any) => r?.account)
                ? Object.fromEntries(v.map((r: any) => [r.account, r])) : v]),
        )]));
        expect(keyed(n.specialTables)).toEqual(keyed(p.specialTables));
        expect(n.specialTables).toHaveLength(p.specialTables.length);
        const noIcon = (rows: any[]) => JSON.parse(JSON.stringify(rows, (k, v) => (k === 'icon' ? undefined : v)));
        // breakdown.tieOrder: break damage/casts ties by id on both sides.
        expect(AGG_ALLOWLIST['breakdown.tieOrder']).toBeDefined();
        const tieBroken = (rows: any[]) => noIcon(rows).map((r: any) => ({
            ...r,
            skills: [...r.skills].sort((a: any, b: any) => (b.damage - a.damage) || (b.casts - a.casts) || a.id.localeCompare(b.id)),
        }));
        expect(tieBroken(n.playerSkillBreakdowns)).toEqual(tieBroken(p.playerSkillBreakdowns));
        for (const r of n.playerSkillBreakdowns) {
            for (let i = 1; i < r.skills.length; i++) {
                const [a, b] = [r.skills[i - 1], r.skills[i]];
                expect(a.damage > b.damage || (a.damage === b.damage && a.casts >= b.casts)).toBe(true);
            }
        }
        expect(noIcon(n.healingBreakdownPlayers)).toEqual(noIcon(p.healingBreakdownPlayers));
    });
});

describe('unit 7 sentinels — computeSpecialTables inputs', () => {
    const { ei, native } = shimmedOracleFixture();
    const opts = { method: 'count' as any, skillDamageSource: 'target', splitPlayersByClass: false };

    it('no healing rows and no heal-addon flag when coverage.healing is unsupported', () => {
        const { healing: _omitted, ...blocks } = native.blocks;
        const n = { ...native, blocks, coverage: { ...native.coverage, healing: 'unsupported' } };
        const r = computePlayerAggregation({ validLogs: [{ details: { ...ei, native: n } }], ...opts });
        r.healingBreakdownMap.forEach((bd) => { expect(bd.healingSkills.size).toBe(0); expect(bd.hasHealAddon).toBe(false); });
    });

    it('no special-buff rows when squad_buffs is absent, even though EI buffUptimes still has them', () => {
        const { squad_buffs: _omitted, ...blocks } = native.blocks;
        const r = computePlayerAggregation({ validLogs: [{ details: { ...ei, native: { ...native, blocks } } }], ...opts });
        expect(r.specialBuffAgg.size).toBe(0);
    });
});
