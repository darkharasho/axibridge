/**
 * Bulk-corpus in-app checks for the parse pool (PR #77) and the frame cache (PR #76).
 *
 * Runs only when AXIBRIDGE_BULK_CORPUS points at a folder of real .zevtc/.evtc
 * fights; skips otherwise, so CI is unaffected. The logs are read in place and
 * never copied; nothing below prints their contents or player names, only
 * counts, totals and timings.
 *
 * Each launch gets its own throwaway HOME / XDG_CONFIG_HOME / XDG_CACHE_HOME /
 * TMPDIR, so the app's userData (settings, IndexedDB, details cache) and the
 * dps.report temp cache never touch the real profile. dps.report upload is
 * off, and the fresh store has no Discord webhook and no share target.
 *
 * Env:
 *   AXIBRIDGE_BULK_CORPUS            folder of fights (required, else skip)
 *   AXIBRIDGE_BULK_DEFAULT_WORKERS   optional cap for the "default" parse pool
 *                                    run (unset = the app's real default)
 *   AXIBRIDGE_BULK_MIN_AVAILABLE_MB  wait before each launch until this much
 *                                    memory is available (default 4096)
 *   AXIBRIDGE_BULK_HEADED=1          show the window (default: --ozone-platform=headless)
 *   AXIBRIDGE_BULK_DEBUG=1           progress heartbeat (counts and app status only)
 *
 * Run (builds first):
 *   AXIBRIDGE_BULK_CORPUS=/path/to/logs npm run test:e2e:bulk
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';

const CORPUS = process.env.AXIBRIDGE_BULK_CORPUS?.trim() || '';
const DEFAULT_WORKERS_CAP = process.env.AXIBRIDGE_BULK_DEFAULT_WORKERS?.trim() || '';
const MIN_AVAILABLE_MB = Number(process.env.AXIBRIDGE_BULK_MIN_AVAILABLE_MB || 4096);

test.describe.configure({ mode: 'serial', timeout: 45 * 60_000 });
// Traces and screenshots would capture console text and the log list; keep
// real-fight data out of test-results/.
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

const corpusFiles = (): string[] => {
    if (!CORPUS || !fs.existsSync(CORPUS)) return [];
    return fs.readdirSync(CORPUS)
        .filter((name) => /\.(zevtc|evtc)$/i.test(name))
        .sort()
        .map((name) => path.join(CORPUS, name));
};

const availableMb = (): number | null => {
    try {
        const match = /^MemAvailable:\s+(\d+)\s+kB/m.exec(fs.readFileSync('/proc/meminfo', 'utf8'));
        return match ? Math.floor(Number(match[1]) / 1024) : null;
    } catch {
        return null;
    }
};

const waitForMemory = async () => {
    const deadline = Date.now() + 15 * 60_000;
    for (;;) {
        const mb = availableMb();
        if (mb === null || mb >= MIN_AVAILABLE_MB) return;
        if (Date.now() > deadline) throw new Error(`Only ${mb} MB available after waiting 15 min; not launching.`);
        console.log(`[bulk] ${mb} MB available (< ${MIN_AVAILABLE_MB}); waiting before launch`);
        await new Promise((r) => setTimeout(r, 20_000));
    }
};

interface Profile { root: string }

// Every profile holds caches derived from the real logs; all of them go at the end.
const createdProfiles: string[] = [];
test.afterAll(() => {
    for (const root of createdProfiles) fs.rmSync(root, { recursive: true, force: true });
});

const makeProfile = (): Profile => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'axibridge-bulk-'));
    createdProfiles.push(root);
    for (const dir of ['home', 'config/AxiBridge-Dev', 'cache', 'tmp']) {
        fs.mkdirSync(path.join(root, dir), { recursive: true });
    }
    // Fresh store: no webhooks, no GitHub/R2 share target. Only these keys.
    fs.writeFileSync(path.join(root, 'config/AxiBridge-Dev/config.json'), JSON.stringify({
        dpsReportEnabled: false,
        walkthroughSeen: true,
    }));
    return { root };
};

interface Launched {
    app: ElectronApplication;
    page: Page;
    mainLines: string[];
    rendererLines: string[];
}

const launch = async (profile: Profile, parseWorkers: string | null): Promise<Launched> => {
    await waitForMemory();
    const distIndexPath = path.resolve(process.cwd(), 'dist-react/index.html');
    if (!fs.existsSync(distIndexPath)) {
        throw new Error('dist-react/index.html not found. Run "npm run build:electron:test" first.');
    }
    const env: Record<string, string> = Object.fromEntries(
        Object.entries(process.env).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])
    );
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.AXIBRIDGE_PARSE_WORKERS;
    if (parseWorkers) env.AXIBRIDGE_PARSE_WORKERS = parseWorkers;
    env.HOME = path.join(profile.root, 'home');
    env.XDG_CONFIG_HOME = path.join(profile.root, 'config');
    env.XDG_CACHE_HOME = path.join(profile.root, 'cache');
    env.TMPDIR = path.join(profile.root, 'tmp');
    env.ELECTRON_DISABLE_SANDBOX = '1';
    env.ELECTRON_NO_SANDBOX = '1';
    env.VITE_DEV_SERVER_URL = `${pathToFileURL(distIndexPath).toString()}?e2e=1`;

    const args = [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-gpu',
        '--disable-gpu-sandbox',
        '--disable-dev-shm-usage',
        '--no-zygote',
    ];
    // No window on the user's desktop unless asked for.
    if (process.env.AXIBRIDGE_BULK_HEADED !== '1') args.push('--ozone-platform=headless');
    args.push('.');

    const app = await electron.launch({ args, env });
    const mainLines: string[] = [];
    const rendererLines: string[] = [];
    const collect = (sink: string[]) => (chunk: Buffer) => {
        for (const line of chunk.toString('utf8').split(/\r?\n/)) if (line.trim()) sink.push(line);
    };
    app.process().stdout?.on('data', collect(mainLines));
    app.process().stderr?.on('data', collect(mainLines));
    const page = await app.firstWindow();
    page.on('console', (msg) => rendererLines.push(msg.text()));
    await page.waitForFunction(() => Boolean((window as any).__axibridgeE2E), null, { timeout: 60_000 });
    return { app, page, mainLines, rendererLines };
};

/** Progress heartbeat: counts and app status only, never log contents. */
const heartbeat = async (l: Launched, what: string) => {
    if (process.env.AXIBRIDGE_BULK_DEBUG !== '1') return;
    const state = await l.page.evaluate(() => {
        const e2e = (window as any).__axibridgeE2E;
        const p = e2e.getProgress();
        return { logs: e2e.getLogCount(), phase: p?.phase, streamed: p?.streamed, total: p?.total, statsTotal: e2e.getStats()?.total ?? null, states: e2e.getLogStates() };
    }).catch((err) => ({ error: String(err) }));
    const tagged = (lines: string[]) => lines.filter((x) => /^\[(Main\] Batch|Stats\]|axilog\])/.test(x)).slice(-2);
    console.log(`[bulk:debug] ${what}: main=${l.mainLines.length} renderer=${l.rendererLines.length} ${JSON.stringify(state)} `
        + `${JSON.stringify([...tagged(l.mainLines), ...tagged(l.rendererLines)])}`);
    if (process.env.AXIBRIDGE_BULK_DEBUG_RENDERER === '1') {
        console.log(JSON.stringify(l.rendererLines.map((x) => x.slice(0, 120))));
    }
};

