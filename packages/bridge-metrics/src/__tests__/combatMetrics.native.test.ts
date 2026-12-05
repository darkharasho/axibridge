/**
 * The EI `player` functions stay (units 8/10 still call them); these are
 * their native twins, pinned against them player by player.
 */
import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { parseFile, parseFileEi } from '@axiapps/axilog';
import {
    computeOutgoingCrowdControl, computeIncomingDisruptions, computeDownContribution,
    computeSquadBarrier, computeSquadHealing, applySquadStabilityGeneration,
    computeEntityOutgoingCrowdControl, computeEntityIncomingDisruptions, computeEntityDownContribution,
    computeEntitySquadBarrier, computeEntitySquadHealing, computeSquadStabilityGenerationNative,
} from '../combatMetrics';

const FIXTURE = path.resolve(__dirname, '../../../../test-fixtures/axilog/wvw-small.anon.zevtc');
const native: any = parseFile(FIXTURE, { everything: true } as any);
const ei: any = parseFileEi(FIXTURE, { everything: true } as any);
const details = { native };
const squad = ei.players.filter((p: any) => !p.notInSquad).map((p: any) => ({ ...p }));
const entityOf = (p: any) => native.entities.find((e: any) => e.instid === p.instanceID);

const ALLOWLIST = {
    incomingStripsDurationMethods: {
        reason: 'Native is right. EI defenses[0].boonStripsTime is in SECONDS (EI === native/1000, 37/37) '
            + 'but computeIncomingDisruptions fed it to resolveDisruptionValue as ms, so `duration` read '
            + '1000x low and `tiered` put every strip in the short tier. Default method `count` is unaffected.',
    },
    stabGeneration: {
        reason: 'Native is right. Stability is an intensity buff, so generation is multiplied by '
            + 'duration x count without /100; EI rounds generation to 3 dp. Bound: 0.0005 x 49285 ms x 36 / 1000.',
    },
};

describe('combatMetrics native twins — oracle', () => {
    it.each(['count', 'duration', 'tiered'] as const)('outgoing CC matches EI under %s', (method) => {
        for (const p of squad) {
            expect(computeEntityOutgoingCrowdControl(details, entityOf(p).id, method)).toBe(computeOutgoingCrowdControl(p, method));
        }
    });

    it('incoming disruptions match EI exactly under the count method', () => {
        for (const p of squad) {
            expect(computeEntityIncomingDisruptions(details, entityOf(p).id, 'count')).toEqual(computeIncomingDisruptions(p, 'count'));
        }
    });

    it('incoming CC matches EI under every method; incoming strips differ only by the allowlisted unit fix', () => {
        expect(ALLOWLIST.incomingStripsDurationMethods.reason.length).toBeGreaterThan(0);
        for (const p of squad) {
            const n = computeEntityIncomingDisruptions(details, entityOf(p).id, 'duration');
            const e = computeIncomingDisruptions(p, 'duration');
            expect(n.cc).toEqual(e.cc);
            // EI fed seconds as ms; native feeds ms. Same quantity, 1000x apart.
            expect(n.strips.total).toBeCloseTo(e.strips.total * 1000, 6);
        }
    });

    it('down contribution, squad barrier and squad healing match EI', () => {
        for (const p of squad) {
            const id = entityOf(p).id;
            expect(computeEntityDownContribution(details, id)).toBe(computeDownContribution(p));
            expect(computeEntitySquadBarrier(details, id)).toBe(computeSquadBarrier(p));
            expect(computeEntitySquadHealing(details, id)).toBe(computeSquadHealing(p));
        }
    });

    it('stability generation matches EI within its own rounding (allowlisted)', () => {
        expect(ALLOWLIST.stabGeneration.reason.length).toBeGreaterThan(0);
        applySquadStabilityGeneration(squad, { durationMS: ei.durationMS, buffMap: ei.buffMap });
        const nativeStab = computeSquadStabilityGenerationNative(details);
        const bound = (0.0005 * 49285 * 36) / 1000;
        let exact = 0;
        for (const p of squad) {
            const v = nativeStab.get(entityOf(p).id) ?? 0;
            expect(Math.abs(v - p.stabGeneration)).toBeLessThanOrEqual(bound);
            if (v === p.stabGeneration) exact += 1;
        }
        expect(nativeStab.size).toBe(37);
        expect(exact).toBeGreaterThan(0);
    });
});

describe('combatMetrics native twins — sentinels', () => {
    it('reads zero, not a throw, when no native container is attached (pre-migration history)', () => {
        expect(computeEntityOutgoingCrowdControl({}, 0)).toBe(0);
        expect(computeEntityIncomingDisruptions({}, 0).strips.total).toBe(0);
        expect(computeEntitySquadHealing({}, 21)).toBe(0);
        expect(computeSquadStabilityGenerationNative({}).size).toBe(0);
    });

    it('reads zero healing/barrier when coverage.healing is unsupported, without touching CC', () => {
        const { healing: _omitted, ...blocks } = native.blocks;
        const unsupported = { native: { ...native, blocks, coverage: { ...native.coverage, healing: 'unsupported' } } };
        expect(computeEntitySquadHealing(unsupported, 21)).toBe(0);
        expect(computeEntitySquadBarrier(unsupported, 21)).toBe(0);
        expect(computeEntityOutgoingCrowdControl(unsupported, 0)).toBe(4);
    });
});
