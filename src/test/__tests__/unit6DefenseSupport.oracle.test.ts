/**
 * Unit 6 oracle. Old compute over EI (frozen copy) vs new compute over
 * native, on the committed fixture parsed both ways at one axilog version.
 */
import { describe, expect, it } from 'vitest';
import { oracleFixture, expectEqualOrAllowlisted, type DivergenceAllowlist } from '../axilogOracle';
import { ingestLogHealEffectiveness } from '../../renderer/stats/computeHealEffectivenessData';
import { ingestLogHealEffectivenessEi } from '../legacy/computeHealEffectivenessDataEi';

const VARIANT_LABELLED = new Set(['Harrier\'s Toss', 'Path to Victory']);

const ALLOWLIST: DivergenceAllowlist = {
    'healEffectiveness.icons': {
        reason: 'Native is right. EI skillMap carries no icons (0/240 ids); catalogs.skills carries 235/240. Absent -> present.',
    },
    'healEffectiveness.variantNames': {
        reason: 'Native is right, and consistent with unit 4. resolveSkillMeta appends catalogs.skills[id].variant_label; '
            + '73014 Harrier\'s Toss and 72089 Path to Victory gain " (Primal Burst)". EI cannot distinguish the variants.',
    },
};

const strip = (rows: any[]) => rows.map(({ icon: _i, ...r }) => ({
    ...r,
    skillName: r.skillName.replace(/ \(Primal Burst\)$/, ''),
}));

describe('unit 6 oracle — heal effectiveness', () => {
    const { ei, native } = oracleFixture();
    const log = { filePath: 'fixture', details: { ...ei, native } };
    const eiOnly = { filePath: 'fixture', details: ei };
    const next = ingestLogHealEffectiveness(log, 0)!;
    const prev = ingestLogHealEffectivenessEi(eiOnly, 0)!;

    it('matches EI on the fight totals', () => {
        expectEqualOrAllowlisted('incomingDamage', prev.incomingDamage, next.incomingDamage, ALLOWLIST);
        expectEqualOrAllowlisted('healing', prev.healing, next.healing, ALLOWLIST);
        expectEqualOrAllowlisted('barrier', prev.barrier, next.barrier, ALLOWLIST);
        expect(next.incomingDamage).toBe(1056781);
        expect(next.healing).toBe(838003);
        expect(next.barrier).toBe(281554);
    });

    it('matches EI skill tables row for row, modulo the two allowlisted presentation fields', () => {
        expect(strip(next.healingSkills)).toEqual(strip(prev.healingSkills));
        expect(strip(next.incomingDamageSkills)).toEqual(strip(prev.incomingDamageSkills));
        const renamed = [...next.healingSkills, ...next.incomingDamageSkills].filter((r) => r.skillName.endsWith(' (Primal Burst)'));
        expect(renamed.every((r) => VARIANT_LABELLED.has(r.skillName.replace(/ \(Primal Burst\)$/, '')))).toBe(true);
        expect(ALLOWLIST['healEffectiveness.variantNames']).toBeDefined();
    });

    it('fills icons EI never had (allowlisted)', () => {
        expect(prev.healingSkills.every((r) => !r.icon)).toBe(true);
        expect(next.healingSkills.some((r) => r.icon)).toBe(true);
        expect(ALLOWLIST['healEffectiveness.icons']).toBeDefined();
    });
});

describe('unit 6 sentinels — heal effectiveness', () => {
    const { native } = oracleFixture();

    it('keeps incoming damage but reports no healing when coverage.healing is unsupported', () => {
        const { healing: _omitted, ...blocks } = native.blocks;
        const n = { ...native, blocks, coverage: { ...native.coverage, healing: 'unsupported' as const } };
        const fight = ingestLogHealEffectiveness({ filePath: 'x', details: { native: n } }, 0)!;
        expect(fight.healing).toBe(0);
        expect(fight.barrier).toBe(0);
        expect(fight.healingSkills).toEqual([]);
        expect(fight.incomingDamage).toBe(1056781);
        expect(fight.incomingDamageSkills.length).toBeGreaterThan(0);
    });

    it('reads nothing from EI fields when the native container is absent', () => {
        const fight = ingestLogHealEffectiveness({
            filePath: 'x',
            details: { players: [{ account: 'a.1234', defenses: [{ damageTaken: 300 }] }] },
        }, 0)!;
        expect(fight.incomingDamage).toBe(0);
        expect(fight.healingSkills).toEqual([]);
    });
});
