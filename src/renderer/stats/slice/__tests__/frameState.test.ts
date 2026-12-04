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

    it('a cloned export stays a valid frame after the live export is merged', () => {
        const solo = new IncrementalAggregator();
        solo.ingestLog(LOGS[0]);
        const kept = structuredClone(solo.exportFrameState());
        const session = new IncrementalAggregator();
        session.mergeFrameState(solo.exportFrameState());

        const fresh = new IncrementalAggregator();
        fresh.ingestLog(LOGS[0]);
        expect(kept).toEqual(fresh.exportFrameState());

        const reference = new IncrementalAggregator();
        reference.ingestLog(LOGS[0]);
        expect(comparable(session.finalize().stats)).toEqual(comparable(reference.finalize().stats));
    });

    it('a frame whose personalDamageModKeys is not a Set throws before touching the aggregator', () => {
        const agg = new IncrementalAggregator();
        agg.mergeFrameState(stateFor(LOGS[0]));
        const before = comparable(agg.finalize().stats);

        const target = new IncrementalAggregator();
        target.mergeFrameState(stateFor(LOGS[0]));
        const bad: any = stateFor(LOGS[1]);
        bad.personalDamageModKeys = [...bad.personalDamageModKeys];
        expect(() => target.mergeFrameState(bad)).toThrow(/personalDamageModKeys is not a Set/);
        expect(comparable(target.finalize().stats)).toEqual(before);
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
