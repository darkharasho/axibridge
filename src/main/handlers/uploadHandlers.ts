import { ipcMain, BrowserWindow } from 'electron';
import path from 'node:path';
import fs from 'fs';
import { AUTH_RETRY_PAUSE_THRESHOLD, type UploadRetryQueueEntry, type UploadRetryRuntimeState, type UploadRetryQueuePayload } from '../uploadRetryQueue';
import { BULK_PROCESS_CONCURRENCY } from '../../shared/constants';
import { hasUsableFightDetails } from '../detailsProcessing';

// ─── Module-level state ─────────────────────────────────────────────────────

const missingDetailsLogByPath = new Map<string, number>();
/** Coalesces concurrent disk rehydrations of the same log (details files reach 27MB). */
const inFlightRehydrations = new Map<string, Promise<any | null>>();
/** Same coalescing for the re-parse heal — a parse is ~0.3s of worker time. */
const inFlightReparses = new Map<string, Promise<any | null>>();

// ─── Handler options ───────────────────────────────────────────────────────────

export interface UploadHandlerOptions {
    store: any;
    getWindow: () => BrowserWindow | null;
    getWatcher: () => { start: (dir: string) => void } | null;
    processLogFile: (filePath: string, opts?: { retry?: boolean }) => Promise<void>;
    setBulkUploadMode: (v: boolean) => void;
    getActiveUploads: () => Set<string>;
    getUploadRetryQueuePayload: () => UploadRetryQueuePayload;
    loadUploadRetryQueue: () => Record<string, UploadRetryQueueEntry>;
    loadUploadRetryState: () => UploadRetryRuntimeState;
    setUploadRetryPaused: (paused: boolean, reason: string | null) => void;
    getBulkLogDetails: (filePath: string) => any;
    loadPersistedLogDetails: (filePath: string) => Promise<any | null>;
    /**
     * Last-resort heal: re-parse the original `.zevtc`. Optional so callers
     * and tests that only exercise the two cache tiers stay valid.
     */
    reparseLogDetails?: (filePath: string) => Promise<any | null>;
    /** Bulk-import batch width; defaults to BULK_PROCESS_CONCURRENCY. */
    bulkConcurrency?: number;
}

// ─── Handler registration ──────────────────────────────────────────────────────

