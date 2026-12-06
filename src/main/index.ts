import { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, nativeImage, nativeTheme, crashReporter } from 'electron'
import fs from 'fs'
import path from 'node:path'
import https from 'node:https'
import { createHash } from 'node:crypto'

import { spawn } from 'node:child_process'
import { migrateGlassSetting } from './glassSettingMigration';
import { asAxiTheme, axiThemeFromLegacyGlass } from '../shared/webThemes';
import { buildFightLabelV2, computeFightAvgPosition } from '../shared/mapUtils';
import { getEncounterEiFightName } from '@axiapps/bridge-metrics/nativeEncounter';
import { DEFAULT_DISRUPTION_METHOD, DisruptionMethod } from '../shared/metricsSettings';
import { LogWatcher } from './watcher'
import { axidpsArcdpsFolders, axidpsLogFolders, isAxidpsZevtc } from './axidpsFolders'
import { readFightIdentity } from './fightIdentity'
import { FightDedupe, duplicateRowUpdate, liveGraceMs } from './fightDedupe'
import { Uploader, UploadResult } from './uploader'
import { shareLog } from './shareService'
import { waitForPermalink } from './permalinkWait'
import { DiscordNotifier } from './discord';
import { buildMapSlice, registerMapSliceResult } from './mapSlice';
import { linkBridgeChannel } from './bridgeLink';
import {
    shouldSendDiscord as shouldSendDiscordFn,
    shouldBuildMapSlice as shouldBuildMapSliceFn,
    applyDiscordDestinations as applyDiscordDestinationsFn,
    handleDiscordSendResults as handleDiscordSendResultsFn
} from './discordDestinationResolver';
import { autoUpdater } from 'electron-updater';
import { startAccess, recorderIdentities, type AccessBoot } from './access';
import log from 'electron-log';
import { DesktopIntegrator } from './integration';
import {
    inferUploadRetryFailureCategory,
    trimUploadRetryQueue,
    buildUploadRetryPauseState,
    buildUploadRetryQueuePayload as buildUploadRetryQueuePayloadRaw,
    loadUploadRetryQueue as loadUploadRetryQueueFromStore,
    saveUploadRetryQueue as saveUploadRetryQueueToStore,
    loadUploadRetryState as loadUploadRetryStateFromStore,
    saveUploadRetryState as saveUploadRetryStateToStore,
    UPLOAD_RETRY_QUEUE_KEY,
    UPLOAD_RETRY_STATE_KEY,
    AUTH_RETRY_PAUSE_THRESHOLD,
    type UploadRetryQueueEntry,
    type UploadRetryRuntimeState,
    type UploadRetryQueuePayload,
} from './uploadRetryQueue';
import {
    resolveDetailsUploadTime,
    pruneDetailsForStats,
    compactPlayerTimeSeries,
    buildDashboardSummaryFromDetails,
    extractSquadGuilds,
    buildManifestEntry,
    getDetailsPlayerCount,
    attachConditionMetrics,
    hasUsableFightDetails,
} from './detailsProcessing';
import {
    parseVersion,
    compareVersion,
    extractReleaseNotesRangeFromFile,
} from './versionUtils';
import {
    extractAutoUpdateErrorMessage,
    formatAutoUpdateErrorMessage,
    isRetryableAutoUpdateError,
} from '../shared/autoUpdateErrors';
import { restoreMissingAppImage } from './appImageInstall';
import { fetchImageBuffer } from './imageFetcher';
import { setupConsoleLogger } from './consoleLogger';
import {
    computeFileHash,
    pruneDpsReportCacheIndex,
    removeDpsReportCacheEntry,
    loadDpsReportCacheIndex as loadDpsReportCacheIndexFn,
    saveDpsReportCacheIndex as saveDpsReportCacheIndexFn,
    clearDpsReportCache as clearDpsReportCacheFn,
    invalidateDpsReportCacheEntry as invalidateDpsReportCacheEntryFn,
    loadDpsReportCacheEntry as loadDpsReportCacheEntryFn,
    saveDpsReportCacheEntry as saveDpsReportCacheEntryFn,
    updateDpsReportCacheDetails as updateDpsReportCacheDetailsFn,
    readCachedDetailsFile as readCachedDetailsFileFn,
    buildDetailsParseKey,
    type DpsReportCacheEntry,
} from './dpsReportCache';

import { registerFileHandlers } from './handlers/fileHandlers';
import { registerAppHandlers } from './handlers/appHandlers';
import { registerDiscordHandlers } from './handlers/discordHandlers';
import {
    registerSettingsHandlers,
    DEFAULT_EMBED_STATS,
    DEFAULT_DISCORD_ENEMY_SPLIT_SETTINGS,
    normalizeMvpWeights,
} from './handlers/settingsHandlers';
import { registerUploadHandlers } from './handlers/uploadHandlers';
import { healTrackedPagesDeploys, registerGithubHandlers, resolveShareTarget, shouldUploadToDpsReport } from './handlers/githubHandlers';
import { registerPublishersHandlers } from './handlers/githubPublishersHandlers';
import { applyImportedSites } from './githubSitesStore';
import { registerSitesHandlers } from './handlers/githubSitesHandlers';
import { registerCloudflareHandlers } from './handlers/cloudflareHandlers';
import { registerParserHandlers } from './handlers/parserHandlers';
import { stampDetailsParseKey } from '../shared/detailsParseKey';
import { registerReparseHandlers, reparseLogDetails, type ReparseHandlerOptions } from './handlers/reparseHandlers';
import { startEventLoopLatenessMonitor, describeLateness } from './eventLoopLateness';
import { registerShareHandlers } from './handlers/shareHandlers';
import { AxilogManager, mapParserSettingsToAxilogOptions } from './axilogParser';
import { getSkillNameCache, initSkillNameCache } from './skillNameCache';
import { removeEliteInsights } from './eliteInsightsRemoval';
import { DEFAULT_PARSER_SETTINGS, PARSER_SETTINGS_STORE_KEY, resolveParserSettings, type ParserSettings } from './parserSettings';
import { parseCliFlags } from './cliFlags';
import { createConcurrencyLimiter } from './concurrencyLimiter';
import { createManifestUpdater } from './manifestWriter';
import { parsePoolSize } from './axilogParseHost';
import { bulkProcessConcurrency } from './parseConcurrency';
import { BULK_PROCESS_CONCURRENCY } from '../shared/constants';
import { createBootTimeline } from './bootTimeline';

const cliFlags = parseCliFlags(process.argv);

/** How long to wait for the update check before reporting it as timed out.
 *  A real user's check was measured answering correctly at 56s, so anything
 *  near 30s mislabels a working slow connection as broken. */
const UPDATE_CHECK_TIMEOUT_MS = 120_000;

/** Compute the landmark-aware fight label from pruned details (safe to call with null). */
function buildFightLabelFromDetails(details: any): string | undefined {
    if (!details) return undefined;
    const zone = getEncounterEiFightName(details) || details.fightName;
    if (!zone) return undefined;
    return buildFightLabelV2({ zone, avgPosition: computeFightAvgPosition(details) });
}

// Give the renderer a live heap reading. `performance.memory` defaults to a
// bucketized MemoryInfo: a value rounded to 100,000 bytes and refreshed every
// twenty minutes, i.e. frozen for a session's purposes. Measured here on
// 2026-09-25 — 600 MB of live arrays took the renderer to 789 MB of RSS while
// `usedJSHeapSize` did not budge from 10,000,000 across nine seconds, and the
// reported limit was 3,760,000,000 against a true 4,395,630,592. The stats
// worker's payload retention sizes itself from that reading
// (`logPayloadRetention.ts`), so a frozen reading pinned it at its largest
// budget and let a 33-log session OOM the renderer. This switch makes the
// reading track allocation; the module independently refuses to trust a
// bucketized one, so dropping this degrades retention to a safe fixed budget
// rather than reintroducing the crash.
app.commandLine.appendSwitch('enable-precise-memory-info');

// NB: there is deliberately no `--max-old-space-size` here. It used to be set
// to 6144, which did nothing for the renderer: the switch reaches the renderer
// process' command line but Chromium sizes a renderer's V8 heap itself from
// physical memory. Asking for 512 instead produced a byte-identical limit, so
// the flag was purely decorative while several comments sized caches against
// the 6144 MB ceiling it implied. The real renderer ceiling on a 32 GB machine
// measured 4192 MiB, and it varies with installed RAM — which is why retention
// has to be bounded by a live reading rather than a compile-time constant.
if (process.platform === 'linux') {
    app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
}

// Handle EPIPE errors gracefully - these occur when stdout/stderr pipes close
// (e.g., when running as AppImage without a terminal)
process.stdout?.on?.('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPIPE') return; // Silently ignore EPIPE errors
    throw err;
});
process.stderr?.on?.('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPIPE') return; // Silently ignore EPIPE errors
    throw err;
});

// Configure autoUpdater logger
log.transports.file.level = 'info';
autoUpdater.logger = log;

// Startup timeline — see bootTimeline.ts. The first mark covers loading every
// module this file imports.
const bootTimeline = createBootTimeline({ log: (message) => log.info(message) });
bootTimeline.mark('main modules loaded');

// Crash reporting — native dumps go to userData/Crashpad/, JS exceptions go to the electron-log file
crashReporter.start({ uploadToServer: false });
process.on('uncaughtException', (err) => {
    log.error('[Crash] Uncaught exception:', err?.stack || err);
});
process.on('unhandledRejection', (reason) => {
    log.error('[Crash] Unhandled promise rejection:', reason instanceof Error ? reason.stack : reason);
});

// ─── User data migration: ArcBridge → AxiBridge ─────────────────────────────
// Must run before `new Store()` — electron-store derives its path from
// app.getPath('userData'), which changed when productName became "AxiBridge".
if (!app.isPackaged) {
    // Dev mode: migrate ArcBridge-Dev → AxiBridge-Dev
    const appData = app.getPath('appData');
    const oldDevDir = path.join(appData, 'ArcBridge-Dev');
    const newDevDir = path.join(appData, 'AxiBridge-Dev');
    if (fs.existsSync(oldDevDir) && !fs.existsSync(newDevDir)) {
        try {
            fs.cpSync(oldDevDir, newDevDir, { recursive: true });
            log.info('[Migration] Copied dev userData from ArcBridge-Dev to AxiBridge-Dev');
        } catch (err: any) {
            log.warn('[Migration] Failed to copy dev userData:', err?.message || err);
        }
    }
    const devUserDataDir = path.join(app.getPath('appData'), 'AxiBridge-Dev');
    app.setPath('userData', devUserDataDir);
} else {
    const appData = app.getPath('appData');
    const oldDir = path.join(appData, 'ArcBridge');
    const newDir = path.join(appData, 'AxiBridge');
    if (fs.existsSync(oldDir) && !fs.existsSync(newDir)) {
        try {
            fs.cpSync(oldDir, newDir, { recursive: true });
            log.info('[Migration] Copied userData from ArcBridge to AxiBridge');
        } catch (err: any) {
            log.warn('[Migration] Failed to copy userData:', err?.message || err);
        }
    }
}

// Migrate DPS report cache directory
const oldCacheDir = path.join(app.getPath('temp'), 'arcbridge-dps-report-cache');
const newCacheDir = path.join(app.getPath('temp'), 'axibridge-dps-report-cache');
if (fs.existsSync(oldCacheDir) && !fs.existsSync(newCacheDir)) {
    try {
        fs.renameSync(oldCacheDir, newCacheDir);
        log.info('[Migration] Renamed DPS report cache directory');
    } catch (err: any) {
        log.warn('[Migration] Failed to rename cache dir:', err?.message || err);
    }
}

// Clean up stale arcbridge-updater cache (from pre-rename installs).
// If left behind, electron-updater can pick up the old cache and try to
// unlink a non-existent AppImage path, blocking updates.
const cacheHome = process.env.XDG_CACHE_HOME || path.join(app.getPath('home'), '.cache');
const oldUpdaterCache = path.join(cacheHome, 'arcbridge-updater');
if (fs.existsSync(oldUpdaterCache)) {
    try {
        fs.rmSync(oldUpdaterCache, { recursive: true });
        log.info('[Migration] Removed stale arcbridge-updater cache');
    } catch (err: any) {
        log.warn('[Migration] Failed to remove old updater cache:', err?.message || err);
    }
}

const { setForwarding: setConsoleLogForwarding, getHistory: getConsoleLogHistory } = setupConsoleLogger(() => win);

const Store = require('electron-store');
const store = new Store();
bootTimeline.mark('settings store opened');

// Axi access check. Windows and services are only created when the boot check passed.
const accessState: { status: 'pending' | 'blocked' | 'ok'; gate: Extract<AccessBoot, { blocked: false }>['gate'] | null } = { status: 'pending', gate: null };

/** Discord webhook URLs the app is configured with (never logged). */
const readAccessWebhookUrls = (): unknown[] => {
    const urls: unknown[] = [];
    const hooks = store.get('webhooks');
    if (Array.isArray(hooks)) {
        for (const h of hooks) if (h && h.kind === 'webhook') urls.push(h.url);
    }
    const reports = store.get('reportWebhooks');
    if (Array.isArray(reports)) {
        for (const r of reports) urls.push(r?.url);
    }
    urls.push(store.get('discordWebhookUrl'));
    return urls;
};

