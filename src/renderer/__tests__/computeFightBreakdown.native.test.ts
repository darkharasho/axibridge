import { describe, expect, it } from 'vitest';
import { ingestLogFightBreakdown } from '../stats/computeFightBreakdown';
import { formatDurationMs } from '../stats/utils/dashboardUtils';
import { oracleFixture } from '../../test/axilogOracle';

const logWith = (details: any) => ({ filePath: 'a.zevtc', details: { players: [], targets: [], ...details } });

const native = (encounter: any) => ({ native: { axilog: { schema: '1.0' }, encounter } });

describe('computeFightBreakdown duration from native', () => {
    it('takes the fight duration from the native encounter', () => {
        const log = logWith({ durationMS: 999, ...native({ duration_ms: 49285 }) });
        expect(ingestLogFightBreakdown(log, 0).duration).toBe(formatDurationMs(49285));
    });

    it('falls back to EI durationMS when native is absent', () => {
        expect(ingestLogFightBreakdown(logWith({ durationMS: 12000 }), 0).duration)
            .toBe(formatDurationMs(12000));
    });

    it('does not render a zero-length fight as the placeholder', () => {
        // duration 0 is a real parse result, distinct from "no duration".
        const log = logWith(native({ duration_ms: 0 }));
        expect(ingestLogFightBreakdown(log, 0).duration).toBe(formatDurationMs(0));
    });

    it('still shows the placeholder when neither source has a duration', () => {
        expect(ingestLogFightBreakdown(logWith({}), 0).duration).toBe('--:--');
    });

    it('takes the map name from the native encounter', () => {
        const log = logWith({ fightName: 'Detailed WvW - Eternal Battlegrounds', ...native({ map: 'Green Alpine Borderlands' }) });
        expect(ingestLogFightBreakdown(log, 0).mapName).toBe('Green Borderlands');
    });

    it('takes the timestamp from the native encounter', () => {
        const log = logWith({ timeStart: 1000, ...native({ started_at_unix: 1768702180 }) });
        expect(ingestLogFightBreakdown(log, 0).timestamp).toBe(1768702180 * 1000);
    });
});

describe('computeFightBreakdown unit-6 reads from native (oracle)', () => {
    const { ei, native: report } = oracleFixture();
    const squad = ei.players.filter((p: any) => !p.notInSquad);
    const sumEi = (f: (p: any) => number) => squad.reduce((s: number, p: any) => s + f(p), 0);
    const sumOutgoingBarrier = (p: any) => (p.extBarrierStats?.outgoingBarrier ?? [])
        .reduce((s: number, ph: any) => s + (Array.isArray(ph)
            ? ph.reduce((t: number, e: any) => t + Number(e?.barrier || 0), 0)
            : Number(ph?.barrier || 0)), 0);

    it('matches EI on strips, barrier absorbed and barrier generated', () => {
        const r = ingestLogFightBreakdown({ filePath: 'f', details: { ...ei, native: report } }, 0);
        expect(r.totalOutgoingStrips).toBe(437);
        expect(r.totalIncomingStrips).toBe(291);
        expect(r.squadBarrierGenerated).toBe(281554);
        expect(r.incomingBarrierAbsorbed).toBe(sumEi((p) => Number(p.defenses?.[0]?.damageBarrier || 0)));
        expect(r.outgoingBarrierAbsorbed).toBe(sumEi(sumOutgoingBarrier));
    });

    it('reads them from native, not EI: no native container means zero', () => {
        const r = ingestLogFightBreakdown({ filePath: 'f', details: { ...ei } }, 0);
        expect(r.totalOutgoingStrips).toBe(0);
        expect(r.squadBarrierGenerated).toBe(0);
    });

    it('sentinel: squadBarrierGenerated is 0 with blocks.healing removed (coverage unsupported)', () => {
        const { healing: _omitted, ...blocks } = (report as any).blocks;
        const n = { ...report, blocks, coverage: { ...(report as any).coverage, healing: 'unsupported' } };
        const r = ingestLogFightBreakdown({ filePath: 'f', details: { ...ei, native: n } }, 0);
        expect(r.squadBarrierGenerated).toBe(0);
        expect(r.outgoingBarrierAbsorbed).toBe(0);
        expect(r.totalOutgoingStrips).toBe(437);
    });
});
