import { describe, expect, it, vi } from 'vitest';

const { ParseWorkerUnavailable, ParsePoolShutDown, parseOffThread } = vi.hoisted(() => ({
    ParseWorkerUnavailable: class extends Error {},
    ParsePoolShutDown: class extends Error {},
    parseOffThread: vi.fn(),
}));
vi.mock('../axilogParseHost', () => ({
    parseOffThread: (...a: unknown[]) => parseOffThread(...a),
    ParseWorkerUnavailable,
    ParsePoolShutDown,
    shutdownParseWorker: () => Promise.resolve(),
}));

import { AxilogManager } from '../axilogParser';

describe('AxilogManager.parseLog during shutdown', () => {
    const make = () => {
        const m = new AxilogManager() as any;
        m.binding = {};
        m.parseInProcess = vi.fn(() => ({}));
        return m;
    };

    it('does not fall back in-process when the pool was shut down', async () => {
        const m = make();
        parseOffThread.mockRejectedValueOnce(new ParsePoolShutDown('quit'));
        await expect(m.parseLog('/x.zevtc', 'x')).rejects.toBeInstanceOf(ParsePoolShutDown);
        expect(m.parseInProcess).not.toHaveBeenCalled();
    });

    it('still falls back in-process when the worker is unavailable', async () => {
        const m = make();
        parseOffThread.mockRejectedValueOnce(new ParseWorkerUnavailable('crash'));
        await m.parseLog('/x.zevtc', 'x');
        expect(m.parseInProcess).toHaveBeenCalledTimes(1);
    });
});
