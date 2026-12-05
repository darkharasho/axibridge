import { getEncounterDurationMs, getEncounterEiFightName, hasNativeSquad } from '@axiapps/bridge-metrics';
import { readDetailsParseKey } from '../../../shared/detailsParseKey';
import { DETAILS_CACHE_SCHEMA_VERSION } from '../../cache/detailsCacheSchema';
import { resolveFightTimestamp } from '../utils/timestampUtils';
import { digestString } from '../slice/sliceSettingsHash';

/** Bumped whenever the frame's stored shape or the way it is built changes.
 *
 *  v3: per-target damage (all-damage and spike skill rows, buckets and bursts)
 *  covers enemy players only, as EI's `targetDamageDist`/`targetDamage1S` did;
 *  v2 frames counted hits on NPCs.
 *  v4: a WvW fight with no enemy players counts no per-target damage (EI's
 *  `targets[]` was empty there); v3 frames fell back to counting NPC hits. */
export const FRAME_VERSION = 4;

export interface FrameKeyInput {
    parseKey: string;
    filePath: string;
    settingsHash: string;
    appVersion: string;
    /** The log record's `dashboardSummary`. Fight breakdowns read its
     *  `enemyCount`, so a frame is only valid for the summary it was built with. */
    dashboardSummary: unknown;
}

/** A stable digest of a log's `dashboardSummary` (absent and null agree). */
export const digestDashboardSummary = (summary: unknown): string =>
    digestString(JSON.stringify(summary ?? null) ?? 'null');

/** Everything a stored frame's validity depends on. The file path is part of
 *  it because frames carry file-derived fields; the dashboard summary because
 *  it is read from the log record, not the details. */
export const buildFrameKeyMaterial = ({ parseKey, filePath, settingsHash, appVersion, dashboardSummary }: FrameKeyInput): string =>
    `frame=${FRAME_VERSION};details-schema=${DETAILS_CACHE_SCHEMA_VERSION};app=${appVersion};parse=${parseKey};file=${filePath};settings=${settingsHash};summary=${digestDashboardSummary(dashboardSummary)}`;

/** The key a log's details are stored under. */
export const frameDetailsKey = (log: any): string | null => String(log?.id || log?.filePath || '') || null;

/** A fight gets a frame only when its details carry everything aggregation
 *  reads from the details, so `log.uploadTime`, `log.encounterDuration` and
 *  `log.fightName` can never go stale inside a frame. */
export const isFrameEligibleLog = (log: any): boolean => {
    const details = log?.details;
    if (!details || typeof details !== 'object') return false;
    if (typeof log.filePath !== 'string' || !log.filePath) return false;
    if (!readDetailsParseKey(details)) return false;
    // Step N: the roster and name gates read native first (the same sources
    // aggregation reads), and the EI fields only for an imported EI JSON file.
    if (!hasNativeSquad(details) && !(Array.isArray(details.players) && details.players.length > 0)) return false;
    if (!getEncounterEiFightName(details) && !(typeof details.fightName === 'string' && details.fightName)) return false;
    if (!(resolveFightTimestamp(details, null) > 0)) return false;
    return getEncounterDurationMs(details) !== null || Number(details.durationMS) > 0;
};

let appVersionPromise: Promise<string | null> | null = null;

/** The app version, read once. Null when unavailable. `window` is touched only
 *  inside this function: the aggregation worker imports this module and never
 *  calls it. */
export const getFrameAppVersion = (): Promise<string | null> => {
    if (!appVersionPromise) {
        appVersionPromise = Promise.resolve()
            .then(() => (window as any).electronAPI?.getAppVersion?.())
            .then((v: unknown) => (typeof v === 'string' && v ? v : null))
            .catch(() => null);
    }
    return appVersionPromise;
};
