import {
    getFightDownsDeaths, getFightOutcome, hasNativeSquad, resolveProfessionLabel,
    getFightSquadMembers, getFightFriendlyMembers, getFightEnemyClassLabels,
} from './computePlayerAggregation';
import { resolveFightTimestamp } from './utils/timestampUtils';
import { resolveMapName, buildFightLabelV2, computeFightAvgPosition } from './utils/labelUtils';
import { formatDurationMs } from './utils/dashboardUtils';
import { teamMapFromLog, type WvwTeamColor } from '../../shared/wvwTeams';
import { shareIdentity } from '../../shared/shareIdentity';
import {
    getEncounterDurationMs, getEncounterLabel, parseEncounterDurationMs, squadEntities, getEntityStrips, getEntityStripsTaken,
    getEntityBarrierAbsorbed, getEntityBarrierOut, computeEntitySquadBarrier, getEntityProfession,
    curatedTargetEntities, getEntityOutgoingDamage, getEntityDefenseTotals, getEntityDamageTakenTotal,
    countEntityBoonApplications,
} from '@axiapps/bridge-metrics';

const firstUploadLink = (details: any): string => {
    const uploadLinks = details?.uploadLinks;
    if (!Array.isArray(uploadLinks)) return '';
    for (const entry of uploadLinks) {
        if (typeof entry === 'string' && entry.trim().length > 0) return entry.trim();
        if (entry && typeof entry === 'object') {
            const candidate = entry.permalink || entry.link || entry.url || entry.reportLink;
            if (typeof candidate === 'string' && candidate.trim().length > 0) return candidate.trim();
        }
    }
    return '';
};

// Which link this fight row opens. `shareIdentity` prefers our own share link
// and falls back to the dps.report permalink, the same order the log card and
// the Discord embed use. It has to be asked FIRST: since share links shipped,
// the dps.report upload is skipped whenever sharing has somewhere to write, so
// a freshly-parsed log has a `shareUrl` and no `permalink` at all — and a row
// that only looked at `permalink` rendered every fight as "Pending".
const resolvePermalink = (details: any, log: any): string => {
    const direct = shareIdentity(log) || shareIdentity(details);
    if (typeof direct === 'string' && direct.trim().length > 0) return direct.trim();
    return firstUploadLink(details);
};

// The far-right "dps.report" column's link. Deliberately NOT `shareIdentity`:
// this one only ever reports a dps.report permalink, so the row can offer both
// destinations at once. Left empty when the primary link is already that same
// permalink (a pre-share-era log), so the row never shows one URL twice.
const resolveDpsReportUrl = (details: any, log: any, primary: string): string => {
    const own = typeof log?.permalink === 'string' ? log.permalink.trim() : '';
    const nested = typeof details?.permalink === 'string' ? details.permalink.trim() : '';
    const url = own || nested || firstUploadLink(details);
    return url && url !== primary ? url : '';
};

/**
 * Both link columns of a fight row. Reads only `details.{shareUrl,permalink,uploadLinks}`
 * and the log's own `shareUrl`/`permalink`, so a frame can re-resolve it at merge
 * time from a small seed instead of the full details object.
 */
export const resolveFightLinks = (details: any, log: any): { permalink: string; dpsReportUrl: string } => {
    const permalink = resolvePermalink(details, log);
    return { permalink, dpsReportUrl: resolveDpsReportUrl(details, log, permalink) };
};

const resolveFightDurationLabel = (details: any, log: any): string => {
    // Native first, compared against null rather than truthiness: a real 0-ms
    // encounter must not fall through to the EI value or to the placeholder.
    const nativeMs = getEncounterDurationMs(details);
    if (nativeMs !== null) return formatDurationMs(nativeMs);
    // Details-less log: `encounterDuration` is persisted on the log itself, but
    // in EI's "0m 22s 205ms" spelling. Reformat rather than render it raw — a
    // row in a different format is how this fault first reached a user.
    const fallbackMs = parseEncounterDurationMs(log?.encounterDuration);
    if (fallbackMs > 0) return formatDurationMs(fallbackMs);
    const fallback = typeof log?.encounterDuration === 'string' ? log.encounterDuration.trim() : '';
    return fallback || '--:--';
};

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