const SETTLED_RE = /^\[Stats\] aggregation settled: (\d+) logs, totalMs=(\d+), computeMs=(\d+), framesMerged=(\d+)/;
const BATCH_RE = /\[Main\] Batch of (\d+) logs processed in (\d+) ms \((\d+) at a time\)\./;

interface Settle { logs: number; totalMs: number; computeMs: number; framesMerged: number; index: number }

const settles = (lines: string[], from = 0): Settle[] => {
    const out: Settle[] = [];
    for (let i = from; i < lines.length; i++) {
        const m = SETTLED_RE.exec(lines[i]);
        if (m) out.push({ logs: +m[1], totalMs: +m[2], computeMs: +m[3], framesMerged: +m[4], index: i });
    }
    return out;
};

/** Wait until the last settle covers `count` logs, the stats agree, and nothing
 *  new has settled for `quietMs`. Returns that last settle. */
const waitForFinalSettle = async (l: Launched, count: number, from: number, timeoutMs: number, quietMs = 8_000): Promise<Settle> => {
    const deadline = Date.now() + timeoutMs;
    let lastSeen = -1;
    let lastChange = Date.now();
    for (;;) {
        const all = settles(l.rendererLines, from);
        const last = all[all.length - 1];
        if (last && last.index !== lastSeen) {
            lastSeen = last.index;
            lastChange = Date.now();
        }
        if (last && last.logs === count && Date.now() - lastChange >= quietMs) {
            const state = await l.page.evaluate(() => {
                const e2e = (window as any).__axibridgeE2E;
                return { phase: e2e.getProgress()?.phase, total: e2e.getStats()?.total ?? null };
            });
            if (state.phase === 'settled' && state.total === count) return last;
        }
        if (Date.now() % 15_000 < 1_000) await heartbeat(l, 'settle wait');
        // Settled on every log but the stats cover fewer, and nothing has moved
        // for two minutes: it is not going to finish.
        const stuck = Boolean(last && last.logs === count && Date.now() - lastChange >= 120_000);
        if (stuck || Date.now() > deadline) {
            const states = await l.page.evaluate(() => (window as any).__axibridgeE2E.getLogStates()).catch(() => null);
            const problems = l.mainLines.filter((x) => /error|fail|warn|unavailable/i.test(x)).slice(-10).map((x) => x.slice(0, 200));
            console.log(`[bulk] settle timeout diagnostics: states=${JSON.stringify(states)} mainProblems=${JSON.stringify(problems)}`);
            throw new Error(`Aggregation did not settle on ${count} logs (last: ${JSON.stringify(last ?? null)})`);
        }
        await new Promise((r) => setTimeout(r, 1_000));
    }
};

