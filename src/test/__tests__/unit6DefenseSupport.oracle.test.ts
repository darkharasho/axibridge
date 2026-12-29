/**
 * Unit 6 oracle. Old compute over EI (frozen copy) vs new compute over
 * native, on the committed fixture parsed both ways at one axilog version.
 */
import { describe, expect, it } from 'vitest';
import { oracleFixture, expectEqualOrAllowlisted, type DivergenceAllowlist } from '../axilogOracle';
import { ingestLogHealEffectiveness } from '../../renderer/stats/computeHealEffectivenessData';
import { ingestLogHealEffectivenessEi } from '../legacy/computeHealEffectivenessDataEi';
import { computeStripSpikesData } from '../../renderer/stats/computeStripSpikesData';
import { computeStripSpikesDataEi } from '../legacy/computeStripSpikesDataEi';
import { ingestLogFightDiffMode } from '../../renderer/stats/computeFightDiffMode';
import { computeSquadHealing, computeSquadBarrier, computeOutgoingCrowdControl, computeDownContribution, applySquadStabilityGeneration } from '@axiapps/bridge-metrics';

const VARIANT_LABELLED = new Set(['Harrier\'s Toss', 'Path to Victory']);

const ALLOWLIST: DivergenceAllowlist = {
    'healEffectiveness.icons': {
        reason: 'Native is right. EI skillMap carries no icons (0/240 ids); catalogs.skills carries 235/240. Absent -> present.',
    },
    'healEffectiveness.variantNames': {
        reason: 'Native is right, and consistent with unit 4. resolveSkillMeta appends catalogs.skills[id].variant_label; '
            + '73014 Harrier\'s Toss and 72089 Path to Victory gain " (Primal Burst)", and sigil procs their sigil. EI cannot distinguish the variants.',
    },
};

const strip = (rows: any[]) => rows.map(({ icon: _i, ...r }) => ({
    ...r,
    skillName: r.skillName.replace(/ \((Primal Burst|Sigil of [A-Z][a-z]+)\)$/, ''),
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

describe('unit 6 oracle — strip spikes', () => {
    const { ei, native } = oracleFixture();

    it.each([false, true])('matches EI exactly (splitPlayersByClass=%s)', (split) => {
        const next = computeStripSpikesData([{ filePath: 'f', details: { ...ei, native } }], split);
        // Same details on both sides: fight label and timestamp come from code
        // this unit does not touch (and which already reads native), so only
        // the per-player strip values are under test.
        const prev = computeStripSpikesDataEi([{ filePath: 'f', details: { ...ei, native } }], split);
        expect(next).toEqual(prev);
        expect(next.players).toHaveLength(37);
    });

    it('pins the top strip-downer', () => {
        const next = computeStripSpikesData([{ filePath: 'f', details: { ...ei, native } }]);
        const e3 = native.entities.find((e: any) => e.id === 3)!;
        expect(next.fights[0].values[e3.account]).toEqual({ strips: 75, stripTime: 2151338.49, stripDownContrib: 9 });
        expect(next.players.reduce((s, p) => s + p.totalStrips, 0)).toBe(437);
        expect(next.players.reduce((s, p) => s + p.totalStripDownContrib, 0)).toBe(40);
    });
});

describe('unit 6 sentinels — strip spikes', () => {
    const { native } = oracleFixture();

    it('emits no player values for a fight whose support block was never computed', () => {
        const { support: _omitted, ...blocks } = native.blocks;
        const n = { ...native, blocks, coverage: { ...native.coverage, support: 'not_computed' as const } };
        const out = computeStripSpikesData([{ filePath: 'f', details: { native: n } }]);
        expect(out.fights).toHaveLength(1);
        expect(out.fights[0].values).toEqual({});
        expect(out.players).toEqual([]);
    });

    it('reads strip down-contribution as 0 when only contribution is absent', () => {
        const { contribution: _omitted, ...blocks } = native.blocks;
        const out = computeStripSpikesData([{ filePath: 'f', details: { native: { ...native, blocks } } }]);
        expect(out.players.reduce((s, p) => s + p.totalStrips, 0)).toBe(437);
        expect(out.players.every((p) => p.totalStripDownContrib === 0)).toBe(true);
    });
});

describe('unit 6 oracle — fight diff squad metrics', () => {
    const { ei, native } = oracleFixture();
    const metricOf = (r: any, id: string) => r.squadMetrics.find((m: any) => m.metricId === id)?.value;

    it('matches EI on every unit-6 metric, stability within its allowlisted rounding', () => {
        const players = ei.players.filter((p: any) => !p.notInSquad).map((p: any) => ({ ...p }));
        applySquadStabilityGeneration(players, { durationMS: ei.durationMS, buffMap: ei.buffMap });
        const r = ingestLogFightDiffMode({ filePath: 'f', details: { ...ei, players, native } }, 0)!;
        const sum = (f: (p: any) => number) => players.reduce((s: number, p: any) => s + f(p), 0);
        expect(metricOf(r, 'healing')).toBe(sum(computeSquadHealing));
        expect(metricOf(r, 'barrierOut')).toBe(sum(computeSquadBarrier));
        expect(metricOf(r, 'cc')).toBe(sum((p) => computeOutgoingCrowdControl(p)));
        expect(metricOf(r, 'downContrib')).toBe(sum(computeDownContribution));
        expect(metricOf(r, 'incomingDamage')).toBe(1056781);
        expect(metricOf(r, 'strips')).toBe(437);
        expect(Math.abs(metricOf(r, 'stability') - sum((p) => p.stabGeneration))).toBeLessThanOrEqual(37 * (0.0005 * 49285 * 36) / 1000);
    });

    it('sentinel: healing/barrier read 0 on a log without the healing addon, CC unaffected', () => {
        const { healing: _omitted, ...blocks } = native.blocks;
        const n = { ...native, blocks, coverage: { ...native.coverage, healing: 'unsupported' as const } };
        const r = ingestLogFightDiffMode({ filePath: 'f', details: { ...ei, native: n } }, 0)!;
        expect(metricOf(r, 'healing')).toBe(0);
        expect(metricOf(r, 'cc')).toBe(34);
    });
});
