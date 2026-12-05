/**
 * DPS report upload result cache — index CRUD, parse-key freshness, disk
 * eviction and filesystem management.
 *
 * Store-dependent functions accept a `StoreAdapter` so they can be unit-tested
 * without a real electron-store or any Electron API.
 * Dir-dependent functions accept `getCacheDir` / `getLegacyCacheDir` callbacks
 * for the same reason — callers in index.ts bind these to `app.getPath()`.
 */

import { stampDetailsParseKey } from '../shared/detailsParseKey';
import fs from 'fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { createHash, randomBytes } from 'node:crypto';
import type { StoreAdapter } from './uploadRetryQueue';
import type { UploadResult } from './uploader';
import { applyEiCompatShims } from './axilogParser';
import { CARRIED_PATHS } from './nativeCarrySet';

const gzip = promisify(zlib.gzip);
/**
 * Level 4, not zlib's default 6: on a 4 MB details file it compresses to 679 KB
 * in 20 ms against 607 KB in 40 ms (27 MB: 4.7 MB in 136 ms vs 4.3 MB in
 * 324 ms). The work is on the thread pool either way, but it is awaited before
 * the index entry is saved, so it adds to every ingest's latency.
 */
const GZIP_LEVEL = 4;
const gunzip = promisify(zlib.gunzip);

// ─── Extended adapter (needed for store.delete in clearDpsReportCache) ────────

export interface CacheStoreAdapter extends StoreAdapter {
    delete(key: string): void;
}

// ─── Types ────────────────────────────────────────────────────────────────────

export type DpsReportCacheEntry = {
    hash: string;
    createdAt: number;
    result: UploadResult;
    detailsPath?: string | null;
    detailsCachedAt?: number | null;
    detailsSchemaVersion?: number | null;
    /**
     * The axilog version that produced `detailsPath`, or absent on an entry
     * written before this was stamped. Informational; freshness is decided by
     * {@link DpsReportCacheEntry.parseKey}, which includes it.
     */
    parserVersion?: string | null;
    /**
     * {@link buildDetailsParseKey} for the parse behind `detailsPath`. With the
     * file hash (the index key) it identifies the parse exactly: when it no
     * longer matches the current key, a fresh parse would differ. Absent on
     * entries written before it was stamped, which therefore count as stale.
     */
    parseKey?: string | null;
};

// ─── Constants ────────────────────────────────────────────────────────────────

export const DPS_REPORT_CACHE_KEY = 'dpsReportCacheIndex';

/**
 * Upper bound on the details files kept on disk. Past it, the least recently
 * used files are deleted (see {@link enforceDpsReportCacheDiskBudget}); an
 * evicted log costs one re-parse the next time it is needed.
 *
 * Details used to expire 24 h after they were written, which re-parsed every
 * log re-ingested the next day even though nothing about the parse had
 * changed — and still never deleted a file whose log was not re-ingested.
 * Freshness is now the parse key and size is bounded here instead.
 */
export const DPS_REPORT_DETAILS_CACHE_MAX_BYTES = 1024 * 1024 * 1024;

/** File suffix of details written by this build: gzipped JSON. */
export const DETAILS_FILE_SUFFIX = '.json.gz';

/**
 * Increment this when the pruned-details schema changes in a way that makes
 * old cached files incompatible (e.g. new fields preserved in pruning).
 * Part of {@link buildDetailsParseKey}, so entries written with an older
 * version are treated as stale and re-parsed.
 *
 * History:
 *   1 → 2: target combatReplayData.positions now preserved (enemy replay data)
 */
export const DETAILS_SCHEMA_VERSION = 2;

