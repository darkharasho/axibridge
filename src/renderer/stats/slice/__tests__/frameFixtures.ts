import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { IncrementalAggregator, computeStatsSync } from '../../incrementalAggregation';
import { stampDetailsParseKey } from '../../../../shared/detailsParseKey';

/**
 * Shared setup for the frame-cache tests. Fixtures are read at runtime rather
 * than `import`ed so `tsc --noEmit` never has to infer their huge literals.
 */
const FIXTURE_DIR = resolve(process.cwd(), 'test-fixtures/native');

export const FIXTURE_NAMES = readdirSync(FIXTURE_DIR)
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.slice(0, -'.json'.length))
    .sort();

export const LOGS: any[] = FIXTURE_NAMES.map((name, i) => ({
    id: `log-${i}`,
    filePath: `test-${i}.zevtc`,
    details: stampDetailsParseKey(JSON.parse(readFileSync(resolve(FIXTURE_DIR, `${name}.json`), 'utf8')), 'P'),
}));

// `combatMetrics` writes `stabGeneration` back onto `details.players`, so the
// first aggregation over a details object differs from later ones. Warm once so
// both sides of every comparison read the same input.
computeStatsSync({ logs: LOGS });

/** replayFights is excluded from frames by design; drop it from both sides. */
export const comparable = (stats: any) => {
    const { replayFights, ...rest } = stats || {};
    return rest;
};

/** The unencoded frame state of one log, structured-cloned as the FrameStore would. */
export const stateFor = (log: any) => {
    const solo = new IncrementalAggregator();
    solo.ingestLog(log);
    return structuredClone(solo.exportFrameState());
};

/** The encoded (published sidecar) frame of one log. */
export const soloFrame = (log: any) => {
    const solo = new IncrementalAggregator();
    solo.ingestLog(log);
    return solo.exportFrame();
};

/** Ingest each log with `ingestLog`; returns the aggregator. */
export const ingestAll = (logs: any[], options: any = {}) => {
    const agg = new IncrementalAggregator(options);
    logs.forEach((log) => agg.ingestLog(log));
    return agg;
};