const importCorpus = async (l: Launched, files: string[]) => {
    await l.page.evaluate((f) => (window as any).__axibridgeE2E.pickFiles(f), files);
    await l.page.waitForTimeout(250);
    await l.page.evaluate(() => (window as any).__axibridgeE2E.addPickedFiles());
};

const waitForBatch = async (l: Launched, count: number, timeoutMs: number) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        for (const line of l.mainLines) {
            const m = BATCH_RE.exec(line);
            if (m && +m[1] === count) return { logs: +m[1], ms: +m[2], width: +m[3] };
        }
        if (Date.now() % 15_000 < 1_000) await heartbeat(l, 'batch wait');
        if (Date.now() > deadline) throw new Error(`No "[Main] Batch of ${count} logs" line within ${timeoutMs} ms`);
        await new Promise((r) => setTimeout(r, 1_000));
    }
};

interface StatsSummary {
    total: number | null;
    fights: number;
    squadDamage: number;
    totalSquadDowns: number | null;
    totalSquadDeaths: number | null;
    replayFightsLazy: boolean;
    replayFightCount: number | null;
    mvpAccount: boolean;
    replayHash: string | null;
    keyHashes: Record<string, string>;
}

/** Totals plus a SHA-256 per top-level stats key (canonical JSON, Maps/Sets
 *  expanded, keys sorted), minus replay. Computed in the renderer so the stats
 *  object itself never leaves the app. */
