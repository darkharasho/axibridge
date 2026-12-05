import { get as idbGet, set as idbSet, del as idbDel, keys as idbKeys } from 'idb-keyval';

import { readDetailsParseKey } from '../../shared/detailsParseKey';
import { detailsHaveAxilogData } from '../stats/utils/axilogCoverage';
import { DETAILS_CACHE_SCHEMA_VERSION } from './detailsCacheSchema';
import { deleteFramesFor, sweepFrames } from './FrameStore';

const SCHEMA_VERSION = DETAILS_CACHE_SCHEMA_VERSION;
const IDB_PREFIX = 'details:';
const MANIFEST_KEY = '_details_manifest';

type IdbEntry = { schemaVersion: number; details: any; storedAt: number };
type ManifestEntry = { storedAt: number; schemaVersion: number; parseKey?: string | null; hasAxilog?: boolean };

/** What the manifest records about a durably stored details entry. */
export interface DurableDetailsEntry {
    parseKey: string | null;
    hasAxilog: boolean;
}
type Manifest = Record<string, ManifestEntry>;

// Every manifest change is a read-modify-write of one IndexedDB value. Left
// unserialized, overlapping writes (a bulk import, or one log stored under its
// id and its path) each read the same manifest and the last write wins, so
// most entries vanish: their details then look like orphans to `sweep` and
// their frames never hit. One queue for the module, as every instance shares
// the same key.
let manifestQueue: Promise<unknown> = Promise.resolve();
const withManifestLock = <T>(task: () => Promise<T>): Promise<T> => {
    const run = manifestQueue.then(task, task);
    manifestQueue = run.catch(() => undefined);
    return run;
};

export type DetailsFetcher = (logId: string) => Promise<any | null>;
export type DetailsResolver = (logId: string) => any | null;

export class DetailsCache {
    private lru = new Map<string, any>();
    private lruCapacity: number;
    private fetchDetails: DetailsFetcher;
    private resolveDetails: DetailsResolver | null;
    private inFlight = new Map<string, Promise<any | null>>();
    /** Keys whose most recent durable write was rejected. Their details may
     *  still be sitting in the LRU, which is exactly why this is tracked
     *  separately: memory residency says the entry is readable now, not that it
     *  will survive the next eviction. */
    private failedWrites = new Set<string>();

    constructor(options: { lruCapacity?: number; fetchDetails: DetailsFetcher; resolveDetails?: DetailsResolver }) {
        this.lruCapacity = options.lruCapacity ?? 5;
        this.fetchDetails = options.fetchDetails;
        this.resolveDetails = options.resolveDetails ?? null;
    }

    /** Synchronous — checks memory LRU (with promotion), then synchronous resolver if provided. */
    peek(logId: string): any | undefined {
        const cached = this.lru.get(logId);
        if (cached !== undefined) {
            // Promote to most-recently-used to prevent eviction by concurrent prefetch
            this.lru.delete(logId);
            this.lru.set(logId, cached);
            return cached;
        }
        if (this.resolveDetails) {
            const resolved = this.resolveDetails(logId);
            if (resolved) {
                this.lruSet(logId, resolved);
                return resolved;
            }
        }
        return undefined;
    }

    /** Async — checks LRU → IndexedDB only (no IPC fallback).
     *  Use for pre-warming during worker streaming where network fetches would block. */
    async getLocal(logId: string): Promise<any | null> {
        const memHit = this.lru.get(logId);
        if (memHit !== undefined) {
            this.lru.delete(logId);
            this.lru.set(logId, memHit);
            return memHit;
        }
        try {
            const entry = await idbGet<IdbEntry>(IDB_PREFIX + logId);
            if (entry && entry.schemaVersion === SCHEMA_VERSION && entry.details) {
                this.lruSet(logId, entry.details);
                return entry.details;
            }
        } catch {
            // IndexedDB unavailable
        }
        return null;
    }

    /** Ids whose details are durably in IndexedDB at the current schema.
     *  Reads only the manifest, never a detail blob, so asking about many logs
     *  costs one small read. `idbPut` writes the manifest entry after the blob
     *  and `sweep` removes both, so a listed id has a readable blob. */
    async durableIds(): Promise<Set<string>> {
        try {
            const manifest = await idbGet<Manifest>(MANIFEST_KEY) ?? {};
            return new Set(
                Object.entries(manifest)
                    .filter(([id, meta]) => meta?.schemaVersion === SCHEMA_VERSION && !this.failedWrites.has(id))
                    .map(([id]) => id),
            );
        } catch {
            return new Set();
        }
    }

