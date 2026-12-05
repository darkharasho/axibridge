/**
 * Pure functions for processing parsed details payloads: axilog's report
 * (read through `details.native`) and imported EI JSON (dps.report detail
 * payloads), which has no native report.
 *
 * No Electron, no fs, no store — safe to unit-test directly.
 */

import { computeOutgoingConditions } from '../shared/conditionsMetrics';
import { TIMESTAMP_MS_THRESHOLD } from '../shared/constants';
import { partitionSquadPlayers } from '../shared/playerIdentity';
import {
    getFightDownsDeaths, getFightEnemyCount, getFightFriendlyCount, getFightOutcome, getFightPlayerRowCount,
    getFightSquadCount, hasNativeSquad,
} from '@axiapps/bridge-metrics/computePlayerAggregation';

// ─── Timestamp helpers ────────────────────────────────────────────────────────

/**
 * Coerce any value to a Unix timestamp in seconds.
 * Accepts: number (ms or s), ISO string, numeric string.
 * Returns `undefined` for invalid / missing inputs.
 */
export const resolveTimestampSeconds = (value: any): number | undefined => {
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value === 'number') {
        if (!Number.isFinite(value) || value <= 0) return undefined;
        return value > TIMESTAMP_MS_THRESHOLD ? Math.floor(value / 1000) : Math.floor(value);
    }
    const raw = String(value).trim();
    if (!raw) return undefined;
    const numeric = Number(raw);
    if (Number.isFinite(numeric) && numeric > 0) {
        return numeric > TIMESTAMP_MS_THRESHOLD ? Math.floor(numeric / 1000) : Math.floor(numeric);
    }
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed / 1000);
    const normalized = raw.replace(/([+-]\d{2})$/, '$1:00');
    const reparsed = Date.parse(normalized);
    if (Number.isFinite(reparsed) && reparsed > 0) return Math.floor(reparsed / 1000);
    return undefined;
};

/**
 * Pick the best available upload timestamp from a details payload.
 * Falls back through multiple candidate fields.
 */
export const resolveDetailsUploadTime = (details: any, fallback?: any): number | undefined =>
    resolveTimestampSeconds(
        details?.uploadTime
        ?? fallback?.uploadTime
        ?? details?.timeStartStd
        ?? details?.timeStart
        ?? details?.timeEndStd
        ?? details?.timeEnd
    );

// ─── Details pruning ──────────────────────────────────────────────────────────

const pick = (obj: any, keys: string[]): any => {
    const out: any = {};
    keys.forEach((key) => {
        if (obj && Object.prototype.hasOwnProperty.call(obj, key)) {
            out[key] = obj[key];
        }
    });
    return out;
};

const omit = (obj: any, keys: string[]): any => {
    if (!obj || typeof obj !== 'object') return obj;
    const out: any = {};
    Object.keys(obj).forEach((key) => {
        if (!keys.includes(key)) {
            out[key] = obj[key];
        }
    });
    return out;
};

export const pruneCombatReplayData = (value: any, keepPositions: boolean): any => {
    const fields = keepPositions
        ? ['start', 'down', 'dead', 'positions']
        : ['start', 'down', 'dead'];
    const pruneEntry = (entry: any) => {
        if (!entry || typeof entry !== 'object') return null;
        return pick(entry, fields);
    };
    if (Array.isArray(value)) {
        return value
            .map((entry) => pruneEntry(entry))
            .filter((entry): entry is Record<string, any> => Boolean(entry));
    }
    if (value && typeof value === 'object') return pruneEntry(value);
    return value;
};

const TOP_LEVEL_DENY = ['mechanics'];

