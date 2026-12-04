import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../cache/FrameStore', async (orig) => ({
    ...(await orig<typeof import('../../../cache/FrameStore')>()),
    listFrameIdbKeys: vi.fn(async () => new Set<string>()),
}));
vi.mock('../../frameCache/frameKey', async (orig) => ({
    ...(await orig<typeof import('../../frameCache/frameKey')>()),
    getFrameAppVersion: vi.fn(async () => '9.9.9'),
}));

import { listFrameIdbKeys, frameIdbKey } from '../../../cache/FrameStore';
import { buildFrameKeyMaterial } from '../../frameCache/frameKey';
import { hashSliceSettings } from '../../slice/sliceSettingsHash';
import { useStatsAggregationWorker } from '../useStatsAggregationWorker';

interface Posted { type: string; [k: string]: any }
const posted: Posted[] = [];
let worker: StubWorker | null = null;
const register = (w: StubWorker) => { worker = w; };

class StubWorker {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: any) => void) | null = null;
    onmessageerror: ((event: any) => void) | null = null;
    constructor() { register(this); }
    postMessage(message: Posted) { posted.push(message); }
    terminate() { /* no-op */ }
    emit(data: any) { this.onmessage?.({ data } as MessageEvent); }
}

const SETTINGS_HASH = hashSliceSettings(undefined, undefined, undefined);
const keyFor = (log: any, settingsHash = SETTINGS_HASH) =>
    frameIdbKey(log.id, buildFrameKeyMaterial({ parseKey: 'pk', filePath: log.filePath, settingsHash, appVersion: '9.9.9', dashboardSummary: log.dashboardSummary }));

const makeLogs = (count: number, extra: any = {}) =>
    Array.from({ length: count }, (_, i) => ({
        id: `log-${i}`,
        filePath: `/logs/fight-${i}.zevtc`,
        status: 'success',
        detailsStatus: 'loaded',
        ...extra,
    }));

const makeCache = (peek = vi.fn((id: string) => ({ id, players: [], targets: [] })), getLocal = vi.fn(async () => null)) => ({
    peek,
    getLocal,
    durableEntries: async () => new Map(Array.from({ length: 12 }, (_, i) => [`log-${i}`, { parseKey: 'pk', hasAxilog: i % 2 === 0 }])),
}) as any;

const lastToken = () => [...posted].reverse().find((m) => m.type === 'reset')!.token as number;
const wait = (fn: () => void) => waitFor(fn, { timeout: 5000 });

beforeEach(() => {
    vi.stubGlobal('Worker', StubWorker);
});
afterEach(() => {
    posted.length = 0;
    worker = null;
    vi.mocked(listFrameIdbKeys).mockResolvedValue(new Set());
    vi.unstubAllGlobals();
});

