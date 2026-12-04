import { IncrementalAggregator } from '../stats/incrementalAggregation';
import { buildReplayFights } from '../stats/incrementalAggregation';
import { readDetailsParseKey } from '../../shared/detailsParseKey';
import { frameIdbKey, readFrame, writeFrame } from '../cache/FrameStore';
import { buildFrameKeyMaterial, isFrameEligibleLog } from '../stats/frameCache/frameKey';
import { buildReplayKey, createReplayElisionState, elideUnchangedReplayFights } from './replayTransfer';

let aggregator: IncrementalAggregator | null = null;
let computeId = 0;
let currentToken = 0;
let pendingFlushId: number | null = null;
let expectedLogCount = 0;
let droppedLogMessages = 0;
let ingestedLogCount = 0;
let lastProgressPostAt = 0;
let ingestedLogIds: string[] = [];
// Ids of ingested logs that carried a sectorOwners snapshot — part of the
// replay elision key, since ownership patches change payload contents without
// changing the log set.
let ingestedOwnedLogIds: string[] = [];
let currentPreciseReplay: boolean | undefined = undefined;
// Survives resets on purpose: tracks the replay payload last posted to the main
// thread so identical payloads (same logs, same preciseReplay) are not re-cloned.
const replayElisionState = createReplayElisionState();
// Survives resets on purpose: log payloads received from the main thread, keyed
// by log identity. Restarts re-send unchanged logs as tiny `ref` messages instead
// of multi-MB structured clones; the main thread bounds this store via 'forget'.
const payloadStore = new Map<string, any>();

// Frames merged this session. Any merged frame makes the result's replay lazy.
let framesMerged = 0;
// Frame writes that resolved true. Writes are never awaited before a result.
let framesWritten = 0;
// Survives resets on purpose: IndexedDB keys already written (or being written)
// by this worker. A key leaves the set if its write resolves false.
const writtenFrameKeys = new Set<string>();

interface ReplayRequest {
    token: number;
    preciseReplay: boolean;
    entries: Array<{ log: any; index: number }>;
    ids: string[];
    ownedIds: string[];
}
const replayRequests = new Map<number, ReplayRequest>();
// Requests that already got a failure reply; their remaining replayLog
// messages are dropped silently (replayEnd still replies, it is the last one).
const failedReplayRequests = new Set<number>();

const postReplayFailure = (token: unknown, requestId: number, error: string) => {
    (self as any).postMessage({ type: 'replay', token, requestId, error });
};

const failReplayRequest = (token: unknown, requestId: number, error: string) => {
    replayRequests.delete(requestId);
    failedReplayRequests.add(requestId);
    postReplayFailure(token, requestId, error);
};

const failAllReplayRequests = (error: string) => {
    [...replayRequests].forEach(([requestId, request]) => failReplayRequest(request.token, requestId, error));
};

const hasMismatchedToken = (data: any) =>
    typeof data?.token === 'number' && data.token !== currentToken;

const stripTransferHeavySkillRows = (result: any) => {
    const stats = result?.stats;
    if (!stats || typeof stats !== 'object') {
        return {
            spikeSkillRowsRemoved: 0,
            incomingSkillRowsRemoved: 0,
            playerSkillMapsRemoved: 0
        };
    }
    const stripRowsFromFights = (dataset: any) => {
        let removed = 0;
        const fights = Array.isArray(dataset?.fights) ? dataset.fights : [];
        fights.forEach((fight: any) => {
            if (!fight || typeof fight !== 'object') return;
            const values = fight.values;
            if (!values || typeof values !== 'object') return;
            Object.values(values).forEach((entry: any) => {
                if (!entry || typeof entry !== 'object') return;
                if (Array.isArray(entry.skillRows)) {
                    delete entry.skillRows;
                    removed += 1;
                }
            });
        });
        return removed;
    };
    const spikeSkillRowsRemoved = stripRowsFromFights(stats.spikeDamage);
    const incomingSkillRowsRemoved = stripRowsFromFights(stats.incomingStrikeDamage);
    let playerSkillMapsRemoved = 0;
    const playerSkillBreakdowns = Array.isArray(stats.playerSkillBreakdowns) ? stats.playerSkillBreakdowns : [];
    playerSkillBreakdowns.forEach((entry: any) => {
        if (!entry || typeof entry !== 'object') return;
        if (entry.skillMap && typeof entry.skillMap === 'object') {
            delete entry.skillMap;
            playerSkillMapsRemoved += 1;
        }
    });
    return {
        spikeSkillRowsRemoved,
        incomingSkillRowsRemoved,
        playerSkillMapsRemoved
    };
};