// ─── Settings migration: legacy appearance keys → colorPalette + glass ────────
migrateGlassSetting(store);

// Local wrappers bind the store-injected functions from uploadRetryQueue.ts to
// the module-level electron-store instance, preserving all existing call sites.
const loadUploadRetryQueue = (): Record<string, UploadRetryQueueEntry> => loadUploadRetryQueueFromStore(store);
const saveUploadRetryQueue = (queue: Record<string, UploadRetryQueueEntry>) => saveUploadRetryQueueToStore(store, queue);
const loadUploadRetryState = (): UploadRetryRuntimeState => loadUploadRetryStateFromStore(store);
const saveUploadRetryState = (state: UploadRetryRuntimeState) => saveUploadRetryStateToStore(store, state);

const getLegacyDpsReportCacheDir = () => path.join(app.getPath('userData'), 'dps-report-cache');
const getDpsReportCacheDir = () => path.join(app.getPath('temp'), 'axibridge-dps-report-cache');

// ─── Learned skill-name cache ────────────────────────────────────────────────
// Names arcdps omitted from one log, recovered from another that carried them.
// Its own file rather than a `store` key: it holds thousands of entries and is
// written from the parse path, and electron-store rewrites the whole settings
// file on every `set`. See `skillNameCache.ts`.
const SKILL_NAME_CACHE_FILE = 'skill-name-cache.json';
const initSkillNameCacheFromDisk = () => {
    const file = path.join(app.getPath('userData'), SKILL_NAME_CACHE_FILE);
    const cache = initSkillNameCache({
        read: () => JSON.parse(fs.readFileSync(file, 'utf8')),
        write: (names) => {
            fs.writeFileSync(file, JSON.stringify(names), 'utf8');
        },
    });
    log.info(`[Main] Learned skill-name cache: ${cache.size} names`);
};

// ─── Duplicate-fight memory ──────────────────────────────────────────────────
// Finished fights' identities, so the other copy of a fight processed before a
// restart is still skipped after it. Its own file for the same reason as the
// skill-name cache; writes are debounced and flushed on quit.
const FIGHT_CLAIMS_FILE = 'fight-claims.json';
let fightClaimsPending: string | null = null;
let fightClaimsTimer: ReturnType<typeof setTimeout> | null = null;
const flushFightClaims = () => {
    if (fightClaimsTimer) clearTimeout(fightClaimsTimer);
    fightClaimsTimer = null;
    if (fightClaimsPending === null) return;
    const file = path.join(app.getPath('userData'), FIGHT_CLAIMS_FILE);
    const tmp = `${file}.tmp`;
    try {
        fs.writeFileSync(tmp, fightClaimsPending, 'utf8');
        fs.renameSync(tmp, file);
    } catch (err) {
        log.warn(`[Dedupe] Could not save ${FIGHT_CLAIMS_FILE}: ${err}`);
    }
    fightClaimsPending = null;
};
const initFightDedupeFromDisk = () => {
    const file = path.join(app.getPath('userData'), FIGHT_CLAIMS_FILE);
    fightDedupe = new FightDedupe(undefined, {
        read: () => JSON.parse(fs.readFileSync(file, 'utf8')),
        write: (entries) => {
            fightClaimsPending = JSON.stringify(entries);
            if (!fightClaimsTimer) fightClaimsTimer = setTimeout(flushFightClaims, 2000);
        },
    });
};

// Local wrappers bind the store- and dir-injected cache functions to this process context.
const loadDpsReportCacheIndex = () => loadDpsReportCacheIndexFn(store);
const saveDpsReportCacheIndex = (index: Record<string, DpsReportCacheEntry>) => saveDpsReportCacheIndexFn(store, index);
const clearDpsReportCache = (
    onProgress?: (data: { stage?: string; message?: string; progress?: number; current?: number; total?: number }) => void
) => clearDpsReportCacheFn(store, getDpsReportCacheDir, getLegacyDpsReportCacheDir, onProgress);
const invalidateDpsReportCacheEntry = (hash: string, reason: string) => invalidateDpsReportCacheEntryFn(store, hash, reason);
const loadDpsReportCacheEntry = (hash: string) => loadDpsReportCacheEntryFn(store, hash, activeDetailsParseKey());
const saveDpsReportCacheEntry = (hash: string, result: UploadResult, jsonDetails: any | null) => saveDpsReportCacheEntryFn(store, getDpsReportCacheDir, hash, result, jsonDetails, activeParserVersion(), activeDetailsParseKey());
const updateDpsReportCacheDetails = (hash: string, jsonDetails: any) => updateDpsReportCacheDetailsFn(store, getDpsReportCacheDir, hash, jsonDetails, activeParserVersion(), activeDetailsParseKey());


process.env.DIST = path.join(__dirname, '../../')
process.env.VITE_PUBLIC = app.isPackaged ? path.join(process.env.DIST, 'dist-react') : path.join(process.env.DIST, 'public')

let win: BrowserWindow | null
let tray: Tray | null = null
let isQuitting = false
let watcher: LogWatcher | null = null
/** Watchers on axidps's own log folders, next to `watcher` on `logDirectory`. */
let axidpsWatchers: LogWatcher[] = []
/** Bumped when `startLogWatching` gets a different log folder; a grace-delayed log from an older generation is dropped. */
let watchGeneration = 0
let watchedLogDirectory: string | null = null
let axidpsRecheckTimer: ReturnType<typeof setInterval> | null = null
const AXIDPS_RECHECK_MS = 60_000
let uploader: Uploader | null = null
let discord: DiscordNotifier | null = null
let axilogManager: AxilogManager | null = null

/**
 * Local bindings of the pure, store/discord/window-injected helpers in
 * `discordDestinationResolver.ts` to this module's own `store`, `discord` and
 * `win`. Extracted to its own module (rather than closing over these three
 * module-level bindings directly) so a unit test can drive the resolution
 * logic against a fake store without booting the rest of this file's
 * Electron-app side effects.
 */
const resolveShouldSendDiscord = () => shouldSendDiscordFn(store);
const applyDiscordDestinations = () => applyDiscordDestinationsFn(store, discord);
const handleDiscordSendResults = (sendResults: Awaited<ReturnType<DiscordNotifier['sendLog']>> | undefined) =>
    handleDiscordSendResultsFn(store, discord, win, sendResults);

const mapSliceCacheDir = () => path.join(app.getPath('userData'), 'map-tiles');

/** Build the slice for a report, or null. Never throws. */
const mapSliceFor = async (details: any, zone: string): Promise<Uint8Array | undefined> => {
    // Skip the tile fetch + renderer round trip entirely when the user turned
    // the slice off. The predicate lives in discordDestinationResolver.ts so it
    // is unit-testable against a fake store; see shouldBuildMapSlice.
    if (!shouldBuildMapSliceFn(store)) return undefined;
    const png = await buildMapSlice(details, zone, {
        cacheDir: mapSliceCacheDir(),
        requestPaint: (requestId, drawList) => {
            if (!win || win.isDestroyed()) return false;
            win.webContents.send('map-slice:paint', { requestId, drawList });
            return true;
        },
    });
    return png ? new Uint8Array(png) : undefined;
};

/**
 * The parser. `null` only until `app.whenReady`; after that a `null` binding is
 * a hard failure, not a fallback — the Elite Insights backend it used to fall
 * back to no longer exists.
 */
const getActiveParser = (): AxilogManager | null => axilogManager;

/** True when a local parse is possible right now. */
const isLocalParserAvailable = (): boolean => Boolean(axilogManager?.isInstalled());

/**
 * The installed axilog version, stamped onto every cache entry we write so a
 * later run can tell whether the parse behind it is still worth serving.
 */
const activeParserVersion = (): string | null => getActiveParser()?.getStatus().version ?? null;

/**
 * The cache key half that is not the file hash: what a parse run right now
 * would depend on. Cached details stamped with another key are re-parsed.
 * See `buildDetailsParseKey`.
 */
const activeDetailsParseKey = (): string => buildDetailsParseKey({
    parserVersion: activeParserVersion(),
    parseOptions: mapParserSettingsToAxilogOptions(getActiveParser()?.getSettings()) as unknown as Record<string, unknown>,
    pruneOptions: statsPruneOptions(),
});

// We always parse combat replay. Whether the position arrays are RETAINED locally
// is `keepCombatReplayLocally` (default on), so Map Replay and the position-derived
// sections work out of the box. `parseCombatReplay` only decides whether replay is
// PUBLISHED with a web report (see githubHandlers). Coarse pruning used to be the
// default and silently emptied features that read replay data (Revives).
const statsPruneOptions = (): { keepReplayPositions: boolean } => ({
    keepReplayPositions: resolveParserSettings(
        store.get(PARSER_SETTINGS_STORE_KEY) as Partial<ParserSettings> | undefined
    ).keepCombatReplayLocally,
});
let autoUpdateRetryAttempts = 0;
let autoUpdateRetryTimer: NodeJS.Timeout | null = null;
let resolvedRetryCount = 0;
const activeUploads = new Set<string>();
/**
 * Counts a fight once when several logs of it arrive (arcdps and axidps, or
 * other recorders). Replaced by `initFightDedupeFromDisk` once the data folder
 * is settled, so finished fights are remembered across restarts.
 */
let fightDedupe = new FightDedupe();

/**
 * Latest slim log list pushed by the renderer, held in memory so it can outlive
 * a renderer crash. Deliberately never written to disk: logs are intentionally
 * non-persistent (see the boot-time `store.delete('logs')` below), and this
 * exists only so an OOM reload does not look to the user like the list wiping
 * itself. A normal quit takes it with the process. Shape is owned by
 * `src/renderer/app/crashRecovery.ts`; main treats it as opaque.
 */
let sessionLogSnapshot: unknown[] = [];

/**
 * Set when the renderer dies abnormally and cleared by the first
 * `take-crash-recovery` call from the replacement renderer, so a recovery is
 * offered exactly once per crash.
 */
let pendingCrashRecovery: { reason: string; exitCode: number; at: number } | null = null;
const recentDiscordSends = new Map<string, number>();
const DISCORD_DEDUPE_TTL_MS = 2 * 60 * 1000;
let discordNoWebhookLogAt = 0;
let bulkUploadMode = false;
const bulkLogDetailsCache = new Map<string, any>();
const bulkLogDetailsByBaseName = new Map<string, any>();
const BULK_LOG_DETAILS_CACHE_MAX = 100;
const fileHashByPath = new Map<string, string>();
const FILE_HASH_CACHE_MAX = 1200;
const normalizeDetailsCacheKey = (filePath: string) => path.resolve(path.normalize(String(filePath || '')));
const rememberFileHash = (filePath: string, hash: string | null | undefined) => {
    const normalizedKey = normalizeDetailsCacheKey(filePath);
    if (!normalizedKey || !hash) return;
    if (fileHashByPath.has(normalizedKey)) {
        fileHashByPath.delete(normalizedKey);
    }
    fileHashByPath.set(normalizedKey, hash);
    while (fileHashByPath.size > FILE_HASH_CACHE_MAX) {
        const oldest = fileHashByPath.keys().next().value;
        if (!oldest) break;
        fileHashByPath.delete(oldest);
    }
};
const getKnownFileHash = (filePath: string): string | null => {
    const normalizedKey = normalizeDetailsCacheKey(filePath);
    if (!normalizedKey) return null;
    return fileHashByPath.get(normalizedKey) || null;
};

// ─── Local Parse Queue ──────────────────────────────────────────────────────
// Lets up to N local parses (EI dotnet process / native axilog) run at once;
// N comes from parseConcurrency.ts via the parse pool size.
const parseLimiter = createConcurrencyLimiter(parsePoolSize());
console.log(`[Main] Parse concurrency: ${parsePoolSize()}`);

// Discord posts and share links keep a width of BULK_PROCESS_CONCURRENCY.
const outboundLimiter = createConcurrencyLimiter(BULK_PROCESS_CONCURRENCY);

function queueEiParse(logPath: string, logId: string): Promise<any> {
    return parseLimiter.run(async () => {
        const parser = getActiveParser();
        if (!parser) throw new Error('No local parser is available');
        return parser.parseLog(logPath, logId);
    });
}

const BULK_LOG_DETAILS_HEAP_BUDGET_BYTES = 400 * 1024 * 1024; // 400 MB
/**
 * Floor and cooldown for the heap-pressure sweep below.
 *
 * `heapUsed` counts garbage V8 has not collected yet, and a bulk ingest
 * generates a great deal of it: a user's main.log shows heapUsed climbing
 * 419MB -> 794MB during a 48-log batch and settling at 98MB a few seconds
 * after it finished. The cache was never the memory — but the sweep fired on
 * almost every log and drained it to 3 entries, and heapUsed kept climbing
 * regardless, which is the proof it was evicting the wrong thing.
 *
 * It was not merely useless. Every evicted log's next `get-log-details` falls
 * through to the disk copy, and that read ends in a `JSON.parse` of a
 * multi-megabyte details file ON THE MAIN THREAD. Across 48 logs, re-read on
 * each hydration pass, that is seconds of event-loop block — the "AxiBridge is
 * not responding" the batch ends in.
 *
 * So the sweep keeps a floor it will not evict below on heap pressure alone
 * (the hard count cap still applies above it), and a cooldown so one noisy
 * batch cannot trigger it dozens of times in a row.
 */