const PLAYER_DENY = [
    // Buff volume variants (~2.6 MB/log combined)
    'buffUptimesActive', 'buffVolumes', 'buffVolumesActive',
    'offGroupBuffVolumes', 'offGroupBuffVolumesActive',
    'groupBuffVolumes', 'groupBuffVolumesActive',
    'selfBuffVolumes', 'selfBuffVolumesActive',
    'offGroupBuffs', 'offGroupBuffsActive',
    // Active-variant buff generation (unused — only non-active variants are read)
    'groupBuffsActive', 'selfBuffsActive', 'squadBuffsActive', 'squadBuffVolumes',
    // Per-target DPS breakdown (unused — dpsAll is used instead)
    'dpsTargets',
    // Time series (~50 KB/log combined)
    'boonsStates', 'conditionsStates', 'healthPercents', 'barrierPercents',
    // 1-second resolution time series not consumed by the stats pipeline
    'breakbarDamage1S', 'powerDamage1S',
    // Misc unused
    'consumables', 'weaponSets', 'weapons',
    // Confirmed-unused damage/condition detail fields
    'targetConditionDamage1S',
    'damageModifiersTarget',
    'incomingDamageModifiersTarget',
    'deathRecap',
    'conditionDamage1S',
    'conditionDamageTaken1S',
    // Per-target power split of targetDamage1S; nothing reads it. It is
    // players x targets x seconds: ~60 MB of a 45 MB log's details.
    'targetPowerDamage1S',
];

const sumCumulativeTargets = (targetSeries: unknown[]): number[] => {
    const maxLen = targetSeries.reduce<number>((len, series) => Math.max(len, Array.isArray(series) ? series.length : 0), 0);
    const summed = new Array<number>(maxLen).fill(0);
    for (const series of targetSeries) {
        if (!Array.isArray(series)) continue;
        for (let i = 0; i < maxLen; i += 1) summed[i] += Number(series[i] || 0);
    }
    return summed;
};

/**
 * Collapse a player's `targetDamage1S` (`[target][phase][second]`, cumulative)
 * to the single all-targets phase-0 series, kept in the same nesting
 * (`[[series]]`, one "target" with one phase).
 *
 * The per-target split is players x targets x seconds: on a 45 MB WvW log
 * (68 players, 154 targets) it was ~60 MB of the details on its own, held in
 * main's cache and again in the renderer. The only readers (StatsView's DPS
 * series) sum across targets, using the same rules (and the same two shape
 * branches) as here, so they see an identical series.
 * Returns undefined where those readers would find nothing either, which
 * sends them to their `damage1S` fallback exactly as before.
 */
export const collapseTargetDamage1S = (targetDamage1S: unknown): number[][][] | undefined => {
    if (!Array.isArray(targetDamage1S) || targetDamage1S.length === 0) return undefined;
    const first = targetDamage1S[0];
    if (!Array.isArray(first) || !Array.isArray(first[0])) return undefined;
    if (Array.isArray(first[0][0])) {
        // StatsView's "shape A" branch, mirrored so both agree on every input.
        const summed = sumCumulativeTargets(first);
        return summed.length > 0 ? [[summed]] : undefined;
    }
    // [target][phase][second]: each target's phase 0.
    const phaseSeries = targetDamage1S
        .map((target) => (Array.isArray(target) && Array.isArray(target[0]) ? target[0] : null))
        .filter((series): series is unknown[] => Array.isArray(series) && series.length > 0);
    if (phaseSeries.length === 0) return undefined;
    return [[sumCumulativeTargets(phaseSeries)]];
};

/**
 * Count boon applications from a `boonsStates` timeline — an array of
 * `[timestamp, activeBoonCount]` pairs. Each increase in the active-boon count
 * is one application; expirations (decreases) are ignored. This is the boon-side
 * analogue of how outgoing condition applications are counted, and gives a raw
 * integer count comparable to boon-strip counts.
 * Pure — no I/O.
 */
export const countBoonApplications = (boonsStates: any): number => {
    if (!Array.isArray(boonsStates) || boonsStates.length === 0) return 0;
    let applied = 0;
    let prev: number | null = null;
    for (const entry of boonsStates) {
        const value = Number(Array.isArray(entry) ? entry[1] : NaN);
        if (!Number.isFinite(value)) continue;
        if (prev !== null && value > prev) applied += value - prev;
        prev = value;
    }
    return applied;
};