    /** Like `durableIds`, with what the manifest recorded about each entry: the
     *  parse key its details came from and whether they carry axilog data.
     *  Entries written before those fields existed read as `null` / `false`. */
    async durableEntries(): Promise<Map<string, DurableDetailsEntry>> {
        const entries = new Map<string, DurableDetailsEntry>();
        try {
            const manifest = await idbGet<Manifest>(MANIFEST_KEY) ?? {};
            for (const [id, meta] of Object.entries(manifest)) {
                if (meta?.schemaVersion !== SCHEMA_VERSION || this.failedWrites.has(id)) continue;
                entries.set(id, { parseKey: meta.parseKey ?? null, hasAxilog: meta.hasAxilog === true });
            }
        } catch {
            // IndexedDB unavailable — nothing is known to be durable
        }
        return entries;
    }

    /** Async — checks LRU → IndexedDB → IPC fallback. */
    async get(logId: string): Promise<any | null> {
        // Tier 1: memory LRU
        const memHit = this.lru.get(logId);
        if (memHit !== undefined) {
            // Promote to most-recently-used
            this.lru.delete(logId);
            this.lru.set(logId, memHit);
            return memHit;
        }

        // Tier 2: IndexedDB
        try {
            const entry = await idbGet<IdbEntry>(IDB_PREFIX + logId);
            if (entry && entry.schemaVersion === SCHEMA_VERSION && entry.details) {
                this.lruSet(logId, entry.details);
                return entry.details;
            }
        } catch {
            // IndexedDB unavailable — fall through to IPC
        }

        // Tier 3: IPC fallback (deduplicate concurrent requests)
        const existing = this.inFlight.get(logId);
        if (existing) return existing;

        const promise = this.fetchDetails(logId).then((fetched) => {
            this.inFlight.delete(logId);
            if (fetched) {
                this.lruSet(logId, fetched);
                this.idbPut(logId, fetched);
            }
            return fetched;
        }).catch((err) => {
            this.inFlight.delete(logId);
            throw err;
        });
        this.inFlight.set(logId, promise);
        return promise;
    }

    /** Write-through — stores in both LRU and IndexedDB. Resolves false if the
     *  durable half did not land. */
    async put(logId: string, details: any): Promise<boolean> {
        this.lruSet(logId, details);
        return this.idbPut(logId, details);
    }

    /** Returns as soon as the memory LRU holds the entry — the IndexedDB write
     *  is not awaited. The returned promise reports whether that write landed
     *  and never rejects; callers that only need this session's LRU may ignore
     *  it. Anyone about to record the log as durably cached must not: the LRU
     *  holds a handful of entries and a report holds dozens, so a lost write
     *  means the log silently disappears from every aggregate once it is
     *  evicted. */
    putSync(logId: string, details: any): Promise<boolean> {
        this.lruSet(logId, details);
        return this.idbPut(logId, details);
    }

    /** Writes details under every key a reader might later ask for — the log's
     *  id, and its file path, because `logsForStats` entries can still carry
     *  the path-based id from before the real id was assigned — and reports
     *  whether all of them reached durable storage.
     *
     *  Only a true here licenses recording the log as cached. That claim tells
     *  the rest of the app the aggregation stream can read the log back at any
     *  time, and the memory LRU holds orders of magnitude fewer entries than a
     *  session holds logs, so IndexedDB is the only thing that can keep it.
     *  Claiming it on a write that never landed is how a 51-fight report came
     *  to publish totals over 45 of them without saying so. */
    async putDurable(logId: string | undefined, filePath: string | undefined, details: any): Promise<boolean> {
        const writes: Array<Promise<boolean>> = [];
        if (logId) writes.push(this.putSync(logId, details));
        if (filePath && filePath !== logId) writes.push(this.putSync(filePath, details));
        if (writes.length === 0) return false;
        const results = await Promise.all(writes);
        return results.every(Boolean);
    }

    /** Whether the last durable write under this key landed. Unknown keys count
     *  as durable — an entry read back out of IndexedDB is proof in itself, and
     *  only a write we watched fail is evidence against. */
    isDurable(logId: string): boolean {
        return !this.failedWrites.has(logId);
    }

    /** Memory LRU only — no IndexedDB. Use for hot-path pre-warming where
     *  structured clone cost is unacceptable (10-40MB objects). */
    putMemoryOnly(logId: string, details: any): void {
        this.lruSet(logId, details);
    }

    /** Evict from memory LRU only (IndexedDB retained). */
    evict(logId: string): void {
        this.lru.delete(logId);
    }

