import { describe, it, expect } from 'vitest';
import { IncrementalAggregator, computeStatsSync } from '../../incrementalAggregation';
import { LOGS, comparable, stateFor } from './frameFixtures';

const expected = () => comparable(computeStatsSync({ logs: LOGS }).stats);

describe('unencoded frame state', () => {
    it('frames only: merging structured-cloned states equals ingest', () => {
        const agg = new IncrementalAggregator();
        LOGS.forEach((log) => agg.mergeFrameState(stateFor(log)));
        expect(comparable(agg.finalize().stats)).toEqual(expected());
    });

    it('mixed frames and ingest equals ingest', () => {
        const agg = new IncrementalAggregator();
        LOGS.forEach((log, i) => (i % 2 === 0 ? agg.mergeFrameState(stateFor(log)) : agg.ingestLog(log)));
        expect(comparable(agg.finalize().stats)).toEqual(expected());
    });

    it('ingest first and frames after equals ingest', () => {
        const agg = new IncrementalAggregator();
        LOGS.forEach((log, i) => (i < 3 ? agg.ingestLog(log) : agg.mergeFrameState(stateFor(log))));
        expect(comparable(agg.finalize().stats)).toEqual(expected());
    });

    it('exportFrameState is repeatable and the first result is not disturbed by the second call', () => {
        const solo = new IncrementalAggregator();
        solo.ingestLog(LOGS[0]);
        const first = solo.exportFrameState();
        const snapshot = structuredClone(first);
        const second = solo.exportFrameState();
        expect(second).toEqual(first);
        expect(first).toEqual(snapshot);
    });

    it('mergeFrame of an encoded frame still equals ingest', () => {
        const agg = new IncrementalAggregator();
        LOGS.forEach((log) => {
            const solo = new IncrementalAggregator();
            solo.ingestLog(log);
            agg.mergeFrame(JSON.parse(JSON.stringify(solo.exportFrame())));
        });
        expect(comparable(agg.finalize().stats)).toEqual(expected());
    });
});
