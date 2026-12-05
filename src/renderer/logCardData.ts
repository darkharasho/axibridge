/**
 * The data behind one expanded log card (`ExpandableLogCard.tsx`): the squad
 * and enemy summaries, class counts, the per-team enemy split, incoming
 * disruption totals and every top list, as a pure function of the log's
 * details.
 *
 * Unit 11d: read from the native report only, the way the Discord report has
 * since unit 10 (the card is the in-app twin of that report). The roster is
 * every squad and non-squad entity (EI's `players[]`), the head counts and
 * class summaries the shared distinct-member helpers, the enemies the curated
 * targets, teams the entities' native colours through `encounter.teams`. The
 * pre-migration copy is src/test/legacy/logCardDataEi.ts.
 *
 * Top-list ties break on the display name (EI listed them in arcdps agent
 * order, which native does not carry), as the Discord report does.
 */
import {
    computeEntityIncomingDisruptions,
    computeEntityDownContribution,
    computeEntitySquadHealing,
    computeEntitySquadBarrier,
    computeEntityOutgoingCrowdControl,
    computeSquadStabilityGenerationNative,
} from '@axiapps/bridge-metrics/combatMetrics';
import { deriveReviveLogSummary, reviveeEntityKey } from '@axiapps/bridge-metrics';
import { getFightSquadMembers, getFightFriendlyMembers } from '@axiapps/bridge-metrics/computePlayerAggregation';
import { curatedTargetEntities } from '@axiapps/bridge-metrics/nativeDamage';
import { getEntityProfession, squadEntities, friendlyPlayerEntities } from '@axiapps/bridge-metrics/nativeRoster';
import { getEncounterDurationMs, getEncounterLabel } from '@axiapps/bridge-metrics/nativeEncounter';
import { buildNativeDistanceLookup } from '@axiapps/bridge-metrics/nativePositioning';
import {
    getEntityDefenseTotals,
    getEntitySupportTotals,
    getEntityTargetStats,
    getEntityOutgoingDamage,
    getEntityVindicatorDodgeCasts,
} from '@axiapps/bridge-metrics/nativePlayerTotals';
import { resolveEnemyClassLabel } from '../shared/computePlayerAggregation';
import { getWvwTeamColor, teamMapFromLog, WVW_TEAM_COLOR_ORDER, type WvwTeamColor } from '../shared/wvwTeams';
import type { DisruptionMethod } from '../shared/metricsSettings';

export interface LogCardTopRow {
    name: string;
    account: string;
    profession: string;
    value: number;
}

export interface LogCardData {
    /** Distinct people (squad + non-squad), else the log's own count. */
    playerCount: number;
    squadCount: number;
    nonSquadCount: number;
    /** Zone for the card title's fallback label. */
    zone: string;
    durationLabel: string | null;
    totals: {
        totalDmg: number; totalDowns: number; totalDeaths: number; totalDmgTaken: number;
        totalMiss: number; totalBlock: number; totalEvade: number; totalDodge: number;
        squadDps: number; squadDmg: number; squadDowns: number; squadDeaths: number;
        totalCCTaken: number; totalCCMissed: number; totalCCBlocked: number;
        totalStripsTaken: number; totalStripsMissed: number; totalStripsBlocked: number;
        enemyDowns: number; enemyDeaths: number; enemyCount: number; enemyDps: number;
    };
    squadClassCounts: Array<{ profession: string; count: number }>;
    enemyClassCounts: Array<{ profession: string; count: number }>;
    enemyTeamSummaryStats: Array<{ teamId: number; color: WvwTeamColor; count: number; dmg: number; dps: number; downs: number; kills: number }>;
    enemyTeamClassSummaries: Array<{ teamId: number; color: WvwTeamColor; classes: Array<{ profession: string; count: number }> }>;
    /** False when the log lacks the data the revive derivation needs (the Revives list is then hidden). */
    reviveHasData: boolean;
    /** Every squad member per top-list title, best first. */
    topLists: Record<string, LogCardTopRow[]>;
}

