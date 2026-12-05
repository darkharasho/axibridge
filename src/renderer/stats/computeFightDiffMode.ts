import { getEncounterEiFightName } from '@axiapps/bridge-metrics/nativeEncounter';
import {
    squadEntities, enemyPlayerEntities, getEntityProfession,
    getEntityDamageTotal, getEntityVsTargetSeries,
    getEntityDamageTakenTotal, getEntityBarrierAbsorbed, getEntityBarrierOut, getEntityStrips,
    resolveDisruptionValue, getEncounterDurationMs, computeSquadStabilityGenerationNative, computeEntitySquadHealing,
    computeEntitySquadBarrier, computeEntityOutgoingCrowdControl, computeEntityDownContribution,
    DEFAULT_DISRUPTION_METHOD, computeEntityCleansesArcdps, curatedTargetEntities,
} from '@axiapps/bridge-metrics';
import { resolveFightTimestamp } from './utils/timestampUtils';
import { resolveMapName, buildFightLabelV2, computeFightAvgPosition } from './utils/labelUtils';
import { formatDurationMs } from './utils/dashboardUtils';
import { resolveProfessionLabel, getFightDownsDeaths, getFightOutcome, getFightEnemyCount, getFightEnemyClassLabels } from './computePlayerAggregation';

/** Class label for a curated target: elite spec, else name, else id (EI `profession || name || id`). */
const classLabelOf = (entity: any): string => {
    const profession = getEntityProfession(entity);
    return profession !== 'Unknown' ? profession : String(entity?.name || entity?.id);
};

export function ingestLogFightDiffMode(log: any, idx: number) {
    const details = log.details;
    if (!details) return null;
    // Unit 8c: everything here reads native, including the fight outcome
    // (the shared helper, not a private EI copy), the squad roster and the
    // per-target focus.
    const members = squadEntities(details?.native);
    const timestamp = resolveFightTimestamp(details, log);
    const mapName = resolveMapName(details, log);
    const durationMs = Math.max(0, Number(getEncounterDurationMs(details) ?? 0));
    const { squadDownsDeaths, enemyDownsDeaths, squadDeaths, enemyDeaths } = getFightDownsDeaths(details);
    const targetFocusMap = new Map<string, { label: string; damage: number; hits: number }>();
    const upsertTargetFocus = (label: string, damage: number, hits: number) => {
        const existing = targetFocusMap.get(label) || { label, damage: 0, hits: 0 };
        existing.damage += damage;
        existing.hits += hits;
        targetFocusMap.set(label, existing);
    };

    // Per-target focus: curated `per_target[t]` (EI `statsTargets[t]`):
    // damage `total` (EI `totalDmg`), hits `detail.connected_hits` (EI
    // `connectedDamageCount`), labelled by the target entity's class.
    const curated = curatedTargetEntities(details);
    const curatedById = new Map(curated.map((entity: any) => [String(entity.id), entity]));
    members.forEach((member) => {
        const perTarget = details?.native?.blocks?.damage?.by_entity?.[String(member.id)]?.per_target ?? {};
        Object.entries<any>(perTarget).forEach(([targetId, row]) => {
            const target = curatedById.get(targetId);
            if (!target) return;
            const damage = Number(row?.total ?? 0);
            const hits = Number(row?.detail?.connected_hits ?? 0);
            if (damage <= 0 && hits <= 0) return;
            const rawLabel = classLabelOf(target);
            upsertTargetFocus(resolveProfessionLabel(rawLabel) || String(rawLabel), damage, hits);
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

    // Fallback 2: the curated targets' own damage taken.
    if (targetFocusMap.size === 0) {
        curated.forEach((target: any) => {
            const damage = getEntityDamageTakenTotal(details, target.id);
            if (damage <= 0) return;
            const rawLabel = classLabelOf(target);
            upsertTargetFocus(resolveProfessionLabel(rawLabel) || String(rawLabel), damage, 0);
        });
    }

    // Fallback 3: if no damage-attribution is available, use enemy class counts to produce
    // count-share focus so the comparison remains informative instead of empty.
    if (targetFocusMap.size === 0) {
        const counts = new Map<string, number>();
        getFightEnemyClassLabels(details).forEach((label) => counts.set(label, (counts.get(label) || 0) + 1));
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
    const enemyCount = getFightEnemyCount(details);
    const squadCount = members.length;
    const totalOutgoingDamage = members.reduce((sum, member) => sum + getEntityDamageTotal(details, member.id), 0);
    const totalIncomingDamage = members.reduce((sum, m) => sum + getEntityDamageTakenTotal(details, m.id), 0);
    const incomingBarrierAbsorbed = members.reduce((sum, m) => sum + getEntityBarrierAbsorbed(details, m.id), 0);
    // EI extBarrierStats.outgoingBarrier: barrier onto every target, = native barrier_out.
    const outgoingBarrierAbsorbed = members.reduce((sum, m) => sum + getEntityBarrierOut(details, m.id), 0);
    // NOTE: EI's `statsAll[0].saved` is the aftercast-save count (casts that
    // skipped their aftercast), not a revive count, despite this metric's
    // label; native's equal is `rotation.aftercast.saved_count`. Kept as it
    // was — fixing the metric's meaning is not part of the migration.
    const squadRevivedPlayers = members.reduce((sum, m) => (
        Number(details?.native?.blocks?.rotation?.by_entity?.[String(m.id)]?.aftercast?.saved_count ?? 0) > 0 ? sum + 1 : sum
    ), 0);
    const squadCleanses = members.reduce((sum, m) => sum + computeEntityCleansesArcdps(details, m.id), 0);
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
        fullLabel: `${buildFightLabelV2({ zone: getEncounterEiFightName(details) || log?.fightName || log?.encounterName || 'Unknown', avgPosition: computeFightAvgPosition(details) })} • ${formatDurationMs(durationMs)}`,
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
