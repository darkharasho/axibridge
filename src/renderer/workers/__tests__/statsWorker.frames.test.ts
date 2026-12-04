import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOGS, comparable } from '../../stats/slice/__tests__/frameFixtures';
import { computeStatsSync } from '../../stats/incrementalAggregation';
import { pruneDetailsForWorker } from '../../stats/hooks/useStatsAggregationWorker';
import { buildReplayKey } from '../replayTransfer';

/** A posted result's stats minus the replay markers. */
const actualStats = (stats: any) => {
    const { replayFightsLazy, ...rest } = comparable(stats);
    return rest;
};

/** The worker strips transfer-heavy skill rows from every result it posts. */
const expectedStats = (logs: any[]) => {
    const { stats } = computeStatsSync({ logs });
    const copy: any = structuredClone(comparable(stats));
    for (const dataset of [copy.spikeDamage, copy.incomingStrikeDamage]) {
        (dataset?.fights ?? []).forEach((fight: any) => {
            Object.values(fight?.values ?? {}).forEach((entry: any) => { delete entry?.skillRows; });
        });
    }
    (copy.playerSkillBreakdowns ?? []).forEach((entry: any) => { delete entry?.skillMap; });
    return copy;
};

/**
 * Drives the stats worker's frame and lazy-replay protocol directly, with an
 * in-memory FrameStore standing in for IndexedDB.
 */
const store = vi.hoisted(() => ({
    entries: new Map<string, { detailsKey: string; keyMaterial: string; state: any }>(),
    read: null as null | ((idbKey: string, keyMaterial: string) => Promise<any>),
    write: null as null | ((detailsKey: string, keyMaterial: string, state: any) => Promise<boolean>),
    keyThrows: false,
}));

vi.mock('../../cache/FrameStore', async () => {
    const actual = await vi.importActual<any>('../../cache/FrameStore');
    return {
        ...actual,
        frameIdbKey: (detailsKey: string, keyMaterial: string) => {
            if (store.keyThrows) throw new Error('key failure');
            return actual.frameIdbKey(detailsKey, keyMaterial);
        },
        readFrame: (idbKey: string, keyMaterial: string) => store.read!(idbKey, keyMaterial),
        writeFrame: (detailsKey: string, keyMaterial: string, state: any) => store.write!(detailsKey, keyMaterial, state),
    };
});

const LOGS3 = LOGS.slice(0, 3);
const APP = { detailsKey: '', settingsHash: 'S', appVersion: '1.0.0' };

const streamPayload = (log: any) => ({ ...log, details: pruneDetailsForWorker(log.details) });
const withoutDetails = (log: any) => {
    const { details, ...rest } = log;
    return rest;
};

const bootWorker = async () => {
    vi.resetModules();
    const posted: any[] = [];
    const fakeSelf: any = { postMessage: (message: any) => posted.push(message) };
    vi.stubGlobal('self', fakeSelf);
    await import('../statsWorker');
    return {
        posted,
        send: (data: any) => fakeSelf.onmessage({ data } as MessageEvent),
        lastResult: () => [...posted].reverse().find((m) => m?.type === 'result'),
    };
};

const sendBuildSession = (send: (d: any) => void, token: number, logs: any[]) => {
    send({ type: 'reset', token, totalLogs: logs.length });
    send({ type: 'settings', token, payload: {} });
    logs.forEach((log) => {
        send({
            type: 'log', token, key: log.filePath, payload: streamPayload(log),
            frameBuild: { ...APP, detailsKey: String(log.id) },
        });
    });
    send({ type: 'flush', token });
};

beforeEach(() => {
    store.entries.clear();
    store.keyThrows = false;
    store.read = async (idbKey, keyMaterial) => {
        const entry = store.entries.get(idbKey);
        return entry && entry.keyMaterial === keyMaterial ? structuredClone(entry.state) : null;
    };
    store.write = async (detailsKey, keyMaterial, state) => {
        const { frameIdbKey } = await vi.importActual<any>('../../cache/FrameStore');
        store.entries.set(frameIdbKey(detailsKey, keyMaterial), { detailsKey, keyMaterial, state });
        return true;
    };
});

afterEach(() => {
    vi.unstubAllGlobals();
});

