/**
 * A pool of parse workers sharing one FIFO queue.
 *
 * Workers are spawned lazily, one per waiting job, up to `size`. A worker that
 * finishes a job takes the next queued one; once the queue is empty, extra
 * workers idle for {@link IDLE_WORKER_TTL_MS} are terminated, but the last one
 * stays alive so a lone parse never pays the spawn cost again.
 *
 * Any worker failure (spawn throws, `error`, or an exit the pool didn't ask
 * for, whatever the code) disables the whole pool: the failed job and the
 * queue reject with {@link ParseWorkerUnavailable}, jobs running on healthy
 * workers finish normally, and those workers are then terminated. Shutdown is
 * terminal the same way, except running jobs are rejected too, with
 * {@link ParsePoolShutDown} (no in-process fallback while quitting).
 *
 * The worker itself is injected (`spawn`), so this module has no
 * `worker_threads` dependency and is tested with fakes.
 */

import type { AxilogParseOptions } from './axilogParser';
import type { AxilogParseRequest, AxilogParseResponse } from './axilogParseWorker';

export interface NativeParseResult {
    details: unknown;
    /** Set when the native carry-set failed; the EI half is still good. */
    nativeError: string | null;
    /** Set when axilog's one-call `parse` threw and the two-call parse ran instead. */
    singleParseError: string | null;
}

/** Thrown when the worker is unusable; the caller must parse in-process. */
export class ParseWorkerUnavailable extends Error {}

/**
 * Thrown for jobs cut off by (or submitted after) shutdown. Deliberately not a
 * ParseWorkerUnavailable: the app is quitting, so callers must not fall back
 * to an in-process parse.
 */
export class ParsePoolShutDown extends Error {}

export interface PoolWorker {
    postMessage(req: AxilogParseRequest): void;
    on(event: 'message', fn: (msg: AxilogParseResponse) => void): unknown;
    on(event: 'error', fn: (err: Error) => void): unknown;
    on(event: 'exit', fn: (code: number) => void): unknown;
    terminate(): Promise<number>;
    unref(): void;
}

export const IDLE_WORKER_TTL_MS = 60_000;

export interface ParsePool {
    readonly size: number;
    parse(logPath: string, options: AxilogParseOptions): Promise<NativeParseResult>;
    shutdown(): Promise<void>;
    stats(): { spawned: number; busy: number; queued: number; disabled: boolean };
}

interface Job {
    req: AxilogParseRequest;
    resolve: (result: NativeParseResult) => void;
    reject: (err: Error) => void;
}

interface Slot {
    worker: PoolWorker;
    job: Job | null;
    retiring: boolean;
    idleTimer: ReturnType<typeof setTimeout> | null;
}

export function createParsePool(opts: {
    size: number;
    spawn: () => PoolWorker;
    onDisable?: (reason: string) => void;
}): ParsePool {
    const size = Math.max(1, Math.floor(opts.size));
    // Live slots only. A slot leaves this list before its worker is terminated,
    // so events from a removed worker (retired, crashed, shut down) are ignored.
    const slots: Slot[] = [];
    const queue: Job[] = [];
    let nextId = 1;
    let disabled = false;
    let shutDown = false;

    const clearIdle = (slot: Slot) => {
        if (slot.idleTimer) clearTimeout(slot.idleTimer);
        slot.idleTimer = null;
    };

    /** Remove a slot and terminate its worker. Its exit is then expected. */
    const retire = (slot: Slot): Promise<void> => {
        clearIdle(slot);
        slot.retiring = true;
        const at = slots.indexOf(slot);
        if (at >= 0) slots.splice(at, 1);
        return slot.worker.terminate().then(() => undefined, () => undefined);
    };

    const disable = (reason: string) => {
        if (disabled) return;
        disabled = true;
        const err = new ParseWorkerUnavailable(reason);
        queue.splice(0).forEach((job) => job.reject(err));
        // Busy workers finish their job first; see onMessage.
        slots.filter((slot) => !slot.job).forEach((slot) => void retire(slot));
        // Last, so a throwing callback cannot strand the queue.
        try {
            opts.onDisable?.(reason);
        } catch (hookErr) {
            console.warn('[parsePool] onDisable threw:', hookErr);
        }
    };

    const fail = (slot: Slot, reason: string) => {
        if (!slots.includes(slot)) return;
        const job = slot.job;
        slot.job = null;
        void retire(slot);
        job?.reject(new ParseWorkerUnavailable(reason));
        disable(reason);
    };

    const startIdleTimer = (slot: Slot) => {
        clearIdle(slot);
        const timer = setTimeout(() => {
            slot.idleTimer = null;
            if (slot.job || !slots.includes(slot) || slots.length <= 1) return;
            void retire(slot);
        }, IDLE_WORKER_TTL_MS);
        // Never hold the app open on the timer's account either.
        timer.unref?.();
        slot.idleTimer = timer;
    };

    const onMessage = (slot: Slot, msg: AxilogParseResponse) => {
        const job = slot.job;
        if (!slots.includes(slot) || !job || job.req.id !== msg.id) return;
        slot.job = null;
        if (msg.ok) {
            job.resolve({ details: msg.details, nativeError: msg.nativeError, singleParseError: msg.singleParseError });
        } else {
            job.reject(new Error(msg.error));
        }
        if (disabled) {
            void retire(slot);
            return;
        }
        if (slots.length > 1) startIdleTimer(slot);
        pump();
    };

    const spawnSlot = (): Slot | null => {
        let worker: PoolWorker;
        try {
            worker = opts.spawn();
        } catch (err) {
            disable(`could not start parse worker: ${String(err)}`);
            return null;
        }
        const slot: Slot = { worker, job: null, retiring: false, idleTimer: null };
        worker.on('message', (msg) => onMessage(slot, msg));
        worker.on('error', (err) => fail(slot, String(err)));
        worker.on('exit', (code) => fail(slot, `worker exited with code ${code}`));
        // Never hold the app open on the worker's account.
        worker.unref();
        slots.push(slot);
        return slot;
    };

    const pump = () => {
        while (!disabled && queue.length > 0) {
            let slot = slots.find((s) => !s.job && !s.retiring) ?? null;
            if (!slot) {
                if (slots.length >= size) return;
                slot = spawnSlot();
                if (!slot) return;
            }
            clearIdle(slot);
            const job = queue.shift()!;
            slot.job = job;
            slot.worker.postMessage(job.req);
        }
    };

    return {
        size,
        parse(logPath, options) {
            if (shutDown) return Promise.reject(new ParsePoolShutDown('parse pool shut down'));
            if (disabled) return Promise.reject(new ParseWorkerUnavailable('parse worker disabled'));
            return new Promise<NativeParseResult>((resolve, reject) => {
                queue.push({ req: { id: nextId++, logPath, options }, resolve, reject });
                pump();
            });
        },
        async shutdown() {
            // Terminal, and not a crash: onDisable is reserved for failures.
            disabled = true;
            shutDown = true;
            const err = new ParsePoolShutDown('parse pool shut down');
            const live = slots.slice();
            const pending = [...live.map((slot) => slot.job), ...queue.splice(0)];
            live.forEach((slot) => { slot.job = null; });
            const terminating = live.map(retire);
            pending.forEach((job) => job?.reject(err));
            await Promise.all(terminating);
        },
        stats() {
            return {
                spawned: slots.length,
                busy: slots.filter((slot) => slot.job).length,
                queued: queue.length,
                disabled,
            };
        },
    };
}
