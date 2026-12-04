import { describe, expect, it } from 'vitest';
import { IncrementalAggregator, buildReplayFights } from '../../incrementalAggregation';
import { LOGS, comparable, ingestAll } from './frameFixtures';

describe('ingestLogViaFrame', () => {
    it('equals ingestLog, replay included', () => {
        const agg = new IncrementalAggregator({ preciseReplay: true });
        LOGS.forEach((log) => agg.ingestLogViaFrame(log));
        const direct = ingestAll(LOGS, { preciseReplay: true }).finalize().stats;
        const viaFrame = agg.finalize().stats;
        expect(comparable(viaFrame)).toEqual(comparable(direct));
        expect(viaFrame.replayFights).toEqual(direct.replayFights);
        expect(direct.replayFights.length).toBeGreaterThan(0);
    });

    it('the returned snapshot merges to the same result later', () => {
        const agg = new IncrementalAggregator();
        const snapshots = LOGS.map((log) => agg.ingestLogViaFrame(log));
        const later = new IncrementalAggregator();
        snapshots.forEach((s, i) => later.mergeFrameState(structuredClone(s), { log: LOGS[i] }));
        const direct = ingestAll(LOGS).finalize().stats;
        expect(comparable(later.finalize().stats)).toEqual(comparable(direct));
    });

    it('buildReplayFights equals the ingest path replay', () => {
        for (const precisePositions of [false, true]) {
            expect(buildReplayFights(LOGS.map((log, index) => ({ log, index })), { precisePositions }))
                .toEqual(ingestAll(LOGS, { preciseReplay: precisePositions }).finalize().stats.replayFights);
        }
    });

    it('omitReplay leaves replayFights empty and changes nothing else', () => {
        const omitted = ingestAll(LOGS, { omitReplay: true }).finalize().stats;
        const full = ingestAll(LOGS).finalize().stats;
        expect(comparable(omitted)).toEqual(comparable(full));
        expect(omitted.replayFights).toEqual([]);
    });
});