/**
 * Counted in KEYS, not logs: `setBulkLogDetails` stores each log under both
 * its raw and its resolved path, which differ on Windows — so 48 keys is
 * roughly 24 logs, the same ratio as the hard cap above it.
 */
const BULK_LOG_DETAILS_CACHE_FLOOR = 48;
const BULK_LOG_DETAILS_SWEEP_COOLDOWN_MS = 10000;
let lastHeapSweepAt = 0;
const setBulkLogDetails = (filePath: string, details: any) => {
    const rawKey = String(filePath || '');
    const normalizedKey = normalizeDetailsCacheKey(filePath);
    const keys = [rawKey, normalizedKey].filter(Boolean);
    keys.forEach((key) => {
        if (bulkLogDetailsCache.has(key)) {
            bulkLogDetailsCache.delete(key);
        }
        bulkLogDetailsCache.set(key, details);
    });
    const baseName = path.basename(rawKey || normalizedKey || '');
    if (baseName) {
        if (bulkLogDetailsByBaseName.has(baseName)) {
            bulkLogDetailsByBaseName.delete(baseName);
        }
        bulkLogDetailsByBaseName.set(baseName, details);
    }
    while (bulkLogDetailsCache.size > BULK_LOG_DETAILS_CACHE_MAX) {
        const oldest = bulkLogDetailsCache.keys().next().value;
        if (!oldest) break;
        bulkLogDetailsCache.delete(oldest);
    }
    while (bulkLogDetailsByBaseName.size > BULK_LOG_DETAILS_CACHE_MAX) {
        const oldest = bulkLogDetailsByBaseName.keys().next().value;
        if (!oldest) break;
        bulkLogDetailsByBaseName.delete(oldest);
    }
    // Evict oldest entries when heap usage exceeds budget to prevent OOM.
    // Bounded by a floor and a cooldown — see BULK_LOG_DETAILS_CACHE_FLOOR for
    // why an unbounded sweep made things strictly worse.
    try {
        if (bulkLogDetailsCache.size <= BULK_LOG_DETAILS_CACHE_FLOOR) return;
        const now = Date.now();
        if (now - lastHeapSweepAt < BULK_LOG_DETAILS_SWEEP_COOLDOWN_MS) return;
        const heapUsed = process.memoryUsage().heapUsed;
        if (heapUsed <= BULK_LOG_DETAILS_HEAP_BUDGET_BYTES) return;
        lastHeapSweepAt = now;
        const evictCount = Math.min(
            Math.max(1, Math.ceil(bulkLogDetailsCache.size * 0.25)),
            bulkLogDetailsCache.size - BULK_LOG_DETAILS_CACHE_FLOOR
        );
        let evicted = 0;
        for (const key of bulkLogDetailsCache.keys()) {
            if (evicted >= evictCount) break;
            bulkLogDetailsCache.delete(key);
            evicted += 1;
        }
        // Also evict corresponding baseName entries
        evicted = 0;
        for (const key of bulkLogDetailsByBaseName.keys()) {
            if (evicted >= evictCount) break;
            bulkLogDetailsByBaseName.delete(key);
            evicted += 1;
        }
        console.log(`[Main] Heap budget exceeded (${(heapUsed / 1024 / 1024).toFixed(0)}MB). Evicted ${evictCount} oldest cache entries. Remaining: ${bulkLogDetailsCache.size} entries.`);
    } catch { /* memory check failure should not block cache updates */ }
};
const getBulkLogDetails = (filePath: string) => {
    const rawKey = String(filePath || '');
    const normalizedKey = normalizeDetailsCacheKey(filePath);
    const direct = (rawKey && bulkLogDetailsCache.get(rawKey))
        || (normalizedKey && bulkLogDetailsCache.get(normalizedKey));
    if (direct) return direct;
    const baseName = path.basename(rawKey || normalizedKey || '');
    if (!baseName) return null;
    return bulkLogDetailsByBaseName.get(baseName) || null;
};
/**
 * Rehydrate a log's details from the persistent on-disk cache.
 *
 * `bulkLogDetailsCache` is a memory-budgeted LRU: a session with a few dozen
 * large logs will blow the 400MB budget and evict most of them. Before this
 * existed, an evicted log was gone for good — `get-log-details` reported
 * "Details not found", the log contributed no fight to any aggregate, and its
 * row rendered with a blank date. The pruned details are still on disk, so read
 * them back instead of treating LRU residency as the source of truth.
 *
 * The in-memory cache is re-warmed unless we are both over the heap budget and
 * already holding a useful number of entries. Refusing to warm purely because
 * heapUsed is high was self-defeating during a bulk ingest: heapUsed is high
 * for the whole batch (mostly uncollected parse garbage), so every rehydrated
 * log was dropped again immediately and the NEXT hydration pass re-read the
 * same multi-megabyte file and re-parsed it on this thread. The result was the
 * same disk round-trip this function exists to avoid, 48 times over.
 */
const loadPersistedLogDetails = async (filePath: string): Promise<any | null> => {
    if (!filePath) return null;
    try {
        let hash = getKnownFileHash(filePath);
        if (!hash) {
            if (!fs.existsSync(filePath)) return null;
            hash = await computeFileHash(filePath);
            rememberFileHash(filePath, hash);
        }
        const cachedDetails = await readCachedDetailsFileFn(store, hash);
        if (!cachedDetails || cachedDetails.error || !hasUsableFightDetails(cachedDetails)) return null;
        // Caches written before the per-target compaction still carry the
        // full players x targets x seconds arrays.
        const details = compactPlayerTimeSeries(cachedDetails);
        if (bulkLogDetailsCache.size < BULK_LOG_DETAILS_CACHE_FLOOR
            || process.memoryUsage().heapUsed < BULK_LOG_DETAILS_HEAP_BUDGET_BYTES) {
            setBulkLogDetails(filePath, details);
        }
        return details;
    } catch (err) {
        console.warn(`[Main] Failed to rehydrate details for ${filePath}: ${String(err)}`);
        return null;
    }
};

const globalManifestPath = () => path.join(process.cwd(), 'dev', 'manifest.json');

// Serialized: several parses finish together and share one file.
const updateGlobalManifest = createManifestUpdater({
    buildEntry: buildManifestEntry,
    write: async (logs) => {
        await fs.promises.mkdir(path.dirname(globalManifestPath()), { recursive: true });
        await fs.promises.writeFile(globalManifestPath(), JSON.stringify({ updatedAt: new Date().toISOString(), logs }, null, 2), 'utf-8');
    },
});
const GITHUB_PROTOCOL = 'axibridge';
const VITE_DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL'] || 'http://localhost:5177';

const getUploadRetryQueuePayload = (): UploadRetryQueuePayload =>
    buildUploadRetryQueuePayloadRaw(loadUploadRetryQueue(), loadUploadRetryState(), resolvedRetryCount);

const sendUploadRetryQueueUpdate = () => {
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send('upload-retry-queue-updated', getUploadRetryQueuePayload());
};

const setUploadRetryPaused = (paused: boolean, reason: string | null = null) => {
    saveUploadRetryState(buildUploadRetryPauseState(paused, reason));
    sendUploadRetryQueueUpdate();
};

const markUploadRetryFailure = (filePath: string, error: string, statusCode?: number) => {
    const queue = loadUploadRetryQueue();
    const previousAttempts = queue[filePath]?.attempts || 0;
    queue[filePath] = {
        filePath,
        error,
        statusCode,
        category: inferUploadRetryFailureCategory(error, statusCode),
        failedAt: new Date().toISOString(),
        attempts: previousAttempts + 1,
        state: 'failed'
    };
    saveUploadRetryQueue(trimUploadRetryQueue(queue));
    sendUploadRetryQueueUpdate();
};

const markUploadRetrying = (filePath: string) => {
    const queue = loadUploadRetryQueue();
    const existing = queue[filePath];
    if (!existing) return;
    queue[filePath] = {
        ...existing,
        state: 'retrying'
    };
    saveUploadRetryQueue(queue);
    sendUploadRetryQueueUpdate();
};

const markUploadRetryResolved = (filePath: string) => {
    const queue = loadUploadRetryQueue();
    if (!queue[filePath]) return;
    delete queue[filePath];
    resolvedRetryCount += 1;
    saveUploadRetryQueue(queue);
    sendUploadRetryQueueUpdate();
};

// ─── Share link (Tier 1) ────────────────────────────────────────────────────
// Publish a parsed report and return the link that addresses it.
//
// Unlike the dps.report upload this CANNOT run in parallel with the parse: it
// publishes the parsed report, so it has nothing to send until the details
// exist. It therefore sits on the critical path ahead of the Discord post,
// which is deliberate — the embed links to this URL, so posting first would
// post the wrong link.
//
// Every failure here is non-fatal by design: `shareLog` resolves
// `{ success: false }` rather than throwing, and a log with no share link still
// has its permalink (when dps.report ran) and its stats.
//
// Shared by BOTH ingest paths. It used to live inline in the local-parse
// branch, which meant a log that took the upload-only path — a full cache hit,
// no local parser, or a parse that threw — never got a link at all, fell back
// to labelling itself "Open dps.report Report", and had to be minted by hand
// from the log card.
const mintShareLink = async (
    details: any,
    filePath: string
): Promise<{ shareUrl?: string; shareId?: string }> => {
    const shareLink: { shareUrl?: string; shareId?: string } = {};
    if (!details) return shareLink;
    try {
        const target = await resolveShareTarget(store);
        if (!target) return shareLink;
        const githubToken = (store.get('githubToken') as string | undefined) ?? null;
        const shared = await shareLog(details, filePath, { target, githubToken });
        if (shared.success && shared.url) {
            shareLink.shareUrl = shared.url;
            shareLink.shareId = shared.code;
            log.info(`[Main] Share link minted for ${filePath}: ${shared.url}`);
        } else {
            // electron-log, not console: a share that silently falls back to no
            // link is the single most likely thing to need diagnosing from a
            // user's main.log, and console.* never reaches that file.
            log.error(`[Main] Share link failed for ${filePath}: ${shared.error || 'unknown error'}`);
        }
    } catch (shareError: any) {
        log.error(`[Main] Share link threw for ${filePath}:`, shareError?.message || shareError);
    }
    return shareLink;
};

// The body of `processLogFile`. Split out so the `activeUploads` entry can be
// released in a single `finally` below, no matter which of the many paths
// through here returns or throws.
type ProcessLogOptions = {
    retry?: boolean;
    /** Detected by a folder watcher: the renderer has no row for it yet. */
    live?: boolean;
};

/**
 * Whether `filePath` is another copy of a fight already claimed
 * this session, or finished before a restart (see `FightDedupe`). A duplicate is skipped before the hash,
 * cache, parse, upload and Discord post; a row the renderer already shows for
 * it is finished so it never sits pending.
 */
const skipDuplicateFight = async (filePath: string, options?: ProcessLogOptions): Promise<boolean> => {
    const ext = path.extname(filePath).toLowerCase();
    if (ext !== '.evtc' && ext !== '.zevtc') return false;
    const identity = await readFightIdentity(filePath);
    if (!identity) return false;
    const { duplicateOf } = fightDedupe.claim(filePath, identity);
    if (!duplicateOf) return false;
    console.log(`[Dedupe] ${filePath} is the same fight as ${duplicateOf}, skipped`);
    markUploadRetryResolved(filePath);
    const rowUpdate = duplicateRowUpdate(filePath, duplicateOf, { rowShown: !options?.live });
    if (rowUpdate) win?.webContents.send('upload-complete', rowUpdate);
    return true;
};