const computeAndPost = (skipReplay = false) => {
    if (!aggregator) return;
    computeId += 1;
    const flushId = pendingFlushId;
    pendingFlushId = null;
    const computeStartedAt = performance.now();
    let result: any;
    try {
        result = aggregator.finalize();
    } catch (err) {
        console.error('[StatsWorker] aggregator.finalize() threw:', err);
        (self as any).postMessage({
            type: 'result',
            result: { stats: null, skillUsageData: null },
            computeId,
            logCount: ingestedLogCount,
            token: currentToken,
            completedAt: Date.now(),
            flushId,
            diagnostics: {
                computeMs: Math.max(0, performance.now() - computeStartedAt),
                logsInPayload: ingestedLogCount,
                expectedLogCount,
                droppedLogMessages,
                error: err instanceof Error ? err.message : String(err)
            }
        });
        return;
    }
    const transferStripStats = stripTransferHeavySkillRows(result);
    let replayElided = false;
    const replayKey = buildReplayKey(ingestedLogIds, currentPreciseReplay, ingestedOwnedLogIds);
    if (framesMerged > 0 && result?.stats && typeof result.stats === 'object') {
        // Lazy replay: frames carry no replay, so the result has none for the
        // frame-merged fights. The hook requests it on demand. Forget the tracked
        // elision key — the main thread never received this payload.
        delete result.stats.replayFights;
        result.stats.replayFightsLazy = true;
        replayElisionState.lastKey = '';
    } else if (skipReplay && Array.isArray(result?.stats?.replayFights) && result.stats.replayFights.length > 0) {
        // Mid-bulk flush: drop the replay payload without recording it as posted,
        // so the settling flush transfers it in full.
        delete result.stats.replayFights;
        result.stats.replayFightsElided = true;
        replayElided = true;
    } else {
        replayElided = elideUnchangedReplayFights(result, replayKey, replayElisionState);
    }
    const computeMs = Math.max(0, performance.now() - computeStartedAt);
    const stats = result?.stats;
    (self as any).postMessage({
        type: 'result',
        result,
        computeId,
        logCount: ingestedLogCount,
        token: currentToken,
        completedAt: Date.now(),
        flushId,
        replayKey,
        diagnostics: {
            framesMerged,
            framesWritten,
            computeMs,
            logsInPayload: ingestedLogCount,
            expectedLogCount,
            droppedLogMessages,
            transferStripStats,
            replayElided,
            counts: {
                playerSkillBreakdowns: Array.isArray(stats?.playerSkillBreakdowns) ? stats.playerSkillBreakdowns.length : 0,
                spikeFights: Array.isArray(stats?.spikeDamage?.fights) ? stats.spikeDamage.fights.length : 0,
                incomingStrikeFights: Array.isArray(stats?.incomingStrikeDamage?.fights) ? stats.incomingStrikeDamage.fights.length : 0
            }
        }
    });
};

const postProgress = () => {
    // Throttle progress messages to avoid flooding the main thread with
    // renders. Post at most every 250ms, but always post the final one.
    const now = performance.now();
    const isLast = expectedLogCount > 0 && ingestedLogCount >= expectedLogCount;
    if (isLast || now - lastProgressPostAt >= 250) {
        lastProgressPostAt = now;
        (self as any).postMessage({
            type: 'progress',
            ingested: ingestedLogCount,
            total: expectedLogCount,
            token: currentToken
        });
    }
};

