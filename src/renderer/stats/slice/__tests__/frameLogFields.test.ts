import { describe, expect, it } from 'vitest';
import { IncrementalAggregator, computeStatsSync } from '../../incrementalAggregation';
import { LOGS, comparable, soloFrame, stateFor } from './frameFixtures';

const built = LOGS.map((l, i) => ({
    ...l, id: `tmp-${i}`, permalink: '', shareUrl: undefined, uploadTime: 1,
    fightName: 'old', encounterDuration: '0m 1s 0ms', encounterName: '',
}));
const current = LOGS.map((l, i) => ({
    ...l, id: `real-${i}`, permalink: `https://dps.report/p${i}`,
    shareUrl: `https://share.example/s${i}`, uploadTime: 1_800_000_000 + i,
    fightName: `new-${i}`, encounterDuration: '9m 0s 0ms', encounterName: `Enc ${i}`,
}));

describe('frame log-field patching', () => {
    it('patches log-level fields from the current log record at merge time', () => {
        const agg = new IncrementalAggregator();
        built.forEach((b, i) => agg.mergeFrameState(stateFor(b), { log: current[i] }));
        const merged = agg.finalize().stats;
        expect(comparable(merged)).toEqual(comparable(computeStatsSync({ logs: current }).stats));
        expect(merged.fightBreakdown.map((f: any) => f.permalink)).toEqual(current.map((c) => c.shareUrl));
        expect(merged.fightBreakdown.map((f: any) => f.dpsReportUrl)).toEqual(current.map((c) => c.permalink));
    });

    it('mixed patched frames and ingest of current records equals ingest', () => {
        const agg = new IncrementalAggregator();
        current.forEach((c, i) => {
            if (i % 2 === 0) agg.mergeFrameState(stateFor(built[i]), { log: c });
            else agg.ingestLog(c);
        });
        expect(comparable(agg.finalize().stats)).toEqual(comparable(computeStatsSync({ logs: current }).stats));
    });

    it('without a log record mergeFrame keeps the built-in fields (published sidecar path)', () => {
        const agg = new IncrementalAggregator();
        built.forEach((b) => agg.mergeFrame(JSON.parse(JSON.stringify(soloFrame(b)))));
        expect(comparable(agg.finalize().stats)).toEqual(comparable(computeStatsSync({ logs: built }).stats));
    });

    it('rejects a frame whose filePath differs, leaving the aggregator untouched', () => {
        const bad = { ...current[0], filePath: 'moved.zevtc' };
        const empty = new IncrementalAggregator();
        const agg = new IncrementalAggregator();
        expect(() => agg.mergeFrameState(stateFor(built[0]), { log: bad })).toThrow(/different filePath/);
        expect(agg.finalize()).toEqual(empty.finalize());

        const withOne = new IncrementalAggregator();
        withOne.mergeFrameState(stateFor(built[1]), { log: current[1] });
        const reference = new IncrementalAggregator();
        reference.mergeFrameState(stateFor(built[1]), { log: current[1] });
        expect(() => withOne.mergeFrameState(stateFor(built[0]), { log: bad })).toThrow(/different filePath/);
        expect(withOne.finalize()).toEqual(reference.finalize());
    });

    it('re-resolves links from the frame linkSeed when the current record has none', () => {
        const linked = (l: any) => ({
            ...l,
            details: { ...l.details, shareUrl: 'https://share.example/d', permalink: 'https://dps.report/d', uploadLinks: ['https://dps.report/u'] },
        });
        const builtL = built.map(linked);
        const currentL = current.map((c) => ({ ...linked(c), permalink: '', shareUrl: undefined }));
        const agg = new IncrementalAggregator();
        builtL.forEach((b, i) => agg.mergeFrameState(stateFor(b), { log: currentL[i] }));
        const merged = agg.finalize().stats;
        expect(comparable(merged)).toEqual(comparable(computeStatsSync({ logs: currentL }).stats));
        expect(merged.fightBreakdown.map((f: any) => f.permalink)).toEqual(currentL.map(() => 'https://share.example/d'));
        expect(merged.fightBreakdown.map((f: any) => f.dpsReportUrl)).toEqual(currentL.map(() => 'https://dps.report/d'));
    });

    it('rejects a frame without linkSeed, leaving the aggregator untouched', () => {
        const state: any = stateFor(built[0]);
        delete state.linkSeed;
        const agg = new IncrementalAggregator();
        expect(() => agg.mergeFrameState(state, { log: current[0] })).toThrow(/linkSeed/);
        expect(agg.finalize()).toEqual(new IncrementalAggregator().finalize());
    });
});