/** Resolves true when the log was handled, false when its run failed (so its fight claim must be released). */
const runLogFile = async (filePath: string, fileId: string, options?: ProcessLogOptions): Promise<boolean> => {

    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.json') {
        // Local EI JSON import — skip dps.report entirely
        win?.webContents.send('upload-status', { id: fileId, filePath, status: 'calculating' });
        try {
            const raw = await fs.promises.readFile(filePath, 'utf-8');
            let jsonDetails = JSON.parse(raw);

            if (jsonDetails && !jsonDetails.error) {
                jsonDetails = attachConditionMetrics(jsonDetails);
            }

            const hasUsableDetails = Boolean(jsonDetails && !jsonDetails.error && hasUsableFightDetails(jsonDetails));
            const prunedDetails = hasUsableDetails ? pruneDetailsForStats(jsonDetails, statsPruneOptions()) : null;
            if (prunedDetails) void accessState.gate?.checkIdentities(recorderIdentities(prunedDetails));
            jsonDetails = null; // Release full JSON for GC

            const playerCount = getDetailsPlayerCount(prunedDetails);
            const dashboardSummary = prunedDetails ? buildDashboardSummaryFromDetails(prunedDetails) : undefined;
            const squadGuilds = prunedDetails ? extractSquadGuilds(prunedDetails) : undefined;

            if (prunedDetails) {
                setBulkLogDetails(filePath, prunedDetails);
                void updateGlobalManifest(prunedDetails, filePath);
            }
            if (prunedDetails && win?.webContents && !bulkUploadMode) {
                win.webContents.send('details-prewarm', {
                    logId: fileId,
                    filePath,
                    details: prunedDetails,
                });
            }

            win?.webContents.send('upload-complete', {
                id: fileId,
                permalink: '',
                filePath,
                fightName: prunedDetails?.fightName || fileId,
                fightLabel: buildFightLabelFromDetails(prunedDetails),
                encounterDuration: prunedDetails?.encounterDuration,
                uploadTime: prunedDetails?.uploadTime || Date.now() / 1000,
                status: hasUsableDetails ? 'calculating' : 'success',
                detailsStatus: hasUsableDetails ? 'available' as const : 'idle' as const,
                // An imported EI JSON never carries axilog's native container,
                // so the migrated readers render it empty. Recording where the
                // details came from is what lets the renderer say so.
                parseSource: 'json-import' as const,
                playerCount,
                dashboardSummary,
                squadGuilds
            });
            console.log(`[Main] Local JSON import complete: ${filePath} players=${playerCount ?? 'n/a'}`);
        } catch (jsonError: any) {
            console.error('[Main] Local JSON import failed:', jsonError?.message || jsonError);
            win?.webContents.send('upload-complete', {
                id: fileId,
                filePath,
                status: 'error',
                error: jsonError?.message || 'Failed to read local JSON file'
            });
            return false;
        }
        return true;
    }

    if (await skipDuplicateFight(filePath, options)) return true;

    if (options?.retry) {
        markUploadRetrying(filePath);
    }

    // Common: compute hash and check cache before choosing EI vs dps.report path.
    let cacheKey: string | null = null;
    try {
        cacheKey = await computeFileHash(filePath);
        rememberFileHash(filePath, cacheKey);
    } catch (hashError: any) {
        console.warn('[Main] Failed to compute log hash for cache:', hashError?.message || hashError);
    }

    let cached = null as null | { entry: DpsReportCacheEntry; jsonDetails: any | null; detailsStale?: boolean };
    if (cacheKey) {
        cached = await loadDpsReportCacheEntry(cacheKey);
        if (!cached) {
            console.log(`[Cache] Miss for ${filePath}.`);
        }
    }

    // If we have a full cache hit (permalink + usable details), use it directly
    // regardless of EI availability — no need to re-parse or re-upload.
    // Exception: when local EI is installed, treat the cache as stale if it lacks
    // combatReplayMetaData. We now always parse replay (EI v3.24+ only emits the
    // distToCom/stackDist distance scalars when it does), so a cache without
    // combatReplayMetaData was produced by the old replay-off path and has
    // distToCom/stackDist == 0 — i.e. Closest to Tag stuck at 0. Re-parsing heals
    // those histories. (Independent of the parseCombatReplay retention setting,
    // which only controls whether positions are kept.)
    //
    // Details from a different parse — another axilog version, other parse or
    // prune options, an older pruning schema, or an entry from before the
    // parse key existed — never get this far: `loadDpsReportCacheEntry` skips
    // them (`detailsStale`) so they are re-parsed. That replaced both the 24 h
    // details TTL and the MIN_PARSER_VERSION floor.
    const eiInstalled = isLocalParserAvailable();
    const cachedDetailsLackReplay = eiInstalled
        && cached?.jsonDetails
        // A native parse has no EI `combatReplayMetaData`; its replay lives in
        // `native.blocks.replay` (Step N), so only an EI-shaped copy can lack it.
        && !cached.jsonDetails.native
        && !cached.jsonDetails.combatReplayMetaData;
    const cachedHasUsableDetails = Boolean(
        cached?.entry?.result
        && cached?.jsonDetails
        && !cached.jsonDetails.error
        && hasUsableFightDetails(cached.jsonDetails)
        && !cachedDetailsLackReplay
    );
    if (cachedDetailsLackReplay) {
        console.log(`[Cache] Cached details for ${filePath} lack combatReplayMetaData; forcing EI re-parse.`);
    }
    if (cached?.detailsStale) {
        console.log(`[Cache] Cached details for ${filePath} came from a different parse (${cached.entry.parseKey ?? 'unkeyed'}); forcing re-parse.`);
    }

    // ─── Local-parser-first path ────────────────────────────────────────────
    // When a local parser (EI by default, axilog when opted into) is available
    // and we don't have a full cache hit, parse locally and upload to
    // dps.report in parallel for the permalink. This is the only path that
    // produces stats; dps.report is never a parse source.
    let localParseError: string | null = null;
    if (!cachedHasUsableDetails && isLocalParserAvailable()) {
        win?.webContents.send('upload-status', { id: fileId, filePath, status: 'parsing' });

        // Set up local parse progress callback
        getActiveParser()?.setParseProgressCallback((data: string) => {
            win?.webContents.send('parser:parse-progress', { logId: fileId, filePath, data });
        });

        // Start dps.report upload in parallel (for permalink only) — don't await yet.
        // Runs even when share links have somewhere to write: the permalink backs
        // the always-on dps.report alt link on every fight row, so skipping it
        // would leave that column blank. Only `dpsReportEnabled: false` stops it.
        // See `shouldUploadToDpsReport`.
        const permalinkPromise = uploader && shouldUploadToDpsReport(store)
            ? uploader.upload(filePath).catch((err: any) => {
                console.warn(`[Main] dps.report parallel upload failed for ${filePath}:`, err?.message || err);
                return null as UploadResult | null;
            })
            : Promise.resolve(null as UploadResult | null);

        try {
            let eiJson = await queueEiParse(filePath, fileId);
            console.log(`[Main] EI parse succeeded for ${filePath}`);

            // Enrich and prune
            if (eiJson && !eiJson.error) {
                eiJson = attachConditionMetrics(eiJson);
            }
            const hasUsableDetails = Boolean(eiJson && !eiJson.error && hasUsableFightDetails(eiJson));
            const prunedDetails = hasUsableDetails ? pruneDetailsForStats(eiJson, statsPruneOptions()) : null;
            // Stamped before the details are saved or sent, so the gzipped file carries it too.
            stampDetailsParseKey(prunedDetails, activeDetailsParseKey());
            if (prunedDetails) void accessState.gate?.checkIdentities(recorderIdentities(prunedDetails));
            eiJson = null; // Release full JSON for GC

            const playerCount = getDetailsPlayerCount(prunedDetails);
            const dashboardSummary = prunedDetails ? buildDashboardSummaryFromDetails(prunedDetails) : undefined;
            const squadGuilds = prunedDetails ? extractSquadGuilds(prunedDetails) : undefined;
            const detailsSummary = {
                fightName: prunedDetails?.fightName,
                fightLabel: buildFightLabelFromDetails(prunedDetails),
                encounterDuration: prunedDetails?.encounterDuration,
                uploadTime: prunedDetails?.uploadTime,
                success: prunedDetails?.success
            };

            // Cache the EI-parsed result.  Use a synthetic UploadResult from cache
            // if available, otherwise build a minimal one until the permalink arrives.
            const cachedResult = cached?.entry?.result;
            const syntheticResult: UploadResult = cachedResult || {
                id: fileId,
                permalink: '',
                userToken: '',
                fightName: prunedDetails?.fightName || fileId,
                encounterDuration: prunedDetails?.encounterDuration,
                uploadTime: prunedDetails?.uploadTime || Date.now() / 1000,
            };

            if (cacheKey && !cachedResult) {
                await saveDpsReportCacheEntry(cacheKey, syntheticResult, prunedDetails);
            } else if (cacheKey && cachedResult && prunedDetails) {
                await updateDpsReportCacheDetails(cacheKey, prunedDetails);
            }

            markUploadRetryResolved(filePath);

            if (prunedDetails) {
                setBulkLogDetails(filePath, prunedDetails);
                void updateGlobalManifest(prunedDetails, filePath);
            }

            // Pre-warm renderer memory cache
            if (prunedDetails && win?.webContents && !bulkUploadMode) {
                win.webContents.send('details-prewarm', {
                    logId: syntheticResult.id || filePath,
                    filePath,
                    details: prunedDetails,
                });
            }

            const shareLink = await outboundLimiter.run(() => mintShareLink(prunedDetails, filePath));

            // Discord notifications — must happen before upload-complete to match
            // the dps.report ordering (discord → upload-complete), otherwise the
            // card flips from "done" back to "discord" status.
            const enemySplitSettings = {
                image: false,
                embed: false,
                tiled: false,
                ...(store.get('discordEnemySplitSettings') as any || {})
            };
            const globalSplitEnemiesByTeam = Boolean(store.get('discordSplitEnemiesByTeam', false));
            const splitEnemiesByTeam = globalSplitEnemiesByTeam || Boolean(enemySplitSettings.embed);
            const shouldSendDiscord = resolveShouldSendDiscord();

            // The parallel dps.report upload is what supplies the permalink the
            // Discord embed links its title to. It was started before the local
            // parse, so it has usually resolved by now — but it must be awaited,
            // otherwise every freshly-parsed log posts with an empty URL.
            if (shouldSendDiscord && !syntheticResult.permalink) {
                const resolvedPermalink = await waitForPermalink(permalinkPromise);
                if (resolvedPermalink) {
                    syntheticResult.permalink = resolvedPermalink;
                } else if (!shareLink.shareUrl) {
                    // Only a problem when the embed has no link at all. With a
                    // share link there is nothing to wait for — the dps.report
                    // upload was skipped on purpose.
                    console.warn(`[Main] No report link available for ${filePath}; posting Discord embed without one.`);
                }
            }

            if (shouldSendDiscord) {
                win?.webContents.send('upload-status', {
                    id: fileId,
                    filePath,
                    status: 'discord',
                    permalink: syntheticResult.permalink,
                    ...shareLink,
                    uploadTime: syntheticResult.uploadTime,
                    encounterDuration: syntheticResult.encounterDuration,
                    fightName: syntheticResult.fightName
                });
                try {
                    const dedupeKey = cacheKey || syntheticResult.id || filePath;
                    const now = Date.now();
                    const lastSentAt = recentDiscordSends.get(dedupeKey);
                    if (lastSentAt && now - lastSentAt < DISCORD_DEDUPE_TTL_MS) {
                        console.warn(`[Main] Skipping duplicate Discord post for ${filePath} (dedupe key: ${dedupeKey}).`);
                    } else {
                        recentDiscordSends.set(dedupeKey, now);
                        if (recentDiscordSends.size > 500) {
                            for (const [key, timestamp] of recentDiscordSends) {
                                if (now - timestamp > DISCORD_DEDUPE_TTL_MS) {
                                    recentDiscordSends.delete(key);
                                }
                            }
                        }
                        const sendResults = await outboundLimiter.run(async () => {
                            const mapSlicePng = await mapSliceFor(prunedDetails, prunedDetails?.fightName ?? '');
                            return discord?.sendLog({ ...syntheticResult, ...shareLink, filePath, mode: 'embed', splitEnemiesByTeam, mapSlicePng }, prunedDetails);
                        });
                        handleDiscordSendResults(sendResults);
                    }
                } catch (discordError: any) {
                    console.error('[Main] Discord notification failed:', discordError?.message || discordError);
                }
            } else {
                const now = Date.now();
                if (now - discordNoWebhookLogAt > 15000) {
                    console.log('[Main] Discord notifications disabled: no webhook selected.');
                    discordNoWebhookLogAt = now;
                }
            }

            // Send upload-complete with EI data (permalink may be empty until dps.report resolves)
            win?.webContents.send('upload-complete', {
                ...syntheticResult,
                ...detailsSummary,
                ...shareLink,
                filePath,
                status: hasUsableDetails ? 'calculating' : 'success',
                detailsStatus: hasUsableDetails ? 'available' as const : 'idle' as const,
                // Whichever engine actually ran. Only 'axilog' attaches native.
                parseSource: 'axilog' as const,
                playerCount,
                dashboardSummary,
                squadGuilds
            });
            console.log(`[Main] upload-complete (EI): ${filePath} players=${playerCount ?? 'n/a'}`);

            // Await the dps.report permalink and attach it asynchronously
            permalinkPromise.then(async (uploadResult) => {
                if (uploadResult && !uploadResult.error && uploadResult.permalink) {
                    console.log(`[Main] dps.report permalink resolved for ${filePath}: ${uploadResult.permalink}`);
                    // Update cache with the real permalink
                    if (cacheKey) {
                        await saveDpsReportCacheEntry(cacheKey, uploadResult, prunedDetails);
                    }
                    // Notify renderer of the permalink
                    win?.webContents.send('upload-permalink', {
                        id: fileId,
                        filePath,
                        permalink: uploadResult.permalink,
                    });
                } else if (uploadResult?.error) {
                    console.warn(`[Main] dps.report upload returned error for ${filePath}: ${uploadResult.error}`);
                }
            }).catch((err: any) => {
                console.warn(`[Main] dps.report permalink resolution failed for ${filePath}:`, err?.message || err);
            });

            return true;
        } catch (eiError: any) {
            // No parse fallback exists any more — dps.report's JSON carries no
            // Axilog data. Fall through only to resolve the permalink and post
            // the embed, then report the log as failed.
            localParseError = eiError?.message || String(eiError) || 'Unknown parse error';
            console.error(`[Main] Local parse failed for ${filePath}:`, localParseError);
        }
    }

    // ─── Upload-only path ───────────────────────────────────────────────────
    // Reached three ways: a full cache hit made the local parse unnecessary, no
    // local parser is installed yet, or the local parse threw. In all three,
    // dps.report is an upload target and nothing more — it supplies the
    // permalink the Discord embed links its title to, never the stats.
    //
    // It used to be a parse fallback too. It cannot be one any more: its JSON
    // carries no Axilog data, so every migrated reader renders a log sourced
    // from it empty while the dashboard still shows a confident-looking total.
    // A log we cannot parse locally is reported as such instead.
    try {
        // Details come from the local cache or not at all. An entry written
        // before the Axilog cutover has no carry-set; the coverage banner
        // surfaces that and offers the re-parse that repairs it.
        //
        // Computed BEFORE the upload decision because a skipped dps.report
        // upload has to synthesise a result, and the details are what name the
        // fight in it.
        let cachedDetails = cached?.jsonDetails && !cached.jsonDetails.error ? cached.jsonDetails : null;
        if (cachedDetails) {
            cachedDetails = attachConditionMetrics(cachedDetails);
        }
        const hasUsableDetails = Boolean(cachedDetails && hasUsableFightDetails(cachedDetails));
        const prunedDetails = hasUsableDetails ? pruneDetailsForStats(cachedDetails, statsPruneOptions()) : null;
        stampDetailsParseKey(prunedDetails, cached?.entry?.parseKey);
        if (prunedDetails) void accessState.gate?.checkIdentities(recorderIdentities(prunedDetails));
        cachedDetails = null;

        let result = cached?.entry?.result || null;
        if (!result) {
            if (shouldUploadToDpsReport(store)) {
                if (!uploader) {
                    throw new Error('Uploader not initialized.');
                }
                win?.webContents.send('upload-status', { id: fileId, filePath, status: 'uploading' });
                result = await uploader.upload(filePath);
            } else {
                // The user opted out of dps.report entirely, so nothing is
                // uploaded — the same rule the local-parse path applies to its
                // parallel upload. This branch used to call `uploader.upload`
                // unconditionally, which is why `dpsReportEnabled: false` still
                // produced dps.report traffic.
                //
                // Nothing downstream tolerates a null result, so synthesise the
                // record it reads; the share link below supplies the log's URL.
                result = {
                    id: fileId,
                    permalink: '',
                    userToken: '',
                    fightName: prunedDetails?.fightName || fileId,
                    encounterDuration: prunedDetails?.encounterDuration,
                    uploadTime: prunedDetails?.uploadTime || Date.now() / 1000,
                };
            }
        }

        if (!result || result.error) {
            markUploadRetryFailure(filePath, result?.error || 'Unknown upload error', result?.statusCode);
            win?.webContents.send('upload-complete', { ...result, filePath, status: 'error' });
            console.log(`[Main] upload-complete error: ${filePath} msg=${result?.error || 'unknown'}`);
            return false;
        }

        if (cached?.entry?.result) {
            console.log(`[Main] Cache hit for ${filePath}. Using cached dps.report permalink.`);
        } else {
            console.log(`[Main] Upload successful: ${result.permalink}.`);
        }

        if (cacheKey && !cached?.entry?.result) {
            await saveDpsReportCacheEntry(cacheKey, result, prunedDetails);
        }

        markUploadRetryResolved(filePath);

        // A cache hit reaches here with perfectly good details and no link of
        // its own, so it mints one too — that is what heals a re-added log
        // instead of leaving it stuck on a dps.report permalink.
        const shareLink = await outboundLimiter.run(() => mintShareLink(prunedDetails, filePath));

        const shouldSendDiscord = resolveShouldSendDiscord();

        if (shouldSendDiscord) {
            const enemySplitSettings = {
                image: false,
                embed: false,
                tiled: false,
                ...(store.get('discordEnemySplitSettings') as any || {})
            };
            const globalSplitEnemiesByTeam = Boolean(store.get('discordSplitEnemiesByTeam', false));
            const splitEnemiesByTeam = globalSplitEnemiesByTeam || Boolean(enemySplitSettings.embed);

            win?.webContents.send('upload-status', {
                id: fileId,
                filePath,
                status: 'discord',
                permalink: result.permalink,
                ...shareLink,
                uploadTime: result.uploadTime,
                encounterDuration: result.encounterDuration,
                fightName: result.fightName
            });

            try {
                const dedupeKey = cacheKey || result.id || filePath;
                const now = Date.now();
                const lastSentAt = recentDiscordSends.get(dedupeKey);
                if (lastSentAt && now - lastSentAt < DISCORD_DEDUPE_TTL_MS) {
                    console.warn(`[Main] Skipping duplicate Discord post for ${filePath} (dedupe key: ${dedupeKey}).`);
                } else {
                    recentDiscordSends.set(dedupeKey, now);
                    if (recentDiscordSends.size > 500) {
                        for (const [key, timestamp] of recentDiscordSends) {
                            if (now - timestamp > DISCORD_DEDUPE_TTL_MS) {
                                recentDiscordSends.delete(key);
                            }
                        }
                    }
                    // `prunedDetails` is null when the local parse failed, which
                    // posts the link-only embed rather than nothing at all.
                    const sendResults = await outboundLimiter.run(async () => {
                        const mapSlicePng = await mapSliceFor(prunedDetails, prunedDetails?.fightName ?? '');
                        return discord?.sendLog({ ...result, ...shareLink, filePath, mode: 'embed', splitEnemiesByTeam, mapSlicePng }, prunedDetails);
                    });
                    handleDiscordSendResults(sendResults);
                }
            } catch (discordError: any) {
                console.error('[Main] Discord notification failed:', discordError?.message || discordError);
            }
        } else {
            const now = Date.now();
            if (now - discordNoWebhookLogAt > 15000) {
                console.log('[Main] Discord notifications disabled: no webhook selected.');
                discordNoWebhookLogAt = now;
            }
        }

        // The log reached here because parsing it locally failed. The upload
        // succeeded, so the permalink and the embed are live — but there are no
        // stats, and saying so beats contributing zeros to every total.
        if (localParseError) {
            win?.webContents.send('upload-complete', {
                ...result,
                filePath,
                status: 'error',
                error: `Local parse failed: ${localParseError}`
            });
            console.log(`[Main] upload-complete parse-failure: ${filePath} msg=${localParseError}`);
            return false;
        }

        const playerCount = getDetailsPlayerCount(prunedDetails);
        const dashboardSummary = prunedDetails ? buildDashboardSummaryFromDetails(prunedDetails) : undefined;
        const squadGuilds = prunedDetails ? extractSquadGuilds(prunedDetails) : undefined;
        const detailsSummary = {
            fightName: prunedDetails?.fightName,
            fightLabel: buildFightLabelFromDetails(prunedDetails),
            encounterDuration: prunedDetails?.encounterDuration,
            uploadTime: prunedDetails?.uploadTime,
            success: prunedDetails?.success
        };
        if (prunedDetails) {
            setBulkLogDetails(filePath, prunedDetails);
            void updateGlobalManifest(prunedDetails, filePath);
        }
        // Pre-warm renderer memory cache (LRU only, no IndexedDB).
        // Skip during bulk upload — IPC deserialization of 10-40MB objects blocks the renderer.
        // Details flow via hydration after bulk upload ends.
        if (prunedDetails && win?.webContents && !bulkUploadMode) {
            win.webContents.send('details-prewarm', {
                logId: result.id || filePath,
                filePath,
                details: prunedDetails,
            });
        }
        win?.webContents.send('upload-complete', {
            ...result,
            ...detailsSummary,
            ...shareLink,
            filePath,
            status: hasUsableDetails ? 'calculating' : 'success',
            detailsStatus: hasUsableDetails ? 'available' as const : 'idle' as const,
            // Deliberately no `parseSource`: these details came off disk and the
            // cache does not record which engine produced them. A log that makes
            // no claim is checked against its details once they hydrate; one that
            // claims wrongly is never rechecked.
            playerCount,
            dashboardSummary,
            squadGuilds
        });
        console.log(`[Main] upload-complete${bulkUploadMode ? ' (bulk)' : ''}: ${filePath} players=${playerCount ?? 'n/a'}`);
        return true;
    } catch (error: any) {
        console.error('[Main] Log processing failed:', error?.message || error);
        markUploadRetryFailure(filePath, error?.message || 'Unknown error during processing', error?.statusCode || error?.response?.status);
        win?.webContents.send('upload-complete', {
            id: fileId,
            filePath,
            status: 'error',
            error: error?.message || 'Unknown error during processing'
        });
        console.log(`[Main] upload-complete exception: ${filePath} msg=${error?.message || error}`);
        return false;
    }
};

