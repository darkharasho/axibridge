import { describe, it, expect } from 'vitest';
import { computePlayerAggregation } from '../computePlayerAggregation';

// Stun breaks used to be read from whichever EI location held them: EI v3.24
// moved `stunBreak` / `removedStunDuration` from `support[0]` to `defenses[0]`,
// and older EI / dps.report still emitted them on `support[0]`. Since unit 8a
// they come from native `blocks.cc.by_entity[id]` (`stun_breaks`,
// `removed_stun_duration_ms`), which never moved. The Support Detailed
// "Removed Stun Duration" column is published in SECONDS, as EI reported it,
// so the ms field is divided by 1000.

const makeLog = (cc: Record<string, any> | undefined, eiSupport: any) => ({
    details: {
        durationMS: 60000,
        success: true,
        targets: [],
        skillMap: {},
        buffMap: {},
        players: [{
            name: 'Breaker', account: 'Breaker.0001', group: 1, profession: 'Guardian', notInSquad: false,
            instanceID: 101, activeTimes: [60000], dpsAll: [{ dps: 0, damage: 0 }], statsAll: [{}],
            // EI locations deliberately disagree with native: they must not be read.
            defenses: [{ damageTaken: 0, stunBreak: 99, removedStunDuration: 99 }],
            support: [eiSupport],
        }],
        native: {
            axilog: { schema: '1.0' },
            encounter: { duration_ms: 60000 },
            entities: [{ id: 3, instid: 101, account: 'Breaker.0001', character: 'Breaker', role: 'squad', elite_spec: 'Guardian' }],
            coverage: {},
            catalogs: {},
            blocks: {
                support: { by_entity: { 3: { cleanses: 2, cleanses_self: 0, strips: 0, strips_duration_ms: 0, resurrects: 0 } } },
                ...(cc ? { cc: { by_entity: cc } } : {}),
            },
        },
    },
});

const aggregate = (log: any) => computePlayerAggregation({
    validLogs: [log], method: 'count', skillDamageSource: 'target', splitPlayersByClass: false,
} as any).playerStats.get('Breaker.0001')!;

describe('stunBreak / removedStunDuration source (native blocks.cc)', () => {
    it('reads stun breaks from blocks.cc and publishes removed duration in seconds', () => {
        const s = aggregate(makeLog({ 3: { applied_total: 0, applied_duration_ms: 0, stun_breaks: 5, removed_stun_duration_ms: 3500 } },
            { condiCleanse: 2, stunBreak: 0, removedStunDuration: 0 }));
        expect(s.supportTotals.stunBreak).toBe(5);
        expect(s.supportTotals.removedStunDuration).toBeCloseTo(3.5, 5);
        expect(s.supportTotals.condiCleanse).toBe(2);
    });

    it('reads 0, not the EI support[0] value, when the cc row is absent', () => {
        const s = aggregate(makeLog(undefined, { condiCleanse: 1, stunBreak: 7, removedStunDuration: 2.25 }));
        expect(s.supportTotals.stunBreak).toBe(0);
        expect(s.supportTotals.removedStunDuration).toBe(0);
    });
});
