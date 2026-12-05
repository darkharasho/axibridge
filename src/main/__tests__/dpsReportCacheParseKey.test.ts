import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
    buildDetailsParseKey,
    detailsParseKeyIsCurrent,
    enforceDpsReportCacheDiskBudget,
    loadDpsReportCacheEntry,
    readCachedDetailsFile,
    saveDpsReportCacheEntry,
    updateDpsReportCacheDetails,
    resetDpsReportCachePruneThrottle,
    resetDpsReportCacheDiskBudgetThrottle,
    DETAILS_SCHEMA_VERSION,
    DPS_REPORT_CACHE_KEY,
} from '../dpsReportCache';
import { readDetailsParseKey } from '../../shared/detailsParseKey';
import { CARRIED_PATHS } from '../nativeCarrySet';

const makeStore = (initial: Record<string, any> = {}) => {
    const data: Record<string, any> = { ...initial };
    return {
        get: (key: string, fallback?: any) => (key in data ? data[key] : fallback),
        set: (key: string, value: any) => { data[key] = JSON.parse(JSON.stringify(value)); },
        data
    };
};

const AXILOG_OPTIONS = { replay: true, skillDamage: true, timeseries: true, rotation: true, modifiers: true };
const KEY = buildDetailsParseKey({ parserVersion: '1.18.0', parseOptions: AXILOG_OPTIONS, pruneOptions: { keepReplayPositions: true } });
const DETAILS = { fightName: 'Eternal Battlegrounds', players: [{ account: 'a.1234' }] };

let tmpDir: string;

beforeEach(() => {
    resetDpsReportCachePruneThrottle();
    // Keep the fire-and-forget sweep after each write out of these tests;
    // the budget tests below call it directly.
    resetDpsReportCacheDiskBudgetThrottle(Date.now());
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'axibridge-parsekey-'));
});

afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('buildDetailsParseKey', () => {
    it('does not depend on option key order', () => {
        const reordered = { modifiers: true, rotation: true, timeseries: true, skillDamage: true, replay: true };
        expect(buildDetailsParseKey({ parserVersion: '1.18.0', parseOptions: reordered, pruneOptions: { keepReplayPositions: true } })).toBe(KEY);
    });

    it('changes with the axilog version, the parse options, the prune options and the schema', () => {
        const variants = [
            buildDetailsParseKey({ parserVersion: '1.18.1', parseOptions: AXILOG_OPTIONS, pruneOptions: { keepReplayPositions: true } }),
            buildDetailsParseKey({ parserVersion: '1.18.0', parseOptions: { ...AXILOG_OPTIONS, timeseries: false }, pruneOptions: { keepReplayPositions: true } }),
            buildDetailsParseKey({ parserVersion: '1.18.0', parseOptions: { ...AXILOG_OPTIONS, modifiers: false }, pruneOptions: { keepReplayPositions: true } }),
            buildDetailsParseKey({ parserVersion: '1.18.0', parseOptions: AXILOG_OPTIONS, pruneOptions: { keepReplayPositions: false } }),
        ];
        for (const variant of variants) expect(variant).not.toBe(KEY);
        expect(new Set(variants).size).toBe(variants.length);
        expect(KEY).toContain(`schema=${DETAILS_SCHEMA_VERSION}`);
    });

    it('changes with the native carry set, so a cached parse missing newly carried blocks is re-parsed', () => {
        // Unit 6 added blocks.defenses/support/healing/cc.by_entity without an
        // axilog bump: a details file cached at the same axilog version lacks
        // them, and every reader of those blocks would read 0 if it were served.
        const before = CARRIED_PATHS.filter((p) => !['blocks.defenses', 'blocks.support', 'blocks.healing', 'blocks.cc.by_entity'].includes(p));
        const stale = buildDetailsParseKey({
            parserVersion: '1.18.0', parseOptions: AXILOG_OPTIONS, pruneOptions: { keepReplayPositions: true }, carriedPaths: before,
        });
        expect(stale).not.toBe(KEY);
        expect(detailsParseKeyIsCurrent({ parseKey: stale }, KEY)).toBe(false);
        expect(buildDetailsParseKey({
            parserVersion: '1.18.0', parseOptions: AXILOG_OPTIONS, pruneOptions: { keepReplayPositions: true }, carriedPaths: [...CARRIED_PATHS].reverse(),
        })).toBe(KEY);
    });

    it('treats absent prune options as keeping replay positions, like pruneDetailsForStats', () => {
        expect(buildDetailsParseKey({ parserVersion: '1.18.0', parseOptions: AXILOG_OPTIONS })).toBe(KEY);
    });
});