// `activeUploads` is what stops the same file being ingested twice, so an entry
// that is added and never removed silently blocks every later attempt at that
// log — the user sees nothing but `processLogFile skipped (already active)` in
// the log and a card that never leaves "pending". The body has many exits
// (an early `return` per path, throws from the parse, and awaits on the share
// step that can be slow), so the release belongs in one `finally` here rather
// than being repeated at each of them, where it was previously missed on the
// local-parse path.
const processLogFile = async (filePath: string, options?: ProcessLogOptions) => {
    const fileId = path.basename(filePath);
    if (activeUploads.has(filePath)) {
        console.log(`[Main] processLogFile skipped (already active): ${filePath}`);
        return;
    }
    activeUploads.add(filePath);
    console.log(`[Main] processLogFile start: ${filePath}`);
    let succeeded = false;
    try {
        succeeded = await runLogFile(filePath, fileId, options);
    } finally {
        // A failed run gives up its fight claim so a retry (or the other
        // logger's copy of the fight) is not skipped as a duplicate.
        if (!succeeded) fightDedupe.release(filePath);
        else fightDedupe.confirm(filePath);
        activeUploads.delete(filePath);
    }
};

const migrateLegacySettings = () => {
    if (!app.isPackaged) return;
    if (store.get('bridgeSettingsMigrated')) return;

    const appData = app.getPath('appData');
    const legacyDirs = ['gw2-arc-log-uploader', 'GW2 Arc Log Uploader'];
    const legacyPaths = legacyDirs.map((dir) => path.join(appData, dir, 'config.json'));

    let legacyData: Record<string, any> | null = null;
    for (const legacyPath of legacyPaths) {
        if (!fs.existsSync(legacyPath)) continue;
        try {
            const raw = fs.readFileSync(legacyPath, 'utf8');
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
                legacyData = parsed;
                break;
            }
        } catch {
            // Ignore invalid legacy config.
        }
    }

    if (!legacyData) {
        store.set('bridgeSettingsMigrated', true);
        return;
    }

    const currentData = store.store || {};
    if (Object.keys(currentData).length === 0) {
        store.store = { ...legacyData, bridgeSettingsMigrated: true };
        return;
    }

    Object.entries(legacyData).forEach(([key, value]) => {
        if (currentData[key] === undefined) {
            store.set(key, value);
        }
    });
    store.set('bridgeSettingsMigrated', true);
};

const shouldRunBridgeMigration = (version: string | null) => {
    const parsed = parseVersion(version);
    if (!parsed) return false;
    return compareVersion(parsed, [1, 12, 0]) > 0;
};

const migrateLegacyInstallName = () => {
    if (!app.isPackaged || !shouldRunBridgeMigration(app.getVersion())) return;
    const legacyPrefix = 'gw2_arc_log_uploader';
    const newPrefix = 'ArcBridge';

    if (process.platform === 'linux') {
        const appImagePath = process.env.APPIMAGE;
        if (!appImagePath) return;
        const baseName = path.basename(appImagePath);
        if (!baseName.startsWith(legacyPrefix)) return;
        const newName = baseName.replace(legacyPrefix, newPrefix);
        const targetPath = path.join(path.dirname(appImagePath), newName);
        if (fs.existsSync(targetPath)) return;
        try {
            fs.copyFileSync(appImagePath, targetPath);
            fs.chmodSync(targetPath, 0o755);
            log.info(`[Bridge] Created new AppImage name: ${targetPath}`);
        } catch (err: any) {
            log.warn(`[Bridge] Failed to copy AppImage to new name: ${err?.message || err}`);
        }
        return;
    }

    if (process.platform === 'win32') {
        const portablePath = process.env.PORTABLE_EXECUTABLE;
        if (!portablePath) return;
        const baseName = path.basename(portablePath);
        if (!baseName.startsWith(legacyPrefix)) return;
        const newName = baseName.replace(legacyPrefix, newPrefix);
        const targetPath = path.join(path.dirname(portablePath), newName);
        if (fs.existsSync(targetPath)) return;
        try {
            fs.copyFileSync(portablePath, targetPath);
            log.info(`[Bridge] Created new portable name: ${targetPath}`);
        } catch (err: any) {
            log.warn(`[Bridge] Failed to copy portable exe to new name: ${err?.message || err}`);
        }
    }
};

