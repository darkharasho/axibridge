// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { createConcurrencyLimiter } from '../concurrencyLimiter';

const deferred = () => {
    let resolve!: (v?: any) => void;
    let reject!: (e?: any) => void;
    const promise = new Promise<any>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
};
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('createConcurrencyLimiter', () => {
    it('never runs more than limit at once', async () => {
        const limiter = createConcurrencyLimiter(3);
        const defs = Array.from({ length: 10 }, () => deferred());
        let peak = 0;
        const results = defs.map((d) => limiter.run(() => { peak = Math.max(peak, limiter.active()); return d.promise; }));
        expect(limiter.active()).toBe(3);
        expect(limiter.pending()).toBe(7);
        for (const d of defs) { d.resolve(); await tick(); }
        await Promise.all(results);
        expect(peak).toBe(3);
        expect(limiter.active()).toBe(0);
    });

    it('runs in FIFO order and every task completes', async () => {
        const limiter = createConcurrencyLimiter(2);
        const defs = Array.from({ length: 6 }, () => deferred());
        const started: number[] = [];
        const results = defs.map((d, i) => limiter.run(() => { started.push(i); return d.promise.then(() => i); }));
        for (const d of defs) { d.resolve(); await tick(); }
        expect(await Promise.all(results)).toEqual([0, 1, 2, 3, 4, 5]);
        expect(started).toEqual([0, 1, 2, 3, 4, 5]);
    });

    it('a rejected or throwing task frees its slot', async () => {
        const limiter = createConcurrencyLimiter(1);
        const a = limiter.run(() => Promise.reject(new Error('a')));
        const b = limiter.run((): Promise<never> => { throw new Error('b'); });
        const c = limiter.run(async () => 'c');
        await expect(a).rejects.toThrow('a');
        await expect(b).rejects.toThrow('b');
        await expect(c).resolves.toBe('c');
        expect(limiter.active()).toBe(0);
    });

    it('limit below 1 acts as 1', async () => {
        const limiter = createConcurrencyLimiter(0);
        const defs = [deferred(), deferred()];
        let peak = 0;
        const results = defs.map((d) => limiter.run(() => { peak = Math.max(peak, limiter.active()); return d.promise; }));
        for (const d of defs) { d.resolve(); await tick(); }
        await Promise.all(results);
        expect(peak).toBe(1);
    });
});