describe('detailsParseKeyIsCurrent', () => {
    it('treats an unstamped entry as stale', () => {
        // Written before the key existed (including every entry the old
        // MIN_PARSER_VERSION check would have rejected), so what produced it
        // is unknowable. Re-parsing is the only answer that cannot be wrong.
        expect(detailsParseKeyIsCurrent({}, KEY)).toBe(false);
        expect(detailsParseKeyIsCurrent({ parseKey: null }, KEY)).toBe(false);
        expect(detailsParseKeyIsCurrent(null, KEY)).toBe(false);
    });

    it('matches only the identical key', () => {
        expect(detailsParseKeyIsCurrent({ parseKey: KEY }, KEY)).toBe(true);
        expect(detailsParseKeyIsCurrent({ parseKey: KEY.replace('1.18.0', '1.17.0') }, KEY)).toBe(false);
    });
});

describe('parse key stamping and freshness', () => {
    it('stamps the parser version and parse key when an entry is written', async () => {
        const store = makeStore();
        await saveDpsReportCacheEntry(store, () => tmpDir, 'h1', { permalink: 'p' } as any, DETAILS, '1.18.0', KEY);
        const entry = store.data[DPS_REPORT_CACHE_KEY].h1;
        expect(entry.parserVersion).toBe('1.18.0');
        expect(entry.parseKey).toBe(KEY);
    });

    it('re-stamps when details are replaced on an existing entry', async () => {
        // The stamps describe the details file, so they follow the details —
        // not the entry's original creation.
        const store = makeStore();
        await saveDpsReportCacheEntry(store, () => tmpDir, 'h2', { permalink: 'p' } as any, null, '1.8.2', 'old-key');
        expect(store.data[DPS_REPORT_CACHE_KEY].h2.parseKey).toBeNull();
        await updateDpsReportCacheDetails(store, () => tmpDir, 'h2', DETAILS, '1.18.0', KEY);
        expect(store.data[DPS_REPORT_CACHE_KEY].h2.parserVersion).toBe('1.18.0');
        expect(store.data[DPS_REPORT_CACHE_KEY].h2.parseKey).toBe(KEY);
    });

    it('serves details from the current parse however old they are', async () => {
        // The 24 h TTL used to re-parse these the next day for nothing.
        const store = makeStore();
        await saveDpsReportCacheEntry(store, () => tmpDir, 'old', { permalink: 'p' } as any, DETAILS, '1.18.0', KEY);
        const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
        const index = store.data[DPS_REPORT_CACHE_KEY];
        index.old.createdAt = weekAgo;
        index.old.detailsCachedAt = weekAgo;

        const loaded = await loadDpsReportCacheEntry(store, 'old', KEY);
        expect(loaded?.detailsStale).toBe(false);
        expect(loaded?.jsonDetails).toMatchObject(DETAILS);
    });

    it('skips details from a different parse but keeps the file for rehydration', async () => {
        const store = makeStore();
        await saveDpsReportCacheEntry(store, () => tmpDir, 'h3', { permalink: 'p' } as any, DETAILS, '1.17.0', 'axilog=1.17.0');
        const detailsPath = store.data[DPS_REPORT_CACHE_KEY].h3.detailsPath;

        const loaded = await loadDpsReportCacheEntry(store, 'h3', KEY);
        expect(loaded?.jsonDetails).toBeNull();
        expect(loaded?.detailsStale).toBe(true);
        expect(loaded?.entry.result.permalink).toBe('p');
        expect(fs.existsSync(detailsPath)).toBe(true);
        expect(store.data[DPS_REPORT_CACHE_KEY].h3.detailsPath).toBe(detailsPath);
        expect(await readCachedDetailsFile(store, 'h3')).toMatchObject(DETAILS);
    });

    it('readCachedDetailsFile stamps details with the index entry parse key', async () => {
        const store = makeStore();
        await saveDpsReportCacheEntry(store, () => tmpDir, 'k1', { permalink: 'p' } as any, DETAILS, '1.18.0', 'K1');
        expect(readDetailsParseKey(await readCachedDetailsFile(store, 'k1'))).toBe('K1');
    });

    it('readCachedDetailsFile leaves an unkeyed entry unstamped', async () => {
        const store = makeStore();
        await saveDpsReportCacheEntry(store, () => tmpDir, 'k2', { permalink: 'p' } as any, DETAILS, '1.8.2', null as any);
        expect(readDetailsParseKey(await readCachedDetailsFile(store, 'k2'))).toBeNull();
    });

    it('treats a pre-key entry as stale', async () => {
        const detailsPath = path.join(tmpDir, 'legacy.json');
        fs.writeFileSync(detailsPath, JSON.stringify(DETAILS));
        const store = makeStore({
            [DPS_REPORT_CACHE_KEY]: {
                legacy: { hash: 'legacy', createdAt: Date.now(), result: { permalink: 'p' }, detailsPath, detailsCachedAt: Date.now(), parserVersion: '1.18.0' }
            }
        });
        const loaded = await loadDpsReportCacheEntry(store, 'legacy', KEY);
        expect(loaded?.detailsStale).toBe(true);
        expect(loaded?.jsonDetails).toBeNull();
    });
});