/**
 * Apply only the per-target time-series compaction (collapse `targetDamage1S`,
 * drop `targetPowerDamage1S`) to already-pruned details. Unlike
 * `pruneDetailsForStats` it is safe to run twice: the full prune derives
 * `boonsAppliedCount` from `boonsStates`, which an earlier prune removed. Used
 * on details read back from the disk cache, which may predate the compaction.
 * Returns the same object when there was nothing to compact.
 */
export const compactPlayerTimeSeries = (details: any): any => {
    if (!details || !Array.isArray(details.players)) return details;
    let changed = false;
    const players = details.players.map((player: any) => {
        if (!player || typeof player !== 'object') return player;
        const hasPower = 'targetPowerDamage1S' in player;
        const t = player.targetDamage1S;
        // `[[series]]` is the collapsed form (and what a one-target,
        // one-phase log already is), so there is nothing to do for it.
        const alreadyCollapsed = Array.isArray(t) && t.length === 1 && Array.isArray(t[0])
            && t[0].length === 1 && Array.isArray(t[0][0]) && !Array.isArray(t[0][0][0]);
        const needsCollapse = t !== undefined && !alreadyCollapsed;
        if (!hasPower && !needsCollapse) return player;
        const collapsed = needsCollapse ? collapseTargetDamage1S(t) : undefined;
        changed = true;
        const { targetPowerDamage1S: _power, ...rest } = player;
        if (needsCollapse) {
            if (collapsed) rest.targetDamage1S = collapsed;
            else delete rest.targetDamage1S;
        }
        return rest;
    });
    return changed ? { ...details, players } : details;
};

export interface PruneDetailsOptions {
    /**
     * Whether to retain per-actor combat-replay `positions` arrays (the dominant
     * payload). EI v3.24+ only emits the distToCom/stackDist distance scalars when
     * replay is parsed, so we always parse it — but when the user's
     * `parseCombatReplay` setting is off we drop the positions here, keeping only
     * the coarse scalars (and `combatReplayMetaData` as a marker that the log was
     * parsed with replay). Defaults to true (keep everything).
     *
     * Since unit 3 this governs BOTH sides: the EI `positions` arrays and
     * native's `blocks.replay.tracks`. They are the same measurement in two
     * shapes, so retaining one while dropping the other would make coarse mode
     * larger than it was before the migration — 284 KB of tracks against 6.0 KB
     * of `by_entity` intervals on `wvw-small.anon.zevtc`. The intervals and the
     * `dist_to_com`/`stack_dist` scalars survive coarse mode; they ARE the
     * coarse scalars this mode exists to keep.
     */
    keepReplayPositions?: boolean;
}

/**
 * Strip fields not needed by the stats pipeline from a full EI JSON payload.
 * Reduces memory footprint and IPC transfer size.
 * Pure — no I/O, no side effects.
 */