const summarize = (page: Page): Promise<StatsSummary> => page.evaluate(async () => {
    const stats = (window as any).__axibridgeE2E.getStats();
    const canon = (v: any): any => {
        if (v instanceof Map) return { __map: [...v.entries()].map(([k, x]) => [canon(k), canon(x)]).sort((a, b) => (JSON.stringify(a[0]) < JSON.stringify(b[0]) ? -1 : 1)) };
        if (v instanceof Set) return { __set: [...v].map(canon).map((x) => JSON.stringify(x)).sort() };
        if (Array.isArray(v)) return v.map(canon);
        if (v && typeof v === 'object') {
            const out: Record<string, any> = {};
            for (const k of Object.keys(v).sort()) out[k] = canon(v[k]);
            return out;
        }
        if (typeof v === 'number' && !Number.isFinite(v)) return String(v);
        return v;
    };
    const sha = async (text: string) => {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    };
    const keyHashes: Record<string, string> = {};
    const skip = new Set(['replayFights', 'replayFightsLazy', 'replayFightsElided']);
    for (const key of Object.keys(stats || {}).sort()) {
        if (skip.has(key)) continue;
        keyHashes[key] = await sha(JSON.stringify(canon(stats[key])) ?? 'undefined');
    }
    const fights: any[] = Array.isArray(stats?.fightBreakdown) ? stats.fightBreakdown : [];
    return {
        total: typeof stats?.total === 'number' ? stats.total : null,
        fights: fights.length,
        squadDamage: fights.reduce((s, f) => s + Number(f?.totalOutgoingDamage || 0), 0),
        totalSquadDowns: stats?.totalSquadDowns ?? null,
        totalSquadDeaths: stats?.totalSquadDeaths ?? null,
        replayFightsLazy: Boolean(stats?.replayFightsLazy),
        replayFightCount: Array.isArray(stats?.replayFights) ? stats.replayFights.length : null,
        mvpAccount: Boolean(stats?.mvp?.account),
        replayHash: Array.isArray(stats?.replayFights) ? await sha(JSON.stringify(canon(stats.replayFights))) : null,
        keyHashes,
    };
});

/** Counts from the frame store (idb-keyval's default database): stored frames,
 *  the fights they cover, and details-manifest entries with a parse key. */
const frameStoreSummary = (page: Page) => page.evaluate(() => new Promise<{ frames: number; fightsWithFrame: number; detailsStored: number; manifestEntries: number; manifestWithParseKey: number }>((resolve, reject) => {
    const open = indexedDB.open('keyval-store');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('keyval', 'readonly');
        const store = tx.objectStore('keyval');
        const keysReq = store.getAllKeys();
        keysReq.onsuccess = () => {
            const frameKeys = (keysReq.result as any[]).filter((k) => typeof k === 'string' && k.startsWith('frame:')) as string[];
            const fights = new Set(frameKeys.map((k) => k.slice(k.indexOf(':', 6) + 1)));
            const detailsStored = (keysReq.result as any[]).filter((k) => typeof k === 'string' && k.startsWith('details:')).length;
            const manifestKey = (keysReq.result as any[]).find((k) => typeof k === 'string' && /manifest/i.test(k));
            if (!manifestKey) {
                resolve({ frames: frameKeys.length, fightsWithFrame: fights.size, detailsStored, manifestEntries: 0, manifestWithParseKey: 0 });
                return;
            }
            const mReq = store.get(manifestKey);
            mReq.onsuccess = () => {
                const manifest = mReq.result || {};
                const withKey = Object.values(manifest).filter((m: any) => Boolean(m?.parseKey)).length;
                resolve({ frames: frameKeys.length, fightsWithFrame: fights.size, detailsStored, manifestEntries: Object.keys(manifest).length, manifestWithParseKey: withKey });
            };
            mReq.onerror = () => reject(mReq.error);
        };
        keysReq.onerror = () => reject(keysReq.error);
    };
}));

