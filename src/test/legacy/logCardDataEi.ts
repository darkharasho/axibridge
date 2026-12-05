/**
 * The pre-migration data shaping of `src/renderer/ExpandableLogCard.tsx` at
 * 872bdf89 (before unit 11d), lifted out of the component into a pure
 * function so the oracle and the corpus can compare it: every statement below
 * is the component's own, in its own order, reading the EI fields it read.
 * Only the wrapping (inputs, the returned object, the top-list rows the
 * `TopList` component sorted and sliced) is new. Test-only: the unit 11d
 * oracle baseline, deleted at Step N. DO NOT "fix" anything in here.
 */
import { getPlayerDamage, getPlayerDps, getPlayerDownsTaken, getPlayerDeaths, getPlayerDamageTaken, getPlayerDodges, getPlayerMissed, getPlayerBlocked, getPlayerEvaded, getPlayerInvulned, getPlayerResurrects, createDistanceToTagResolver, getTargetStatTotal } from '../../shared/dashboardMetrics';
import { applySquadStabilityGeneration as applyStabilityGeneration, computeIncomingDisruptions as getIncomingDisruptions, computeDownContribution as getPlayerDownContribution, computeOutgoingCrowdControl as getPlayerOutgoingCrowdControl, computeSquadBarrier as getPlayerSquadBarrier, computeSquadHealing as getPlayerSquadHealing } from '../../shared/combatMetrics';
import type { Player } from '../../shared/dpsReportTypes';
import { partitionSquadPlayers } from '../../shared/playerIdentity';
import { resolveEnemyClassLabel } from '../../shared/computePlayerAggregation';
import { getWvwTeamColor, teamMapFromLog, WVW_TEAM_COLOR_ORDER } from '../../shared/wvwTeams';
import { deriveReviveLogSummary, reviveePlayerKey } from './reviveDerivationEi';
import type { DisruptionMethod } from '../../shared/metricsSettings';
import type { LogCardData, LogCardTopRow } from '../../renderer/logCardData';