export const pruneDetailsForStats = (details: any, options: PruneDetailsOptions = {}): any => {
    if (!details || typeof details !== 'object') return details;
    const keepReplayPositions = options.keepReplayPositions !== false;
    const pruned: any = omit(details, TOP_LEVEL_DENY);
    // Coarse mode drops native's per-sample tracks alongside EI's positions —
    // see `keepReplayPositions`. Rebuild the containers rather than mutating,
    // because `details.native` is shared with the caller's copy.
    const nativeReplay = pruned.native?.blocks?.replay;
    if (!keepReplayPositions && nativeReplay?.tracks) {
        const { tracks: _dropped, ...rest } = nativeReplay;
        pruned.native = {
            ...pruned.native,
            blocks: { ...pruned.native.blocks, replay: rest },
        };
    }
    if (Array.isArray(pruned.players)) {
        // Precompute the boon-application count before the heavy `boonsStates`
        // timeline is stripped, so the stats pipeline gets the count without the
        // per-log memory/IPC cost of the full timeline.
        pruned.players = pruned.players.map((player: any) => {
            const out: any = {
                ...omit(player, PLAYER_DENY),
                boonsAppliedCount: countBoonApplications(player?.boonsStates),
            };
            if (out.targetDamage1S !== undefined) {
                const collapsed = collapseTargetDamage1S(out.targetDamage1S);
                if (collapsed) out.targetDamage1S = collapsed;
                else delete out.targetDamage1S;
            }
            // Drop the heavy per-player replay positions in coarse mode. The
            // distToCom/stackDist scalars in statsAll are untouched, so Closest to
            // Tag still resolves (just without precise per-tick distance). The
            // down/dead intervals are kept: revive tracking needs them, and
            // deleting the whole object marked every log parsed with the
            // default setting as having no revive data.
            if (!keepReplayPositions && out.combatReplayData) {
                out.combatReplayData = pruneCombatReplayData(out.combatReplayData, false);
            }
            return out;
        });
    }
    if (Array.isArray(pruned.targets)) {
        pruned.targets = pruned.targets.map((target: any) => {
            const out = { ...target };
            out.combatReplayData = pruneCombatReplayData(target?.combatReplayData, keepReplayPositions);
            return out;
        });
    }
    return pruned;
};

export { extractSquadGuilds } from '../shared/squadGuilds';

// ─── Dashboard summary ────────────────────────────────────────────────────────

export type DashboardSummary = {
    hasPlayers: boolean;
    hasTargets: boolean;
    squadCount: number;
    enemyCount: number;
    isWin: boolean | null;
    squadDeaths: number;
    enemyDeaths: number;
};

/**
 * Derive a lightweight fight summary from a details payload. Pure — no I/O.
 *
 * Step N: a parsed log answers from `details.native` through the same shared
 * helpers the fight breakdown and commander stats use, so the dashboard and
 * those views cannot disagree. An imported EI JSON file has no native report
 * and keeps the EI reading below.
 */
export const buildDashboardSummaryFromDetails = (details: any): DashboardSummary => {
    if (hasNativeSquad(details)) {
        const { squadDeaths, enemyDeaths } = getFightDownsDeaths(details);
        const enemyCount = getFightEnemyCount(details);
        return {
            hasPlayers: true,
            hasTargets: enemyCount > 0,
            squadCount: getFightSquadCount(details),
            enemyCount,
            isWin: getFightOutcome(details),
            squadDeaths,
            enemyDeaths,
        };
    }
    return buildDashboardSummaryFromEi(details);
};

/** The EI reading of {@link buildDashboardSummaryFromDetails}, for imported EI JSON. */
const buildDashboardSummaryFromEi = (details: any): DashboardSummary => {
    const players: any[] = Array.isArray(details?.players) ? details.players : [];
    const targets: any[] = Array.isArray(details?.targets) ? details.targets : [];
    const squadCount = partitionSquadPlayers(players).squadPrimaries.length;
    let enemyCount = 0;
    let squadDownsDeaths = 0;
    let enemyDownsDeaths = 0;
    let squadDeaths = 0;
    let enemyDeaths = 0;

    players.forEach((player) => {
        if (player?.notInSquad) return;
        const defenses = player?.defenses?.[0];
        if (defenses) {
            const downCount = Number(defenses.downCount || 0);
            const deadCount = Number(defenses.deadCount || 0);
            squadDownsDeaths += downCount + deadCount;
            squadDeaths += deadCount;
        }
        const statsTargets: any[] = Array.isArray(player?.statsTargets) ? player.statsTargets : [];
        let targetDowned = 0;
        let targetKilled = 0;
        statsTargets.forEach((targetStats) => {
            const phase = Array.isArray(targetStats) ? targetStats[0] : null;
            if (!phase) return;
            targetDowned += Number(phase.downed || 0);
            targetKilled += Number(phase.killed || 0);
        });
        enemyDownsDeaths += targetDowned + targetKilled;
        enemyDeaths += targetKilled;
    });

    targets.forEach((target) => {
        if (!target?.isFake) enemyCount += 1;
    });

    let isWin: boolean | null = null;
    if (players.length > 0) {
        if (squadDownsDeaths > 0 || enemyDownsDeaths > 0) {
            isWin = enemyDownsDeaths > squadDownsDeaths;
        } else if (typeof details?.success === 'boolean') {
            isWin = details.success;
        } else {
            isWin = false;
        }
    }

    return { hasPlayers: players.length > 0, hasTargets: targets.length > 0, squadCount, enemyCount, isWin, squadDeaths, enemyDeaths };
};