const sendFrameSession = (send: (d: any) => void, token: number, logs: any[]) => {
    send({ type: 'reset', token, totalLogs: logs.length });
    send({ type: 'settings', token, payload: {} });
    const byDetailsKey = new Map([...store.entries].map(([idbKey, e]) => [e.detailsKey, { idbKey, ...e }]));
    logs.forEach((log) => {
        const entry = byDetailsKey.get(String(log.id))!;
        send({
            type: 'frame', token, key: log.filePath, idbKey: entry.idbKey,
            keyMaterial: entry.keyMaterial, log: withoutDetails(log),
        });
    });
    send({ type: 'flush', token });
};

describe('statsWorker frames', () => {
    it('a frame-built session then a frames-only session give the ingest result', async () => {
        const { send, lastResult } = await bootWorker();

        sendBuildSession(send, 1, LOGS3);
        expect(actualStats(lastResult().result.stats)).toEqual(expectedStats(LOGS3));
        expect(Array.isArray(lastResult().result.stats.replayFights)).toBe(true);
        expect(lastResult().result.stats.replayFightsLazy).toBeUndefined();
        await vi.waitFor(() => expect(store.entries.size).toBe(3));

        sendFrameSession(send, 2, LOGS3);
        await vi.waitFor(() => expect(lastResult().token).toBe(2));
        expect(actualStats(lastResult().result.stats)).toEqual(expectedStats(LOGS3));
        expect(lastResult().result.stats.replayFightsLazy).toBe(true);
        expect(lastResult().result.stats.replayFights).toBeUndefined();
        expect(lastResult().diagnostics.framesMerged).toBe(3);
    });

    it('mixed frame and log messages keep stream order and equal ingest', async () => {
        const { send, lastResult } = await bootWorker();
        sendBuildSession(send, 1, [LOGS3[0], LOGS3[2]]);
        await vi.waitFor(() => expect(store.entries.size).toBe(2));

        const frameOf = (log: any) => {
            const [idbKey, e] = [...store.entries].find(([, v]) => v.detailsKey === String(log.id))!;
            return { idbKey, keyMaterial: e.keyMaterial };
        };
        send({ type: 'reset', token: 2, totalLogs: 3 });
        send({ type: 'settings', token: 2, payload: {} });
        send({ type: 'frame', token: 2, key: LOGS3[0].filePath, ...frameOf(LOGS3[0]), log: withoutDetails(LOGS3[0]) });
        send({ type: 'log', token: 2, key: LOGS3[1].filePath, payload: streamPayload(LOGS3[1]) });
        send({ type: 'frame', token: 2, key: LOGS3[2].filePath, ...frameOf(LOGS3[2]), log: withoutDetails(LOGS3[2]) });
        send({ type: 'flush', token: 2 });
        await vi.waitFor(() => expect(lastResult().token).toBe(2));
        expect(actualStats(lastResult().result.stats)).toEqual(expectedStats(LOGS3));
        expect(lastResult().result.stats.replayFightsLazy).toBe(true);
        expect(lastResult().diagnostics.framesMerged).toBe(2);
    });

    it('frame miss posts frameMiss and does not count the log', async () => {
        const { send, lastResult, posted } = await bootWorker();
        store.read = async () => null;
        send({ type: 'reset', token: 1, totalLogs: 1 });
        send({ type: 'settings', token: 1, payload: {} });
        send({ type: 'frame', token: 1, key: 'k', idbKey: 'frame:x:a', keyMaterial: 'm', log: withoutDetails(LOGS3[0]) });
        send({ type: 'flush', token: 1 });
        await vi.waitFor(() => expect(lastResult()?.token).toBe(1));
        expect(posted.find((m) => m.type === 'frameMiss')).toEqual({ type: 'frameMiss', token: 1, idbKey: 'frame:x:a' });
        expect(lastResult().logCount).toBe(0);
        expect(lastResult().diagnostics.framesMerged).toBe(0);
    });

    it('a frame whose merge throws is a miss, not an abort', async () => {
        const { send, lastResult, posted } = await bootWorker();
        sendBuildSession(send, 1, [LOGS3[0]]);
        await vi.waitFor(() => expect(store.entries.size).toBe(1));
        const [idbKey, entry] = [...store.entries][0];
        send({ type: 'reset', token: 2, totalLogs: 1 });
        send({ type: 'settings', token: 2, payload: {} });
        // A different filePath makes mergeFrameState throw.
        send({ type: 'frame', token: 2, key: 'k', idbKey, keyMaterial: entry.keyMaterial, log: { ...withoutDetails(LOGS3[0]), filePath: 'other.zevtc' } });
        send({ type: 'flush', token: 2 });
        await vi.waitFor(() => expect(lastResult().token).toBe(2));
        expect(posted.some((m) => m.type === 'frameMiss' && m.idbKey === idbKey)).toBe(true);
        expect(lastResult().logCount).toBe(0);
    });

    it('a rejected frame write still posts the result', async () => {
        const { send, lastResult } = await bootWorker();
        store.write = async () => false;
        sendBuildSession(send, 1, LOGS3);
        expect(lastResult().result.stats).toBeTruthy();
        expect(actualStats(lastResult().result.stats)).toEqual(expectedStats(LOGS3));
        expect(lastResult().diagnostics.framesWritten).toBe(0);
    });

    it('writes each frame once per worker lifetime, retrying only after a failed write', async () => {
        const { send } = await bootWorker();
        const write = vi.fn(store.write!);
        store.write = write;
        sendBuildSession(send, 1, [LOGS3[0]]);
        sendBuildSession(send, 2, [LOGS3[0]]);
        await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
        store.write = vi.fn(async () => false);
        const failing = store.write as any;
        sendBuildSession(send, 3, [LOGS3[1]]);
        await vi.waitFor(() => expect(failing).toHaveBeenCalledTimes(1));
        sendBuildSession(send, 4, [LOGS3[1]]);
        await vi.waitFor(() => expect(failing).toHaveBeenCalledTimes(2));
    });

    it('messages after a pending frame read wait for it', async () => {
        const { send, lastResult } = await bootWorker();
        sendBuildSession(send, 1, [LOGS3[0]]);
        await vi.waitFor(() => expect(store.entries.size).toBe(1));
        const [idbKey, entry] = [...store.entries][0];

        let release: () => void = () => {};
        const gate = new Promise<void>((r) => { release = r; });
        const realRead = store.read!;
        store.read = async (k, m) => { await gate; return realRead(k, m); };

        send({ type: 'reset', token: 2, totalLogs: 1 });
        send({ type: 'settings', token: 2, payload: {} });
        send({ type: 'frame', token: 2, key: 'k', idbKey, keyMaterial: entry.keyMaterial, log: withoutDetails(LOGS3[0]) });
        send({ type: 'flush', token: 2 });
        expect(lastResult().token).toBe(1);
        release();
        await vi.waitFor(() => expect(lastResult().token).toBe(2));
        expect(lastResult().logCount).toBe(1);
        expect(lastResult().diagnostics.framesMerged).toBe(1);
    });

    it('a forget sent while a ref log is queued applies after the log, in order', async () => {
        const { send, lastResult, posted } = await bootWorker();
        sendBuildSession(send, 1, [LOGS3[0]]);
        await vi.waitFor(() => expect(store.entries.size).toBe(1));
        const [idbKey, entry] = [...store.entries][0];

        let release: () => void = () => {};
        const gate = new Promise<void>((r) => { release = r; });
        const realRead = store.read!;
        store.read = async (k, m) => { await gate; return realRead(k, m); };

        // LOGS3[1]'s payload was stored by an earlier pass; this pass sends a ref.
        const refKey = LOGS3[1].filePath;
        send({ type: 'log', token: 1, key: refKey, payload: streamPayload(LOGS3[1]) });
        send({ type: 'reset', token: 2, totalLogs: 2 });
        send({ type: 'settings', token: 2, payload: {} });
        send({ type: 'frame', token: 2, key: 'k', idbKey, keyMaterial: entry.keyMaterial, log: withoutDetails(LOGS3[0]) });
        send({ type: 'log', token: 2, ref: refKey });
        send({ type: 'forget', keys: [refKey] });
        send({ type: 'flush', token: 2 });
        // A later ref to the forgotten key must miss: forget still applied.
        send({ type: 'replayStart', token: 2, requestId: 11, preciseReplay: false });
        send({ type: 'replayLog', token: 2, requestId: 11, index: 0, ref: refKey });
        send({ type: 'replayEnd', token: 2, requestId: 11 });
        release();
        await vi.waitFor(() => expect(lastResult().token).toBe(2));
        expect(lastResult().logCount).toBe(2);
        expect(lastResult().diagnostics.framesMerged).toBe(1);
        expect(lastResult().diagnostics.droppedLogMessages).toBe(0);
        expect(actualStats(lastResult().result.stats)).toEqual(expectedStats([LOGS3[0], LOGS3[1]]));
        expect(posted.find((m) => m.type === 'replay' && m.requestId === 11))
            .toEqual({ type: 'replay', token: 2, requestId: 11, error: expect.any(String) });
    });

    it('a throw while keying the frame write still counts the merged log', async () => {
        const { send, lastResult } = await bootWorker();
        sendBuildSession(send, 1, [LOGS3[0]]);
        await vi.waitFor(() => expect(store.entries.size).toBe(1));
        const [idbKey, entry] = [...store.entries][0];

        let release: () => void = () => {};
        const gate = new Promise<void>((r) => { release = r; });
        const realRead = store.read!;
        store.read = async (k, m) => { await gate; return realRead(k, m); };

        send({ type: 'reset', token: 2, totalLogs: 2 });
        send({ type: 'settings', token: 2, payload: {} });
        send({ type: 'frame', token: 2, key: 'k', idbKey, keyMaterial: entry.keyMaterial, log: withoutDetails(LOGS3[0]) });
        send({
            type: 'log', token: 2, key: LOGS3[1].filePath, payload: streamPayload(LOGS3[1]),
            frameBuild: { ...APP, detailsKey: String(LOGS3[1].id) },
        });
        send({ type: 'flush', token: 2 });
        store.keyThrows = true;
        release();
        await vi.waitFor(() => expect(lastResult().token).toBe(2));
        expect(lastResult().logCount).toBe(2);
        expect(actualStats(lastResult().result.stats)).toEqual(expectedStats([LOGS3[0], LOGS3[1]]));
    });

    it('a buildReplayFights throw at a queued replayEnd replies with a failure', async () => {
        const { send, posted } = await bootWorker();
        sendBuildSession(send, 1, [LOGS3[0]]);
        await vi.waitFor(() => expect(store.entries.size).toBe(1));
        const [idbKey, entry] = [...store.entries][0];

        let release: () => void = () => {};
        const gate = new Promise<void>((r) => { release = r; });
        const realRead = store.read!;
        store.read = async (k, m) => { await gate; return realRead(k, m); };

        send({ type: 'reset', token: 2, totalLogs: 1 });
        send({ type: 'settings', token: 2, payload: {} });
        send({ type: 'frame', token: 2, key: 'k', idbKey, keyMaterial: entry.keyMaterial, log: withoutDetails(LOGS3[0]) });
        send({ type: 'replayStart', token: 2, requestId: 12, preciseReplay: false });
        // A payload whose getter throws makes buildReplayFights throw.
        const poisoned = { ...streamPayload(LOGS3[0]) };
        Object.defineProperty(poisoned, 'details', { enumerable: true, get() { throw new Error('boom'); } });
        send({ type: 'replayLog', token: 2, requestId: 12, index: 0, payload: poisoned });
        send({ type: 'replayEnd', token: 2, requestId: 12 });
        release();
        await vi.waitFor(() => expect(posted.some((m) => m.type === 'replay' && m.requestId === 12)).toBe(true));
        expect(posted.filter((m) => m.type === 'replay' && m.requestId === 12))
            .toEqual([{ type: 'replay', token: 2, requestId: 12, error: expect.any(String) }]);
    });

    it('lazy replay request returns the ingest replay and a key matching the result', async () => {
        const { send, lastResult, posted } = await bootWorker();
        sendBuildSession(send, 1, LOGS3);
        await vi.waitFor(() => expect(store.entries.size).toBe(3));
        sendFrameSession(send, 2, LOGS3);
        await vi.waitFor(() => expect(lastResult().token).toBe(2));

        send({ type: 'replayStart', token: 2, requestId: 7, preciseReplay: false });
        LOGS3.forEach((log, index) => send({ type: 'replayLog', token: 2, requestId: 7, index, payload: streamPayload(log) }));
        send({ type: 'replayEnd', token: 2, requestId: 7 });
        const replay = posted.find((m) => m.type === 'replay');
        expect(replay.requestId).toBe(7);
        expect(replay.token).toBe(2);
        expect(replay.replayFights).toEqual(computeStatsSync({ logs: LOGS3 }).stats.replayFights);
        expect(replay.replayKey).toBe(lastResult().replayKey);
        expect(replay.replayKey).toBe(buildReplayKey(LOGS3.map((l) => l.filePath), false, []));
    });

    it('replay logs can be sent as refs to stored payloads', async () => {
        const { send, posted } = await bootWorker();
        send({ type: 'reset', token: 1, totalLogs: 1 });
        send({ type: 'log', token: 1, key: LOGS3[0].filePath, payload: streamPayload(LOGS3[0]) });
        send({ type: 'replayStart', token: 1, requestId: 1, preciseReplay: false });
        send({ type: 'replayLog', token: 1, requestId: 1, index: 0, ref: LOGS3[0].filePath });
        send({ type: 'replayEnd', token: 1, requestId: 1 });
        expect(posted.find((m) => m.type === 'replay').replayFights)
            .toEqual(computeStatsSync({ logs: [LOGS3[0]] }).stats.replayFights);
    });

    it('no frames merged leaves replayFights in the result as today', async () => {
        const { send, lastResult } = await bootWorker();
        send({ type: 'reset', token: 1, totalLogs: 3 });
        send({ type: 'settings', token: 1, payload: {} });
        LOGS3.forEach((log) => send({ type: 'log', token: 1, key: log.filePath, payload: streamPayload(log) }));
        send({ type: 'flush', token: 1 });
        const stats = lastResult().result.stats;
        expect(Array.isArray(stats.replayFights)).toBe(true);
        expect(stats.replayFightsLazy).toBeUndefined();
        expect(lastResult().diagnostics.framesMerged).toBe(0);
        expect(lastResult().replayKey).toBe(buildReplayKey(LOGS3.map((l) => l.filePath), false, []));
    });

    describe('replay failure replies', () => {
        const failures = (posted: any[]) => posted.filter((m) => m.type === 'replay');

        it('an unknown ref replies with a failure and never a later success', async () => {
            const { send, posted } = await bootWorker();
            send({ type: 'reset', token: 1, totalLogs: 1 });
            send({ type: 'replayStart', token: 1, requestId: 3, preciseReplay: false });
            send({ type: 'replayLog', token: 1, requestId: 3, index: 0, ref: 'nope' });
            send({ type: 'replayLog', token: 1, requestId: 3, index: 1, payload: streamPayload(LOGS3[0]) });
            send({ type: 'replayEnd', token: 1, requestId: 3 });
            const replies = failures(posted);
            expect(replies[0]).toEqual({ type: 'replay', token: 1, requestId: 3, error: expect.any(String) });
            expect(replies.every((m) => m.error && m.replayFights === undefined && m.replayKey === undefined)).toBe(true);
        });

        it('replayEnd for an unknown requestId replies with a failure', async () => {
            const { send, posted } = await bootWorker();
            send({ type: 'reset', token: 1, totalLogs: 1 });
            send({ type: 'replayEnd', token: 1, requestId: 99 });
            expect(failures(posted)).toEqual([{ type: 'replay', token: 1, requestId: 99, error: expect.any(String) }]);
        });

        it('a stale-token replayEnd replies with a failure on its own token', async () => {
            const { send, posted } = await bootWorker();
            send({ type: 'reset', token: 5, totalLogs: 1 });
            send({ type: 'replayEnd', token: 4, requestId: 8 });
            expect(failures(posted)).toEqual([{ type: 'replay', token: 4, requestId: 8, error: expect.any(String) }]);
        });

        it('reset mid-request fails the request, and a later replayEnd fails too', async () => {
            const { send, posted } = await bootWorker();
            send({ type: 'reset', token: 1, totalLogs: 1 });
            send({ type: 'replayStart', token: 1, requestId: 4, preciseReplay: false });
            send({ type: 'replayLog', token: 1, requestId: 4, index: 0, payload: streamPayload(LOGS3[0]) });
            send({ type: 'reset', token: 2, totalLogs: 1 });
            expect(failures(posted)).toEqual([{ type: 'replay', token: 1, requestId: 4, error: expect.any(String) }]);
            send({ type: 'replayEnd', token: 1, requestId: 4 });
            const replies = failures(posted);
            expect(replies).toHaveLength(2);
            expect(replies.every((m) => m.error && m.replayFights === undefined)).toBe(true);
        });
    });
});
