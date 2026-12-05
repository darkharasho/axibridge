import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    createSkillUsageAccumulator,
    ingestLogSkillUsage,
    finalizeSkillUsage,
    extractSkillUsageFrame,
    mergeSkillUsageFrame,
} from '../../computeSkillUsageData';
import { encodeState, decodeState } from '../stateCodec';
import { parseFile } from '@axiapps/axilog';

/**
 * Read at runtime rather than `import`ed: a static import of these fixtures
 * gives `tsc --noEmit` a multi-megabyte structural literal to infer, and
 * enough files doing it push `npm run typecheck` past its 8 GB heap.
 */
const fixture = (name: string) => JSON.parse(
    readFileSync(resolve(process.cwd(), `test-fixtures/native/${name}.json`), 'utf8'),
);

// These snapshots (axilog 1.10.2) predate the unit-7 carry set: they hold no
// `blocks.rotation`, so every log here contributes no players or casts. The
// parity cases below still hold (empty === empty); `ANON_LOGS` is what keeps
// them from being vacuous. Regenerating them is cutover follow-up 11.
const LOGS = ['20260117-175120', '20260117-180135', '20260117-180259'].map(fixture).map((details, i) => ({
    id: `log-${i}`,
    filePath: `test-${i}.zevtc`,
    details,
}));

/** Three copies of the anonymized fixture's native report, which does carry casts. */
const ANON_NATIVE = parseFile(resolve(process.cwd(), 'test-fixtures/axilog/wvw-small.anon.zevtc'), { everything: true } as any);
const ANON_LOGS = [0, 1, 2].map((i) => ({ id: `anon-${i}`, filePath: `anon-${i}.zevtc`, details: { native: ANON_NATIVE } }));

const directFinalize = (logs: any[]) => {
    const acc = createSkillUsageAccumulator();
    logs.forEach((log) => ingestLogSkillUsage(log, acc));
    return finalizeSkillUsage(acc);
};

const framedFinalize = (logs: any[], viaJson = false) => {
    const frames = logs.map((log) => {
        const solo = createSkillUsageAccumulator();
        ingestLogSkillUsage(log, solo);
        const frame = extractSkillUsageFrame(solo);
        return viaJson ? decodeState(JSON.parse(JSON.stringify(encodeState(frame)))) : frame;
    });
    const merged = createSkillUsageAccumulator();
    frames.forEach((frame) => mergeSkillUsageFrame(merged, frame));
    return finalizeSkillUsage(merged);
};

// Synthetic logs whose skill metadata for the SAME skill id disagrees across
// logs. Real fixtures never disagree on icon/autoAttack/proc for a shared
// skill id (only name occasionally differs), so a test built only on
// fixtures cannot distinguish "last log wins" from "first log wins" for
// those three maps. These synthetic logs make each map's winner observable
// and order-dependent.
const makeSyntheticLog = (id: string, opts: {
    name: string;
    icon: string;
    autoAttack: boolean;
    isTraitProc: boolean;
}) => ({
    id,
    filePath: `${id}.zevtc`,
    details: {
        fightName: id,
        timeStartStd: '2026-01-17T17:00:00.000Z',
        native: {
            axilog: { schema: '1.0' },
            encounter: { duration_ms: 1000 },
            entities: [{ id: 0, account: 'acct.1234', character: 'Acct', role: 'squad', elite_spec: 'Guardian' }],
            catalogs: {
                skills: {
                    100: {
                        name: opts.name, icon: opts.icon, auto_attack: opts.autoAttack,
                        ...(opts.isTraitProc ? { is_trait_proc: true } : {}),
                    },
                },
            },
            blocks: {
                replay: { by_entity: { 0: { active_ms: 1000 } } },
                rotation: { by_entity: { 0: { casts: [{ skill_id: 100, cast_time_ms: 0, duration_ms: 0, time_gained_ms: 0, quickness: 0 }] } } },
            },
            coverage: {},
        },
    },
});