describe('gzipped details files', () => {
    it('writes new details as gzipped JSON', async () => {
        const store = makeStore();
        await saveDpsReportCacheEntry(store, () => tmpDir, 'gz', { permalink: 'p' } as any, DETAILS, '1.18.0', KEY);
        const detailsPath = store.data[DPS_REPORT_CACHE_KEY].gz.detailsPath;
        expect(detailsPath).toBe(path.join(tmpDir, 'gz.json.gz'));
        const raw = fs.readFileSync(detailsPath);
        expect(raw[0]).toBe(0x1f);
        expect(raw[1]).toBe(0x8b);
        expect(JSON.parse(zlib.gunzipSync(raw).toString('utf8'))).toEqual(DETAILS);
        expect(await readCachedDetailsFile(store, 'gz')).toMatchObject(DETAILS);
        expect((await loadDpsReportCacheEntry(store, 'gz', KEY))?.jsonDetails).toMatchObject(DETAILS);
        // No temp file left behind.
        expect(fs.readdirSync(tmpDir)).toEqual(['gz.json.gz']);
    });

    it('still reads plain .json entries written by older builds', async () => {
        const detailsPath = path.join(tmpDir, 'plain.json');
        fs.writeFileSync(detailsPath, JSON.stringify(DETAILS));
        const store = makeStore({
            [DPS_REPORT_CACHE_KEY]: {
                plain: { hash: 'plain', createdAt: Date.now(), result: { permalink: 'p' }, detailsPath, detailsCachedAt: Date.now(), parseKey: KEY }
            }
        });
        expect(await readCachedDetailsFile(store, 'plain')).toMatchObject(DETAILS);
        expect((await loadDpsReportCacheEntry(store, 'plain', KEY))?.jsonDetails).toMatchObject(DETAILS);
    });

    it('replaces an old .json with a .json.gz when the details are rewritten', async () => {
        const oldPath = path.join(tmpDir, 'mig.json');
        fs.writeFileSync(oldPath, JSON.stringify({ fightName: 'old' }));
        const store = makeStore({
            [DPS_REPORT_CACHE_KEY]: {
                mig: { hash: 'mig', createdAt: Date.now(), result: { permalink: 'p' }, detailsPath: oldPath, detailsCachedAt: Date.now() }
            }
        });
        await updateDpsReportCacheDetails(store, () => tmpDir, 'mig', DETAILS, '1.18.0', KEY);
        // The superseded file is unlinked without being awaited.
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(store.data[DPS_REPORT_CACHE_KEY].mig.detailsPath).toBe(path.join(tmpDir, 'mig.json.gz'));
        expect(fs.existsSync(oldPath)).toBe(false);
        expect(await readCachedDetailsFile(store, 'mig')).toMatchObject(DETAILS);
    });
});