describe('useStatsAggregationWorker frames', () => {
    it('frame hits are sent as frame messages and their details are never read', async () => {
        const logs = makeLogs(12);
        vi.mocked(listFrameIdbKeys).mockResolvedValue(new Set(logs.slice(0, 6).map((l) => keyFor(l))));
        const peek = vi.fn((id: string) => ({ id, players: [], targets: [] }));
        const getLocal = vi.fn(async () => null);
        renderHook(() => useStatsAggregationWorker({ logs, detailsCache: makeCache(peek, getLocal) }));

        await wait(() => expect(posted.filter((m) => m.type === 'frame' || m.type === 'log')).toHaveLength(12));
        expect(posted.filter((m) => m.type === 'frame').map((m) => m.key)).toEqual(logs.slice(0, 6).map((l) => l.filePath));
        const frame0 = posted.find((m) => m.type === 'frame')!;
        expect(frame0.idbKey).toBe(keyFor(logs[0]));
        expect(frame0.keyMaterial).toContain('settings=' + SETTINGS_HASH);
        expect(frame0.log.details).toBeUndefined();
        for (const l of logs.slice(0, 6)) {
            expect(peek).not.toHaveBeenCalledWith(l.id);
            expect(getLocal).not.toHaveBeenCalledWith(l.id);
        }
        expect(posted.filter((m) => m.type === 'log').every((m) => m.frameBuild?.detailsKey)).toBe(true);
        expect(posted.filter((m) => m.type === 'log')[0].frameBuild).toEqual({
            detailsKey: 'log-6', settingsHash: SETTINGS_HASH, appVersion: '9.9.9',
        });
    });

    it('a different settings hash sends no frame messages', async () => {
        const logs = makeLogs(12);
        vi.mocked(listFrameIdbKeys).mockResolvedValue(new Set(logs.map((l) => keyFor(l, 'other-settings'))));
        renderHook(() => useStatsAggregationWorker({ logs, detailsCache: makeCache() }));
        await wait(() => expect(posted.filter((m) => m.type === 'log')).toHaveLength(12));
        expect(posted.filter((m) => m.type === 'frame')).toHaveLength(0);
    });

    it('pending logs are not given frameBuild', async () => {
        const logs = makeLogs(12, { detailsStatus: 'loading' });
        renderHook(() => useStatsAggregationWorker({ logs, detailsCache: makeCache() }));
        await wait(() => expect(posted.filter((m) => m.type === 'log')).toHaveLength(12));
        expect(posted.filter((m) => m.type === 'log').some((m) => m.frameBuild)).toBe(false);
    });

    it('a frameMiss re-streams with that key excluded, and the old token result is dropped', async () => {
        const logs = makeLogs(12);
        vi.mocked(listFrameIdbKeys).mockResolvedValue(new Set(logs.slice(0, 6).map((l) => keyFor(l))));
        const { result } = renderHook(() => useStatsAggregationWorker({ logs, detailsCache: makeCache() }));
        await wait(() => expect(posted.filter((m) => m.type === 'flush')).toHaveLength(1));
        const oldToken = lastToken();

        act(() => { worker!.emit({ type: 'frameMiss', token: oldToken, idbKey: keyFor(logs[0]) }); });
        // The in-flight result for the old token (it lacks that fight) must never show.
        const before = result.current.result;
        act(() => { worker!.emit({ type: 'result', token: oldToken, result: { stats: { marker: 'stale' } }, logCount: 11 }); });
        expect(result.current.result).toBe(before);

        await wait(() => expect(posted.filter((m) => m.type === 'reset')).toHaveLength(2));
        expect(lastToken()).not.toBe(oldToken);
        const second = posted.slice(posted.map((m) => m.type).lastIndexOf('reset'));
        await wait(() => expect(posted.slice(posted.map((m) => m.type).lastIndexOf('reset')).filter((m) => m.type === 'frame' || m.type === 'log')).toHaveLength(12));
        const restream = posted.slice(posted.map((m) => m.type).lastIndexOf('reset')).filter((m) => m.type === 'frame' || m.type === 'log');
        expect(restream[0]).toMatchObject({ type: 'log', key: logs[0].filePath });
        expect(restream.slice(1, 6).every((m) => m.type === 'frame')).toBe(true);
        expect(second.length).toBeGreaterThan(0);
    });

    const settle = async (logs: any[], replayKey = 'rk') => {
        const hook = renderHook(() => useStatsAggregationWorker({ logs, detailsCache: makeCache() }));
        await wait(() => expect(posted.filter((m) => m.type === 'flush')).toHaveLength(1));
        const token = lastToken();
        return { hook, token, replayKey };
    };

    it('requestReplay streams every log, dedupes, and reinjects replay into the result', async () => {
        const logs = makeLogs(12);
        const { hook, token } = await settle(logs);
        act(() => { worker!.emit({ type: 'result', token, replayKey: 'rk', logCount: 12, result: { stats: { replayFightsLazy: true, marker: 0 } } }); });
        let first!: Promise<any[] | null>;
        let second!: Promise<any[] | null>;
        act(() => { first = hook.result.current.requestReplay(); second = hook.result.current.requestReplay(); });
        await wait(() => expect(posted.some((m) => m.type === 'replayEnd')).toBe(true));
        const rs = posted.filter((m) => m.type === 'replayStart');
        expect(rs).toHaveLength(1);
        const requestId = rs[0].requestId;
        const replayLogs = posted.filter((m) => m.type === 'replayLog');
        expect(replayLogs.map((m) => m.index)).toEqual(logs.map((_, i) => i));
        expect(replayLogs.every((m) => m.requestId === requestId && m.payload?.details)).toBe(true);

        const fights = [{ id: 'f1' }, { id: 'f2' }];
        act(() => {
            worker!.emit({ type: 'replay', token, requestId, replayKey: 'rk', replayFights: fights });
            worker!.emit({ type: 'replay', token, requestId, error: 'late failure' });
        });
        expect(await first).toBe(fights);
        expect(await second).toBe(fights);
        expect((hook.result.current.result.stats as any).replayFights).toBe(fights);

        // A later lazy result with the same replayKey gets the cached fights back.
        act(() => {
            worker!.emit({
                type: 'result', token, replayKey: 'rk', logCount: 12,
                result: { stats: { replayFightsLazy: true, marker: 1 } },
            });
        });
        const stats = hook.result.current.result.stats as any;
        expect(stats.marker).toBe(1);
        expect(stats.replayFights).toBe(fights);
        expect('replayFightsLazy' in stats).toBe(false);

        // A different key leaves the marker alone.
        act(() => {
            worker!.emit({ type: 'result', token, replayKey: 'other', logCount: 12, result: { stats: { replayFightsLazy: true } } });
        });
        expect((hook.result.current.result.stats as any).replayFightsLazy).toBe(true);
    });

    it('requestReplay resolves the current replayFights without asking the worker', async () => {
        const logs = makeLogs(12);
        const { hook, token } = await settle(logs);
        const fights = [{ id: 'x' }];
        act(() => { worker!.emit({ type: 'result', token, replayKey: 'k', logCount: 12, result: { stats: { replayFights: fights } } }); });
        let got: any;
        await act(async () => { got = await hook.result.current.requestReplay(); });
        expect(got).toBe(fights);
        expect(posted.some((m) => m.type === 'replayStart')).toBe(false);
    });

    it('a failed replay resolves null, leaves the result alone, and allows a retry', async () => {
        const logs = makeLogs(12);
        const { hook, token } = await settle(logs);
        act(() => { worker!.emit({ type: 'result', token, replayKey: 'rk', logCount: 12, result: { stats: { replayFightsLazy: true } } }); });
        const before = hook.result.current.result;
        let first!: Promise<any[] | null>;
        act(() => { first = hook.result.current.requestReplay(); });
        await wait(() => expect(posted.some((m) => m.type === 'replayEnd')).toBe(true));
        const id1 = posted.find((m) => m.type === 'replayStart')!.requestId;
        act(() => {
            worker!.emit({ type: 'replay', token, requestId: id1, error: 'boom' });
            worker!.emit({ type: 'replay', token, requestId: id1, error: 'boom again' });
        });
        expect(await first).toBeNull();
        expect(hook.result.current.result).toBe(before);

        act(() => { void hook.result.current.requestReplay(); });
        await wait(() => expect(posted.filter((m) => m.type === 'replayStart')).toHaveLength(2));
        const id2 = posted.filter((m) => m.type === 'replayStart')[1].requestId;
        expect(id2).not.toBe(id1);
    });

    it('requestReplay resolves null on the worker path before any result arrives', async () => {
        const logs = makeLogs(12);
        const { hook } = await settle(logs);
        let got: any = 'unset';
        await act(async () => { got = await hook.result.current.requestReplay(); });
        expect(got).toBeNull();
        expect(posted.some((m) => m.type === 'replayStart')).toBe(false);
    });

    it('requestReplay follows the returned result when the log set drops to the fallback path', async () => {
        const big = makeLogs(12);
        const small = makeLogs(5);
        const cache = makeCache();
        const hook = renderHook(({ logs }) => useStatsAggregationWorker({ logs, detailsCache: cache }), {
            initialProps: { logs: big },
        });
        await wait(() => expect(posted.filter((m) => m.type === 'flush')).toHaveLength(1));
        const token = lastToken();
        const workerFights = [{ id: 'from-12-logs' }];
        act(() => { worker!.emit({ type: 'result', token, replayKey: 'k', logCount: 12, result: { stats: { replayFights: workerFights } } }); });
        let got: any;
        await act(async () => { got = await hook.result.current.requestReplay(); });
        expect(got).toBe(workerFights);

        hook.rerender({ logs: small });
        const expected = (hook.result.current.result.stats as any)?.replayFights ?? null;
        expect(expected).not.toBe(workerFights);
        await act(async () => { got = await hook.result.current.requestReplay(); });
        expect(got).toBe(expected);
    });
});