const recordIngested = (log: any) => {
    ingestedLogCount += 1;
    const ingestedId = String(log?.filePath || log?.id || `idx-${ingestedLogCount}`);
    ingestedLogIds.push(ingestedId);
    if (log?.sectorOwners) ingestedOwnedLogIds.push(ingestedId);
    postProgress();
};

const writeFrameOnce = (payload: any, frameBuild: any, snapshot: any) => {
    const detailsKey = String(frameBuild.detailsKey);
    const keyMaterial = buildFrameKeyMaterial({
        parseKey: readDetailsParseKey(payload.details)!,
        filePath: payload.filePath,
        settingsHash: String(frameBuild.settingsHash),
        appVersion: String(frameBuild.appVersion),
        dashboardSummary: payload.dashboardSummary
    });
    const idbKey = frameIdbKey(detailsKey, keyMaterial);
    if (writtenFrameKeys.has(idbKey)) return;
    writtenFrameKeys.add(idbKey);
    // Deliberately not awaited: a result never waits on storage.
    writeFrame(detailsKey, keyMaterial, snapshot).then((ok) => {
        if (ok) framesWritten += 1;
        else writtenFrameKeys.delete(idbKey);
    }, () => {
        writtenFrameKeys.delete(idbKey);
    });
};

const handleFrame = (data: any, state: any) => {
    if (!aggregator) {
        aggregator = new IncrementalAggregator();
    }
    if (expectedLogCount > 0 && ingestedLogCount >= expectedLogCount) {
        droppedLogMessages += 1;
        return;
    }
    let merged = false;
    if (state) {
        try {
            aggregator.mergeFrameState(state, { log: data.log });
            merged = true;
        } catch (err) {
            // Most bad frames throw before mergeFrameState writes anything (the
            // filePath and personalDamageModKeys checks), but a late throw can
            // leave the aggregator half-merged. The hook invalidates the stream
            // token on frameMiss, so no result from this aggregator is shown,
            // and the restream starts with a reset.
            console.error('[StatsWorker] mergeFrameState threw, treating as a miss:', err);
        }
    }
    if (!merged) {
        (self as any).postMessage({ type: 'frameMiss', token: currentToken, idbKey: data.idbKey });
        return;
    }
    framesMerged += 1;
    recordIngested(data.log);
};

const handleReplay = (data: any) => {
    if (data.type === 'replayStart') {
        replayRequests.set(data.requestId, {
            token: data.token,
            preciseReplay: Boolean(data.preciseReplay),
            entries: [],
            ids: [],
            ownedIds: []
        });
        return;
    }
    const request = replayRequests.get(data.requestId);
    if (!request) {
        if (data.type === 'replayEnd') {
            failedReplayRequests.delete(data.requestId);
            postReplayFailure(data.token, data.requestId, 'unknown replay request');
        } else if (!failedReplayRequests.has(data.requestId)) {
            failReplayRequest(data.token, data.requestId, 'unknown replay request');
        }
        return;
    }
    if (data.type === 'replayLog') {
        // A payload is used once and never stored; a ref reads the payload store.
        const payload = data.payload !== undefined ? data.payload : payloadStore.get(data.ref);
        if (payload === undefined) {
            console.error('[StatsWorker] Missing payload for replay ref:', data.ref);
            failReplayRequest(request.token, data.requestId, 'missing payload for replay ref');
            return;
        }
        const id = String(payload?.filePath || payload?.id || `idx-${request.ids.length + 1}`);
        request.ids.push(id);
        if (payload?.sectorOwners) request.ownedIds.push(id);
        request.entries.push({ log: payload, index: Number(data.index) });
        return;
    }
    // replayEnd
    replayRequests.delete(data.requestId);
    failedReplayRequests.delete(data.requestId);
    let replayFights;
    try {
        replayFights = buildReplayFights(request.entries, { precisePositions: request.preciseReplay });
    } catch (err) {
        // Answer the request: on the queued path drainQueue would swallow the
        // throw, and the caller would wait for a reply forever.
        console.error('[StatsWorker] buildReplayFights threw:', err);
        postReplayFailure(request.token, data.requestId, err instanceof Error ? err.message : String(err));
        return;
    }
    (self as any).postMessage({
        type: 'replay',
        token: request.token,
        requestId: data.requestId,
        replayKey: buildReplayKey(request.ids, request.preciseReplay, request.ownedIds),
        replayFights
    });
};

