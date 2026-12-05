import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DetailsCache } from '../DetailsCache';
import { DETAILS_CACHE_SCHEMA_VERSION } from '../detailsCacheSchema';

// In-memory idb-keyval stand-in — tests should not touch real IndexedDB, but
// they do need to read back what was written (the manifest in particular).
const store = new Map<string, any>();
const installStore = (): void => {
    const idb = idbMocks();
    idb.get.mockReset().mockImplementation(async (key: string) => store.get(key));
    idb.set.mockReset().mockImplementation(async (key: string, value: any) => { store.set(key, structuredClone(value)); });
    idb.del.mockReset().mockImplementation(async (key: string) => { store.delete(key); });
    idb.keys.mockReset().mockImplementation(async () => [...store.keys()]);
};
const idbMocks = () => mocks;
const mocks = vi.hoisted(() => ({
    get: vi.fn(),
    set: vi.fn(),
    del: vi.fn(),
    keys: vi.fn(),
}));
vi.mock('idb-keyval', () => mocks);

const mockFetcher = vi.fn().mockResolvedValue(null);

describe('DetailsCache', () => {
    let cache: DetailsCache;

    beforeEach(() => {
        vi.clearAllMocks();
        store.clear();
        installStore();
        mockFetcher.mockReset().mockResolvedValue(null);
        cache = new DetailsCache({ lruCapacity: 3, fetchDetails: mockFetcher });
    });

    describe('memory LRU', () => {
        it('peek returns undefined for unknown key', () => {
            expect(cache.peek('unknown')).toBeUndefined();
        });

        it('peek returns value after put', async () => {
            await cache.put('log-1', { players: [] } as any);
            expect(cache.peek('log-1')).toEqual({ players: [] });
        });

        it('evicts oldest entry when capacity exceeded', async () => {
            await cache.put('a', { id: 'a' } as any);
            await cache.put('b', { id: 'b' } as any);
            await cache.put('c', { id: 'c' } as any);
            await cache.put('d', { id: 'd' } as any);
            expect(cache.peek('a')).toBeUndefined();
            expect(cache.peek('d')).toEqual({ id: 'd' });
            expect(cache.memorySize).toBe(3);
        });

        it('accessing a key promotes it in LRU order', async () => {
            await cache.put('a', { id: 'a' } as any);
            await cache.put('b', { id: 'b' } as any);
            await cache.put('c', { id: 'c' } as any);
            await cache.get('a');
            await cache.put('d', { id: 'd' } as any);
            expect(cache.peek('a')).toEqual({ id: 'a' });
            expect(cache.peek('b')).toBeUndefined();
        });

        it('evict removes from memory only', async () => {
            const { del } = await import('idb-keyval');
            await cache.put('log-1', { players: [] } as any);
            cache.evict('log-1');
            expect(cache.peek('log-1')).toBeUndefined();
            expect(del).not.toHaveBeenCalled();
        });

        it('memorySize reflects current LRU count', async () => {
            expect(cache.memorySize).toBe(0);
            await cache.put('a', { id: 'a' } as any);
            expect(cache.memorySize).toBe(1);
            await cache.put('b', { id: 'b' } as any);
            expect(cache.memorySize).toBe(2);
        });
    });

    describe('IndexedDB tier', () => {
        it('get reads from IndexedDB on LRU miss', async () => {
            const { get: idbGetMock } = await import('idb-keyval');
            (idbGetMock as any).mockResolvedValueOnce({
                schemaVersion: DETAILS_CACHE_SCHEMA_VERSION,
                details: { id: 'from-idb' },
                storedAt: Date.now(),
            });
            const result = await cache.get('log-1');
            expect(result).toEqual({ id: 'from-idb' });
            expect(cache.peek('log-1')).toEqual({ id: 'from-idb' });
        });

        it('ignores IndexedDB entries with wrong schemaVersion', async () => {
            const { get: idbGetMock } = await import('idb-keyval');
            (idbGetMock as any).mockResolvedValueOnce({
                schemaVersion: 999,
                details: { id: 'stale' },
                storedAt: Date.now(),
            });
            mockFetcher.mockResolvedValueOnce({ id: 'fresh' });
            const result = await cache.get('log-1');
            expect(result).toEqual({ id: 'fresh' });
        });

        it('put writes to IndexedDB', async () => {
            const { set: idbSetMock } = await import('idb-keyval');
            await cache.put('log-1', { id: 'written' });
            expect(idbSetMock).toHaveBeenCalledWith(
                'details:log-1',
                expect.objectContaining({ schemaVersion: DETAILS_CACHE_SCHEMA_VERSION, details: { id: 'written' } })
            );
        });

        it('purge removes from both memory and IndexedDB', async () => {
            const { del: idbDelMock } = await import('idb-keyval');
            await cache.put('log-1', { id: 'data' });
            await cache.purge('log-1');
            expect(cache.peek('log-1')).toBeUndefined();
            expect(idbDelMock).toHaveBeenCalledWith('details:log-1');
        });
    });

    describe('IPC fallback', () => {
        it('calls fetchDetails on full cache miss', async () => {
            mockFetcher.mockResolvedValueOnce({ id: 'from-ipc' });
            const result = await cache.get('log-1');
            expect(mockFetcher).toHaveBeenCalledWith('log-1');
            expect(result).toEqual({ id: 'from-ipc' });
            expect(cache.peek('log-1')).toEqual({ id: 'from-ipc' });
        });

        it('returns null when fetcher returns null', async () => {
            mockFetcher.mockResolvedValueOnce(null);
            const result = await cache.get('log-1');
            expect(result).toBeNull();
            expect(cache.peek('log-1')).toBeUndefined();
        });

        it('handles IndexedDB error gracefully and falls through to IPC', async () => {
            const { get: idbGetMock } = await import('idb-keyval');
            (idbGetMock as any).mockRejectedValueOnce(new Error('IndexedDB blocked'));
            mockFetcher.mockResolvedValueOnce({ id: 'fallback' });
            const result = await cache.get('log-1');
            expect(result).toEqual({ id: 'fallback' });
        });

        it('deduplicates concurrent get() calls for the same logId', async () => {
            let resolveFirst!: (v: any) => void;
            mockFetcher.mockReturnValueOnce(new Promise((r) => { resolveFirst = r; }));
            const p1 = cache.get('log-1');
            const p2 = cache.get('log-1');
            resolveFirst({ id: 'shared' });
            const [r1, r2] = await Promise.all([p1, p2]);
            expect(r1).toEqual({ id: 'shared' });
            expect(r2).toEqual({ id: 'shared' });
            expect(mockFetcher).toHaveBeenCalledTimes(1);
        });
    });

    describe('putSync', () => {
        it('stores in memory immediately without awaiting IndexedDB', () => {
            cache.putSync('log-1', { id: 'sync' });
            expect(cache.peek('log-1')).toEqual({ id: 'sync' });
        });
    });

    describe('sweep', () => {
        const TTL = 7 * 24 * 60 * 60 * 1000;

        it('deletes entries older than TTL via manifest', async () => {
            const { get: idbGetMock, del: idbDelMock, keys: idbKeysMock, set: idbSetMock } = await import('idb-keyval');
            const manifest = { 'old-log': { storedAt: Date.now() - 8 * 24 * 60 * 60 * 1000, schemaVersion: DETAILS_CACHE_SCHEMA_VERSION } };
            (idbGetMock as any).mockResolvedValueOnce(manifest); // manifest read
            (idbKeysMock as any).mockResolvedValueOnce(['details:old-log']); // keys for orphan check
            const result = await cache.sweep(TTL);
            expect(idbDelMock).toHaveBeenCalledWith('details:old-log');
            expect(result).toBe(1);
            expect(idbSetMock).toHaveBeenCalledWith('_details_manifest', expect.objectContaining({}));
        });

        it('keeps entries within TTL', async () => {
            const { get: idbGetMock, del: idbDelMock, keys: idbKeysMock } = await import('idb-keyval');
            const manifest = { 'fresh-log': { storedAt: Date.now() - 1 * 24 * 60 * 60 * 1000, schemaVersion: DETAILS_CACHE_SCHEMA_VERSION } };
            (idbGetMock as any).mockResolvedValueOnce(manifest);
            (idbKeysMock as any).mockResolvedValueOnce(['details:fresh-log']);
            await cache.sweep(TTL);
            expect(idbDelMock).not.toHaveBeenCalled();
        });

        it('deletes manifest entries with missing storedAt', async () => {
            const { get: idbGetMock, del: idbDelMock, keys: idbKeysMock } = await import('idb-keyval');
            const manifest = { 'no-ts': {} as any };
            (idbGetMock as any).mockResolvedValueOnce(manifest);
            (idbKeysMock as any).mockResolvedValueOnce(['details:no-ts']);
            await cache.sweep(TTL);
            expect(idbDelMock).toHaveBeenCalledWith('details:no-ts');
        });

        it('deletes entries with wrong schemaVersion', async () => {
            const { get: idbGetMock, del: idbDelMock, keys: idbKeysMock } = await import('idb-keyval');
            const manifest = { 'stale-schema': { storedAt: Date.now(), schemaVersion: 1 } };
            (idbGetMock as any).mockResolvedValueOnce(manifest);
            (idbKeysMock as any).mockResolvedValueOnce(['details:stale-schema']);
            await cache.sweep(TTL);
            expect(idbDelMock).toHaveBeenCalledWith('details:stale-schema');
        });

        it('evicts swept entries from memory LRU', async () => {
            const { get: idbGetMock, keys: idbKeysMock } = await import('idb-keyval');
            cache.putSync('old-log', { id: 'in-memory' });
            expect(cache.peek('old-log')).toEqual({ id: 'in-memory' });
            const manifest = { 'old-log': { storedAt: Date.now() - 8 * 24 * 60 * 60 * 1000, schemaVersion: DETAILS_CACHE_SCHEMA_VERSION } };
            (idbGetMock as any).mockResolvedValueOnce(manifest);
            (idbKeysMock as any).mockResolvedValueOnce(['details:old-log']);
            await cache.sweep(TTL);
            expect(cache.peek('old-log')).toBeUndefined();
        });

        it('deletes orphan detail keys not in manifest', async () => {
            const { get: idbGetMock, del: idbDelMock, keys: idbKeysMock } = await import('idb-keyval');
            (idbGetMock as any).mockResolvedValueOnce({}); // empty manifest
            (idbKeysMock as any).mockResolvedValueOnce(['details:orphan-log', 'other:key']);
            await cache.sweep(TTL);
            expect(idbDelMock).toHaveBeenCalledWith('details:orphan-log');
            expect(idbDelMock).not.toHaveBeenCalledWith('other:key');
        });

        it('handles IndexedDB errors gracefully', async () => {
            const { get: idbGetMock } = await import('idb-keyval');
            (idbGetMock as any).mockRejectedValueOnce(new Error('IDB unavailable'));
            await expect(cache.sweep(TTL)).resolves.toBe(0);
        });
    });

    describe('durableEntries', () => {
        const MANIFEST = '_details_manifest';

        it('records parse key and axilog coverage in the manifest on a durable write', async () => {
            await cache.putDurable('log-1', undefined, { players: [{}], axibridgeParseKey: 'K', native: { axilog: {} } });
            expect((await cache.durableEntries()).get('log-1')).toEqual({ parseKey: 'K', hasAxilog: true });
            expect(store.get(MANIFEST)['log-1']).toMatchObject({ parseKey: 'K', hasAxilog: true });
        });

        it('keeps every manifest entry when durable writes overlap', async () => {
            // A bulk import writes many logs at once, each under its id and its
            // path. Unserialized read-modify-writes of the manifest lost all but
            // the last few, which made every reopen a frame miss.
            await Promise.all(Array.from({ length: 6 }, (_, i) =>
                cache.putDurable(`log-${i}`, `/logs/log-${i}.zevtc`, { players: [{}], axibridgeParseKey: `K${i}` })
            ));
            const entries = await cache.durableEntries();
            expect(entries.size).toBe(12);
            for (let i = 0; i < 6; i++) {
                expect(entries.get(`log-${i}`)).toEqual({ parseKey: `K${i}`, hasAxilog: false });
                expect(entries.get(`/logs/log-${i}.zevtc`)).toEqual({ parseKey: `K${i}`, hasAxilog: false });
            }
        });

        it('reports an unstamped entry with parseKey null', async () => {
            await cache.putDurable('log-1', undefined, { players: [{}] });
            expect((await cache.durableEntries()).get('log-1')).toEqual({ parseKey: null, hasAxilog: false });
        });

        it('omits entries whose last durable write failed', async () => {
            const { set } = await import('idb-keyval');
            (set as any).mockRejectedValueOnce(new Error('QuotaExceededError'));
            await cache.putDurable('log-1', undefined, { players: [{}] });
            expect((await cache.durableEntries()).has('log-1')).toBe(false);
        });

        it('treats schema-2 manifest entries as absent', async () => {
            store.set(MANIFEST, { a: { schemaVersion: 2, storedAt: Date.now() } });
            expect((await cache.durableEntries()).has('a')).toBe(false);
        });

        it('treats manifest entries from before the fields existed as parseKey null, no axilog', async () => {
            store.set(MANIFEST, { a: { schemaVersion: DETAILS_CACHE_SCHEMA_VERSION, storedAt: Date.now() } });
            expect((await cache.durableEntries()).get('a')).toEqual({ parseKey: null, hasAxilog: false });
        });
    });

    /**
     * Callers use the result of a write to decide whether a log may be recorded
     * as cached, and that record is what lets the aggregation stream count the
     * log's fight. A write that reports success it did not have takes the fight
     * out of every total with nothing on screen to say so.
     */
    describe('durability reporting', () => {
        afterEach(async () => {
            const { set } = await import('idb-keyval');
            (set as any).mockReset();
            (set as any).mockResolvedValue(undefined);
        });

        it('reports a completed write as durable', async () => {
            await expect(cache.putSync('log-1', { players: [] })).resolves.toBe(true);
            await expect(cache.put('log-2', { players: [] })).resolves.toBe(true);
        });

        it('reports a rejected detail write as not durable', async () => {
            const { set } = await import('idb-keyval');
            (set as any).mockRejectedValueOnce(new Error('QuotaExceededError'));
            await expect(cache.putSync('log-1', { players: [] })).resolves.toBe(false);
            // The entry is still readable this session — that is exactly the
            // trap, and why the return value rather than peek decides.
            expect(cache.peek('log-1')).toEqual({ players: [] });
        });

        it('reports a rejected manifest write as not durable', async () => {
            // `sweep` deletes any detail key the manifest does not list, so a
            // blob whose manifest entry never landed is already condemned.
            const { set } = await import('idb-keyval');
            (set as any).mockResolvedValueOnce(undefined);
            (set as any).mockRejectedValueOnce(new Error('QuotaExceededError'));
            await expect(cache.putSync('log-1', { players: [] })).resolves.toBe(false);
        });

        it('putDurable writes both keys and demands both land', async () => {
            const { set } = await import('idb-keyval');
            await expect(cache.putDurable('log-1', '/a.zevtc', { players: [] })).resolves.toBe(true);
            expect(cache.peek('log-1')).toEqual({ players: [] });
            expect(cache.peek('/a.zevtc')).toEqual({ players: [] });

            (set as any).mockReset();
            (set as any).mockResolvedValue(undefined);
            (set as any).mockRejectedValueOnce(new Error('QuotaExceededError'));
            await expect(cache.putDurable('log-2', '/b.zevtc', { players: [] })).resolves.toBe(false);
        });

        it('putDurable writes one key when the id and the path coincide', async () => {
            const { set } = await import('idb-keyval');
            await cache.putDurable('/a.zevtc', '/a.zevtc', { players: [] });
            // One detail write plus its manifest update, not two of each.
            expect((set as any).mock.calls.filter((c: any[]) => c[0] === 'details:/a.zevtc')).toHaveLength(1);
        });

        it('remembers which keys have a failed write, and forgets on a later success', async () => {
            const { set } = await import('idb-keyval');
            expect(cache.isDurable('log-1')).toBe(true); // unknown keys are innocent
            (set as any).mockRejectedValueOnce(new Error('QuotaExceededError'));
            await cache.putSync('log-1', { players: [] });
            expect(cache.isDurable('log-1')).toBe(false);
            await cache.putSync('log-1', { players: [] });
            expect(cache.isDurable('log-1')).toBe(true);
        });

        it('putDurable refuses a write with no key to write under', async () => {
            await expect(cache.putDurable(undefined, undefined, { players: [] })).resolves.toBe(false);
        });
    });
});