// ─── Manifest building ────────────────────────────────────────────────────────

/**
 * Build a dev-dataset manifest entry from a details payload (native first,
 * EI for an imported EI JSON file).
 * Pure — no I/O.
 */
export const buildManifestEntry = (details: any, filePath: string, index: number) => {
    let squadCount: number;
    let nonSquadCount: number;
    if (hasNativeSquad(details)) {
        squadCount = getFightSquadCount(details);
        nonSquadCount = getFightFriendlyCount(details);
    } else {
        const players: any[] = Array.isArray(details?.players) ? details.players : [];
        const { squadPrimaries, pugPrimaries } = partitionSquadPlayers(players);
        squadCount = squadPrimaries.length;
        nonSquadCount = pugPrimaries.length;
    }
    return {
        id: details?.id || `dev-log-${index + 1}`,
        filePath,
        fightName: details?.fightName,
        encounterDuration: details?.encounterDuration,
        uploadTime: resolveDetailsUploadTime(details),
        timeStart: details?.timeStart,
        timeStartStd: details?.timeStartStd,
        durationMS: details?.durationMS,
        success: details?.success,
        playerCount: getDetailsPlayerCount(details) ?? 0,
        squadCount,
        nonSquadCount
    };
};

// ─── Condition metrics ────────────────────────────────────────────────────────

/**
 * Lazily attach condition metrics to a details payload if not already present.
 * Mutates `details` in place (same behaviour as the original code).
 */
export const attachConditionMetrics = (details: any): any => {
    if (!details || details.conditionMetrics) return details;
    // Conditions come from `blocks.conditions`; a log parsed before the native
    // migration has no container and no condition metrics to attach. The
    // coverage banner and the whole-history re-parse in Settings are how those
    // logs get one — do not try to synthesize it from the EI shape here.
    //
    // The old guard tested `details.targets.length`, which a native container
    // does not have: leaving it in place made this a silent no-op on every
    // migrated log.
    if (!details.native) return details;
    try {
        details.conditionMetrics = computeOutgoingConditions({ details });
    } catch (err: any) {
        console.warn('[Main] Condition metrics failed:', err?.message || err);
    }
    return details;
};

// ─── Fight details validation ─────────────────────────────────────────────────

/**
 * How many player rows the log has (EI's `players.length`): native squad plus
 * pugs for a parsed log, the EI rows for an imported EI JSON file. Undefined
 * when the payload has neither.
 */
export const getDetailsPlayerCount = (details: any): number | undefined => {
    if (hasNativeSquad(details)) return getFightPlayerRowCount(details);
    return Array.isArray(details?.players) ? details.players.length : undefined;
};

/** Returns true when the details payload contains at least one player. */
export const hasUsableFightDetails = (details: any): boolean =>
    (getDetailsPlayerCount(details) ?? 0) > 0;

/** Returns true when the permalink fetch returned a 404. */
export const isDetailsPermalinkNotFound = (payload: any): boolean => {
    const code = String(payload?.error || '').toLowerCase();
    const statusCode = Number(payload?.statusCode || 0);
    return code === 'details-http-error' && statusCode === 404;
};
