/**
 * Main-thread side of the off-thread native parse.
 *
 * Owns a pool of up to N {@link Worker}s running `axilogParseWorker` (see
 * `parsePool.ts`), sized by `resolveParseConcurrency()`: cores minus two,
 * capped at 6, overridable with `AXIBRIDGE_PARSE_WORKERS`. Jobs share one
 * queue and each worker parses one log at a time, so peak memory grows with
 * N. Workers are spawned lazily as jobs need them; extra workers idle for a
 * minute are terminated, and the last one is kept alive, since spawning costs
 * ~30ms and loading the binding 1-2ms.
 *
 * ## Fallback
 *
 * If any worker cannot be spawned, cannot load the binding, errors, or exits
 * without being asked to (even with code 0), the whole pool is disabled
 * *permanently* and callers parse in-process exactly as before. The failed
 * job and everything queued reject with {@link ParseWorkerUnavailable}; jobs
 * already running on healthy workers finish, then those workers are
 * terminated. That keeps the worst case equal to the old behaviour (a frozen
 * window) rather than a failed parse — but it is silent to the user, so the
 * reason is logged loudly. The case worth watching is a packaged build, where
 * the worker file is read from inside `app.asar`.
 */

import { Worker } from 'worker_threads';
import path from 'path';
import type { AxilogParseOptions } from './axilogParser';
import { resolveParseConcurrency } from './parseConcurrency';
import { createParsePool, type NativeParseResult, type PoolWorker } from './parsePool';

export { ParseWorkerUnavailable, ParsePoolShutDown } from './parsePool';
export type { NativeParseResult } from './parsePool';

const WORKER_PATH = path.join(__dirname, 'axilogParseWorker.js');

const onDisable = (reason: string) => {
    console.warn(
        `[axilog] parse worker unavailable (${reason}); falling back to in-process parsing. ` +
        'Logs will still parse, but the window will freeze while they do.'
    );
};

const pool = createParsePool({
    size: resolveParseConcurrency(),
    spawn: () => new Worker(WORKER_PATH) as unknown as PoolWorker,
    onDisable,
});

/**
 * Parse `logPath` on a worker thread.
 *
 * Rejects with {@link ParseWorkerUnavailable} when the caller should parse
 * in-process instead; any other rejection is a genuine parse failure.
 */
export const parseOffThread = (logPath: string, options: AxilogParseOptions): Promise<NativeParseResult> =>
    pool.parse(logPath, options);

/** How many workers the pool may run at once. */
export const parsePoolSize = (): number => pool.size;

/** Shut every worker down. Called on app quit alongside the other teardown. */
export const shutdownParseWorker = (): Promise<void> => pool.shutdown();