const migrateArcBridgeInstallName = () => {
    if (!app.isPackaged) return;
    const legacyPrefix = 'ArcBridge';
    const newPrefix = 'AxiBridge';

    if (process.platform === 'linux') {
        const appImagePath = process.env.APPIMAGE;
        if (!appImagePath) return;
        const baseName = path.basename(appImagePath);
        if (!baseName.startsWith(legacyPrefix)) return;
        // Don't rename if already AxiBridge
        if (baseName.startsWith(newPrefix)) return;
        const newName = baseName.replace(legacyPrefix, newPrefix);
        const targetPath = path.join(path.dirname(appImagePath), newName);
        if (fs.existsSync(targetPath)) return;
        try {
            fs.copyFileSync(appImagePath, targetPath);
            fs.chmodSync(targetPath, 0o755);
            log.info(`[Bridge] Created new AppImage name: ${targetPath}`);
        } catch (err: any) {
            log.warn(`[Bridge] Failed to copy AppImage to new name: ${err?.message || err}`);
        }
        return;
    }

    if (process.platform === 'win32') {
        const portablePath = process.env.PORTABLE_EXECUTABLE;
        if (!portablePath) return;
        const baseName = path.basename(portablePath);
        if (!baseName.startsWith(legacyPrefix)) return;
        if (baseName.startsWith(newPrefix)) return;
        const newName = baseName.replace(legacyPrefix, newPrefix);
        const targetPath = path.join(path.dirname(portablePath), newName);
        if (fs.existsSync(targetPath)) return;
        try {
            fs.copyFileSync(portablePath, targetPath);
            log.info(`[Bridge] Created new portable name: ${targetPath}`);
        } catch (err: any) {
            log.warn(`[Bridge] Failed to copy portable exe to new name: ${err?.message || err}`);
        }
    }
};


function getIconPath(): string {
    const variant = process.platform === 'linux' || nativeTheme.shouldUseDarkColors ? 'white' : 'black';
    return path.join(process.env.VITE_PUBLIC || '', `img/AxiBridge-${variant}.png`);
}

/** Build a multi-size nativeImage suitable for both tray and window icons. */
function getAppIcon(): Electron.NativeImage {
    const raw = nativeImage.createFromPath(getIconPath());
    // Windows needs explicit standard sizes for the taskbar / title-bar icon.
    if (process.platform === 'win32') {
        const sizes = [16, 32, 48, 64, 128, 256];
        const buffers = sizes.map(s => raw.resize({ width: s, height: s }).toPNG());
        // Create a fresh image and add each size
        const multi = nativeImage.createEmpty();
        for (let i = 0; i < sizes.length; i++) {
            multi.addRepresentation({ width: sizes[i], height: sizes[i], buffer: buffers[i], scaleFactor: 1.0 });
        }
        return multi;
    }
    return raw;
}

function createTray() {
    const icon = getAppIcon();
    tray = new Tray(icon.resize({ width: 16, height: 16 }));

    const contextMenu = Menu.buildFromTemplate([
        {
            label: 'Show App',
            click: () => {
                win?.show();
                win?.focus();
            }
        },
        {
            label: 'Manual Upload...',
            click: () => {
                if (win) {
                    win.show();
                    win.focus();
                }
            }
        },
        { type: 'separator' },
        {
            label: 'Quit',
            click: () => {
                isQuitting = true;
                app.quit();
            }
        }
    ]);

    tray.setToolTip('AxiBridge');
    tray.setContextMenu(contextMenu);

    tray.on('click', () => {
        if (win?.isVisible()) {
            win.hide();
        } else {
            win?.show();
            win?.focus();
        }
    });
}

/**
 * A folder watcher found a new log. While an axidps folder is watched, other
 * loggers' logs wait `AXIDPS_GRACE_MS` first so axidps's copy of the same
 * fight claims it and the later one is the skipped duplicate.
 */
const onLiveLogDetected = async (filePath: string) => {
    const graceMs = liveGraceMs(filePath, axidpsWatchers.length > 0);
    if (graceMs > 0) {
        const generation = watchGeneration;
        console.log(`[Dedupe] Waiting ${graceMs} ms for axidps's copy before ${filePath}`);
        await new Promise((resolve) => setTimeout(resolve, graceMs));
        if (generation !== watchGeneration) {
            console.log(`[Dedupe] Watching restarted during the grace wait, dropping ${filePath}`);
            return;
        }
        if (activeUploads.has(filePath)) return;
    }
    await processLogFile(filePath, { live: true });
};

/**
 * Folders watched besides `logDirectory`: axidps's own log folders (see
 * `axidpsLogFolders`) and, when `logDirectory` is axidps's folder, arcdps's
 * folder for axidps's `.zevtc` only (see `axidpsArcdpsFolders`).
 */
const extraLogFolders = (logDirectory: string, documentsDir: string | null) => [
    ...axidpsLogFolders(logDirectory, documentsDir).map((folder) => ({ folder, accept: undefined })),
    ...axidpsArcdpsFolders(logDirectory, documentsDir).map((folder) => ({ folder, accept: isAxidpsZevtc })),
];

/** Watch `logDirectory` plus the folders from `extraLogFolders`. */
const startLogWatching = (logDirectory: string) => {
    // Only a new log folder invalidates logs waiting out their grace period;
    // a restart because axidps's folder appeared keeps them.
    if (logDirectory !== watchedLogDirectory) {
        watchGeneration += 1;
        watchedLogDirectory = logDirectory;
    }
    if (axidpsRecheckTimer) {
        clearInterval(axidpsRecheckTimer);
        axidpsRecheckTimer = null;
    }
    watcher?.start(logDirectory);
    for (const axidpsWatcher of axidpsWatchers) {
        axidpsWatcher.stop();
        axidpsWatcher.removeAllListeners();
    }
    axidpsWatchers = [];
    if (!watcher) return;
    let documentsDir: string | null = null;
    try {
        documentsDir = app.getPath('documents');
    } catch (error: any) {
        console.warn('[Main] No Documents folder for the axidps log folder:', error?.message || error);
    }
    const extra = extraLogFolders(logDirectory, documentsDir);
    const currentFolders = extra.map(({ folder }) => folder);
    for (const { folder, accept } of extra) {
        const axidpsWatcher = new LogWatcher({ accept });
        axidpsWatcher.on('log-detected', onLiveLogDetected);
        axidpsWatcher.start(folder);
        axidpsWatchers.push(axidpsWatcher);
    }
    // An axidps folder created after startup (first axidps run) is picked up
    // by a cheap periodic existence check; watching only restarts on a change.
    axidpsRecheckTimer = setInterval(() => {
        let docs: string | null = null;
        try {
            docs = app.getPath('documents');
        } catch {
            docs = null;
        }
        const next = extraLogFolders(logDirectory, docs).map(({ folder }) => folder);
        if (next.length === currentFolders.length && next.every((f, i) => f === currentFolders[i])) return;
        console.log('[Main] axidps log folders changed, restarting log watching');
        startLogWatching(logDirectory);
    }, AXIDPS_RECHECK_MS);
    axidpsRecheckTimer.unref?.();
};

let servicesInitialized = false;

function initServices() {
    if (servicesInitialized) return;
    servicesInitialized = true;

    watcher = new LogWatcher();
    uploader = new Uploader();
    discord = new DiscordNotifier();

    axilogManager = new AxilogManager();
    const savedParserSettings = store.get(PARSER_SETTINGS_STORE_KEY) as Partial<ParserSettings> | undefined;
    // axilogParser maps this onto axilog's ParseOptions; see
    // mapParserSettingsToAxilogOptions.
    axilogManager.setSettings({ ...DEFAULT_PARSER_SETTINGS, ...(savedParserSettings ?? {}) });

    // One-time cleanup for the removal of the Elite Insights backend: drops its
    // store keys and deletes the ~90 MB install. Runs before any window exists,
    // so the notice it returns is read back over IPC rather than pushed.
    const removal = removeEliteInsights(store, app.getPath('userData'));
    if (removal) {
        console.log(`[Main] Elite Insights removed (was selected: ${removal.wasSelected}, reclaimed ${removal.reclaimedBytes} bytes).`);
    }
    if (!axilogManager.isInstalled()) {
        // Per the migration spec's decision 4, this is a hard failure rather
        // than a silent degradation: with Elite Insights gone there is no
        // second engine, and a parser that cannot parse must say so.
        console.error(`[Main] FATAL: no @axiapps/axilog native binding for ${process.platform}-${process.arch}.`);
    } else {
        console.log(`[Main] Parser: axilog ${axilogManager.getStatus().version ?? 'unknown'}.`);
    }

    // Initialize Discord config. Derived from webhooks[] + selectedWebhookId,
    // falling back to the legacy discordWebhookUrl, so a bridge-only user
    // boots with their destination active rather than needing to re-save
    // settings before their first report after launch can send (Ruling F).
    applyDiscordDestinations();

    // Initialize embed stat settings
    const embedStatSettings = store.get('embedStatSettings');
    if (embedStatSettings) {
        discord.setEmbedStatSettings(embedStatSettings as any);
    }
    const disruptionMethod = store.get('disruptionMethod', DEFAULT_DISRUPTION_METHOD) as DisruptionMethod;
    discord.setDisruptionMethod(disruptionMethod);

    // Initialize dps.report token
    const dpsReportToken = store.get('dpsReportToken');
    if (dpsReportToken && typeof dpsReportToken === 'string') {
        uploader.setUserToken(dpsReportToken);
    }

    watcher.on('log-detected', onLiveLogDetected);

}

function createWindow() {
    const bounds = store.get('windowBounds') as { width: number, height: number } | undefined;

    const appIcon = getAppIcon();

    const isMac = process.platform === 'darwin';

    win = new BrowserWindow({
        icon: appIcon,
        webPreferences: {
            preload: path.join(__dirname, '../preload/index.js'),
            backgroundThrottling: false,
        },
        width: bounds ? bounds.width : 1200,
        height: bounds ? bounds.height : 860,
        ...(isMac
            ? { frame: false, titleBarStyle: 'hidden', transparent: false, backgroundColor: '#000000' }
            : { frame: false, transparent: false, backgroundColor: '#000000' }
        ),
        show: true
    })

    // Explicitly set icon after creation so Windows updates the taskbar
    // icon for frameless windows (the constructor `icon` alone is not
    // always enough).
    win.setIcon(appIcon);

    win.on('maximize', () => {
        win?.webContents.send('window:maximized-change', true);
    });

    win.on('unmaximize', () => {
        win?.webContents.send('window:maximized-change', false);
    });

    win.on('resize', () => {
        if (!win) return;
        const [width, height] = win.getSize();
        store.set('windowBounds', { width, height });
    });

    // Handle close event based on user preference
    win.on('close', (event) => {
        if (!isQuitting) {
            const closeBehavior = store.get('closeBehavior', 'minimize');
            if (closeBehavior === 'minimize') {
                event.preventDefault();
                win?.hide();
            } else {
                // closeBehavior === 'quit', fully quit the application
                isQuitting = true;
                app.quit();
            }
        }
    });

    bootTimeline.mark('window created');
    win.once('ready-to-show', () => bootTimeline.mark('window ready-to-show'));
    win.webContents.once('dom-ready', () => bootTimeline.mark('renderer dom-ready'));
    win.webContents.once('did-finish-load', () => bootTimeline.mark('renderer did-finish-load'));

    initServices();
    bootTimeline.mark('services initialized');

    win.webContents.on('did-finish-load', () => {
        win?.webContents.send('main-process-message', (new Date).toLocaleString())
        sendUploadRetryQueueUpdate();
    })

    // Pipe renderer console output to the main process terminal
    win.webContents.on('console-message', (event) => {
        log.info(`[Renderer] ${event.message}`);
    });

    if (!app.isPackaged) {
        win.loadURL(VITE_DEV_SERVER_URL)
    } else {
        win.loadFile(path.join(process.env.DIST || '', 'dist-react/index.html'))
    }

    win.webContents.on('render-process-gone', (_event, details) => {
        const mainMem = process.memoryUsage();
        // Use both log.error (writes to disk) and console.error (feeds in-app terminal after reload)
        const msg1 = `[Main] Renderer process gone — reason: ${details.reason}, exitCode: ${details.exitCode}`;
        const msg2 = `[Main] Main process memory at crash — rss: ${(mainMem.rss / 1024 / 1024).toFixed(1)}MB, heapUsed: ${(mainMem.heapUsed / 1024 / 1024).toFixed(1)}MB, heapTotal: ${(mainMem.heapTotal / 1024 / 1024).toFixed(1)}MB`;
        const msg3 = `[Main] Active uploads: ${activeUploads.size}, fileHashCache: ${fileHashByPath.size}, detailsCache: ${bulkLogDetailsCache.size}`;
        log.error(msg1);
        log.error(msg2);
        log.error(msg3);
        console.error(msg1);
        console.error(msg2);
        console.error(msg3);
        // A reload from here brings the window back with an empty log list. Flag
        // the crash so the replacement renderer can restore the session and say
        // what happened, instead of the list appearing to clear itself.
        // 'clean-exit' reaches this event during shutdown and is not a crash.
        if (details.reason !== 'clean-exit') {
            pendingCrashRecovery = { reason: details.reason, exitCode: details.exitCode, at: Date.now() };
        }
        if (!app.isPackaged) {
            win?.loadURL(VITE_DEV_SERVER_URL);
        } else {
            win?.loadFile(path.join(process.env.DIST || '', 'dist-react/index.html'));
        }
    });

    win.webContents.on('unresponsive', () => {
        const mainMem = process.memoryUsage();
        const msg = `[Main] Renderer became unresponsive — rss: ${(mainMem.rss / 1024 / 1024).toFixed(1)}MB, heapUsed: ${(mainMem.heapUsed / 1024 / 1024).toFixed(1)}MB`;
        log.warn(msg);
        console.warn(msg);
    });

    win.webContents.on('responsive', () => {
        log.info(`[Main] Renderer became responsive again`);
        console.log(`[Main] Renderer became responsive again`);
    });
}