describe('enforceDpsReportCacheDiskBudget', () => {
    const setAge = (filePath: string, ageMs: number) => {
        const at = new Date(Date.now() - ageMs);
        fs.utimesSync(filePath, at, at);
    };

    it('evicts least recently used details first and clears their entries', async () => {
        const store = makeStore();
        for (const hash of ['a', 'b', 'c']) {
            await saveDpsReportCacheEntry(store, () => tmpDir, hash, { permalink: hash } as any, { blob: hash.repeat(20_000) }, '1.18.0', KEY);
        }
        const index = store.data[DPS_REPORT_CACHE_KEY];
        setAge(index.a.detailsPath, 3000);
        setAge(index.b.detailsPath, 2000);
        setAge(index.c.detailsPath, 1000);
        // Reading `a` makes it the most recently used.
        await readCachedDetailsFile(store, 'a');
        await new Promise((resolve) => setTimeout(resolve, 50));

        const sizeOf = (hash: string) => fs.statSync(index[hash].detailsPath).size;
        const budget = sizeOf('a') + sizeOf('c') + 1;
        const result = await enforceDpsReportCacheDiskBudget(store, () => tmpDir, budget);

        expect(result.evictedFiles).toBe(1);
        expect(result.totalBytes).toBeLessThanOrEqual(budget);
        const after = store.data[DPS_REPORT_CACHE_KEY];
        expect(after.b.detailsPath).toBeNull();
        expect(after.b.result.permalink).toBe('b');
        expect(after.a.detailsPath).toBeTruthy();
        expect(after.c.detailsPath).toBeTruthy();
        expect(fs.existsSync(after.a.detailsPath)).toBe(true);
    });

    it('removes old orphaned files but leaves recent ones that may be mid-write', async () => {
        const store = makeStore();
        await saveDpsReportCacheEntry(store, () => tmpDir, 'kept', { permalink: 'p' } as any, DETAILS, '1.18.0', KEY);
        const oldOrphan = path.join(tmpDir, 'gone.json');
        const freshTmp = path.join(tmpDir, 'new.json.gz.123-abcd.tmp');
        fs.writeFileSync(oldOrphan, '{}');
        fs.writeFileSync(freshTmp, 'partial');
        setAge(oldOrphan, 2 * 60 * 60 * 1000);

        await enforceDpsReportCacheDiskBudget(store, () => tmpDir);

        expect(fs.existsSync(oldOrphan)).toBe(false);
        expect(fs.existsSync(freshTmp)).toBe(true);
        expect(fs.existsSync(store.data[DPS_REPORT_CACHE_KEY].kept.detailsPath)).toBe(true);
    });

    it('is a no-op when the cache directory does not exist', async () => {
        const store = makeStore();
        expect(await enforceDpsReportCacheDiskBudget(store, () => path.join(tmpDir, 'missing'))).toEqual({ evictedFiles: 0, evictedBytes: 0, totalBytes: 0 });
    });
});