/**
 * What a cached details file depends on besides the log itself, as one
 * comparable string. Together with the file hash it is the cache key: an entry
 * whose stamped key differs from the current one would parse differently now,
 * so it is re-parsed rather than served.
 *
 * - `parserVersion`: the axilog package version. Any change invalidates, which
 *   subsumes the old `MIN_PARSER_VERSION` floor (1.9.0 cc/strips lanes, 1.12.0
 *   minion casts, 1.17.0 Revenant modifiers, 1.18.0 boon sources): a parse
 *   from an older axilog can never carry what a newer one added.
 * - `parseOptions`: the axilog `ParseOptions` the parse ran with
 *   (`mapParserSettingsToAxilogOptions`), so toggling timeline arrays or
 *   damage modifiers re-parses instead of serving a copy with/without them.
 * - `pruneOptions`: `pruneDetailsForStats` options; coarse mode drops replay
 *   positions that cannot be pruned back in.
 * - {@link DETAILS_SCHEMA_VERSION}: our own pruning shape.
 * - `carriedPaths`: the native carry set (`CARRIED_PATHS`). A unit that starts
 *   carrying a new block without an axilog bump would otherwise be served old
 *   cached details that lack it, and its readers would read the block as
 *   absent. Order-insensitive. Tests pass it explicitly; callers omit it.
 */
export interface DetailsParseKeyInput {
    parserVersion: string | null | undefined;
    parseOptions?: Record<string, unknown> | null;
    pruneOptions?: { keepReplayPositions?: boolean } | null;
    carriedPaths?: readonly string[];
}

const stableOptions = (options: Record<string, unknown> | null | undefined): string =>
    Object.keys(options ?? {})
        .sort()
        .map((key) => `${key}:${JSON.stringify((options as Record<string, unknown>)[key])}`)
        .join(',');

export const buildDetailsParseKey = ({
    parserVersion, parseOptions, pruneOptions, carriedPaths = CARRIED_PATHS,
}: DetailsParseKeyInput): string => [
    `axilog=${parserVersion || 'unknown'}`,
    `schema=${DETAILS_SCHEMA_VERSION}`,
    `parse=${stableOptions(parseOptions)}`,
    // pruneDetailsForStats keeps positions unless told otherwise.
    `keepReplayPositions=${pruneOptions?.keepReplayPositions !== false}`,
    `carry=${[...carriedPaths].sort().join(',')}`,
].join(';');

/**
 * Whether an entry's details came from the parse `currentParseKey` describes.
 * An unstamped entry predates the key, so what produced it is unknowable and
 * it counts as stale: the cost of being wrong is one re-parse, which stamps it.
 */
export const detailsParseKeyIsCurrent = (
    entry: Pick<DpsReportCacheEntry, 'parseKey'> | null | undefined,
    currentParseKey: string,
): boolean => Boolean(entry?.parseKey) && entry!.parseKey === currentParseKey;

// ─── Details file encoding ────────────────────────────────────────────────────

/**
 * Read a details file: gzipped JSON (`.json.gz`, written by this build) or the
 * plain `.json` older builds wrote. Decompression runs on libuv's thread pool;
 * only the final `JSON.parse` runs on the calling thread (see the note on
 * {@link readCachedDetailsFile} for why that stays put).
 */
export const readDetailsFile = async (detailsPath: string): Promise<any> => {
    const raw = await fs.promises.readFile(detailsPath);
    const text = detailsPath.endsWith('.gz') ? (await gunzip(raw)).toString('utf8') : raw.toString('utf8');
    return JSON.parse(text);
};

/**
 * Write `jsonDetails` gzipped to `<cacheDir>/<hash>.json.gz`, via a temp file
 * and a rename so a concurrent reader never sees half a file (a truncated gzip
 * fails to read, and a failed read drops the entry's details).
 */