// Messages are handled synchronously until a `frame` arrives. A frame starts its
// read at once; it and every later message wait here, in order, until the read
// settles. Reads of later frames start on receipt, so they overlap.
interface QueuedMessage {
    data: any;
    read: Promise<any> | null;
}
const messageQueue: QueuedMessage[] = [];
let draining = false;

const drainQueue = async () => {
    if (draining) return;
    draining = true;
    try {
        while (messageQueue.length > 0) {
            const item = messageQueue[0];
            const state = item.read ? await item.read : null;
            messageQueue.shift();
            try {
                handleMessage(item.data, state);
            } catch (err) {
                console.error('[StatsWorker] message handler threw:', err);
            }
        }
    } finally {
        draining = false;
    }
};

self.onmessage = (event: MessageEvent) => {
    const data = event.data;
    // Keyed payloads are stored on receipt; handleMessage stores them again when
    // the message drains. A `forget` is NOT applied on receipt while messages
    // are queued: a queued `ref` log posted before it must still find its
    // payload, so `forget` keeps FIFO order like every other message.
    if (data?.type === 'log' && typeof data.key === 'string' && data.payload !== undefined) {
        payloadStore.set(data.key, data.payload);
    }
    const isFrame = data?.type === 'frame' && typeof data.idbKey === 'string';
    if (!isFrame && !draining && messageQueue.length === 0) {
        handleMessage(data, null);
        return;
    }
    const read = isFrame
        ? readFrame(data.idbKey, data.keyMaterial).catch(() => null)
        : null;
    messageQueue.push({ data, read });
    void drainQueue();
};

