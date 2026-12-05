/**
 * The pre-migration `computeFightDiffMode`, preserved verbatim from
 * `src/renderer/stats/computeFightDiffMode.ts` at 066d08ae (before unit 8c), with only its
 * relative imports re-rooted. Test-only: the unit 8c oracle baseline, deleted
 * at Step N. DO NOT "fix" anything in here.
 */
import {
    squadEntities, enemyPlayerEntities, getEntityProfession,
    getEntityDamageTotal, getEntityVsTargetSeries,
    getEntityDamageTakenTotal, getEntityBarrierAbsorbed, getEntityBarrierOut, getEntityStrips,
    resolveDisruptionValue, computeSquadStabilityGenerationNative, computeEntitySquadHealing,
    computeEntitySquadBarrier, computeEntityOutgoingCrowdControl, computeEntityDownContribution,
    DEFAULT_DISRUPTION_METHOD,
} from '@axiapps/bridge-metrics';
import { resolveFightTimestamp } from '../../renderer/stats/utils/timestampUtils';
import { resolveMapName, buildFightLabelV2, computeFightAvgPosition } from '../../renderer/stats/utils/labelUtils';
import { formatDurationMs } from '../../renderer/stats/utils/dashboardUtils';
import { getPlayerCleansesArcdps } from '../../shared/dashboardMetrics';
import { resolveProfessionLabel } from '../../renderer/stats/computePlayerAggregation';

const getFightDownsDeaths = (details: any) => {
    const players = details?.players || [];
    const squadPlayers = players.filter((p: any) => !p.notInSquad);
    let squadDownsDeaths = 0;
    let enemyDownsDeaths = 0;
    let squadDeaths = 0;
    let enemyDeaths = 0;

    squadPlayers.forEach((p: any) => {
        const defenses = p.defenses?.[0];
        if (!defenses) return;
        const downCount = Number(defenses.downCount || 0);
        const deadCount = Number(defenses.deadCount || 0);
        squadDownsDeaths += downCount + deadCount;
        squadDeaths += deadCount;
    });

    squadPlayers.forEach((p: any) => {
        if (!p.statsTargets || p.statsTargets.length === 0) return;
        p.statsTargets.forEach((targetStats: any) => {
            if (!Array.isArray(targetStats)) return;
            targetStats.forEach((phaseStats: any) => {
                if (!phaseStats) return;
                const downed = Number(phaseStats.downed || 0);
                const killed = Number(phaseStats.killed || 0);
                enemyDownsDeaths += downed + killed;
                enemyDeaths += killed;
            });
        });
    });

    return { squadDownsDeaths, enemyDownsDeaths, squadDeaths, enemyDeaths };
};

const getFightOutcome = (details: any) => {
    const { squadDownsDeaths, enemyDownsDeaths } = getFightDownsDeaths(details);
    if (squadDownsDeaths > 0 || enemyDownsDeaths > 0) {
        return enemyDownsDeaths > squadDownsDeaths;
    }
    if (typeof details?.success === 'boolean') return details.success;
    return false;
};