describe('DetailsCache frame eviction', () => {
    let cache: DetailsCache;

    beforeEach(async () => {
        vi.clearAllMocks();
        store.clear();
        installStore();
        cache = new DetailsCache({ lruCapacity: 3, fetchDetails: vi.fn().mockResolvedValue(null) });
    });

    const frameKeys = () => [...store.keys()].filter((k) => k.startsWith('frame:'));
    const frameFor = async (id: string) => (await import('../FrameStore')).writeFrame(id, 'M', { a: 1 });

    it('sweep also deletes frames of swept details', async () => {
        await cache.put('old', { players: [] } as any);
        await cache.put('new', { players: [] } as any);
        const manifest = store.get('_details_manifest');
        manifest.old.storedAt = Date.now() - 10_000;
        store.set('_details_manifest', manifest);
        await frameFor('old');
        await frameFor('new');
        await cache.sweep(5_000);
        expect(frameKeys().filter((k) => k.endsWith(':old'))).toHaveLength(0);
        expect(frameKeys().filter((k) => k.endsWith(':new'))).toHaveLength(1);
    });

    it('sweep leaves frames intact when the manifest read fails', async () => {
        await frameFor('a');
        mocks.get.mockRejectedValue(new Error('idb down'));
        await cache.sweep(5_000);
        expect(frameKeys()).toHaveLength(1);
    });

    it('purge also deletes that log frames', async () => {
        await cache.put('log-1', { players: [] } as any);
        await frameFor('log-1');
        await frameFor('log-2');
        await cache.purge('log-1');
        expect(frameKeys().filter((k) => k.endsWith(':log-1'))).toHaveLength(0);
        expect(frameKeys().filter((k) => k.endsWith(':log-2'))).toHaveLength(1);
    });
});