export const buildLogCardDataEi = (
    details: any,
    log: any,
    opts: { method: DisruptionMethod; showResurrects: boolean; compute: boolean },
): LogCardData => {
    const shouldComputeDetails = opts.compute;
    const method = opts.method;
    const allPlayers: Player[] = Array.isArray(details.players) ? details.players : [];
    const allTargets = Array.isArray(details.targets) ? details.targets : [];
    const { squadPrimaries, pugPrimaries } = partitionSquadPlayers(allPlayers);
    const players: Player[] = shouldComputeDetails ? allPlayers : [];
    const targets = shouldComputeDetails ? allTargets : [];
    const squadPlayers = shouldComputeDetails ? players.filter((p: any) => !p.notInSquad) : [];
    const nonSquadPlayers = shouldComputeDetails ? players.filter((p: any) => p.notInSquad) : [];

    const normalizeTeamId = (raw: any): number | null => {
        const value = raw?.teamID ?? raw?.teamId ?? raw?.team;
        const numeric = Number(value);
        return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
    };
    const resolveTargetProfession = (target: any): string => {
        const direct = String(target?.profession || '').trim();
        if (direct) return direct;
        const name = String(target?.name || '').trim();
        if (!name) return '';
        const match = name.match(/^(.+?)\s+pl-\d+$/i);
        if (match?.[1]) return match[1].trim();
        return '';
    };
    const playerCount = allPlayers.length > 0 ? (squadPrimaries.length + pugPrimaries.length) : (log.playerCount ?? 0);
    const zone = details.fightName || log.fightName || details.mapName || details.map
        || details.location || details.zoneName || details.zone || '';
    const formatDurationFromMs = (ms: number) => {
        const totalSeconds = Math.max(0, Math.floor(ms / 1000));
        const hours = Math.floor(totalSeconds / 3600);
        const minutes = Math.floor((totalSeconds % 3600) / 60);
        const seconds = totalSeconds % 60;
        if (hours > 0) {
            return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
        }
        return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    };
    const resolveEncounterDuration = () => {
        const direct = [details.encounterDuration, log.encounterDuration]
            .find((value) => typeof value === 'string' && value.trim().length > 0);
        if (direct) {
            const text = String(direct).trim();
            const minuteSecondMatch = text.match(/(\d+)\s*m(?:in)?\s*(\d+)\s*s/i);
            if (minuteSecondMatch) {
                const minutes = Number(minuteSecondMatch[1]);
                const seconds = Number(minuteSecondMatch[2]);
                if (Number.isFinite(minutes) && Number.isFinite(seconds)) {
                    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
                }
            }
            return text;
        }
        const rawDuration = [details.duration, log.duration]
            .find((value) => typeof value === 'string' && value.trim().length > 0);
        if (rawDuration) {
            const text = String(rawDuration).trim();
            const minuteSecondMatch = text.match(/(\d+)\s*m(?:in)?\s*(\d+)\s*s/i);
            if (minuteSecondMatch) {
                const minutes = Number(minuteSecondMatch[1]);
                const seconds = Number(minuteSecondMatch[2]);
                if (Number.isFinite(minutes) && Number.isFinite(seconds)) {
                    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
                }
            }
            return text;
        }
        const durationMs = Number(details.durationMS ?? log.durationMS);
        if (Number.isFinite(durationMs) && durationMs > 0) {
            return formatDurationFromMs(durationMs);
        }
        return null;
    };

    let totalDmg = 0;
    let totalDowns = 0;
    let totalDeaths = 0;
    let totalDmgTaken = 0;
    let totalMiss = 0;
    let totalBlock = 0;
    let totalEvade = 0;
    let totalDodge = 0;
    let squadDps = 0;
    let squadDmg = 0;
    let squadDowns = 0;
    let squadDeaths = 0;
    let totalCCTaken = 0;
    let totalCCMissed = 0;
    let totalCCBlocked = 0;
    let totalStripsTaken = 0;
    let totalStripsMissed = 0;
    let totalStripsBlocked = 0;
    let enemyDowns = 0;
    let enemyDeaths = 0;
    let enemyCount = 0;
    let enemyDps = 0;

    const buildClassCounts = (list: Player[]) => {
        const counts: Record<string, number> = {};
        list.forEach((p: any) => {
            const prof = p.profession || 'Unknown';
            counts[prof] = (counts[prof] || 0) + 1;
        });
        return Object.entries(counts)
            .filter(([, count]) => count > 0)
            .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
            .map(([profession, count]) => ({ profession, count }));
    };
    let squadClassCounts: LogCardData['squadClassCounts'] = [];
    let enemyClassCounts: LogCardData['enemyClassCounts'] = [];
    let enemyTeamSummaryStats: LogCardData['enemyTeamSummaryStats'] = [];
    let enemyTeamClassSummaries: LogCardData['enemyTeamClassSummaries'] = [];

    if (shouldComputeDetails) {
        applyStabilityGeneration(players, { durationMS: details.durationMS, buffMap: details.buffMap });
        players.forEach((p: any) => {
            const isSquad = !p.notInSquad;
            totalDmg += getPlayerDamage(p);
            if (isSquad) {
                squadDps += getPlayerDps(p);
                squadDmg += getPlayerDamage(p);
            }
            totalDowns += getPlayerDownsTaken(p);
            totalDeaths += getPlayerDeaths(p);
            totalDmgTaken += getPlayerDamageTaken(p);
            if (isSquad) {
                squadDowns += getPlayerDownsTaken(p);
                squadDeaths += getPlayerDeaths(p);
            }
            totalMiss += getPlayerMissed(p);
            totalBlock += getPlayerBlocked(p);
            totalEvade += getPlayerEvaded(p);
            totalDodge += getPlayerDodges(p);
            const pStats = getIncomingDisruptions(p, method);
            totalCCTaken += pStats.cc.total;
            totalCCMissed += pStats.cc.missed;
            totalCCBlocked += pStats.cc.blocked;
            totalStripsTaken += pStats.strips.total;
            totalStripsMissed += pStats.strips.missed;
            totalStripsBlocked += pStats.strips.blocked;
        });
        targets.forEach((t: any) => {
            if (!t.isFake) enemyCount++;
        });
        if (enemyCount === 0) {
            enemyCount = pugPrimaries.length;
        }
        players.forEach((p: any) => {
            if (p.notInSquad) return;
            enemyDowns += getTargetStatTotal(p, 'downed');
            enemyDeaths += getTargetStatTotal(p, 'killed');
        });
        const durationSec = (details.durationMS || 0) / 1000 || 1;
        enemyDps = Math.round(totalDmgTaken / durationSec);

        squadClassCounts = buildClassCounts(squadPrimaries);
        enemyClassCounts = (() => {
            const fromPlayers: Record<string, number> = {};
            pugPrimaries.forEach((p: any) => {
                const prof = String(p?.profession || '').trim();
                if (prof) fromPlayers[prof] = (fromPlayers[prof] || 0) + 1;
            });
            const fromTargets: Record<string, number> = {};
            const seenEnemyIdsInFight = new Set<string>();
            targets.forEach((t: any) => {
                if (t?.isFake) return;
                if (t?.enemyPlayer === false) return;
                const rawName = t?.name || 'Unknown';
                const rawId = t?.instanceID ?? t?.instid ?? t?.id ?? rawName;
                const nameText = String(rawName);
                const nameInstanceMatch = nameText.match(/\bpl-(\d+)\b/i);
                let idKey = '';
                if (nameInstanceMatch?.[1]) {
                    idKey = `pl-${nameInstanceMatch[1]}`;
                } else if (rawId !== undefined && rawId !== null && rawId !== '' && Number(rawId) > 0) {
                    idKey = `id-${String(rawId)}-${nameText}`;
                } else {
                    idKey = nameText;
                }
                if (seenEnemyIdsInFight.has(idKey)) return;
                seenEnemyIdsInFight.add(idKey);
                const label = resolveEnemyClassLabel(t);
                fromTargets[label] = (fromTargets[label] || 0) + 1;
            });
            const playerTotal = Object.values(fromPlayers).reduce((sum, count) => sum + count, 0);
            const targetTotal = Object.values(fromTargets).reduce((sum, count) => sum + count, 0);
            const minExpectedFromPlayers = Math.max(3, Math.floor(enemyCount * 0.6));
            const usePlayerCounts = playerTotal > 0 && (enemyCount === 0 || playerTotal >= minExpectedFromPlayers || targetTotal === 0);
            const counts = usePlayerCounts ? fromPlayers : fromTargets;
            return Object.entries(counts)
                .filter(([, count]) => count > 0)
                .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
                .map(([profession, count]) => ({ profession, count }));
        })();

        const allyTeamIds = new Set<number>();
        squadPlayers.forEach((player: any) => {
            const teamId = normalizeTeamId(player);
            if (teamId !== null) allyTeamIds.add(teamId);
        });
        const enemyTeamCountMap = new Map<number, number>();
        const enemyTeamDmgMap = new Map<number, number>();
        const enemyTeamDmgFallbackMap = new Map<number, number>();
        const enemyTeamDownsMap = new Map<number, number>();
        const enemyTeamKillsMap = new Map<number, number>();
        const enemyTeamClassMap = new Map<number, Record<string, number>>();
        const targetIndexTeamId = new Map<number, number>();
        const seenTargetIdsByTeam = new Map<number, Set<string>>();
        let hasUntaggedEnemy = false;
        targets.forEach((target: any, index: number) => {
            if (target?.isFake) return;
            if (target?.enemyPlayer === false) return;
            const teamId = normalizeTeamId(target);
            if (teamId === null) {
                hasUntaggedEnemy = true;
                return;
            }
            if (allyTeamIds.has(teamId)) return;
            targetIndexTeamId.set(index, teamId);
            const rawName = String(target?.name || `target-${index}`);
            const rawId = target?.instanceID ?? target?.instid ?? target?.id ?? rawName;
            const uniqueKey = String(rawId ?? rawName);
            if (!seenTargetIdsByTeam.has(teamId)) {
                seenTargetIdsByTeam.set(teamId, new Set());
            }
            const seen = seenTargetIdsByTeam.get(teamId)!;
            if (!seen.has(uniqueKey)) {
                seen.add(uniqueKey);
                enemyTeamCountMap.set(teamId, (enemyTeamCountMap.get(teamId) || 0) + 1);
            }
            const targetDamage = Number(target?.dpsAll?.[0]?.damage || 0);
            if (targetDamage > 0) {
                enemyTeamDmgMap.set(teamId, (enemyTeamDmgMap.get(teamId) || 0) + targetDamage);
            }
            const profession = resolveTargetProfession(target);
            if (profession) {
                if (!enemyTeamClassMap.has(teamId)) {
                    enemyTeamClassMap.set(teamId, {});
                }
                const classes = enemyTeamClassMap.get(teamId)!;
                classes[profession] = (classes[profession] || 0) + 1;
            }
        });
        nonSquadPlayers.forEach((player: any) => {
            const teamId = normalizeTeamId(player);
            if (teamId === null || allyTeamIds.has(teamId)) return;
            if (!enemyTeamCountMap.has(teamId)) {
                enemyTeamCountMap.set(teamId, 0);
            }
            enemyTeamCountMap.set(teamId, (enemyTeamCountMap.get(teamId) || 0) + 1);
            const playerDamage = getPlayerDamage(player);
            if (playerDamage > 0) {
                enemyTeamDmgFallbackMap.set(teamId, (enemyTeamDmgFallbackMap.get(teamId) || 0) + playerDamage);
            }
            const profession = String(player?.profession || '').trim();
            if (profession) {
                if (!enemyTeamClassMap.has(teamId)) {
                    enemyTeamClassMap.set(teamId, {});
                }
                const classes = enemyTeamClassMap.get(teamId)!;
                if (classes[profession] === undefined) {
                    classes[profession] = 1;
                }
            }
        });
        enemyTeamDmgFallbackMap.forEach((fallbackDamage, teamId) => {
            const targetDamage = enemyTeamDmgMap.get(teamId) || 0;
            if (targetDamage <= 0 && fallbackDamage > 0) {
                enemyTeamDmgMap.set(teamId, fallbackDamage);
            }
        });
        squadPlayers.forEach((player: any) => {
            if (!Array.isArray(player?.statsTargets)) return;
            player.statsTargets.forEach((targetStats: any, index: number) => {
                if (!Array.isArray(targetStats) || targetStats.length === 0) return;
                const teamId = targetIndexTeamId.get(index);
                if (teamId === undefined) return;
                const phase = targetStats[0] || {};
                enemyTeamDownsMap.set(teamId, (enemyTeamDownsMap.get(teamId) || 0) + (phase.downed || 0));
                enemyTeamKillsMap.set(teamId, (enemyTeamKillsMap.get(teamId) || 0) + (phase.killed || 0));
            });
        });
        const wvwTeamMap = teamMapFromLog(details);
        enemyTeamSummaryStats = Array.from(new Set<number>([
            ...enemyTeamCountMap.keys(),
            ...enemyTeamDmgMap.keys(),
            ...enemyTeamDownsMap.keys(),
            ...enemyTeamKillsMap.keys()
        ]))
            .map((teamId) => {
                const dmg = enemyTeamDmgMap.get(teamId) || 0;
                return {
                    teamId,
                    color: getWvwTeamColor(teamId, wvwTeamMap),
                    count: enemyTeamCountMap.get(teamId) || 0,
                    dmg,
                    dps: Math.round(dmg / durationSec),
                    downs: enemyTeamDownsMap.get(teamId) || 0,
                    kills: enemyTeamKillsMap.get(teamId) || 0
                };
            })
            .sort((a, b) => WVW_TEAM_COLOR_ORDER.indexOf(a.color) - WVW_TEAM_COLOR_ORDER.indexOf(b.color));
        if (hasUntaggedEnemy) enemyTeamSummaryStats = [];
        enemyTeamClassSummaries = enemyTeamSummaryStats.map((entry) => {
            const classCounts = enemyTeamClassMap.get(entry.teamId) || {};
            const classes = Object.entries(classCounts)
                .filter(([, count]) => count > 0)
                .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
                .map(([profession, count]) => ({ profession, count }));
            return { teamId: entry.teamId, color: entry.color, classes };
        });
    }

    const resolveDistanceToTag = createDistanceToTagResolver(details);
    const getDistanceToTag = (p: any) => resolveDistanceToTag(p) ?? 0;
    const reviveSummary = opts.showResurrects && shouldComputeDetails ? deriveReviveLogSummary(details) : null;
    const revivesCanonicalEntryByKey = new Map<string, any>();
    allPlayers.forEach((entry: any) => {
        if (entry?.notInSquad) return;
        const key = reviveePlayerKey(entry);
        if (!revivesCanonicalEntryByKey.has(key)) revivesCanonicalEntryByKey.set(key, entry);
    });
    const getRevivesCompleted = (p: any) => {
        const key = reviveePlayerKey(p);
        if (revivesCanonicalEntryByKey.get(key) !== p) return 0;
        const counts = reviveSummary?.players.get(key);
        return counts ? counts.handRevives + counts.utilityRevives : 0;
    };
    const getBreakbarDamage = (p: any) => p.dpsAll?.[0]?.breakbarDamage || 0;
    const getDamageTaken = (p: any) => p.defenses?.[0]?.damageTaken || 0;
    const getDeaths = (p: any) => p.defenses?.[0]?.deadCount || 0;
    const getDodges = (p: any) => getPlayerDodges(p);

    const lists: Array<[string, (a: any, b: any) => number, (p: any) => number]> = [
        ['Damage', (a, b) => (b.dpsAll?.[0]?.damage || 0) - (a.dpsAll?.[0]?.damage || 0), (p) => p.dpsAll?.[0]?.damage || 0],
        ['Down Contribution', (a, b) => getPlayerDownContribution(b) - getPlayerDownContribution(a), (p) => getPlayerDownContribution(p)],
        ['Healing', (a, b) => getPlayerSquadHealing(b) - getPlayerSquadHealing(a), (p) => getPlayerSquadHealing(p)],
        ['Barrier', (a, b) => getPlayerSquadBarrier(b) - getPlayerSquadBarrier(a), (p) => getPlayerSquadBarrier(p)],
        ['Cleanses', (a, b) => ((b.support?.[0]?.condiCleanse || 0) + (b.support?.[0]?.condiCleanseSelf || 0)) - ((a.support?.[0]?.condiCleanse || 0) + (a.support?.[0]?.condiCleanseSelf || 0)), (p) => (p.support?.[0]?.condiCleanse || 0) + (p.support?.[0]?.condiCleanseSelf || 0)],
        ['Strips', (a, b) => (b.support?.[0]?.boonStrips || 0) - (a.support?.[0]?.boonStrips || 0), (p) => p.support?.[0]?.boonStrips || 0],
        ['CC', (a, b) => getPlayerOutgoingCrowdControl(b, method) - getPlayerOutgoingCrowdControl(a, method), (p) => getPlayerOutgoingCrowdControl(p, method)],
        ['Stability', (a, b) => (b.stabGeneration || 0) - (a.stabGeneration || 0), (p) => p.stabGeneration || 0],
        ['Revives', (a, b) => getRevivesCompleted(b) - getRevivesCompleted(a), (p) => getRevivesCompleted(p)],
        ['Distance to Tag', (a, b) => getDistanceToTag(a) - getDistanceToTag(b), (p) => getDistanceToTag(p)],
        ['Kills', (a, b) => getTargetStatTotal(b, 'killed') - getTargetStatTotal(a, 'killed'), (p) => getTargetStatTotal(p, 'killed')],
        ['Downs', (a, b) => getTargetStatTotal(b, 'downed') - getTargetStatTotal(a, 'downed'), (p) => getTargetStatTotal(p, 'downed')],
        ['Breakbar Damage', (a, b) => getBreakbarDamage(b) - getBreakbarDamage(a), (p) => getBreakbarDamage(p)],
        ['Damage Taken', (a, b) => getDamageTaken(b) - getDamageTaken(a), (p) => getDamageTaken(p)],
        ['Deaths', (a, b) => getDeaths(b) - getDeaths(a), (p) => getDeaths(p)],
        ['Dodges', (a, b) => getDodges(b) - getDodges(a), (p) => getDodges(p)],
        ['Blocks', (a, b) => getPlayerBlocked(b) - getPlayerBlocked(a), (p) => getPlayerBlocked(p)],
        ['Evades', (a, b) => getPlayerEvaded(b) - getPlayerEvaded(a), (p) => getPlayerEvaded(p)],
        ['Invulns', (a, b) => getPlayerInvulned(b) - getPlayerInvulned(a), (p) => getPlayerInvulned(p)],
    ];
    const topLists: Record<string, LogCardTopRow[]> = {};
    for (const [title, sortFn, valFn] of lists) {
        topLists[title] = [...squadPlayers].sort(sortFn).map((p: any) => ({
            name: String(p.name || p.character_name || p.account || ''),
            account: String(p.account || ''),
            profession: String(p.profession || 'Unknown'),
            value: Number(valFn(p)),
        }));
    }
    void getPlayerResurrects;

    return {
        playerCount,
        squadCount: squadPrimaries.length,
        nonSquadCount: pugPrimaries.length,
        zone,
        durationLabel: resolveEncounterDuration(),
        totals: {
            totalDmg, totalDowns, totalDeaths, totalDmgTaken, totalMiss, totalBlock, totalEvade, totalDodge,
            squadDps, squadDmg, squadDowns, squadDeaths,
            totalCCTaken, totalCCMissed, totalCCBlocked, totalStripsTaken, totalStripsMissed, totalStripsBlocked,
            enemyDowns, enemyDeaths, enemyCount, enemyDps,
        },
        squadClassCounts,
        enemyClassCounts,
        enemyTeamSummaryStats,
        enemyTeamClassSummaries,
        reviveHasData: Boolean(reviveSummary?.hasData),
        topLists,
    };
};
