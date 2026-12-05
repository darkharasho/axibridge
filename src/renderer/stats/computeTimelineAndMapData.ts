import { buildBoonTables } from "../../shared/boonGeneration";
import { computeBoonTimeline } from './computeBoonTimeline';
import { computeBoonUptimeTimeline } from './computeBoonUptimeTimeline';
import { resolveFightTimestamp } from './utils/timestampUtils';
import { resolveMapName } from './utils/labelUtils';
import { getFightOutcome, getFightSquadCount, getFightFriendlyCount, getFightEnemyCount, hasNativeSquad } from './computePlayerAggregation';

/** A log is detailed when it carries a native squad roster (as `incrementalAggregation`'s gate, unit 8b). */
const hasDetailedRoster = (log: any) => hasNativeSquad(log?.details);

/**
 * Win/loss for the timeline (unit 8c): the shared native `getFightOutcome` when
 * the log has a native squad, else `success`, then the dashboard summary.
 */
const resolveFightOutcomeForDisplay = (details: any, log: any): boolean | null => {
    if (hasNativeSquad(details)) return getFightOutcome(details);
    if (typeof details?.success === 'boolean') return details.success;
    const summary = log?.dashboardSummary;
    if (summary && typeof summary === 'object') {
        if (summary.isWin === true) return true;
        if (summary.isWin === false) return false;
    }
    return null;
};

const sortLogsByFightOrder = (a: { log: any; originalIndex: number }, b: { log: any; originalIndex: number }) => {
    const aTimestamp = resolveFightTimestamp(a.log?.details, a.log);
    const bTimestamp = resolveFightTimestamp(b.log?.details, b.log);
    const aHasTimestamp = aTimestamp > 0;
    const bHasTimestamp = bTimestamp > 0;
    if (aHasTimestamp && bHasTimestamp && aTimestamp !== bTimestamp) {
        return aTimestamp - bTimestamp;
    }
    if (aHasTimestamp !== bHasTimestamp) {
        return aHasTimestamp ? -1 : 1;
    }
    return a.originalIndex - b.originalIndex;
};

export function computeTimelineAndMapData(logs: any[], validLogs: any[], splitPlayersByClass = false, boonIntervalSettings?: { boonBucketIntervalMs: number; stackingBoonBucketIntervalMs: number }) {
    const sortedFightLogs = logs
        .map((log, originalIndex) => ({ log, originalIndex }))
        .sort(sortLogsByFightOrder);
    const sortedFightLogsWithDetails = sortedFightLogs.filter(({ log }) => hasDetailedRoster(log));

    const mapCounts: Record<string, number> = {};
    validLogs.forEach((log) => {
        const name = resolveMapName(log?.details, log);
        mapCounts[name] = (mapCounts[name] || 0) + 1;
    });
    const mapData = Object.entries(mapCounts)
        .map(([name, value]) => {
            const label = String(name).trim();
            const isEbg = /eternal battlegrounds|^ebg$/i.test(label);
            let color = '#64748b';
            if (isEbg) {
                color = '#ffffff';
            } else if (/\bred\b/i.test(label)) {
                color = '#ef4444';
            } else if (/\bblue\b/i.test(label)) {
                color = '#3b82f6';
            } else if (/\bgreen\b/i.test(label)) {
                color = '#22c55e';
            }
            return { name, value, color };
        })
        .sort((a, b) => b.value - a.value);

    const { boonTables } = buildBoonTables(validLogs, splitPlayersByClass);
    const boonTimeline = computeBoonTimeline(validLogs);
    const boonUptimeTimeline = computeBoonUptimeTimeline(validLogs, boonIntervalSettings);

    const timelineData = sortedFightLogs
        .map(({ log }) => {
            const details = log?.details;
            const summary = log?.dashboardSummary && typeof log.dashboardSummary === 'object'
                ? log.dashboardSummary
                : null;
            const nativeSquadCount = getFightSquadCount(details);
            const nativeEnemyCount = getFightEnemyCount(details);
            const summarySquadCount = Math.max(0, Number(summary?.squadCount || 0));
            const summaryEnemyCount = Math.max(0, Number(summary?.enemyCount || 0));
            const squadCount = nativeSquadCount > 0 ? nativeSquadCount : summarySquadCount;
            const enemies = nativeEnemyCount > 0 ? nativeEnemyCount : summaryEnemyCount;
            const friendlyCount = hasNativeSquad(details) ? nativeSquadCount + getFightFriendlyCount(details) : squadCount;
            return {
                timestamp: resolveFightTimestamp(details, log),
                squadCount,
                friendlyCount,
                enemies,
                isWin: resolveFightOutcomeForDisplay(details, log)
            };
        })
        .map((entry, index) => ({
            ...entry,
            index: index + 1,
            label: `Log ${index + 1}`
        }));

    return { sortedFightLogs, sortedFightLogsWithDetails, mapData, timelineData, boonTables, boonTimeline, boonUptimeTimeline };
}
