// @vitest-environment node
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createParsePool, IDLE_WORKER_TTL_MS, ParsePoolShutDown, ParseWorkerUnavailable, type PoolWorker } from '../parsePool';
import type { AxilogParseOptions } from '../axilogParser';
import type { AxilogParseRequest } from '../axilogParseWorker';

const OPTIONS: AxilogParseOptions = { replay: true, skillDamage: true, timeseries: true, rotation: true, modifiers: true };

class FakeWorker extends EventEmitter implements PoolWorker {
    posted: AxilogParseRequest[] = [];
    terminated = 0;
    unrefed = false;

    postMessage(req: AxilogParseRequest): void {
        this.posted.push(req);
    }

    /** Answer the most recently posted request. */
    reply(ok = true, extra: Record<string, unknown> = {}): void {
        const req = this.posted[this.posted.length - 1];
        this.emit('message', ok
            ? { id: req.id, ok: true, details: { logPath: req.logPath }, nativeError: null, singleParseError: null, ...extra }
            : { id: req.id, ok: false, error: 'failed', ...extra });
    }

    crash(err: Error = new Error('boom')): void {
        this.emit('error', err);
    }

    exit(code: number): void {
        this.emit('exit', code);
    }

    terminate(): Promise<number> {
        this.terminated++;
        this.emit('exit', 1);
        return Promise.resolve(1);
    }

    unref(): void {
        this.unrefed = true;
    }
}

const setup = (size: number, spawnImpl?: () => PoolWorker) => {
    const workers: FakeWorker[] = [];
    const onDisable = vi.fn();
    const spawn = vi.fn(spawnImpl ?? (() => {
        const w = new FakeWorker();
        workers.push(w);
        return w;
    }));
    const pool = createParsePool({ size, spawn, onDisable });
    const parse = (logPath: string) => pool.parse(logPath, OPTIONS);
    return { pool, workers, spawn, onDisable, parse };
};

/** Attach a no-op catch so a rejection asserted later never counts as unhandled. */
const settle = <T>(p: Promise<T>) => {
    p.catch(() => {});
    return p;
};

afterEach(() => {
    vi.useRealTimers();
});