    /** Evict from both memory and IndexedDB. */
    async purge(logId: string): Promise<void> {
        this.lru.delete(logId);
        try {
            await idbDel(IDB_PREFIX + logId);
            await withManifestLock(async () => {
                const manifest = await idbGet<Manifest>(MANIFEST_KEY);
                if (manifest && logId in manifest) {
                    delete manifest[logId];
                    await idbSet(MANIFEST_KEY, manifest);
                }
            });
        } catch {
            // IndexedDB unavailable — memory eviction still succeeded
        }
        await deleteFramesFor(logId);
    }

    /** Delete all IndexedDB entries older than `ttlMs` or with a stale schema version.
     *  Uses a lightweight manifest to avoid deserializing full detail blobs.
     *  Also evicts matching keys from the in-memory LRU. Fire-and-forget safe. */
    sweep(ttlMs: number): Promise<number> {
        return withManifestLock(() => this.sweepLocked(ttlMs));
    }

    private async sweepLocked(ttlMs: number): Promise<number> {
        let deleted = 0;
        try {
            const manifest = await idbGet<Manifest>(MANIFEST_KEY) ?? {};
            const now = Date.now();
            const expiredKeys: string[] = [];
            for (const [key, meta] of Object.entries(manifest)) {
                if (
                    !meta ||
                    typeof meta.storedAt !== 'number' ||
                    now - meta.storedAt > ttlMs ||
                    meta.schemaVersion !== SCHEMA_VERSION
                ) {
                    expiredKeys.push(key);
                }
            }
            // Also find detail keys not in the manifest (legacy entries written before manifest existed)
            const allKeys = await idbKeys();
            const orphanKeys = allKeys.filter(
                (k): k is string =>
                    typeof k === 'string' &&
                    k.startsWith(IDB_PREFIX) &&
                    !(k.slice(IDB_PREFIX.length) in manifest)
            );
            const allExpired = [...expiredKeys.map((k) => IDB_PREFIX + k), ...orphanKeys];
            await Promise.all(
                allExpired.map(async (idbKey) => {
                    try {
                        await idbDel(idbKey);
                        const logId = idbKey.slice(IDB_PREFIX.length);
                        this.lru.delete(logId);
                        delete manifest[logId];
                        deleted++;
                    } catch {
                        // Individual delete failed — skip it
                    }
                })
            );
            if (deleted > 0) {
                await idbSet(MANIFEST_KEY, manifest).catch(() => {});
            }
            // Frames live exactly as long as their details. Only reached after a
            // successful manifest read: a failed read would give an empty live
            // set and delete every frame.
            const liveKeys = new Set(
                Object.entries(manifest)
                    .filter(([, meta]) => meta?.schemaVersion === SCHEMA_VERSION)
                    .map(([key]) => key),
            );
            await sweepFrames(liveKeys);
        } catch {
            // IndexedDB unavailable — nothing to sweep
        }
        return deleted;
    }

    /** Current memory LRU size. */
    get memorySize(): number {
        return this.lru.size;
    }

    private lruSet(logId: string, details: any): void {
        this.lru.delete(logId);
        this.lru.set(logId, details);
        if (this.lru.size > this.lruCapacity) {
            const oldest = this.lru.keys().next().value;
            if (oldest !== undefined) this.lru.delete(oldest);
        }
    }

    /** Resolves true only when both halves landed. A detail blob whose manifest
     *  entry failed to write is not durable either: `sweep` treats any key the
     *  manifest does not list as a legacy orphan and deletes it. */
    private idbPut(logId: string, details: any): Promise<boolean> {
        const now = Date.now();
        const entry: IdbEntry = {
            schemaVersion: SCHEMA_VERSION,
            details,
            storedAt: now,
        };
        return idbSet(IDB_PREFIX + logId, entry).then(() => withManifestLock(() => {
            // Update lightweight manifest for TTL sweep
            return idbGet<Manifest>(MANIFEST_KEY).then((manifest) => {
                const m = manifest ?? {};
                m[logId] = {
                    storedAt: now,
                    schemaVersion: SCHEMA_VERSION,
                    parseKey: readDetailsParseKey(details),
                    hasAxilog: detailsHaveAxilogData(details),
                };
                return idbSet(MANIFEST_KEY, m);
            });
        })).then(() => {
            this.failedWrites.delete(logId);
            return true;
        }).catch(() => {
            // IndexedDB write failed — the memory LRU still has it, but only
            // until it is evicted. The caller decides what that is worth.
            this.failedWrites.add(logId);
            return false;
        });
    }
}
