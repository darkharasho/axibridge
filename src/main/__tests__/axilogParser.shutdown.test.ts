import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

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
    const dirs: string[] = [];
    afterEach(() => {
        for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
    });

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

    it('does not parse the zevtc after the axlog attempt hits a shut-down pool', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'axlog-quit-'));
        dirs.push(dir);
        const zevtc = path.join(dir, '20261118-200601_axidps.zevtc');
        fs.writeFileSync(zevtc, '');
        fs.writeFileSync(path.join(dir, '20261118-200601.axlog'), '');
        parseOffThread.mockClear();
        const m = make();
        parseOffThread.mockRejectedValueOnce(new ParsePoolShutDown('quit'));
        await expect(m.parseLog(zevtc, 'x')).rejects.toBeInstanceOf(ParsePoolShutDown);
        expect(parseOffThread).toHaveBeenCalledTimes(1);
        expect(parseOffThread.mock.calls[0][0]).toBe(path.join(dir, '20261118-200601.axlog'));
        expect(m.parseInProcess).not.toHaveBeenCalled();
    });
});