describe('createParsePool', () => {
    it('spawns lazily, one worker per waiting job, up to size', () => {
        const { pool, spawn, workers, parse } = setup(3);
        expect(spawn).not.toHaveBeenCalled();
        settle(parse('a'));
        expect(spawn).toHaveBeenCalledTimes(1);
        for (const p of ['b', 'c', 'd', 'e']) settle(parse(p));
        expect(spawn).toHaveBeenCalledTimes(3);
        expect(workers.every((w) => w.unrefed)).toBe(true);
        expect(pool.stats()).toMatchObject({ spawned: 3, busy: 3, queued: 2, disabled: false });
    });

    it('hands the next queued job to the first worker that frees up', async () => {
        const { spawn, workers, parse } = setup(2);
        const first = parse('a');
        settle(parse('b'));
        settle(parse('c'));
        workers[0].reply();
        await expect(first).resolves.toMatchObject({ details: { logPath: 'a' } });
        expect(workers[0].posted).toHaveLength(2);
        expect(workers[0].posted[1].logPath).toBe('c');
        expect(spawn).toHaveBeenCalledTimes(2);
    });

    it('resolves each job with its own result even out of order', async () => {
        const { workers, parse } = setup(2);
        const a = parse('A');
        const b = parse('B');
        workers[1].reply();
        workers[0].reply();
        await expect(a).resolves.toEqual({ details: { logPath: 'A' }, nativeError: null, singleParseError: null });
        await expect(b).resolves.toEqual({ details: { logPath: 'B' }, nativeError: null, singleParseError: null });
    });

    it('a parse error rejects with a plain Error and keeps the pool', async () => {
        const { pool, spawn, workers, parse } = setup(2);
        const bad = parse('bad');
        workers[0].reply(false, { error: 'bad log' });
        const err = await bad.catch((e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(ParseWorkerUnavailable);
        expect((err as Error).message).toBe('bad log');

        const next = parse('next');
        expect(spawn).toHaveBeenCalledTimes(1);
        expect(workers[0].posted[1].logPath).toBe('next');
        workers[0].reply();
        await expect(next).resolves.toMatchObject({ details: { logPath: 'next' } });
        expect(pool.stats().disabled).toBe(false);
    });

    it('crash rejects only the crashed job and the queue; busy workers finish', async () => {
        const { pool, workers, onDisable, parse } = setup(2);
        const jobs = ['j0', 'j1', 'j2', 'j3'].map((p) => settle(parse(p)));
        workers[0].crash(new Error('segfault'));
        for (const i of [0, 2, 3]) await expect(jobs[i]).rejects.toBeInstanceOf(ParseWorkerUnavailable);
        expect(workers[1].terminated).toBe(0);

        workers[1].reply();
        await expect(jobs[1]).resolves.toMatchObject({ details: { logPath: 'j1' } });
        expect(workers[1].terminated).toBe(1);
        expect(workers[1].posted).toHaveLength(1);

        await expect(parse('later')).rejects.toBeInstanceOf(ParseWorkerUnavailable);
        expect(onDisable).toHaveBeenCalledTimes(1);
        expect(pool.stats()).toMatchObject({ spawned: 0, busy: 0, queued: 0, disabled: true });
    });

    it('a throwing onDisable still rejects the queue, and is called once', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const { pool, workers, onDisable, parse } = setup(1);
            onDisable.mockImplementation(() => { throw new Error('hook failed'); });
            const jobs = ['j0', 'j1', 'j2'].map((p) => settle(parse(p)));
            workers[0].crash(new Error('segfault'));
            for (const job of jobs) await expect(job).rejects.toBeInstanceOf(ParseWorkerUnavailable);
            expect(onDisable).toHaveBeenCalledTimes(1);
            expect(pool.stats()).toMatchObject({ queued: 0, disabled: true });
        } finally {
            warn.mockRestore();
        }
    });

    it('an unrequested exit with code 0 is a crash', async () => {
        const { pool, workers, onDisable, parse } = setup(1);
        const job = settle(parse('a'));
        workers[0].exit(0);
        await expect(job).rejects.toBeInstanceOf(ParseWorkerUnavailable);
        expect(onDisable).toHaveBeenCalledTimes(1);
        expect(pool.stats().disabled).toBe(true);
    });

    it('spawn failure disables the pool', async () => {
        const { pool, onDisable, parse } = setup(2, () => {
            throw new Error('no worker file');
        });
        await expect(parse('a')).rejects.toBeInstanceOf(ParseWorkerUnavailable);
        expect(onDisable).toHaveBeenCalledTimes(1);
        expect(onDisable.mock.calls[0][0]).toContain('no worker file');
        expect(pool.stats().disabled).toBe(true);
    });

    it('reaps idle extra workers but keeps the last one', async () => {
        vi.useFakeTimers();
        const { pool, spawn, workers, parse } = setup(3);
        const jobs = ['a', 'b', 'c'].map(parse);
        workers.forEach((w) => w.reply());
        await Promise.all(jobs);

        vi.advanceTimersByTime(IDLE_WORKER_TTL_MS - 1);
        expect(workers.filter((w) => w.terminated > 0)).toHaveLength(0);
        vi.advanceTimersByTime(1);
        expect(workers.filter((w) => w.terminated > 0)).toHaveLength(2);
        expect(pool.stats()).toMatchObject({ spawned: 1, busy: 0, disabled: false });

        const survivor = workers.find((w) => w.terminated === 0)!;
        const later = parse('later');
        expect(spawn).toHaveBeenCalledTimes(3);
        expect(survivor.posted[survivor.posted.length - 1].logPath).toBe('later');
        survivor.reply();
        await expect(later).resolves.toMatchObject({ details: { logPath: 'later' } });
    });

    it('a job arriving before the idle timer fires keeps the worker', async () => {
        vi.useFakeTimers();
        const { pool, workers, parse } = setup(2);
        const jobs = ['a', 'b'].map(parse);
        workers.forEach((w) => w.reply());
        await Promise.all(jobs);

        vi.advanceTimersByTime(IDLE_WORKER_TTL_MS - 1);
        settle(parse('c'));
        settle(parse('d'));
        vi.advanceTimersByTime(IDLE_WORKER_TTL_MS);
        expect(workers.every((w) => w.terminated === 0)).toBe(true);
        expect(pool.stats()).toMatchObject({ spawned: 2, busy: 2 });
    });

    it('shutdown rejects pending work and terminates every worker', async () => {
        const { pool, workers, onDisable, parse } = setup(2);
        const jobs = ['a', 'b', 'c'].map((p) => settle(parse(p)));
        await pool.shutdown();
        for (const job of jobs) {
            await expect(job).rejects.toBeInstanceOf(ParsePoolShutDown);
            await expect(job).rejects.not.toBeInstanceOf(ParseWorkerUnavailable);
        }
        expect(workers.map((w) => w.terminated)).toEqual([1, 1]);
        expect(onDisable.mock.calls.length).toBeLessThanOrEqual(1);
        expect(pool.stats()).toMatchObject({ spawned: 0, busy: 0, queued: 0, disabled: true });

        // A late reply from a terminated worker is ignored, and the pool stays shut.
        workers[0].reply();
        await expect(parse('after')).rejects.toBeInstanceOf(ParsePoolShutDown);
    });

    it('size 1 behaves like today\'s single worker', async () => {
        const { spawn, workers, parse } = setup(1);
        const jobs = ['a', 'b', 'c'].map(parse);
        expect(spawn).toHaveBeenCalledTimes(1);
        for (let i = 1; i <= 3; i++) {
            expect(workers[0].posted.map((r) => r.logPath)).toEqual(['a', 'b', 'c'].slice(0, i));
            workers[0].reply();
        }
        await expect(Promise.all(jobs)).resolves.toHaveLength(3);
        expect(new Set(workers[0].posted.map((r) => r.id)).size).toBe(3);
    });
});