function handleMessage(data: any, frameState: any) {
    if (data?.type === 'reset') {
        // Abandoned replay requests would leak their payloads and leave the
        // caller waiting; answer them with a failure.
        failAllReplayRequests('replay request cancelled by reset');
        aggregator = new IncrementalAggregator();
        ingestedLogCount = 0;
        ingestedLogIds = [];
        ingestedOwnedLogIds = [];
        currentPreciseReplay = undefined;
        if (typeof data.token === 'number') {
            currentToken = data.token;
        }
        expectedLogCount = Math.max(0, Number(data.totalLogs || 0));
        droppedLogMessages = 0;
        lastProgressPostAt = 0;
        pendingFlushId = null;
        framesMerged = 0;
        framesWritten = 0;
        return;
    }
    if (data?.type === 'resetReplayElision') {
        // Recovery path: the main thread is stuck with an elided replay payload it
        // never received in full (e.g. the settling flush ran with skipReplay while
        // a log's details were still pending). Clear the tracked key so the next
        // flush re-transfers replayFights in full instead of eliding again.
        replayElisionState.lastKey = '';
        return;
    }
    if (data?.type === 'forget') {
        // Cache-coherence message — must apply regardless of token.
        const keys = Array.isArray(data.keys) ? data.keys : [];
        keys.forEach((key: unknown) => {
            if (typeof key === 'string') payloadStore.delete(key);
        });
        return;
    }
    // Store full log payloads even when the token is stale: the main thread's
    // sent-map assumes every keyed payload it posted is in the store.
    if (data?.type === 'log' && typeof data.key === 'string' && data.payload !== undefined) {
        payloadStore.set(data.key, data.payload);
    }
    if (hasMismatchedToken(data)) {
        if (typeof data?.type === 'string' && data.type.startsWith('replay') && typeof data.requestId === 'number') {
            if (data.type === 'replayEnd') failedReplayRequests.delete(data.requestId);
            replayRequests.delete(data.requestId);
            postReplayFailure(data.token, data.requestId, 'stale token');
        }
        return;
    }
    if (data?.type === 'settings') {
        aggregator = new IncrementalAggregator({
            precomputedStats: data.payload?.precomputedStats,
            mvpWeights: data.payload?.mvpWeights,
            statsViewSettings: data.payload?.statsViewSettings,
            disruptionMethod: data.payload?.disruptionMethod,
            preciseReplay: data.payload?.preciseReplay,
        });
        ingestedLogCount = 0;
        ingestedLogIds = [];
        ingestedOwnedLogIds = [];
        currentPreciseReplay = Boolean(data.payload?.preciseReplay);
        framesMerged = 0;
        return;
    }
    if (data?.type === 'mergeFrames') {
        // The published web report's slice path: no logs, just pre-finalize
        // frames for the fights the viewer selected.
        //
        // The whole body is guarded. `mergeFrame` has at least three reachable
        // throw sites (frame label resolution, the personalDamageModKeys set
        // guard, and the unknown-field rule-table guard in
        // mergePlayerAggregation), and this worker is the ONLY thing standing
        // between them and the viewer. Posting nothing on a throw leaves the
        // caller's `computing` flag stuck true and its `stats` null forever,
        // which renders as the full report under a "Sliced view — N of M
        // fights" banner. An explicit `error` reply lets the viewer say the
        // slice is unavailable instead of quietly lying.
        try {
            const settings = data.settings || {};
            aggregator = new IncrementalAggregator({
                mvpWeights: settings.mvpWeights,
                statsViewSettings: settings.statsViewSettings,
                disruptionMethod: settings.disruptionMethod,
            });
            const frames = Array.isArray(data.frames) ? data.frames : [];
            frames.forEach((frame: any) => aggregator!.mergeFrame(frame));
            ingestedLogCount = frames.length;
            ingestedLogIds = frames.map((_: any, i: number) => `slice-${i}`);
            ingestedOwnedLogIds = [];
            expectedLogCount = frames.length;
            droppedLogMessages = 0;
            // Slice mode never renders the map replay, so skip the replay transfer.
            computeAndPost(true);
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            console.error('[StatsWorker] mergeFrames threw:', err);
            (self as any).postMessage({ type: 'error', token: currentToken, message });
        }
        return;
    }
    if (data?.type === 'frame') {
        handleFrame(data, frameState);
        return;
    }
    if (data?.type === 'replayStart' || data?.type === 'replayLog' || data?.type === 'replayEnd') {
        handleReplay(data);
        return;
    }
    if (data?.type === 'log') {
        if (!aggregator) {
            aggregator = new IncrementalAggregator();
        }
        if (expectedLogCount > 0 && ingestedLogCount >= expectedLogCount) {
            droppedLogMessages += 1;
            return;
        }
        let payload = data.payload;
        if (payload === undefined && typeof data.ref === 'string') {
            payload = payloadStore.get(data.ref);
            if (payload === undefined) {
                // Protocol guarantees refs are only sent for stored keys; treat a
                // miss as a dropped message rather than ingesting a hole silently.
                droppedLogMessages += 1;
                console.error('[StatsWorker] Missing cached payload for ref:', data.ref);
                return;
            }
        }
        if (data.frameBuild && isFrameEligibleLog(payload)) {
            const snapshot = aggregator.ingestLogViaFrame(payload);
            // Count the merged log first, so a throw while keying the cache
            // write can't leave it merged but uncounted.
            recordIngested(payload);
            writeFrameOnce(payload, data.frameBuild, snapshot);
        } else {
            aggregator.ingestLog(payload);
            recordIngested(payload);
        }
        return;
    }
    if (data?.type === 'flush') {
        if (typeof data.flushId === 'number') {
            pendingFlushId = data.flushId;
        }
        computeAndPost(data.skipReplay === true);
    }
}