function setupAutoUpdater() {
    const clearAutoUpdateRetryState = () => {
        autoUpdateRetryAttempts = 0;
        if (autoUpdateRetryTimer) {
            clearTimeout(autoUpdateRetryTimer);
            autoUpdateRetryTimer = null;
        }
    };

    autoUpdater.on('checking-for-update', () => {
        log.info('Checking for update...');
        win?.webContents.send('update-message', 'Checking for update...');
    });
    autoUpdater.on('update-available', (info: any) => {
        clearAutoUpdateRetryState();
        log.info('Update available.');
        win?.webContents.send('update-available', info);
    });
    autoUpdater.on('update-not-available', (info: any) => {
        clearAutoUpdateRetryState();
        log.info('Update not available.');
        win?.webContents.send('update-not-available', info);
    });
    autoUpdater.on('error', (err: any) => {
        const rawMessage = extractAutoUpdateErrorMessage(err);
        if (isRetryableAutoUpdateError(err) && autoUpdateRetryAttempts < 1) {
            autoUpdateRetryAttempts += 1;
            const retryDelayMs = 2000;
            log.warn(`[AutoUpdater] Retryable error "${rawMessage}". Retrying in ${retryDelayMs}ms (${autoUpdateRetryAttempts}/1)`);
            win?.webContents.send('update-message', 'Temporary network issue while checking for updates. Retrying...');
            if (autoUpdateRetryTimer) {
                clearTimeout(autoUpdateRetryTimer);
            }
            autoUpdateRetryTimer = setTimeout(() => {
                autoUpdateRetryTimer = null;
                autoUpdater.checkForUpdates().catch((retryErr: any) => {
                    log.error('[AutoUpdater] Retry attempt failed:', extractAutoUpdateErrorMessage(retryErr));
                });
            }, retryDelayMs);
            return;
        }
        log.error('Error in auto-updater. ' + rawMessage);
        win?.webContents.send('update-error', {
            message: formatAutoUpdateErrorMessage(err),
            rawMessage,
        });
    });
    autoUpdater.on('download-progress', (progressObj: any) => {
        clearAutoUpdateRetryState();
        let log_message = "Download speed: " + progressObj.bytesPerSecond;
        log_message = log_message + ' - Downloaded ' + progressObj.percent + '%';
        log_message = log_message + ' (' + progressObj.transferred + "/" + progressObj.total + ')';
        // log.info(log_message);
        win?.webContents.send('download-progress', progressObj);
    });
    autoUpdater.on('update-downloaded', (info: any) => {
        clearAutoUpdateRetryState();
        log.info('Update downloaded');
        win?.webContents.send('update-downloaded', info);
    });
}


app.on('window-all-closed', () => {
    // Keep alive for tray
})

app.on('activate', () => {
    if (accessState.status !== 'ok') return;
    if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
    } else {
        win?.show();
    }
})

app.on('before-quit', () => {
    isQuitting = true;
    flushFightClaims();
    // autoInstallOnAppQuit runs the same doInstall that unlinks $APPIMAGE
    // first, so a session whose AppImage file has gone from disk would fail its
    // install silently on the way out. Same guard as the explicit restart path.
    if (process.env.APPIMAGE && (autoUpdater as any).installerPath) {
        if (restoreMissingAppImage(process.env.APPIMAGE) === 'restored') {
            log.warn(`[AutoUpdater] $APPIMAGE was missing; recreated ${process.env.APPIMAGE} for the install-on-quit.`);
        }
    }
    axilogManager?.killActiveProcess();
    // Autosave is debounced; a quit inside that window would otherwise drop
    // names learned from the last few parses.
    getSkillNameCache().flush();
});

app.on('open-url', (event) => {
    event.preventDefault();
});