export function ingestLogFightDiffMode(log: any, idx: number) {
    const details = log.details;
    if (!details) return null;
    const players = Array.isArray(details.players) ? details.players : [];
    const squadPlayers = players.filter((p: any) => !p.notInSquad);
    const allTargets = Array.isArray(details.targets) ? details.targets : [];
    // Damage, defense, barrier, strips, stability, healing, CC and down
    // contribution come from native; `squadPlayers` survives only for
    // cleanses, `saved` and `boonsAppliedCount`, which unit 8 owns.
    const members = squadEntities(details?.native);
    const timestamp = resolveFightTimestamp(details, log);
    const mapName = resolveMapName(details, log);
    const durationMs = Number(details.durationMS || 0);
    const { squadDownsDeaths, enemyDownsDeaths, squadDeaths, enemyDeaths } = getFightDownsDeaths(details);
    const targetFocusMap = new Map<string, { label: string; damage: number; hits: number }>();
    const upsertTargetFocus = (label: string, damage: number, hits: number) => {
        const existing = targetFocusMap.get(label) || { label, damage: 0, hits: 0 };
        existing.damage += damage;
        existing.hits += hits;
        targetFocusMap.set(label, existing);
    };

    squadPlayers.forEach((player: any) => {
        const statsTargets = Array.isArray(player?.statsTargets) ? player.statsTargets : [];
        statsTargets.forEach((targetStats: any, targetIndex: number) => {
            const statsEntry = Array.isArray(targetStats) ? targetStats[0] : targetStats;
            // EI detailed WvW target slices commonly populate totalDmg/connectedDmg
            // while leaving damage unset.
            const damage = Number(
                statsEntry?.damage ??
                statsEntry?.totalDmg ??
                statsEntry?.connectedDmg ??
                0
            );
            const hits = Number(
                statsEntry?.connectedHits ??
                statsEntry?.connectedDamageCount ??
                statsEntry?.hits ??
                0
            );
            if (damage <= 0 && hits <= 0) return;
            const target = allTargets[targetIndex];
            if (target?.isFake) return;
            const rawLabel = target?.profession || target?.name || target?.id || `Target ${targetIndex + 1}`;
            const label = resolveProfessionLabel(rawLabel);
            upsertTargetFocus(label || String(rawLabel), damage, hits);
        });
    });

    // Fallback 1: derive per-target totals from the squad's cumulative
    // per-target damage series. Native keys these by enemy ENTITY ID, so EI's
    // fragile target-array index join is gone.
    if (targetFocusMap.size === 0) {
        enemyPlayerEntities(details?.native).forEach((enemy) => {
            let damage = 0;
            members.forEach((member) => {
                const cumulative = getEntityVsTargetSeries(details, member.id, enemy.id);
                if (cumulative.length === 0) return;
                damage += Math.max(0, Number(cumulative[cumulative.length - 1] || 0));
            });
            if (damage <= 0) return;
            const rawLabel = getEntityProfession(enemy) || String(enemy.id);
            upsertTargetFocus(resolveProfessionLabel(rawLabel) || String(rawLabel), damage, 0);
        });
    }

    // Fallback 2: use target-level total damage taken distributions when player target slices are missing.
    if (targetFocusMap.size === 0) {
        allTargets.forEach((target: any, targetIndex: number) => {
            if (target?.isFake) return;
            const damageRows = Array.isArray(target?.totalDamageTaken)
                ? target.totalDamageTaken
                : (Array.isArray(target?.totalDamageDist) ? target.totalDamageDist : []);
            let damage = 0;
            let hits = 0;
            damageRows.forEach((entry: any) => {
                damage += Number(entry?.totalDamage || entry?.damage || 0);
                hits += Number(entry?.connectedHits || entry?.hits || 0);
            });
            if (damage <= 0 && Number(target?.damageTaken || 0) > 0) {
                damage = Number(target.damageTaken || 0);
            }
            if (damage <= 0 && hits <= 0) return;
            const rawLabel = target?.profession || target?.name || target?.id || `Target ${targetIndex + 1}`;
            const label = resolveProfessionLabel(rawLabel);
            upsertTargetFocus(label || String(rawLabel), damage, hits);
        });
    }

    // Fallback 3: if no damage-attribution is available, use enemy class counts to produce
    // count-share focus so the comparison remains informative instead of empty.
    if (targetFocusMap.size === 0) {
        const counts = new Map<string, number>();
        allTargets.forEach((target: any, targetIndex: number) => {
            if (target?.isFake) return;
            const rawLabel = target?.profession || target?.name || target?.id || `Target ${targetIndex + 1}`;
            const label = resolveProfessionLabel(rawLabel) || String(rawLabel);
            counts.set(label, (counts.get(label) || 0) + 1);
        });
        counts.forEach((count, label) => {
            if (count > 0) upsertTargetFocus(label, count, 0);
        });
    }

    const targetFocus = Array.from(targetFocusMap.values())
        .sort((a: { label: string; damage: number; hits: number }, b: { label: string; damage: number; hits: number }) =>
            b.damage - a.damage || b.hits - a.hits || a.label.localeCompare(b.label)
        );
    const totalTargetDamage = targetFocus.reduce((sum, row) => sum + row.damage, 0);
    const normalizedTargetFocus = targetFocus.map((row) => ({
        label: row.label,
        damage: row.damage,
        hits: row.hits,
        share: totalTargetDamage > 0 ? row.damage / totalTargetDamage : 0
    }));
    const enemyCount = allTargets.filter((target: any) => !target?.isFake).length;
    const squadCount = squadPlayers.length;
    const totalOutgoingDamage = members.reduce((sum, member) => sum + getEntityDamageTotal(details, member.id), 0);
    const totalIncomingDamage = members.reduce((sum, m) => sum + getEntityDamageTakenTotal(details, m.id), 0);
    const incomingBarrierAbsorbed = members.reduce((sum, m) => sum + getEntityBarrierAbsorbed(details, m.id), 0);
    // EI extBarrierStats.outgoingBarrier: barrier onto every target, = native barrier_out.
    const outgoingBarrierAbsorbed = members.reduce((sum, m) => sum + getEntityBarrierOut(details, m.id), 0);
    const squadRevivedPlayers = squadPlayers.reduce((sum: number, player: any) => (
        Number(player?.statsAll?.[0]?.saved || 0) > 0 ? sum + 1 : sum
    ), 0);
    const squadCleanses = squadPlayers.reduce((sum: number, player: any) => sum + Number(getPlayerCleansesArcdps(player) || 0), 0);
    // Strips use the default method like getPlayerStrips did, but with ms
    // durations (EI fed seconds as ms; only non-default methods differ).
    const squadStrips = members.reduce((sum, m) => {
        const strips = getEntityStrips(details, m.id);
        return sum + resolveDisruptionValue(strips?.count ?? 0, strips?.durationMs ?? 0, DEFAULT_DISRUPTION_METHOD);
    }, 0);
    // Native stability needs no prior applySquadStabilityGeneration pass.
    const stability = computeSquadStabilityGenerationNative(details);
    const squadStability = members.reduce((sum, m) => sum + (stability.get(m.id) ?? 0), 0);
    const squadHealing = members.reduce((sum, m) => sum + computeEntitySquadHealing(details, m.id), 0);
    const squadBarrierOutput = members.reduce((sum, m) => sum + computeEntitySquadBarrier(details, m.id), 0);
    const squadCC = members.reduce((sum, m) => sum + computeEntityOutgoingCrowdControl(details, m.id), 0);
    const squadDownContribution = members.reduce((sum, m) => sum + computeEntityDownContribution(details, m.id), 0);
    const squadKdr = squadDeaths > 0 ? enemyDeaths / squadDeaths : enemyDeaths;
    const squadMetrics = [
        { metricId: 'winFlag', metricLabel: 'Win (1) / Loss (0)', higherIsBetter: true, value: getFightOutcome(details) ? 1 : 0 },
        { metricId: 'squadCount', metricLabel: 'Squad Size', higherIsBetter: true, value: squadCount },
        { metricId: 'enemyCount', metricLabel: 'Enemy Count', higherIsBetter: false, value: enemyCount },
        { metricId: 'squadKdr', metricLabel: 'Squad KDR', higherIsBetter: true, value: squadKdr },
        { metricId: 'enemyDeaths', metricLabel: 'Enemy Deaths', higherIsBetter: true, value: enemyDeaths },
        { metricId: 'enemyDowns', metricLabel: 'Enemy Downs', higherIsBetter: true, value: Math.max(0, enemyDownsDeaths - enemyDeaths) },
        { metricId: 'squadDeaths', metricLabel: 'Squad Deaths', higherIsBetter: false, value: squadDeaths },
        { metricId: 'squadDowns', metricLabel: 'Squad Downs', higherIsBetter: false, value: Math.max(0, squadDownsDeaths - squadDeaths) },
        { metricId: 'damageDelta', metricLabel: 'Damage Delta', higherIsBetter: true, value: totalOutgoingDamage - totalIncomingDamage },
        { metricId: 'outgoingDamage', metricLabel: 'Outgoing Damage', higherIsBetter: true, value: totalOutgoingDamage },
        { metricId: 'incomingDamage', metricLabel: 'Incoming Damage', higherIsBetter: false, value: totalIncomingDamage },
        { metricId: 'cleanses', metricLabel: 'Squad Cleanses', higherIsBetter: true, value: squadCleanses },
        { metricId: 'strips', metricLabel: 'Squad Strips', higherIsBetter: true, value: squadStrips },
        { metricId: 'stability', metricLabel: 'Squad Stability', higherIsBetter: true, value: squadStability },
        { metricId: 'healing', metricLabel: 'Squad Healing', higherIsBetter: true, value: squadHealing },
        { metricId: 'barrierOut', metricLabel: 'Barrier Generated (Squad)', higherIsBetter: true, value: squadBarrierOutput },
        { metricId: 'barrierIncomingAbsorb', metricLabel: 'Barrier Absorbed', higherIsBetter: true, value: incomingBarrierAbsorbed },
        // Not enemy barrier — this is the squad's own barrier output across all allies,
        // squad and non-squad alike. More of it is good, same as the squad-scoped row.
        { metricId: 'enemyBarrierAbsorb', metricLabel: 'Barrier Generated (All Allies)', higherIsBetter: true, value: outgoingBarrierAbsorbed },
        { metricId: 'barrierUnused', metricLabel: 'Barrier Unused', higherIsBetter: false, value: Math.max(0, squadBarrierOutput - incomingBarrierAbsorbed) },
        { metricId: 'cc', metricLabel: 'Squad CC', higherIsBetter: true, value: squadCC },
        { metricId: 'downContrib', metricLabel: 'Squad Down Contribution', higherIsBetter: true, value: squadDownContribution },
        { metricId: 'alliesRevived', metricLabel: 'Allies Revived (Players)', higherIsBetter: true, value: squadRevivedPlayers }
    ];

    return {
        id: log.filePath || log.id || `fight-${idx + 1}`,
        shortLabel: `F${idx + 1}`,
        fullLabel: `${buildFightLabelV2({ zone: details?.fightName || log?.fightName || log?.encounterName || 'Unknown', avgPosition: computeFightAvgPosition(details) })} • ${formatDurationMs(durationMs)}`,
        mapName,
        timestamp,
        duration: formatDurationMs(durationMs),
        isWin: getFightOutcome(details),
        targetFocus: normalizedTargetFocus,
        squadMetrics
    };
}

export function computeFightDiffMode(sortedFightLogsWithDetails: Array<{ log: any; originalIndex: number }>) {
    return sortedFightLogsWithDetails
        .map(({ log }, idx) => ingestLogFightDiffMode(log, idx))
        .filter(Boolean);
}