/**
 * An entity's WvW team colour as the team-colour columns key it: its native
 * `team` (`red`/`green`/`blue`, else `unknown`).
 */
const teamColorOf = (entity: any): WvwTeamColor => {
    const color = typeof entity?.team === 'string' ? entity.team : '';
    return color === 'red' || color === 'green' || color === 'blue' ? color : 'unknown';
};

/**
 * Unit 11b: every read is native. The roster is the native squad (EI's
 * `players[]` minus `notInSquad`), the head counts are the shared helpers'
 * distinct active members, the enemies are the curated targets (EI's
 * `targets[]` minus fakes and NPCs), and the team columns group enemies by
 * their native team colour. The pre-migration copy is
 * src/test/legacy/computeFightBreakdownEi.ts.
 */
export function ingestLogFightBreakdown(log: any, fightIndex: number) {
    const details = log?.details;
    // Strips and barrier (unit 6) come from native squad entities.
    const members = squadEntities(details?.native ?? {});
    const sumMembers = (f: (id: number) => number) => members.reduce((sum, m) => sum + f(m.id), 0);
    const squadPrimaries = getFightSquadMembers(details);
    const pugPrimaries = getFightFriendlyMembers(details);
    const enemyTargets = curatedTargetEntities(details);
    const summary = log?.dashboardSummary && typeof log.dashboardSummary === 'object'
        ? log.dashboardSummary
        : null;
    const totalOutgoing = sumMembers((id) => getEntityOutgoingDamage(details, id)?.damage ?? 0);
    const totalIncoming = sumMembers((id) => getEntityDamageTakenTotal(details, id));
    const { enemyDeaths, enemyDownsDeaths } = getFightDownsDeaths(details);
    const isWin = resolveFightOutcomeForDisplay(details, log);
    const timestamp = resolveFightTimestamp(details, log);
    const mapName = resolveMapName(details, log);
    const countProfessions = (labels: string[]) => {
        const counts: Record<string, number> = {};
        labels.forEach((rawName) => {
            const name = resolveProfessionLabel(rawName);
            if (!name) return;
            counts[name] = (counts[name] || 0) + 1;
        });
        return counts;
    };
    const squadClassCountsFight = countProfessions(squadPrimaries.map((e: any) => getEntityProfession(e)));
    const allyClassCountsFight = countProfessions(pugPrimaries.map((e: any) => getEntityProfession(e)));
    // Enemies group by PROFESSION only -- the WvW rank title ("Gold Invader")
    // reads as a class but is not one.
    const enemyClassCounts = countProfessions(getFightEnemyClassLabels(details));
    // Enemy team columns, by native team colour. A colour the squad shares is
    // allied, not an enemy column. An `unknown` colour is a team the WvW team
    // table cannot colour, or no team (arcdps team 0): native cannot tell the
    // two apart, so they share one `unknown` row (EI split them by raw id;
    // the UI sums rows by colour, so the column is the same).
    const alliedColors = new Set<string>(members.map((m: any) => teamColorOf(m)));
    const wvwTeamMap = teamMapFromLog(details);
    const teamIdOf = (color: WvwTeamColor): string => {
        if (color === 'unknown') return '0';
        const id = wvwTeamMap ? Number((wvwTeamMap as any)[color] || 0) : 0;
        return String(id);
    };
    const enemyTeamCounts = new Map<WvwTeamColor, number>();
    enemyTargets.forEach((target: any) => {
        const color = teamColorOf(target);
        if (alliedColors.has(color)) return;
        enemyTeamCounts.set(color, (enemyTeamCounts.get(color) || 0) + 1);
    });
    const teamBreakdown = Array.from(enemyTeamCounts.entries())
        .map(([color, count]) => ({ teamId: teamIdOf(color), count, color }))
        .sort((a, b) => {
            const countDelta = b.count - a.count;
            if (countDelta !== 0) return countDelta;
            return a.teamId.localeCompare(b.teamId, undefined, { numeric: true });
        })
        .slice(0, 3);

    const fullLabel = buildFightLabelV2({
        zone: getEncounterLabel(details) || log?.fightName || log?.encounterName || `Fight ${fightIndex + 1}`,
        avgPosition: computeFightAvgPosition(details),
    });

    const { permalink, dpsReportUrl } = resolveFightLinks(details, log);

    return {
        id: log.filePath || `fight-${fightIndex}`,
        label: log.encounterName || `Fight ${fightIndex + 1}`,
        fullLabel,
        permalink,
        dpsReportUrl,
        timestamp,
        mapName,
        duration: resolveFightDurationLabel(details, log),
        isWin,
        squadCount: squadPrimaries.length > 0 ? squadPrimaries.length : Math.max(0, Number(summary?.squadCount || 0)),
        allyCount: pugPrimaries.length,
        enemyCount: enemyTargets.length > 0 ? enemyTargets.length : Math.max(0, Number(summary?.enemyCount || 0)),
        teamBreakdown,
        alliesDown: sumMembers((id) => getEntityDefenseTotals(details, id)?.downCount ?? 0),
        alliesDead: members.length > 0
            ? sumMembers((id) => getEntityDefenseTotals(details, id)?.deadCount ?? 0)
            : Math.max(0, Number(summary?.squadDeaths || 0)),
        // Labelled "revived", but EI's `statsAll[0].saved` was the aftercast-save
        // count (follow-up 18); native's equal is `rotation.aftercast.saved_count`.
        // Kept as it was: members with at least one.
        alliesRevived: members.reduce((sum: number, m: any) => (
            Number(details?.native?.blocks?.rotation?.by_entity?.[String(m.id)]?.aftercast?.saved_count ?? 0) > 0 ? sum + 1 : sum
        ), 0),
        rallies: 0,
        enemyDeaths: enemyTargets.length > 0 || members.length > 0
            ? enemyDeaths
            : Math.max(0, Number(summary?.enemyDeaths || 0)),
        enemyDowns: Math.max(0, enemyDownsDeaths - enemyDeaths),
        totalOutgoingDamage: totalOutgoing,
        totalIncomingDamage: totalIncoming,
        totalOutgoingStrips: sumMembers((id) => getEntityStrips(details, id)?.count ?? 0),
        totalIncomingStrips: sumMembers((id) => getEntityStripsTaken(details, id)?.count ?? 0),
        // Raw count of boons the squad gained this fight: the positive steps of
        // each member's boons-present timeline (EI's `boonsStates`, which
        // pruneDetailsForStats reduced to `boonsAppliedCount`).
        totalBoonsApplied: sumMembers((id) => countEntityBoonApplications(details, id)),
        // Damage the squad's own barrier actually absorbed.
        incomingBarrierAbsorbed: sumMembers((id) => getEntityBarrierAbsorbed(details, id)),
        // Barrier the squad put onto allies (detail.by_ally: squad + friendly
        // players, self included). Pairs with incomingBarrierAbsorbed for the
        // unused-barrier delta.
        squadBarrierGenerated: sumMembers((id) => computeEntitySquadBarrier(details, id)),
        // Barrier generated onto every target (native barrier_out, EI
        // extBarrierStats.outgoingBarrier). Kept separate because it overstates
        // the waste calculation.
        outgoingBarrierAbsorbed: sumMembers((id) => getEntityBarrierOut(details, id)),
        squadClassCountsFight,
        allyClassCountsFight,
        enemyClassCounts
    };
}

export const computeFightBreakdown = (sortedFightLogs: Array<{ log: any }>) => {
    return sortedFightLogs.map(({ log }, idx) => ingestLogFightBreakdown(log, idx));
};