const EMPTY_TOTALS: LogCardData['totals'] = {
    totalDmg: 0, totalDowns: 0, totalDeaths: 0, totalDmgTaken: 0,
    totalMiss: 0, totalBlock: 0, totalEvade: 0, totalDodge: 0,
    squadDps: 0, squadDmg: 0, squadDowns: 0, squadDeaths: 0,
    totalCCTaken: 0, totalCCMissed: 0, totalCCBlocked: 0,
    totalStripsTaken: 0, totalStripsMissed: 0, totalStripsBlocked: 0,
    enemyDowns: 0, enemyDeaths: 0, enemyCount: 0, enemyDps: 0,
};

/** `MM:SS` from a duration, minutes uncapped — EI's "Xm Ys" spelling, normalised as the card always did. */
const formatMinutesSeconds = (ms: number): string => {
    const totalSeconds = Math.max(0, Math.floor(ms / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
};

/** The log record's own persisted duration (no details needed): its "Xm Ys" text, else `durationMS`. */
const logRecordDuration = (log: any): string | null => {
    const text = [log?.encounterDuration, log?.duration]
        .find((value) => typeof value === 'string' && value.trim().length > 0);
    if (text) {
        const trimmed = String(text).trim();
        const match = trimmed.match(/(\d+)\s*m(?:in)?\s*(\d+)\s*s/i);
        if (match) return `${match[1].padStart(2, '0')}:${match[2].padStart(2, '0')}`;
        return trimmed;
    }
    const ms = Number(log?.durationMS);
    return Number.isFinite(ms) && ms > 0 ? formatMinutesSeconds(ms) : null;
};

/** An entity's WvW team id: its own `team_id` (axilog 1.26+), else its colour through `encounter.teams`; null for no team (as unit 10). */
const nativeTeamIdOf = (details: any, entity: any): number | null => {
    // axilog 1.26+ carries the raw arcdps team id, which also names a team the
    // WvW team table cannot colour; older reports only carry the colour.
    const own = Number(entity?.team_id);
    if (Number.isFinite(own) && own > 0) return own;
    const color = typeof entity?.team === 'string' ? entity.team : '';
    if (!color || color === 'unknown') return null;
    const teams: any[] = Array.isArray(details?.native?.encounter?.teams) ? details.native.encounter.teams : [];
    const id = Number(teams.find((t) => t?.color === color)?.team_id);
    return Number.isFinite(id) && id > 0 ? id : null;
};

export const buildLogCardData = (
    details: any,
    log: any,
    opts: { method: DisruptionMethod; showResurrects: boolean; compute: boolean },
): LogCardData => {
    const native = details?.native ?? {};
    const squadPrimaries = getFightSquadMembers(details);
    const pugPrimaries = getFightFriendlyMembers(details);
    const hasRoster = squadEntities(native).length + friendlyPlayerEntities(native).length > 0;
    const durationMs = getEncounterDurationMs(details);
    const base: LogCardData = {
        playerCount: hasRoster ? squadPrimaries.length + pugPrimaries.length : (log?.playerCount ?? 0),
        squadCount: squadPrimaries.length,
        nonSquadCount: pugPrimaries.length,
        zone: getEncounterLabel(details) || log?.fightName || '',
        durationLabel: durationMs !== null && durationMs > 0 ? formatMinutesSeconds(durationMs) : logRecordDuration(log),
        totals: { ...EMPTY_TOTALS },
        squadClassCounts: [],
        enemyClassCounts: [],
        enemyTeamSummaryStats: [],
        enemyTeamClassSummaries: [],
        reviveHasData: false,
        topLists: {},
    };
    if (!opts.compute) return base;

    const method = opts.method;
    const squad = squadEntities(native);
    const allies = friendlyPlayerEntities(native);
    const totals = base.totals;
    const outgoing = (id: number) => getEntityOutgoingDamage(details, id);
    const dodgesOf = (id: number) => {
        const defense = getEntityDefenseTotals(details, id);
        return defense ? defense.dodgeCount + getEntityVindicatorDodgeCasts(details, id) : 0;
    };
    for (const entity of [...squad, ...allies]) {
        const isSquad = entity.role === 'squad';
        const out = outgoing(entity.id);
        const defense = getEntityDefenseTotals(details, entity.id);
        totals.totalDmg += out?.damage ?? 0;
        if (isSquad) {
            totals.squadDps += Math.round(out?.dps ?? 0);
            totals.squadDmg += out?.damage ?? 0;
        }
        totals.totalDowns += defense?.downCount ?? 0;
        totals.totalDeaths += defense?.deadCount ?? 0;
        totals.totalDmgTaken += defense?.damageTaken ?? 0;
        if (isSquad) {
            totals.squadDowns += defense?.downCount ?? 0;
            totals.squadDeaths += defense?.deadCount ?? 0;
        }
        totals.totalMiss += defense?.missedCount ?? 0;
        totals.totalBlock += defense?.blockedCount ?? 0;
        totals.totalEvade += defense?.evadedCount ?? 0;
        totals.totalDodge += dodgesOf(entity.id);
        const incoming = computeEntityIncomingDisruptions(details, entity.id, method);
        totals.totalCCTaken += incoming.cc.total;
        totals.totalCCMissed += incoming.cc.missed;
        totals.totalCCBlocked += incoming.cc.blocked;
        totals.totalStripsTaken += incoming.strips.total;
        totals.totalStripsMissed += incoming.strips.missed;
        totals.totalStripsBlocked += incoming.strips.blocked;
    }

    const enemies = curatedTargetEntities(details);
    totals.enemyCount = enemies.length;
    if (totals.enemyCount === 0) totals.enemyCount = pugPrimaries.length;
    const targetTotals = (id: number) => getEntityTargetStats(details, id)?.totals;
    for (const entity of squad) {
        totals.enemyDowns += targetTotals(entity.id)?.downed ?? 0;
        totals.enemyDeaths += targetTotals(entity.id)?.killed ?? 0;
    }
    const durationSec = (durationMs ?? 0) / 1000 || 1;
    totals.enemyDps = Math.round(totals.totalDmgTaken / durationSec);

    const sortCounts = (counts: Record<string, number>) => Object.entries(counts)
        .filter(([, count]) => count > 0)
        .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
        .map(([profession, count]) => ({ profession, count }));
    const squadCounts: Record<string, number> = {};
    squadPrimaries.forEach((e: any) => {
        const prof = getEntityProfession(e);
        squadCounts[prof] = (squadCounts[prof] || 0) + 1;
    });
    base.squadClassCounts = sortCounts(squadCounts);

    // Enemy classes: the non-squad allies' classes when they look like the
    // enemy roster (the card's long-standing heuristic), else the enemies'.
    const fromPlayers: Record<string, number> = {};
    pugPrimaries.forEach((e: any) => {
        const prof = getEntityProfession(e);
        if (prof && prof !== 'Unknown') fromPlayers[prof] = (fromPlayers[prof] || 0) + 1;
    });
    const fromTargets: Record<string, number> = {};
    enemies.forEach((enemy: any) => {
        const profession = getEntityProfession(enemy);
        const label = resolveEnemyClassLabel({ profession: profession === 'Unknown' ? undefined : profession });
        fromTargets[label] = (fromTargets[label] || 0) + 1;
    });
    const playerTotal = Object.values(fromPlayers).reduce((sum, count) => sum + count, 0);
    const targetTotal = Object.values(fromTargets).reduce((sum, count) => sum + count, 0);
    const minExpectedFromPlayers = Math.max(3, Math.floor(totals.enemyCount * 0.6));
    const usePlayerCounts = playerTotal > 0 && (totals.enemyCount === 0 || playerTotal >= minExpectedFromPlayers || targetTotal === 0);
    base.enemyClassCounts = sortCounts(usePlayerCounts ? fromPlayers : fromTargets);

    // Enemy split by team (unit 10's computeEnemyTeamBreakdown, with the
    // card's every-squad-entity ally set and its colour-only ordering).
    const allyTeamIds = new Set<number>();
    squad.forEach((e) => {
        const teamId = nativeTeamIdOf(details, e);
        if (teamId !== null) allyTeamIds.add(teamId);
    });
    const teamOfEnemy = new Map<string, number>();
    const countMap = new Map<number, number>();
    const dmgMap = new Map<number, number>();
    const dmgFallbackMap = new Map<number, number>();
    const downsMap = new Map<number, number>();
    const killsMap = new Map<number, number>();
    const classMap = new Map<number, Record<string, number>>();
    let hasUntaggedEnemy = false;
    enemies.forEach((enemy: any) => {
        const teamId = nativeTeamIdOf(details, enemy);
        if (teamId === null) {
            hasUntaggedEnemy = true;
            return;
        }
        if (allyTeamIds.has(teamId)) return;
        teamOfEnemy.set(String(enemy.id), teamId);
        countMap.set(teamId, (countMap.get(teamId) || 0) + 1);
        const damage = outgoing(enemy.id)?.damage ?? 0;
        if (damage > 0) dmgMap.set(teamId, (dmgMap.get(teamId) || 0) + damage);
        const profession = getEntityProfession(enemy);
        if (profession !== 'Unknown') {
            if (!classMap.has(teamId)) classMap.set(teamId, {});
            const classes = classMap.get(teamId)!;
            classes[profession] = (classes[profession] || 0) + 1;
        }
    });
    allies.forEach((ally) => {
        const teamId = nativeTeamIdOf(details, ally);
        if (teamId === null || allyTeamIds.has(teamId)) return;
        countMap.set(teamId, (countMap.get(teamId) || 0) + 1);
        const damage = outgoing(ally.id)?.damage ?? 0;
        if (damage > 0) dmgFallbackMap.set(teamId, (dmgFallbackMap.get(teamId) || 0) + damage);
        const profession = getEntityProfession(ally);
        if (profession !== 'Unknown') {
            if (!classMap.has(teamId)) classMap.set(teamId, {});
            const classes = classMap.get(teamId)!;
            if (classes[profession] === undefined) classes[profession] = 1;
        }
    });
    dmgFallbackMap.forEach((fallback, teamId) => {
        if ((dmgMap.get(teamId) || 0) <= 0 && fallback > 0) dmgMap.set(teamId, fallback);
    });
    squad.forEach((member) => {
        const perTarget = native?.blocks?.damage?.by_entity?.[String(member.id)]?.per_target ?? {};
        Object.entries<any>(perTarget).forEach(([targetId, row]) => {
            const teamId = teamOfEnemy.get(targetId);
            if (teamId === undefined || !row?.detail) return;
            downsMap.set(teamId, (downsMap.get(teamId) || 0) + Number(row.detail.downed || 0));
            killsMap.set(teamId, (killsMap.get(teamId) || 0) + Number(row.detail.killed || 0));
        });
    });
    if (!hasUntaggedEnemy) {
        const wvwTeamMap = teamMapFromLog(details);
        base.enemyTeamSummaryStats = Array.from(new Set<number>([...countMap.keys(), ...dmgMap.keys(), ...downsMap.keys(), ...killsMap.keys()]))
            .map((teamId) => {
                const dmg = dmgMap.get(teamId) || 0;
                return {
                    teamId,
                    color: getWvwTeamColor(teamId, wvwTeamMap),
                    count: countMap.get(teamId) || 0,
                    dmg,
                    dps: Math.round(dmg / durationSec),
                    downs: downsMap.get(teamId) || 0,
                    kills: killsMap.get(teamId) || 0,
                };
            })
            .sort((a, b) => WVW_TEAM_COLOR_ORDER.indexOf(a.color) - WVW_TEAM_COLOR_ORDER.indexOf(b.color));
        base.enemyTeamClassSummaries = base.enemyTeamSummaryStats.map((entry) => ({
            teamId: entry.teamId,
            color: entry.color,
            classes: sortCounts(classMap.get(entry.teamId) || {}),
        }));
    }

    // Top lists, over every squad entity.
    const stability = computeSquadStabilityGenerationNative(details);
    const distance = buildNativeDistanceLookup(details);
    const reviveSummary = opts.showResurrects ? deriveReviveLogSummary(details) : null;
    base.reviveHasData = Boolean(reviveSummary?.hasData);
    const support = (id: number) => getEntitySupportTotals(details, id);
    const defense = (id: number) => getEntityDefenseTotals(details, id);
    const rows = squad.map((entity: any) => ({
        entity,
        name: String(entity?.character || entity?.account || ''),
        account: String(entity?.account || ''),
        profession: getEntityProfession(entity),
    }));
    type Metric = [string, (e: any) => number, 'desc' | 'asc'];
    const metrics: Metric[] = [
        ['Damage', (e) => outgoing(e.id)?.damage ?? 0, 'desc'],
        ['Down Contribution', (e) => computeEntityDownContribution(details, e.id), 'desc'],
        ['Healing', (e) => computeEntitySquadHealing(details, e.id), 'desc'],
        ['Barrier', (e) => computeEntitySquadBarrier(details, e.id), 'desc'],
        ['Cleanses', (e) => (support(e.id)?.condiCleanse ?? 0) + (support(e.id)?.condiCleanseSelf ?? 0), 'desc'],
        ['Strips', (e) => support(e.id)?.boonStrips ?? 0, 'desc'],
        ['CC', (e) => computeEntityOutgoingCrowdControl(details, e.id, method), 'desc'],
        ['Stability', (e) => stability.get(e.id) ?? 0, 'desc'],
        ['Revives', (e) => {
            const counts = reviveSummary?.players.get(reviveeEntityKey(e));
            return counts ? counts.handRevives + counts.utilityRevives : 0;
        }, 'desc'],
        // Whole inches, as the EI resolver rounded them (the card shows one decimal).
        ['Distance to Tag', (e) => {
            const d = distance({ account: e.account, name: e.character });
            return d === null ? 0 : Math.round(d);
        }, 'asc'],
        ['Kills', (e) => targetTotals(e.id)?.killed ?? 0, 'desc'],
        ['Downs', (e) => targetTotals(e.id)?.downed ?? 0, 'desc'],
        ['Breakbar Damage', (e) => outgoing(e.id)?.breakbarDamage ?? 0, 'desc'],
        ['Damage Taken', (e) => defense(e.id)?.damageTaken ?? 0, 'desc'],
        ['Deaths', (e) => defense(e.id)?.deadCount ?? 0, 'desc'],
        ['Dodges', (e) => dodgesOf(e.id), 'desc'],
        ['Blocks', (e) => defense(e.id)?.blockedCount ?? 0, 'desc'],
        ['Evades', (e) => defense(e.id)?.evadedCount ?? 0, 'desc'],
        ['Invulns', (e) => defense(e.id)?.invulnedCount ?? 0, 'desc'],
    ];
    for (const [title, valueOf, order] of metrics) {
        base.topLists[title] = rows
            .map((row) => ({ name: row.name, account: row.account, profession: row.profession, value: Number(valueOf(row.entity)) }))
            .sort((a, b) => (order === 'desc' ? b.value - a.value : a.value - b.value) || a.name.localeCompare(b.name));
    }
    return base;
};