export function registerUploadHandlers(opts: UploadHandlerOptions) {
    const {
        store,
        getWindow,
        getWatcher,
        processLogFile,
        setBulkUploadMode,
        getActiveUploads,
        getUploadRetryQueuePayload,
        loadUploadRetryQueue,
        loadUploadRetryState,
        setUploadRetryPaused,
        getBulkLogDetails,
        loadPersistedLogDetails,
        reparseLogDetails,
        bulkConcurrency,
    } = opts;

    ipcMain.on('start-watching', (_event, dirPath: string) => {
        getWatcher()?.start(dirPath);
        store.set('logDirectory', dirPath);
    });

    ipcMain.on('manual-upload', (_event, filePath: string) => {
        processLogFile(filePath);
    });

    ipcMain.on('manual-upload-batch', (_event, filePaths: string[]) => {
        console.log(`[Main] Received batch of ${filePaths.length} logs.`);
        const win = getWindow();
        if (win && filePaths.length > 1) {
            filePaths.forEach((filePath) => {
                const fileId = path.basename(filePath);
                win.webContents.send('upload-status', { id: fileId, filePath, status: 'queued' });
            });
        }
        // Bounded concurrency: the batch is as wide as the parse pool. dps.report
        // stays at 3 because Uploader queues its own uploads.
        (async () => {
            setBulkUploadMode(filePaths.length > 1);
            try {
                const startedAt = Date.now();
                const queue = [...filePaths];
                const workerCount = Math.min(bulkConcurrency ?? BULK_PROCESS_CONCURRENCY, queue.length);
                const workers = Array.from({ length: workerCount }, async () => {
                    while (queue.length > 0) {
                        const nextPath = queue.shift();
                        if (!nextPath) return;
                        try {
                            await processLogFile(nextPath);
                        } catch (err) {
                            // One bad log must not stop its lane.
                            console.error(`[Main] Batch item failed (${path.basename(nextPath)}):`, err);
                        }
                        await new Promise((resolve) => setTimeout(resolve, 25));
                    }
                });
                if (workers.length > 0) {
                    await Promise.all(workers);
                }
                console.log(`[Main] Batch of ${filePaths.length} logs processed in ${Date.now() - startedAt} ms (${workerCount} at a time).`);
            } finally {
                setBulkUploadMode(false);
            }
        })();
    });

    ipcMain.handle('get-upload-retry-queue', async () => {
        return { success: true, queue: getUploadRetryQueuePayload() };
    });

    ipcMain.handle('retry-failed-uploads', async () => {
        const retryState = loadUploadRetryState();
        if (retryState.paused) {
            return { success: false, retried: 0, error: retryState.pauseReason || 'Retry queue is paused.', queue: getUploadRetryQueuePayload() };
        }
        const queue = loadUploadRetryQueue();
        const retryPaths = Object.values(queue)
            .filter((entry) => entry.state === 'failed')
            .sort((a, b) => a.failedAt.localeCompare(b.failedAt))
            .map((entry) => entry.filePath);
        if (retryPaths.length === 0) {
            return { success: true, retried: 0, queue: getUploadRetryQueuePayload() };
        }
        const win = getWindow();
        const activeUploads = getActiveUploads();
        let retried = 0;
        let consecutiveAuthFailures = 0;
        for (const filePath of retryPaths) {
            if (!filePath || activeUploads.has(filePath)) continue;
            const fileId = path.basename(filePath);
            win?.webContents.send('upload-status', { id: fileId, filePath, status: 'queued' });
            await processLogFile(filePath, { retry: true });
            retried += 1;
            const refreshedQueue = loadUploadRetryQueue();
            const entry = refreshedQueue[filePath];
            if (entry?.state === 'failed' && entry.category === 'auth') {
                consecutiveAuthFailures += 1;
                if (consecutiveAuthFailures >= AUTH_RETRY_PAUSE_THRESHOLD) {
                    setUploadRetryPaused(
                        true,
                        `Retries paused after ${AUTH_RETRY_PAUSE_THRESHOLD} consecutive authentication failures. Update your dps.report token in Settings and resume retries.`
                    );
                    break;
                }
            } else if (!entry || entry.category !== 'auth') {
                consecutiveAuthFailures = 0;
            }
        }
        return { success: true, retried, queue: getUploadRetryQueuePayload() };
    });

    ipcMain.handle('resume-upload-retries', async () => {
        setUploadRetryPaused(false, null);
        return { success: true, queue: getUploadRetryQueuePayload() };
    });

    /**
     * Serve a log's details from the main-process store.
     *
     * This used to fall back to re-fetching the dps.report permalink when the
     * stored copy looked stale. That fallback is gone with dps.report as a data
     * source: its JSON carries no Axilog data, so the refresh could never
     * satisfy a reader that needs it, and a stale-because-Axilog-less copy would
     * have re-fetched on every hydration forever. Repair now goes through
     * `log:reparse-axilog`, which re-parses the original `.zevtc`.
     *
     * A miss in the in-memory store is not the same as a missing log: that
     * store is a memory-budgeted LRU, so a large session evicts most of its
     * entries. Fall back to the persistent on-disk copy before reporting
     * failure — otherwise every evicted log silently drops out of the fight
     * count and renders without a timestamp.
     *
     * And a miss on disk is not the same as an unrecoverable log either, as
     * long as the `.zevtc` is still there: re-parsing it is exactly what the
     * coverage banner's Re-parse button does, so doing it here turns a
     * user-visible "N logs could not be read back from the cache" into a few
     * hundred milliseconds nobody notices. Reported failures are now only the
     * ones a user could not have fixed by clicking that button either.
     */
    /*
     * Details go to the renderer as a JSON string, not an object graph. The
     * renderer sits behind contextBridge, which copies an `invoke` result one
     * object at a time in native code. A full log is hundreds of thousands of
     * objects, so that copy pinned the renderer's main thread for minutes
     * after a crash restore re-fetched 22 logs at once. A string crosses the
     * bridge as one copy and `JSON.parse` on the page side is far faster.
     * The on-disk cache is JSON already, so the round-trip loses nothing a
     * cache hit would not.
     */
    const detailsReply = (details: unknown) => ({ success: true as const, detailsJson: JSON.stringify(details) });
    ipcMain.handle('get-log-details', async (_event, payload: { filePath: string }) => {
        const filePath = payload?.filePath;
        if (!filePath) {
            console.warn('[Main] get-log-details missing filePath');
            return { success: false, error: 'Missing filePath.' };
        }
        const details = getBulkLogDetails(filePath);
        if (details && hasUsableFightDetails(details)) {
            return detailsReply(details);
        }
        let rehydrate = inFlightRehydrations.get(filePath);
        if (!rehydrate) {
            rehydrate = loadPersistedLogDetails(filePath).finally(() => {
                inFlightRehydrations.delete(filePath);
            });
            inFlightRehydrations.set(filePath, rehydrate);
        }
        const persisted = await rehydrate;
        if (persisted && hasUsableFightDetails(persisted)) {
            return detailsReply(persisted);
        }
        if (reparseLogDetails && fs.existsSync(filePath)) {
            let heal = inFlightReparses.get(filePath);
            if (!heal) {
                console.warn(`[Main] get-log-details cache miss; re-parsing ${filePath}`);
                heal = reparseLogDetails(filePath).finally(() => {
                    inFlightReparses.delete(filePath);
                });
                inFlightReparses.set(filePath, heal);
            }
            const healed = await heal;
            if (healed && hasUsableFightDetails(healed)) {
                return detailsReply(healed);
            }
        }
        const now = Date.now();
        const lastLoggedAt = missingDetailsLogByPath.get(filePath) || 0;
        if (now - lastLoggedAt > 60000) {
            console.warn(`[Main] get-log-details not found: ${filePath}`);
            missingDetailsLogByPath.set(filePath, now);
            if (missingDetailsLogByPath.size > 2000) {
                const oldestKey = missingDetailsLogByPath.keys().next().value;
                if (oldestKey) {
                    missingDetailsLogByPath.delete(oldestKey);
                }
            }
        }
        return { success: false, error: 'Details not found.' };
    });
}
