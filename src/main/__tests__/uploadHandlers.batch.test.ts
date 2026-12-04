import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

const onHandlers = new Map<string, (event: unknown, payload: any) => any>();
vi.mock('electron', () => ({
    ipcMain: {
        handle: () => undefined,
        on: (channel: string, fn: (event: unknown, payload: any) => any) => {
            onHandlers.set(channel, fn);
        },
    },
    BrowserWindow: class {},
}));

vi.mock('../detailsProcessing', () => ({
    hasUsableFightDetails: () => true,
}));

import { registerUploadHandlers } from '../handlers/uploadHandlers';

const run = async (paths: string[], bulkConcurrency?: number, failPath?: string) => {
    let inFlight = 0;
    let peak = 0;
    const processed: string[] = [];
    const modes: boolean[] = [];
    let done!: () => void;
    const finished = new Promise<void>((resolve) => { done = resolve; });
    onHandlers.clear();
    registerUploadHandlers({
        store: { get: () => undefined, set: () => undefined },
        getWindow: () => null,
        getWatcher: () => null,
        processLogFile: async (p: string) => {
            inFlight++;
            peak = Math.max(peak, inFlight);
            await Promise.resolve();
            await new Promise((resolve) => setTimeout(resolve, 5));
            if (p === failPath) { inFlight--; throw new Error('bad log'); }
            processed.push(p);
            inFlight--;
        },
        setBulkUploadMode: (v: boolean) => {
            modes.push(v);
            if (!v) done();
        },
        getActiveUploads: () => new Set<string>(),
        getUploadRetryQueuePayload: () => ({}) as any,
        loadUploadRetryQueue: () => ({}),
        loadUploadRetryState: () => ({}) as any,
        setUploadRetryPaused: () => undefined,
        getBulkLogDetails: () => null,
        loadPersistedLogDetails: async () => null,
        ...(bulkConcurrency === undefined ? {} : { bulkConcurrency }),
    });
    onHandlers.get('manual-upload-batch')!({}, paths);
    await finished;
    return { peak, processed, modes };
};

const tenPaths = Array.from({ length: 10 }, (_, i) => `/logs/log-${i}.zevtc`);

describe('manual-upload-batch', () => {
    let logSpy: { mock: { calls: unknown[][] }; mockRestore: () => void };
    beforeEach(() => { logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined); });
    afterEach(() => { logSpy.mockRestore(); });

    it('runs the batch bulkConcurrency wide', async () => {
        const { peak, processed, modes } = await run(tenPaths, 6);
        expect(peak).toBe(6);
        expect([...processed].sort()).toEqual([...tenPaths].sort());
        expect(modes).toEqual([true, false]);
    });

    it("defaults to today's width", async () => {
        const { peak } = await run(tenPaths);
        expect(peak).toBe(3);
    });

    it('one rejecting log does not stop the batch or leave bulk mode on', async () => {
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            const { processed, modes } = await run(tenPaths, 2, tenPaths[3]);
            expect([...processed].sort()).toEqual(tenPaths.filter((p) => p !== tenPaths[3]).sort());
            expect(modes).toEqual([true, false]);
            expect(errSpy).toHaveBeenCalled();
        } finally {
            errSpy.mockRestore();
        }
    });

    it('logs the batch duration', async () => {
        await run(tenPaths, 6);
        const lines = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
        expect(lines.some((l: string) => /^\[Main\] Batch of 10 logs processed in \d+ ms \(6 at a time\)\.$/.test(l))).toBe(true);
    });
});