const writeDetailsFile = async (cacheDir: string, hash: string, jsonDetails: any): Promise<string> => {
    const detailsPath = path.join(cacheDir, `${hash}${DETAILS_FILE_SUFFIX}`);
    const tmpPath = `${detailsPath}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
    const compressed = await gzip(Buffer.from(JSON.stringify(jsonDetails), 'utf8'), { level: GZIP_LEVEL });
    try {
        await fs.promises.writeFile(tmpPath, compressed);
        await fs.promises.rename(tmpPath, detailsPath);
    } catch (err) {
        await fs.promises.unlink(tmpPath).catch(() => undefined);
        throw err;
    }
    return detailsPath;
};

/** Mark a details file as just used, for {@link enforceDpsReportCacheDiskBudget}'s LRU order. */
const touchDetailsFile = (detailsPath: string) => {
    const now = new Date();
    fs.promises.utimes(detailsPath, now, now).catch(() => undefined);
};

/** Delete a details file that a newer write for the same hash has superseded. */
const unlinkSupersededDetails = (previousPath: string | null | undefined, currentPath: string | null | undefined) => {
    if (!previousPath || previousPath === currentPath) return;
    fs.promises.unlink(previousPath).catch(() => undefined);
};

// ─── Pure helpers (no store I/O) ──────────────────────────────────────────────

/**
 * Compute the SHA-256 hash of a file. Pure async I/O — no store, no Electron.
 */
export const computeFileHash = (filePath: string): Promise<string> => {
    return new Promise((resolve, reject) => {
        const hash = createHash('sha256');
        const stream = fs.createReadStream(filePath);
        stream.on('data', (chunk) => hash.update(chunk));
        stream.on('error', reject);
        stream.on('end', () => resolve(hash.digest('hex')));
    });
};

/**
 * Remove a single cache entry — deletes its details file and drops the key.
 * Mutates `index` in place. Pure (no store I/O).
 */
export const removeDpsReportCacheEntry = (index: Record<string, DpsReportCacheEntry>, key: string) => {
    const entry = index[key];
    if (entry?.detailsPath) {
        try {
            fs.unlinkSync(entry.detailsPath);
        } catch {
            // Ignore cache cleanup errors.
        }
    }
    delete index[key];
};

/**
 * The full prune sweep stats every entry's details file on disk (fs.existsSync
 * per entry) and a changed index triggers a synchronous rewrite of the whole
 * electron-store config — far too expensive to run on every upload during bulk
 * ingestion (it runs on the main process thread that serves all IPC).
 *
 * Stale detailsPath entries are individually self-healing: loadDpsReportCacheEntry
 * already nulls the path when the file read fails. The sweep is pure housekeeping,
 * so it runs at most once per interval.
 */
const PRUNE_SWEEP_INTERVAL_MS = 10 * 60 * 1000;
let lastPruneSweepAt = 0;

/** Test hook — reset the prune throttle so sweeps run again immediately. */
export const resetDpsReportCachePruneThrottle = () => {
    lastPruneSweepAt = 0;
};

const shouldRunPruneSweep = (): boolean => {
    const now = Date.now();
    if (now - lastPruneSweepAt < PRUNE_SWEEP_INTERVAL_MS) return false;
    lastPruneSweepAt = now;
    return true;
};

/**
 * Sweep an in-memory index for invalid or stale-file entries.
 * Mutates `index` in place. Returns `true` if any changes were made.
 * Pure (no store I/O).
 */
export const pruneDpsReportCacheIndex = (index: Record<string, DpsReportCacheEntry>): boolean => {
    let changed = false;

    Object.keys(index).forEach((key) => {
        const entry = index[key];
        if (!entry || typeof entry.createdAt !== 'number' || !entry.result?.permalink) {
            console.log(`[Cache] Removing invalid cache entry for ${key}.`);
            removeDpsReportCacheEntry(index, key);
            changed = true;
            return;
        }
        if (entry.detailsPath && !fs.existsSync(entry.detailsPath)) {
            console.log(`[Cache] Cache details missing for ${key}; will refetch JSON.`);
            entry.detailsPath = null;
            entry.detailsCachedAt = null;
            changed = true;
        }
    });

    return changed;
};

// ─── Index serialization ──────────────────────────────────────────────────────

/**
 * Serialises every read-modify-write of the cache index.
 *
 * The index is one store key holding every entry, so "add one entry" is really
 * "read the whole map, mutate it, write the whole map back". Bulk ingestion
 * runs `processLogFile` with several workers, and each one `await`s a
 * multi-megabyte details write in the middle of that sequence — so two workers
 * routinely read the same snapshot and the second one's write erases the
 * first's entry. The lost entry's `detailsPath` is gone for good: the details
 * file is still on disk, but nothing points at it, so `readCachedDetailsFile`
 * returns null, `get-log-details` answers "Details not found", and the log
 * lands in the coverage banner as "could not be read back from the cache".
 *
 * That is why mutators take this lock AND re-read the index inside it. Holding
 * a snapshot across an `await` is the bug; the lock only helps if the read
 * happens after every suspension point.
 */
let cacheIndexLock: Promise<void> = Promise.resolve();

export const withDpsReportCacheIndexLock = <T>(fn: () => T | Promise<T>): Promise<T> => {
    const run = cacheIndexLock.then(fn, fn);
    cacheIndexLock = run.then(() => undefined, () => undefined);
    return run;
};

// ─── Store I/O ────────────────────────────────────────────────────────────────

export const loadDpsReportCacheIndex = (store: StoreAdapter): Record<string, DpsReportCacheEntry> => {
    const raw = store.get(DPS_REPORT_CACHE_KEY, {});
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return raw as Record<string, DpsReportCacheEntry>;
};

export const saveDpsReportCacheIndex = (
    store: StoreAdapter,
    index: Record<string, DpsReportCacheEntry>
): void => {
    store.set(DPS_REPORT_CACHE_KEY, index);
};

/**
 * Delete the cache index and remove all cached files from disk.
 * Reports progress via the optional `onProgress` callback.
 */
export const clearDpsReportCache = (
    store: CacheStoreAdapter,
    getCacheDir: () => string,
    getLegacyCacheDir: () => string,
    onProgress?: (data: { stage?: string; message?: string; progress?: number; current?: number; total?: number }) => void
) => {
    onProgress?.({ stage: 'start', message: 'Preparing cache cleanup…', progress: 0 });
    const index = loadDpsReportCacheIndex(store);
    const clearedEntries = Object.keys(index).length;
    store.delete(DPS_REPORT_CACHE_KEY);
    onProgress?.({ stage: 'index', message: 'Cache index cleared.', progress: 20, current: 0, total: 0 });

    const cacheDirs = [getCacheDir(), getLegacyCacheDir()];
    try {
        const existingDirs = cacheDirs.filter((dir) => fs.existsSync(dir));
        const entriesByDir = existingDirs.map((dir) => ({ dir, entries: fs.readdirSync(dir) }));
        const total = entriesByDir.reduce((sum, item) => sum + item.entries.length, 0);
        let current = 0;
        entriesByDir.forEach(({ dir, entries }) => {
            entries.forEach((entry) => {
                fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
                current += 1;
                const progress = total > 0 ? 20 + Math.round((current / total) * 75) : 95;
                onProgress?.({
                    stage: 'files',
                    message: `Removing cached files (${current}/${total})…`,
                    progress,
                    current,
                    total
                });
            });
            fs.rmSync(dir, { recursive: true, force: true });
        });
    } catch (err: any) {
        console.warn('[Main] Failed to remove dps.report cache directory:', err?.message || err);
        return { success: false, clearedEntries, error: 'Failed to remove cache directory.' };
    }

    onProgress?.({ stage: 'done', message: 'Cache cleared.', progress: 100 });
    return { success: true, clearedEntries };
};

export const invalidateDpsReportCacheEntry = (store: StoreAdapter, hash: string, reason: string) => {
    if (!hash) return;
    const index = loadDpsReportCacheIndex(store);
    if (!index[hash]) return;
    console.log(`[Cache] Invalidating ${hash} (${reason}).`);
    removeDpsReportCacheEntry(index, hash);
    saveDpsReportCacheIndex(store, index);
};

/**
 * Load an entry and, when they are still current, its details.
 *
 * `currentParseKey` is {@link buildDetailsParseKey} for the parse a cache miss
 * would run now. Details stamped with a different key (or none) are not read
 * at all — they would be thrown away for a re-parse anyway — and come back as
 * `jsonDetails: null` with `detailsStale: true`. The file is left in place:
 * the re-parse overwrites it, and until then {@link readCachedDetailsFile}
 * may still need it. Omitting `currentParseKey` skips the check.
 */
export const loadDpsReportCacheEntry = async (store: StoreAdapter, hash: string, currentParseKey?: string) => {
    const prunedIndex = await withDpsReportCacheIndexLock(() => {
        const index = loadDpsReportCacheIndex(store);
        if (shouldRunPruneSweep() && pruneDpsReportCacheIndex(index)) {
            saveDpsReportCacheIndex(store, index);
        }
        return index;
    });

    const entry = prunedIndex[hash];
    if (!entry) return null;

    let jsonDetails: any | null = null;
    /** Applied to a freshly re-read index, never to the snapshot above. */
    let invalidateDetails = false;
    const detailsStale = Boolean(entry.detailsPath)
        && currentParseKey !== undefined
        && !detailsParseKeyIsCurrent(entry, currentParseKey);
    if (entry.detailsPath && !detailsStale) {
        try {
            // Re-shimmed for the same reason as readCachedDetailsFile: without
            // the old 24 h expiry a cached file can outlive the build that
            // wrote it, and the shims are app code, not part of the parse key.
            jsonDetails = applyEiCompatShims(await readDetailsFile(entry.detailsPath), entry.detailsPath);
            touchDetailsFile(entry.detailsPath);
        } catch {
            jsonDetails = null;
            entry.detailsPath = null;
            entry.detailsCachedAt = null;
            invalidateDetails = true;
        }
    }
    if (invalidateDetails) {
        await withDpsReportCacheIndexLock(() => {
            const fresh = loadDpsReportCacheIndex(store);
            const current = fresh[hash];
            if (!current) return;
            current.detailsPath = null;
            current.detailsCachedAt = null;
            fresh[hash] = current;
            saveDpsReportCacheIndex(store, fresh);
        });
    }

    return { entry, jsonDetails, detailsStale };
};

export const saveDpsReportCacheEntry = async (
    store: StoreAdapter,
    getCacheDir: () => string,
    hash: string,
    result: UploadResult,
    jsonDetails: any | null,
    parserVersion?: string | null,
    parseKey?: string | null
) => {
    const cacheDir = getCacheDir();
    try {
        fs.mkdirSync(cacheDir, { recursive: true });
    } catch {
        // Cache directory creation failures should not block uploads.
    }

    const entry: DpsReportCacheEntry = {
        hash,
        createdAt: Date.now(),
        result,
        detailsPath: null,
        detailsCachedAt: null,
        detailsSchemaVersion: DETAILS_SCHEMA_VERSION,
        parserVersion: parserVersion ?? null,
        parseKey: null,
    };

    // The details file is keyed by hash, so no two concurrent callers can
    // collide on it — only the index needs the lock, and it is taken after
    // this write rather than across it.
    if (jsonDetails) {
        try {
            entry.detailsPath = await writeDetailsFile(cacheDir, hash, jsonDetails);
            entry.detailsCachedAt = Date.now();
            entry.parseKey = parseKey ?? null;
        } catch {
            entry.detailsPath = null;
            entry.detailsCachedAt = null;
        }
    }

    let superseded: string | null | undefined = null;
    await withDpsReportCacheIndexLock(() => {
        const index = loadDpsReportCacheIndex(store);
        superseded = index[hash]?.detailsPath;
        index[hash] = entry;
        if (shouldRunPruneSweep()) pruneDpsReportCacheIndex(index);
        saveDpsReportCacheIndex(store, index);
    });
    if (entry.detailsPath) unlinkSupersededDetails(superseded, entry.detailsPath);
    scheduleDiskBudgetSweep(store, getCacheDir);
};

export const updateDpsReportCacheDetails = async (
    store: StoreAdapter,
    getCacheDir: () => string,
    hash: string,
    jsonDetails: any,
    parserVersion?: string | null,
    parseKey?: string | null
) => {
    const cacheDir = getCacheDir();
    try {
        fs.mkdirSync(cacheDir, { recursive: true });
    } catch {
        return;
    }

    if (!loadDpsReportCacheIndex(store)[hash]) return;

    let detailsPath: string;
    try {
        detailsPath = await writeDetailsFile(cacheDir, hash, jsonDetails);
    } catch {
        return; // Ignore cache write errors.
    }
    // Re-read inside the lock: the snapshot taken before the write above is
    // stale by now, and writing it back would drop every entry a concurrent
    // ingest added in the meantime.
    let superseded: string | null | undefined = null;
    await withDpsReportCacheIndexLock(() => {
        const index = loadDpsReportCacheIndex(store);
        const entry = index[hash];
        if (!entry) return;
        superseded = entry.detailsPath;
        entry.detailsPath = detailsPath;
        entry.detailsCachedAt = Date.now();
        entry.detailsSchemaVersion = DETAILS_SCHEMA_VERSION;
        // Follow the details, not the entry: this path replaces the file an
        // older parser wrote, so the stamps have to move with it.
        entry.parserVersion = parserVersion ?? null;
        entry.parseKey = parseKey ?? null;
        index[hash] = entry;
        saveDpsReportCacheIndex(store, index);
    });
    // A `.json` from an older build is replaced by this `.json.gz`.
    unlinkSupersededDetails(superseded, detailsPath);
    scheduleDiskBudgetSweep(store, getCacheDir);
};

/**
 * Read a cached details file straight off disk, whatever its parse key.
 *
 * This is the rehydration path, not the upload path. `loadDpsReportCacheEntry`
 * skips details whose parse key is no longer current so the upload path
 * re-parses them — correct when a fresher copy can be obtained, wrong here,
 * where the alternative to a stale copy is no fight at all (or a re-parse the
 * caller does itself). Callers only reach this after the in-memory cache has
 * missed, so an older parse still beats an empty row. Never mutates the index.
 *
 * The EI compat shims are re-applied on the way out. They run once, at parse
 * time, so a details file written before a given shim existed keeps the
 * un-shimmed spelling for as long as it sits in the cache — and this is the
 * only path back out of that cache. The leading-colon strip is what surfaced
 * it: a log cached before that shim rehydrates as `:Name.1234` while a freshly
 * parsed one is `Name.1234`, and the ~30 sites that read `account` straight off
 * a player or entity then render one person as two. The shims are idempotent
 * and fill only absent fields, so re-running them costs a walk of `players[]`
 * and heals every future shim addition the same way.
 *
 * The read and the gunzip are asynchronous (libuv thread pool); the
 * `JSON.parse` stays on the calling thread on purpose. The caller needs the
 * object here — for the in-memory cache and for the IPC reply — and handing a
 * parsed object back from a worker costs the receiving thread a structured
 * clone deserialize, which measured 1.2–2.8x slower than the `JSON.parse` it
 * would replace (29 ms vs 10 ms on a 3 MB details file, 303 ms vs 109 ms on
 * 27 MB).
 */
export const readCachedDetailsFile = async (store: StoreAdapter, hash: string): Promise<any | null> => {
    if (!hash) return null;
    const index = loadDpsReportCacheIndex(store);
    const detailsPath = index[hash]?.detailsPath;
    if (!detailsPath) return null;
    try {
        const details = stampDetailsParseKey(
            applyEiCompatShims(await readDetailsFile(detailsPath), detailsPath),
            index[hash]?.parseKey
        );
        touchDetailsFile(detailsPath);
        return details;
    } catch {
        return null;
    }
};

// ─── Disk budget (LRU eviction) ───────────────────────────────────────────────

/** Temp/orphan files older than this are swept; younger ones may be mid-write. */
const ORPHAN_GRACE_MS = 60 * 60 * 1000;
const DISK_BUDGET_SWEEP_INTERVAL_MS = 10 * 60 * 1000;
let lastDiskBudgetSweepAt = 0;
let diskBudgetSweepRunning = false;

/**
 * Test hook — set when the last disk budget sweep ran. The default lets the
 * next write sweep again; `Date.now()` holds the automatic sweep off.
 */
export const resetDpsReportCacheDiskBudgetThrottle = (lastSweepAt = 0) => {
    lastDiskBudgetSweepAt = lastSweepAt;
};

/**
 * Keep the details directory under `maxBytes`, deleting least recently used
 * files first. Recency is the file's mtime, which every write sets and every
 * read bumps (`touchDetailsFile`) — so the LRU order costs no index writes.
 *
 * Files no index entry points at (a `.json` an older build wrote and a newer
 * write superseded, a temp file a crash left behind) are deleted outright
 * once they are older than {@link ORPHAN_GRACE_MS}. Entries whose file is
 * evicted keep their permalink; only their `detailsPath` is cleared, which is
 * the same state a missing file already self-heals to (re-parse on demand).
 *
 * All filesystem work is asynchronous; the index is touched once, under the
 * lock, and only if an evicted file was referenced.
 */
export const enforceDpsReportCacheDiskBudget = async (
    store: StoreAdapter,
    getCacheDir: () => string,
    maxBytes: number = DPS_REPORT_DETAILS_CACHE_MAX_BYTES
): Promise<{ evictedFiles: number; evictedBytes: number; totalBytes: number }> => {
    const cacheDir = getCacheDir();
    let names: string[];
    try {
        names = await fs.promises.readdir(cacheDir);
    } catch {
        return { evictedFiles: 0, evictedBytes: 0, totalBytes: 0 };
    }
    const referenced = new Set(
        Object.values(loadDpsReportCacheIndex(store))
            .map((entry) => entry?.detailsPath)
            .filter((p): p is string => Boolean(p))
            .map((p) => path.resolve(p))
    );
    const files: Array<{ filePath: string; size: number; mtimeMs: number; orphan: boolean }> = [];
    for (const name of names) {
        const filePath = path.resolve(cacheDir, name);
        try {
            const stats = await fs.promises.stat(filePath);
            if (!stats.isFile()) continue;
            files.push({ filePath, size: stats.size, mtimeMs: stats.mtimeMs, orphan: !referenced.has(filePath) });
        } catch {
            // Vanished between readdir and stat.
        }
    }

    const now = Date.now();
    let totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    let evictedFiles = 0;
    let evictedBytes = 0;
    const evictedPaths = new Set<string>();
    const evict = async (file: { filePath: string; size: number }) => {
        try {
            await fs.promises.unlink(file.filePath);
        } catch {
            return;
        }
        evictedPaths.add(file.filePath);
        evictedFiles += 1;
        evictedBytes += file.size;
        totalBytes -= file.size;
    };

    for (const file of files) {
        if (file.orphan && now - file.mtimeMs > ORPHAN_GRACE_MS) await evict(file);
    }
    if (totalBytes > maxBytes) {
        const byAge = files
            .filter((file) => !evictedPaths.has(file.filePath) && !(file.orphan && now - file.mtimeMs <= ORPHAN_GRACE_MS))
            .sort((a, b) => a.mtimeMs - b.mtimeMs);
        for (const file of byAge) {
            if (totalBytes <= maxBytes) break;
            await evict(file);
        }
    }

    if (evictedPaths.size > 0) {
        await withDpsReportCacheIndexLock(() => {
            const index = loadDpsReportCacheIndex(store);
            let changed = false;
            for (const entry of Object.values(index)) {
                if (entry?.detailsPath && evictedPaths.has(path.resolve(entry.detailsPath))) {
                    entry.detailsPath = null;
                    entry.detailsCachedAt = null;
                    changed = true;
                }
            }
            if (changed) saveDpsReportCacheIndex(store, index);
        });
        console.log(`[Cache] Evicted ${evictedFiles} details file(s) (${(evictedBytes / 1024 / 1024).toFixed(1)} MB); ${(totalBytes / 1024 / 1024).toFixed(1)} MB remain.`);
    }
    return { evictedFiles, evictedBytes, totalBytes };
};

/** Fire-and-forget, throttled {@link enforceDpsReportCacheDiskBudget} after a write. */
const scheduleDiskBudgetSweep = (store: StoreAdapter, getCacheDir: () => string) => {
    const now = Date.now();
    if (diskBudgetSweepRunning || now - lastDiskBudgetSweepAt < DISK_BUDGET_SWEEP_INTERVAL_MS) return;
    lastDiskBudgetSweepAt = now;
    diskBudgetSweepRunning = true;
    enforceDpsReportCacheDiskBudget(store, getCacheDir)
        .catch((err) => console.warn('[Cache] Disk budget sweep failed:', err?.message || err))
        .finally(() => { diskBudgetSweepRunning = false; });
};