// Single instance lock - prevent multiple instances
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
    // Another instance is already running, quit this one
    app.quit();
} else {
    // This is the first/primary instance
    app.on('second-instance', (_event, commandLine, _workingDirectory) => {
        if (accessState.status !== 'ok') return;
        const secondWantsWindow = !parseCliFlags(commandLine).headless;
        if (win) {
            if (win.isMinimized()) win.restore();
            win.show();
            win.focus();
        } else if (secondWantsWindow) {
            // Primary instance is headless — attach a window to it.
            createWindow();
        }
    });

    ipcMain.on('boot-mark', (_event, label: unknown, atEpochMs: unknown) => {
        if (typeof label !== 'string' || typeof atEpochMs !== 'number') return;
        bootTimeline.markAt(`renderer: ${label}`, atEpochMs);
    });

    app.whenReady().then(async () => {
        bootTimeline.mark('app ready');
        fs.writeFileSync(path.join(app.getPath('userData'), 'axiom-version'), app.getVersion(), 'utf8')
        let accessBoot: AccessBoot | null = null;
        try {
            accessBoot = await startAccess({
                electron: { app, BrowserWindow, shell } as unknown as Parameters<typeof startAccess>[0]['electron'],
                readWebhookUrls: readAccessWebhookUrls,
                headless: cliFlags.headless,
            });
        } catch {
            // Fail open: a bug in the check must not take the app down.
            console.warn('access check unavailable');
        }
        bootTimeline.mark('access check done');
        if (accessBoot?.blocked) {
            accessState.status = 'blocked';
            return;
        }
        accessState.status = 'ok';
        accessState.gate = accessBoot ? accessBoot.gate : null;
        if (process.defaultApp && process.argv.length >= 2) {
            app.setAsDefaultProtocolClient(GITHUB_PROTOCOL, process.execPath, [path.resolve(process.argv[1])]);
        } else {
            app.setAsDefaultProtocolClient(GITHUB_PROTOCOL);
        }
        migrateLegacySettings();
        migrateLegacyInstallName();
        migrateArcBridgeInstallName();
        bootTimeline.mark('settings migrated');
        initSkillNameCacheFromDisk();
        initFightDedupeFromDisk();
        bootTimeline.mark('skill-name cache loaded');
        if (cliFlags.headless) {
            log.info('[Main] Starting in headless mode — watcher/uploader/publisher only.');
            initServices();
        } else {
            createWindow();
        }
        createTray();
        bootTimeline.mark('tray created');
        void accessBoot?.gate.recheck();

        nativeTheme.on('updated', () => {
            const icon = getAppIcon();
            tray?.setImage(icon.resize({ width: 16, height: 16 }));
            win?.setIcon(icon);
        });

        // Desktop Integration for Linux AppImage
        if (process.platform === 'linux') {
            const integrator = new DesktopIntegrator();
            integrator.integrate().catch(err => console.error('Integration error:', err));
        }

        // Check for updates (skip for portable/zip builds without app-update.yml)
        const updateConfigPath = path.join(process.resourcesPath, 'app-update.yml');
        const isPortable = Boolean(process.env.PORTABLE_EXECUTABLE);
        const canAutoUpdate = app.isPackaged && !isPortable && fs.existsSync(updateConfigPath);
        if (canAutoUpdate) {
            setupAutoUpdater();
        } else {
            log.info('[AutoUpdater] Skipped: no app-update.yml or portable build detected.');
        }

        if (canAutoUpdate) {
            // Disable auto-download to give more control
            autoUpdater.autoDownload = true;
            autoUpdater.autoInstallOnAppQuit = true;

            if (process.platform === 'linux' && !process.env.APPIMAGE) {
                log.info('[AutoUpdater] Detected Linux non-AppImage run. Disabling auto-download to ensure detection works without download errors.');
                autoUpdater.autoDownload = false;
            }
        }

        // Check for updates after a short delay to ensure window is ready
        // Only check for updates in packaged apps (not development)
        setTimeout(async () => {
            if (!canAutoUpdate) {
                return;
            }
            // Skip auto-update in development mode
            if (!app.isPackaged) {
                log.info('[AutoUpdater] Skipping update check in development mode');
                win?.webContents.send('update-not-available', { version: app.getVersion() });
                return;
            }

            // Log the package type for debugging
            if (process.platform === 'linux') {
                if (process.env.APPIMAGE) {
                    log.info('[AutoUpdater] Running as AppImage:', process.env.APPIMAGE);
                } else {
                    log.info('[AutoUpdater] Running as installed package (deb/rpm)');
                }
            }

            try {
                log.info('[AutoUpdater] Starting update check...');
                // Measured on a real user's connection: the check answered
                // correctly at 56s. The old 30s budget turned that success into
                // a red error banner. The budget exists only so a check that
                // never answers at all cannot hang the status line forever, so
                // it should sit well clear of a slow-but-working network.
                //
                // This does NOT cancel the check — electron-updater carries on
                // and still emits update-available/update-not-available, which
                // the renderer treats as authoritative and uses to clear the
                // error this path may have raised.
                const result = await Promise.race([
                    autoUpdater.checkForUpdates(),
                    new Promise((_, reject) =>
                        setTimeout(
                            () => reject(new Error(`Update check timed out after ${UPDATE_CHECK_TIMEOUT_MS / 1000}s`)),
                            UPDATE_CHECK_TIMEOUT_MS,
                        )
                    )
                ]);
                log.info('[AutoUpdater] Update check completed:', result);
            } catch (err: any) {
                log.error('[AutoUpdater] Update check failed:', err?.message || err);
                win?.webContents.send('update-error', {
                    message: formatAutoUpdateErrorMessage(err),
                    rawMessage: extractAutoUpdateErrorMessage(err),
                });
            }
        }, 3000);

        // Clear logs from store to improve boot time (persistence removed)
        if (store.has('logs')) {
            console.log('[Main] Clearing persistent logs to improve startup time.');
            store.delete('logs');
        }
        // Retry queue references specific log files from prior sessions. Since logs are
        // intentionally non-persistent, clear retry queue state on boot as well.
        if (store.has(UPLOAD_RETRY_QUEUE_KEY) || store.has(UPLOAD_RETRY_STATE_KEY)) {
            console.log('[Main] Clearing persistent upload retry queue state.');
            store.delete(UPLOAD_RETRY_QUEUE_KEY);
            store.delete(UPLOAD_RETRY_STATE_KEY);
            resolvedRetryCount = 0;
        }

        // Removed get-logs and save-logs handlers.
        //
        // Crash recovery is not persistence and does not reinstate them: the
        // snapshot lives in this process' memory only, so it survives a renderer
        // OOM (a different process) and dies with a normal quit.
        ipcMain.on('remember-session-logs', (_event, snapshot: unknown[]) => {
            sessionLogSnapshot = Array.isArray(snapshot) ? snapshot : [];
        });

        // Consuming read: returns the snapshot once per crash, so a later reload
        // or a manual refresh does not resurrect a list the user has moved on
        // from. Returns null on a normal boot, which is the overwhelming case.
        ipcMain.handle('take-crash-recovery', () => {
            if (!pendingCrashRecovery) return null;
            const recovery = { ...pendingCrashRecovery, logs: sessionLogSnapshot };
            pendingCrashRecovery = null;
            const msg = `[Main] Handing ${recovery.logs.length} logs back to the renderer after a ${recovery.reason} crash.`;
            log.info(msg);
            console.log(msg);
            return recovery;
        });

        // Renderer error reporting — catches errors from AppErrorBoundary and
        // unhandled exceptions/rejections in the renderer process so they appear
        // in the electron-log file on disk.
        ipcMain.on('renderer-error', (_event, payload: { source: string; message: string; stack?: string }) => {
            const msg = `[Renderer:${payload.source}] ${payload.message}`;
            log.error(msg);
            console.error(msg);
            if (payload.stack) {
                log.error(`[Renderer:${payload.source}] Stack: ${payload.stack}`);
                console.error(`[Renderer:${payload.source}] Stack: ${payload.stack}`);
            }
        });

        // Worst event-loop block since the last diagnostics line. Without it a
        // "the app says Not Responding" report carries no way to tell whether
        // the main thread was blocked at all, let alone for how long.
        const latenessMonitor = startEventLoopLatenessMonitor();

        // Periodic memory diagnostics — log every 5 minutes so we can spot
        // gradual leaks that precede a renderer crash.
        setInterval(() => {
            const mem = process.memoryUsage();
            const msg =
                `[Diagnostics] Main process — rss: ${(mem.rss / 1024 / 1024).toFixed(1)}MB, ` +
                `heapUsed: ${(mem.heapUsed / 1024 / 1024).toFixed(1)}MB, ` +
                `heapTotal: ${(mem.heapTotal / 1024 / 1024).toFixed(1)}MB, ` +
                `activeUploads: ${activeUploads.size}, ` +
                `hashCache: ${fileHashByPath.size}, ` +
                `detailsCache: ${bulkLogDetailsCache.size}` +
                describeLateness(latenessMonitor.takePeakMs());
            log.info(msg);
            console.log(msg);
            // Ask renderer for its heap stats (if alive)
            try {
                if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
                    win.webContents.send('request-renderer-diagnostics');
                }
            } catch { /* renderer may be gone */ }
        }, 5 * 60 * 1000);

        ipcMain.on('renderer-diagnostics', (_event, payload: { heapUsed: number; heapTotal: number; heapLimit: number; logCount: number }) => {
            const msg =
                `[Diagnostics] Renderer — heapUsed: ${(payload.heapUsed / 1024 / 1024).toFixed(1)}MB, ` +
                `heapTotal: ${(payload.heapTotal / 1024 / 1024).toFixed(1)}MB, ` +
                `heapLimit: ${(payload.heapLimit / 1024 / 1024).toFixed(1)}MB, ` +
                `logCount: ${payload.logCount}`;
            log.info(msg);
            console.log(msg);
        });

        const applySettings = (settings: { logDirectory?: string | null, discordWebhookUrl?: string | null, discordNotificationType?: 'embed', discordEnemySplitSettings?: { image?: boolean; embed?: boolean; tiled?: boolean }, discordSplitEnemiesByTeam?: boolean, webhooks?: any[], reportWebhooks?: any[], selectedWebhookId?: string | null, enabledWebhookIds?: string[], dpsReportToken?: string | null, dpsReportEnabled?: boolean, closeBehavior?: 'minimize' | 'quit', embedStatSettings?: any, mvpWeights?: any, mvpWeightProfiles?: any, statsViewSettings?: any, disruptionMethod?: DisruptionMethod, colorPalette?: string, axiTheme?: string, glass?: boolean, particlesEnabled?: boolean, githubRepoOwner?: string | null, githubRepoName?: string | null, githubBranch?: string | null, githubPagesBaseUrl?: string | null, githubToken?: string | null, githubLogoPath?: string | null, githubFavoriteRepos?: string[], githubSites?: unknown, walkthroughSeen?: boolean, allowLocalJson?: boolean, r2AccountId?: string | null, r2AccessKeyId?: string | null, r2SecretAccessKey?: string | null, r2BucketName?: string | null, r2PublicUrl?: string | null, r2PreciseReplay?: boolean, r2HostingEnabled?: boolean, r2SliceEnabled?: boolean, reportWebhookSelection?: string[], reportWebhookSeen?: string[] }) => {
            if (settings.logDirectory !== undefined) {
                store.set('logDirectory', settings.logDirectory);
                if (settings.logDirectory) startLogWatching(settings.logDirectory);
            }
            if (settings.discordWebhookUrl !== undefined) {
                store.set('discordWebhookUrl', settings.discordWebhookUrl);
                void accessState.gate?.recheck();
                applyDiscordDestinations();
            }
            if (settings.discordNotificationType !== undefined) {
                store.set('discordNotificationType', settings.discordNotificationType);
            }
            if (settings.discordEnemySplitSettings !== undefined) {
                const merged = { ...DEFAULT_DISCORD_ENEMY_SPLIT_SETTINGS, ...settings.discordEnemySplitSettings };
                store.set('discordEnemySplitSettings', merged);
                if (settings.discordSplitEnemiesByTeam === undefined) {
                    store.set('discordSplitEnemiesByTeam', Boolean(merged.image || merged.embed || merged.tiled));
                }
            }
            if (settings.discordSplitEnemiesByTeam !== undefined) {
                store.set('discordSplitEnemiesByTeam', settings.discordSplitEnemiesByTeam);
                store.set('discordEnemySplitSettings', {
                    image: settings.discordSplitEnemiesByTeam,
                    embed: settings.discordSplitEnemiesByTeam,
                    tiled: settings.discordSplitEnemiesByTeam
                });
            }
            if (settings.webhooks !== undefined) {
                store.set('webhooks', settings.webhooks);
                void accessState.gate?.recheck();
                // The link flow appends a bridge entry and saves via
                // `saveSettings({ webhooks })` alone, with no selectedWebhookId
                // in the payload — re-derive here too, or a newly linked
                // channel is stored but never activated (Ruling H). This also
                // picks up a refreshed token on the already-selected entry,
                // e.g. after a revoke-and-relink.
                applyDiscordDestinations();
            }
            if (settings.reportWebhooks !== undefined) {
                store.set('reportWebhooks', settings.reportWebhooks);
                void accessState.gate?.recheck();
            }
            if (settings.reportWebhookSelection !== undefined) {
                store.set('reportWebhookSelection', settings.reportWebhookSelection);
            }
            if (settings.reportWebhookSeen !== undefined) {
                store.set('reportWebhookSeen', settings.reportWebhookSeen);
            }
            if (settings.selectedWebhookId !== undefined) {
                store.set('selectedWebhookId', settings.selectedWebhookId);
                applyDiscordDestinations();
            }
            if (settings.enabledWebhookIds !== undefined) {
                store.set('enabledWebhookIds', settings.enabledWebhookIds);
                applyDiscordDestinations();
            }
            if (settings.dpsReportToken !== undefined) {
                store.set('dpsReportToken', settings.dpsReportToken);
                uploader?.setUserToken(settings.dpsReportToken);
                if (typeof settings.dpsReportToken === 'string' && settings.dpsReportToken.trim().length > 0) {
                    setUploadRetryPaused(false, null);
                }
            }
            if (settings.dpsReportEnabled !== undefined) {
                store.set('dpsReportEnabled', settings.dpsReportEnabled);
            }
            if (settings.closeBehavior !== undefined) {
                store.set('closeBehavior', settings.closeBehavior);
            }
            if (settings.embedStatSettings !== undefined) {
                store.set('embedStatSettings', settings.embedStatSettings);
                discord?.setEmbedStatSettings(settings.embedStatSettings);
            }
            if (settings.mvpWeights !== undefined) {
                store.set('mvpWeights', normalizeMvpWeights(settings.mvpWeights));
            }
            if (settings.mvpWeightProfiles !== undefined) {
                store.set('mvpWeightProfiles', settings.mvpWeightProfiles);
            }
            if (settings.statsViewSettings !== undefined) {
                store.set('statsViewSettings', settings.statsViewSettings);
            }
            if (settings.disruptionMethod !== undefined) {
                store.set('disruptionMethod', settings.disruptionMethod);
                discord?.setDisruptionMethod(settings.disruptionMethod);
            }
            if ((settings as { commanderThresholds?: unknown }).commanderThresholds !== undefined) {
                store.set('commanderThresholds', (settings as { commanderThresholds?: unknown }).commanderThresholds);
            }
            if (settings.colorPalette !== undefined) {
                store.set('colorPalette', settings.colorPalette);
            }
            if (settings.axiTheme !== undefined) {
                store.set('axiTheme', asAxiTheme(settings.axiTheme));
            } else if (settings.glass !== undefined) {
                // A settings payload written before the theme setting had more than one
                // value. Accepted, never written back — see axiThemeFromLegacyGlass.
                store.set('axiTheme', axiThemeFromLegacyGlass(settings.glass));
            }
            if (settings.particlesEnabled !== undefined) {
                store.set('particlesEnabled', settings.particlesEnabled);
            }
            if (settings.githubRepoOwner !== undefined) {
                store.set('githubRepoOwner', settings.githubRepoOwner);
            }
            if (settings.githubRepoName !== undefined) {
                store.set('githubRepoName', settings.githubRepoName);
            }
            if (settings.githubBranch !== undefined) {
                store.set('githubBranch', settings.githubBranch);
            }
            if (settings.githubPagesBaseUrl !== undefined) {
                store.set('githubPagesBaseUrl', settings.githubPagesBaseUrl);
            }
            if (settings.githubToken !== undefined) {
                store.set('githubToken', settings.githubToken);
            }
            if (settings.githubLogoPath !== undefined) {
                store.set('githubLogoPath', settings.githubLogoPath);
            }
            applyImportedSites(store, settings);
            if (settings.walkthroughSeen !== undefined) {
                store.set('walkthroughSeen', settings.walkthroughSeen);
            }
            if (settings.allowLocalJson !== undefined) {
                store.set('allowLocalJson', settings.allowLocalJson);
            }
            if (settings.r2AccountId !== undefined) {
                store.set('r2AccountId', settings.r2AccountId);
            }
            if (settings.r2AccessKeyId !== undefined) {
                store.set('r2AccessKeyId', settings.r2AccessKeyId);
            }
            if (settings.r2SecretAccessKey !== undefined) {
                store.set('r2SecretAccessKey', settings.r2SecretAccessKey);
            }
            if (settings.r2BucketName !== undefined) {
                store.set('r2BucketName', settings.r2BucketName);
            }
            if (settings.r2PublicUrl !== undefined) {
                store.set('r2PublicUrl', settings.r2PublicUrl);
            }
            if (settings.r2HostingEnabled !== undefined) {
                store.set('r2HostingEnabled', settings.r2HostingEnabled);
            }
            if (settings.r2SliceEnabled !== undefined) {
                store.set('r2SliceEnabled', settings.r2SliceEnabled);
            }
            if (settings.r2PreciseReplay !== undefined) {
                store.set('r2PreciseReplay', settings.r2PreciseReplay);
            }
        };

        // ─── Register IPC handlers ─────────────────────────────────────────────────
        ipcMain.handle('bridge:link', async (_event, key: string) => linkBridgeChannel(key));
        registerMapSliceResult(ipcMain);
        registerFileHandlers({
            getWindow: () => win,
            getLogDirectory: () => (store.get('logDirectory', null) as string | null),
        });
        registerAppHandlers({ store, getWindow: () => win });
        registerDiscordHandlers({
            store,
            getDiscord: () => discord,
            setConsoleLogForwarding,
            getConsoleLogHistory,
        });
        registerSettingsHandlers({
            store,
            getWindow: () => win,
            clearDpsReportCache,
            fetchImageBuffer,
            onApplySettings: (settings) => applySettings(settings),
        });
        /**
         * Shared by the `log:reparse-axilog` button and by `get-log-details`'
         * automatic heal, so a log repaired either way ends up identical —
         * including on disk, which is what stops the same gap reappearing the
         * next time the memory budget evicts it.
         */
        const reparseOptions: ReparseHandlerOptions = {
            getAxilogManager: () => axilogManager,
            getPruneOptions: statsPruneOptions,
            setBulkLogDetails,
            getParseKey: activeDetailsParseKey,
            persistLogDetails: async (filePath: string, details: any) => {
                let hash = getKnownFileHash(filePath);
                if (!hash) {
                    if (!fs.existsSync(filePath)) return;
                    hash = await computeFileHash(filePath);
                    rememberFileHash(filePath, hash);
                }
                const existing = loadDpsReportCacheIndex()[hash];
                if (existing) {
                    await updateDpsReportCacheDetails(hash, details);
                    return;
                }
                // No index entry yet (first sight of this log, or the entry
                // was lost). A permalink-less synthetic result is enough to
                // hang the details file off — the permalink is filled in by
                // the upload path whenever it next runs.
                await saveDpsReportCacheEntry(hash, {
                    id: path.basename(filePath),
                    permalink: '',
                    userToken: '',
                    fightName: details?.fightName || path.basename(filePath),
                    encounterDuration: details?.encounterDuration,
                    uploadTime: details?.uploadTime || Date.now() / 1000,
                } as UploadResult, details);
            },
        };
        registerUploadHandlers({
            store,
            getWindow: () => win,
            getWatcher: () => (watcher ? { start: startLogWatching } : null),
            processLogFile,
            bulkConcurrency: bulkProcessConcurrency(parsePoolSize()),
            setBulkUploadMode: (v) => { bulkUploadMode = v; },
            getActiveUploads: () => activeUploads,
            getUploadRetryQueuePayload,
            loadUploadRetryQueue,
            loadUploadRetryState,
            setUploadRetryPaused,
            getBulkLogDetails,
            loadPersistedLogDetails,
            // The two cache tiers can both miss on a log whose `.zevtc` is
            // still on disk — a lost index entry, a pruned details file, a
            // cold install pointed at an old history. Re-parsing is the same
            // repair the coverage banner offers; doing it here means the user
            // never has to be told about it.
            reparseLogDetails: async (filePath: string) => {
                const result = await reparseLogDetails(reparseOptions, filePath);
                return result.success ? result.details : null;
            },
        });
        registerGithubHandlers({
            store,
            getWindow: () => win,
        });
        // A publish's Pages deploy can fail or wedge after the app stopped
        // watching it (quit mid-deploy, or GitHub hung it past our watch).
        // Re-check the repos we published to once things have settled.
        setTimeout(() => { void healTrackedPagesDeploys(store); }, 60 * 1000);
        registerPublishersHandlers({ store });
        registerSitesHandlers({ store });
        registerCloudflareHandlers({
            store,
            getWindow: () => win,
        });
        registerParserHandlers({
            store,
            getWindow: () => win,
            getAxilogManager: () => axilogManager,
        });
        registerReparseHandlers(reparseOptions);
        registerShareHandlers({
            store,
            // LRU residency is not the source of truth (see the comment on
            // loadPersistedLogDetails). Gating on `getBulkLogDetails` alone told
            // a user to "parse it before sharing" for a log whose details were
            // sitting on disk, purely because the memory budget had evicted it.
            // Same fallback order as the get-log-details path in uploadHandlers.
            getDetails: async (logId: string) =>
                getBulkLogDetails(logId) ?? (await loadPersistedLogDetails(logId)),
            resolveTarget: (s: any) => resolveShareTarget(s)
        });
    })
}