const SYN_A = makeSyntheticLog('syn-a', { name: 'NameA', icon: 'iconA.png', autoAttack: true, isTraitProc: true });
const SYN_B = makeSyntheticLog('syn-b', { name: 'NameB', icon: 'iconB.png', autoAttack: false, isTraitProc: false });

describe('skill usage merge equivalence', () => {
    it('reproduces the all-fights result from per-fight frames', () => {
        expect(framedFinalize(LOGS)).toEqual(directFinalize(LOGS));
    });

    it('reproduces a two-fight subset', () => {
        const subset = [LOGS[0], LOGS[2]];
        expect(framedFinalize(subset)).toEqual(directFinalize(subset));
    });

    it('reproduces a single-fight slice', () => {
        expect(framedFinalize([LOGS[1]])).toEqual(directFinalize([LOGS[1]]));
    });

    it('survives a JSON round trip through the state codec', () => {
        expect(framedFinalize(LOGS, true)).toEqual(directFinalize(LOGS));
    });

    it('is not vacuous: frame parity holds over logs that actually carry casts', () => {
        const direct = directFinalize(ANON_LOGS);
        expect(direct.skillOptions.reduce((s, o) => s + o.total, 0)).toBe(1715 * 3);
        expect(direct.players).toHaveLength(37);
        expect(framedFinalize(ANON_LOGS)).toEqual(direct);
        expect(framedFinalize(ANON_LOGS, true)).toEqual(direct);
    });

    it('sums cast counts across the slice rather than returning empty state', () => {
        const all = framedFinalize(ANON_LOGS);
        const one = framedFinalize([ANON_LOGS[0]]);
        expect(all.skillOptions.length).toBeGreaterThan(0);
        expect(all.logRecords).toHaveLength(3);
        expect(one.logRecords).toHaveLength(1);
        const allTotal = all.skillOptions.reduce((sum, s) => sum + s.total, 0);
        const oneTotal = one.skillOptions.reduce((sum, s) => sum + s.total, 0);
        expect(allTotal).toBeGreaterThan(oneTotal);
    });

    it('refuses to export a frame from an accumulator holding more than one log record', () => {
        const acc = createSkillUsageAccumulator();
        LOGS.forEach((log) => ingestLogSkillUsage(log, acc));
        expect(() => extractSkillUsageFrame(acc)).toThrow(/exactly one log/i);
    });

    it('matches direct ingest on conflicting synthetic metadata, in A-then-B order', () => {
        const framed = framedFinalize([SYN_A, SYN_B]);
        const direct = directFinalize([SYN_A, SYN_B]);
        expect(framed).toEqual(direct);
    });

    it('matches direct ingest on conflicting synthetic metadata, in B-then-A order', () => {
        const framed = framedFinalize([SYN_B, SYN_A]);
        const direct = directFinalize([SYN_B, SYN_A]);
        expect(framed).toEqual(direct);
    });

    it('pins last-log-wins for name and first-log-wins for icon/autoAttack/proc', () => {
        const abResult = framedFinalize([SYN_A, SYN_B]);
        const abSkill = abResult.skillOptions.find((s) => s.id === 's100')!;
        // Name: B ingested last -> B's name wins.
        expect(abSkill.name).toBe('NameB');
        // Icon/autoAttack/proc: A ingested first -> A's values win.
        expect(abSkill.icon).toBe('iconA.png');
        expect(abSkill.autoAttack).toBe(true);
        expect(abSkill.isTraitProc).toBe(true);

        const baResult = framedFinalize([SYN_B, SYN_A]);
        const baSkill = baResult.skillOptions.find((s) => s.id === 's100')!;
        // Reversed order flips both rules, proving they are genuinely
        // order-dependent rather than hardcoded to a particular log.
        expect(baSkill.name).toBe('NameA');
        expect(baSkill.icon).toBe('iconB.png');
        expect(baSkill.autoAttack).toBe(false);
        expect(baSkill.isTraitProc).toBe(false);
    });
});
