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
    'skillUsage.order': {
        reason: 'Neither is wrong. players[] follows EI player order vs entity order, and equal-total '
            + 'skillOptions follow insertion order (283/312 are in ties). Compared keyed.',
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
        expect(next.skillOptions).toHaveLength(312);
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
            casts: decodeRotation(acc.fights[0], p).map((c) => (keepIcon(c.skillId) ? c : { ...c, icon: undefined })),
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
    });

    it('matches the fight header and the palette as a set', () => {
        const { palette: np, players: _a, ...nh } = next.fights[0];
        const { palette: pp, players: _b, ...ph } = prev.fights[0];
        expect(nh).toEqual(ph);
        const byId = (p: any[]) => Object.fromEntries(p.map((s) => [s.id, s]));
        expect(Object.keys(byId(np)).sort()).toEqual(Object.keys(byId(pp)).sort());
        const iconDiff = np.filter((s: any) => s.icon !== byId(pp)[s.id].icon || s.name !== byId(pp)[s.id].name).map((s: any) => s.id);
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