const diffKeys = (a: Record<string, string>, b: Record<string, string>) =>
    [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort();

const parseWarnings = (lines: string[]) => lines.filter((l) => l.includes('parse worker unavailable')).length;

const closeApp = async (l: Launched) => {
    await l.app.close().catch(() => undefined);
};

// Shared between the serial tests: the default-pool run is part 2's first load.
let firstLoad: { profile: Profile; summary: StatsSummary; settle: Settle } | null = null;

test('parse pool: one worker and the default pool give the same stats', async () => {
    const files = corpusFiles();
    test.skip(files.length === 0, 'AXIBRIDGE_BULK_CORPUS is not set (or holds no fights).');
    test.skip(process.env.ELECTRON_RUN_AS_NODE === '1', 'Electron cannot launch with ELECTRON_RUN_AS_NODE=1.');
    const count = files.length;

    const runs: Array<{ label: string; workers: string | null; batch: { logs: number; ms: number; width: number }; summary: StatsSummary; settle: Settle; warnings: number; profile: Profile }> = [];
    for (const [label, workers] of [['1 worker', '1'], ['default pool', DEFAULT_WORKERS_CAP || null]] as const) {
        const profile = makeProfile();
        const l = await launch(profile, workers);
        try {
            await importCorpus(l, files);
            const batch = await waitForBatch(l, count, 40 * 60_000);
            const settle = await waitForFinalSettle(l, count, 0, 10 * 60_000);
            const summary = await summarize(l.page);
            runs.push({ label, workers, batch, summary, settle, warnings: parseWarnings(l.mainLines), profile });
            console.log(`[bulk] ${label} (AXIBRIDGE_PARSE_WORKERS=${workers ?? 'unset'}): batch ${batch.ms} ms, ${batch.width} at a time; `
                + `fights=${summary.total}, squadDamage=${summary.squadDamage}, downs=${summary.totalSquadDowns}, deaths=${summary.totalSquadDeaths}; `
                + `replayFights=${summary.replayFightCount}${summary.replayFightsLazy ? ' (lazy)' : ''}; `
                + `settle totalMs=${settle.totalMs} framesMerged=${settle.framesMerged}; parse-worker warnings=${runs[runs.length - 1].warnings}`);
            // Let frame writes reach IndexedDB before the window goes away.
            await l.page.waitForTimeout(5_000);
            console.log(`[bulk] ${label} frame store: ${JSON.stringify(await frameStoreSummary(l.page))}`);
        } finally {
            await closeApp(l);
        }
    }

    const [one, pool] = runs;
    expect(one.batch.logs).toBe(count);
    expect(pool.batch.logs).toBe(count);
    expect(one.summary.total).toBe(count);
    expect(pool.summary.total).toBe(one.summary.total);
    expect(pool.summary.squadDamage).toBe(one.summary.squadDamage);
    expect(pool.summary.totalSquadDowns).toBe(one.summary.totalSquadDowns);
    expect(pool.summary.totalSquadDeaths).toBe(one.summary.totalSquadDeaths);
    expect(one.warnings).toBe(0);
    expect(pool.warnings).toBe(0);
    const differing = diffKeys(one.summary.keyHashes, pool.summary.keyHashes);
    console.log(`[bulk] stats keys differing between 1 worker and default pool: ${differing.length ? differing.join(', ') : 'none'}`);

    fs.rmSync(one.profile.root, { recursive: true, force: true });
    firstLoad = { profile: pool.profile, summary: pool.summary, settle: pool.settle };
});

test('frame cache: reopen merges frames, replays on demand, re-aggregates on a weight change', async () => {
    const files = corpusFiles();
    test.skip(files.length === 0, 'AXIBRIDGE_BULK_CORPUS is not set (or holds no fights).');
    test.skip(!firstLoad, 'Needs the first load from the parse pool test.');
    const count = files.length;
    const first = firstLoad!;

    const l = await launch(first.profile, DEFAULT_WORKERS_CAP || null);
    try {
        // Reopen: a new session on the same profile, importing the same fights.
        console.log(`[bulk] reopen frame store before import: ${JSON.stringify(await frameStoreSummary(l.page))}`);
        await importCorpus(l, files);
        await waitForBatch(l, count, 40 * 60_000);
        const reopen = await waitForFinalSettle(l, count, 0, 10 * 60_000);
        const reopenSummary = await summarize(l.page);
        console.log(`[bulk] reopen frame store after settle: ${JSON.stringify(await frameStoreSummary(l.page))}`);
        console.log(`[bulk] first load: totalMs=${first.settle.totalMs} framesMerged=${first.settle.framesMerged}; `
            + `reopen: totalMs=${reopen.totalMs} computeMs=${reopen.computeMs} framesMerged=${reopen.framesMerged}`);
        expect(reopen.framesMerged).toBe(count);
        const differing = diffKeys(first.summary.keyHashes, reopenSummary.keyHashes);
        console.log(`[bulk] stats keys differing between first load and reopen: ${differing.length ? differing.join(', ') : 'none'}`);
        expect(differing).toEqual([]);

        // Replay is built on request, not up front.
        expect(reopenSummary.replayFightsLazy).toBe(true);
        const replayStartedAt = Date.now();
        const replayCount = await l.page.evaluate(async () => {
            const fights = await (window as any).__axibridgeE2E.requestReplay();
            return Array.isArray(fights) ? fights.length : null;
        });
        await l.page.waitForFunction(() => {
            const stats = (window as any).__axibridgeE2E.getStats();
            return Array.isArray(stats?.replayFights) && !stats?.replayFightsLazy;
        }, null, { timeout: 120_000 });
        const afterReplay = await summarize(l.page);
        console.log(`[bulk] replay on demand: ${replayCount} replay fights in ${Date.now() - replayStartedAt} ms; stats now carry ${afterReplay.replayFightCount}`);
        expect(replayCount).not.toBeNull();
        expect(afterReplay.replayFightCount).toBe(replayCount);
        expect(diffKeys(reopenSummary.keyHashes, afterReplay.keyHashes)).toEqual([]);

        // Details baseline: drop every frame and re-aggregate with the same
        // settings, so all fights are ingested from details (today's path).
        // Within one session frames are already written mid-import, so the
        // first load's last pass merges frames too; this is the frame-free run.
        await l.page.evaluate(() => new Promise<void>((resolve, reject) => {
            const open = indexedDB.open('keyval-store');
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
                const tx = open.result.transaction('keyval', 'readwrite');
                const store = tx.objectStore('keyval');
                const req = store.getAllKeys();
                req.onsuccess = () => {
                    for (const k of req.result as any[]) if (typeof k === 'string' && k.startsWith('frame:')) store.delete(k);
                };
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error);
            };
        }));
        const beforeBaseline = settles(l.rendererLines).length;
        await l.page.evaluate(() => (window as any).__axibridgeE2E.setMvpWeights((prev: any) => ({ ...prev })));
        const baseline = await waitForFinalSettle(l, count, (settles(l.rendererLines)[beforeBaseline - 1]?.index ?? -1) + 1, 10 * 60_000);
        const baselineSummary = await summarize(l.page);
        const baselineDiff = diffKeys(baselineSummary.keyHashes, reopenSummary.keyHashes);
        console.log(`[bulk] details baseline (no frames): totalMs=${baseline.totalMs} computeMs=${baseline.computeMs} framesMerged=${baseline.framesMerged}; `
            + `replayFights=${baselineSummary.replayFightCount}; stats keys differing from reopen: ${baselineDiff.length ? baselineDiff.join(', ') : 'none'}; `
            + `replay equal to on-demand replay: ${baselineSummary.replayHash === afterReplay.replayHash}`);
        expect(baseline.framesMerged).toBe(0);
        expect(baselineDiff).toEqual([]);
        expect(baselineSummary.replayFightCount).toBe(replayCount);
        expect(baselineSummary.replayHash).toBe(afterReplay.replayHash);
        if (replayCount === 0) {
            console.log('[bulk] note: 0 replay fights on both paths (the corpus has no replay arena), '
                + 'so replay content is not exercised, only the on-demand path.');
        }

        // A weight change changes the frame settings hash: everything re-ingests.
        const before = settles(l.rendererLines).length;
        await l.page.evaluate(() => {
            const e2e = (window as any).__axibridgeE2E;
            e2e.setMvpWeights((prev: any) => ({ ...prev, offensive: { ...prev.offensive, damage: Number(prev.offensive?.damage ?? 0.2) + 0.5 } }));
        });
        const reweighed = await waitForFinalSettle(l, count, (settles(l.rendererLines)[before - 1]?.index ?? -1) + 1, 10 * 60_000);
        const reweighedSummary = await summarize(l.page);
        console.log(`[bulk] weight change: totalMs=${reweighed.totalMs} framesMerged=${reweighed.framesMerged}; `
            + `fights=${reweighedSummary.total}, squadDamage=${reweighedSummary.squadDamage}, downs=${reweighedSummary.totalSquadDowns}, deaths=${reweighedSummary.totalSquadDeaths}, mvp=${reweighedSummary.mvpAccount}`);
        expect(reweighed.framesMerged).toBe(0);
        expect(reweighedSummary.total).toBe(count);
        expect(reweighedSummary.squadDamage).toBe(first.summary.squadDamage);
        expect(reweighedSummary.totalSquadDowns).toBe(first.summary.totalSquadDowns);
        expect(reweighedSummary.totalSquadDeaths).toBe(first.summary.totalSquadDeaths);
        expect(reweighedSummary.mvpAccount).toBe(true);
    } finally {
        await closeApp(l);
        fs.rmSync(first.profile.root, { recursive: true, force: true });
    }
});
