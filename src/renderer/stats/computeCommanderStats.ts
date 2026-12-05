import { normalizeConditionLabel } from '../../shared/conditionsMetrics';
import { resolveFightTimestamp } from './utils/timestampUtils';
import { resolveMapName, buildFightLabelV2, computeFightAvgPosition } from './utils/labelUtils';
import { formatDurationMs } from './utils/dashboardUtils';
import {
    resolveProfessionLabel,
    getFightDownsDeaths,
    getFightOutcome,
    getFightSquadCount,
    getFightEnemyCount,
} from './computePlayerAggregation';
import { buildNativeMovement } from '../../shared/movementData';
import { squadEntities, getEntityProfession, hasEntityCommanderTag } from '@axiapps/bridge-metrics/nativeRoster';
import { getBuffMeta, getEntityActiveMs, getEntityBuffStatesPerSource } from '@axiapps/bridge-metrics/nativeBoons';
import { getEncounterDurationMs, getEncounterEiFightName } from '@axiapps/bridge-metrics/nativeEncounter';
import { curatedTargetEntities, getEntityIncomingSkillRows, getEntityDamageTakenSeries } from '@axiapps/bridge-metrics/nativeDamage';
import { getEntityDefenseTotals } from '@axiapps/bridge-metrics/nativePlayerTotals';
import { getSkillInfo, toSignedSkillId } from '@axiapps/bridge-metrics/nativeSkills';
import { getPositionTracks } from '@axiapps/bridge-metrics/nativePositioning';
import { applyLabel, type FrameFightLabels } from './slice/frameLabels';

/**
 * The commander's boon rows from `blocks.boons` (unit 8b). EI's `buffUptimes`
 * reported `presence` for intensity boons and `uptime` for duration boons and
 * this module read `stacking ? presence : uptime`; both are native's
 * `uptime_pct`. Only `kind === 'boon'` rows count (the catalog decides, as the
 * EI path's `makeIsBoon` already asked it to).
 */
type CommanderBoonRow = { buffId: number; name: string; icon?: string; stacking: boolean; uptimePct: number; perSource: Record<string, Array<[number, number]>> };
const readCommanderBoonRows = (details: any, entityId: number): CommanderBoonRow[] => {
    const rows = details?.native?.blocks?.boons?.by_entity?.[String(entityId)];
    if (!rows || typeof rows !== 'object') return [];
    const out: CommanderBoonRow[] = [];
    for (const [key, row] of Object.entries<any>(rows)) {
        const buffId = Number(key);
        const meta = getBuffMeta(details, buffId);
        if (!Number.isFinite(buffId) || meta?.kind !== 'boon') continue;
        out.push({
            buffId,
            name: meta.name,
            icon: details?.native?.catalogs?.buffs?.[key]?.icon || undefined,
            stacking: meta.stacking,
            uptimePct: Number(row?.uptime_pct ?? 0),
            perSource: Object.fromEntries(getEntityBuffStatesPerSource(details, entityId, buffId)),
        });
    }
    return out;
};

const parseCommanderBoonUptime = (rows: CommanderBoonRow[]) => {
    let weightedPercent = 0;
    let boonCount = 0;
    rows.forEach((row) => {
        const raw = row.uptimePct;
        if (!Number.isFinite(raw) || raw <= 0) return;
        weightedPercent += Math.min(Math.max(raw, 0), 100);
        boonCount += 1;
    });
    return {
        boonCount,
        boonUptimePct: boonCount > 0 ? weightedPercent / boonCount : 0
    };
};
const asRatePerMinute = (value: number, durationMs: number) => {
    if (!Number.isFinite(value)) return 0;
    const minutes = Math.max(1 / 60, Number(durationMs || 0) / 60000);
    return value / minutes;
};
/**
 * Name and icon for an incoming skill id. The labelled catalog name
 * (`getSkillInfo`, what the shimmed `skillMap` showed); when the catalog has
 * no skill of that id, the condition the id names in `catalogs.buffs` — by id
 * only, never by tokenizing a skill name (`Burning Speed` is a strike skill).
 */
const resolveIncomingSkillMeta = (details: any, skillId: number) => {
    const info = getSkillInfo(details, skillId);
    if (info.known) return { name: info.name, icon: info.icon };
    const buff = getBuffMeta(details, skillId);
    const conditionName = normalizeConditionLabel(buff?.name);
    if (conditionName) {
        return { name: conditionName, icon: details?.native?.catalogs?.buffs?.[String(skillId)]?.icon || info.icon };
    }
    return { name: info.name, icon: info.icon };
};
const normalizeStatePairs = (states: any): Array<[number, number]> => {
    if (!Array.isArray(states)) return [];
    return states
        .map((entry: any) => {
            if (Array.isArray(entry)) return [Number(entry[0]), Number(entry[1])] as [number, number];
            if (entry && typeof entry === 'object') return [Number(entry.time), Number(entry.value)] as [number, number];
            return null;
        })
        .filter((entry: any): entry is [number, number] =>
            !!entry
            && Number.isFinite(entry[0])
            && Number.isFinite(entry[1])
            && entry[0] >= 0
        )
        .sort((a, b) => a[0] - b[0]);
};
const resolveBoonStackCap = (boonName: string, stacking: boolean) => {
    if (!stacking) return 1;
    const normalized = String(boonName || '').trim().toLowerCase();
    if (normalized === 'might' || normalized === 'stability') return 25;
    return 25;
};
const sampleBoonStatesTo5s = (
    statesPerSource: Record<string, any>,
    bucketCount: number,
    stacking: boolean,
    boonName: string
) => {
    const buckets = Array.from({ length: bucketCount }, () => 0);
    if (!statesPerSource || typeof statesPerSource !== 'object' || bucketCount <= 0) return buckets;
    Object.values(statesPerSource).forEach((states: any) => {
        const normalized = normalizeStatePairs(states);
        if (normalized.length === 0) return;
        let stateIndex = 0;
        let currentValue = 0;
        for (let bucketIndex = 0; bucketIndex < bucketCount; bucketIndex += 1) {
            const sampleTime = bucketIndex * 5000;
            while (stateIndex < normalized.length && normalized[stateIndex][0] <= sampleTime) {
                currentValue = Math.max(0, Number(normalized[stateIndex][1] || 0));
                stateIndex += 1;
            }
            buckets[bucketIndex] += Math.max(0, Number(currentValue || 0));
        }
    });
    const stackCap = resolveBoonStackCap(boonName, stacking);
    return buckets.map((value) => {
        if (!stacking) return value > 0 ? 100 : 0;
        const clipped = Math.max(0, Math.min(stackCap, Math.round(value)));
        return (clipped / Math.max(1, stackCap)) * 100;
    });
};
const toPerSecond = (cumulative: number[]) => {
    if (!Array.isArray(cumulative) || cumulative.length === 0) return [] as number[];
    const deltas: number[] = [];
    for (let i = 0; i < cumulative.length; i += 1) {
        const current = Number(cumulative[i] || 0);
        const prev = i > 0 ? Number(cumulative[i - 1] || 0) : 0;
        deltas.push(Math.max(0, current - prev));
    }
    return deltas;
};
const bucket5s = (perSecond: number[], bucketCount: number) => {
    return Array.from({ length: bucketCount }, (_, bucketIdx) => {
        const start = bucketIdx * 5;
        let sum = 0;
        for (let i = 0; i < 5; i += 1) {
            sum += Number(perSecond[start + i] || 0);
        }
        return sum;
    });
};
const collectIncomingSkillRows = (details: any, entityId: number) => {
    const rowsMap = new Map<string, { id: string; name: string; icon?: string; damage: number; hits: number }>();
    getEntityIncomingSkillRows(details, entityId).forEach((entry) => {
        const skillId = toSignedSkillId(entry.skillId);
        if (!skillId) return;
        const { name, icon } = resolveIncomingSkillMeta(details, skillId);
        const key = `s${skillId}`;
        const row = rowsMap.get(key) || { id: key, name, icon, damage: 0, hits: 0 };
        row.damage += Math.max(0, Number(entry.total || 0));
        row.hits += Math.max(0, Number(entry.hits || 0));
        if (row.name.startsWith('Skill ') && !name.startsWith('Skill ')) row.name = name;
        if (!row.icon && icon) row.icon = icon;
        rowsMap.set(key, row);
    });
    return Array.from(rowsMap.values())
        .sort((a, b) => b.damage - a.damage || b.hits - a.hits || a.name.localeCompare(b.name));
};
const collectIncomingBoonRows = (rows: CommanderBoonRow[], durationMs: number) => {
    const out = rows.flatMap((boon) => {
        const rawPct = Math.min(100, Math.max(0, boon.uptimePct));
        if (!Number.isFinite(rawPct) || rawPct <= 0) return [];
        const hasStates = Object.keys(boon.perSource).length > 0;
        return [{
            id: `b${boon.buffId}`,
            name: String(boon.name || `b${boon.buffId}`),
            icon: boon.icon,
            stacking: boon.stacking,
            uptimePct: rawPct,
            uptimeMs: (rawPct / 100) * Math.max(0, Number(durationMs || 0)),
            buckets5s: hasStates
                ? sampleBoonStatesTo5s(
                    boon.perSource,
                    Math.max(1, Math.ceil(Math.max(1, Number(durationMs || 0)) / 5000)),
                    boon.stacking,
                    boon.name,
                )
                : [] as number[],
        }];
    });
    return out.sort((a, b) => b.uptimePct - a.uptimePct || b.uptimeMs - a.uptimeMs || a.name.localeCompare(b.name));
};

export type CommanderEntry = {
    key: string;
    account: string;
    characterNames: Set<string>;
    primaryProfession: string;
    professionTimeMs: Record<string, number>;
    fights: number;
    wins: number;
    losses: number;
    totalDurationMs: number;
    totalSquadCount: number;
    totalEnemyCount: number;
    totalKills: number;
    totalDowns: number;
    totalCommanderDowns: number;
    totalCommanderDeaths: number;
    totalAlliesDown: number;
    totalAlliesDead: number;
    totalDamageTaken: number;
    totalIncomingBarrierAbsorbed: number;
    totalIncomingStrips: number;
    totalIncomingCC: number;
    boonWeightedPctMs: number;
    boonDurationMs: number;
    boonEntriesSeen: number;
    incomingSkillMap: Map<string, { id: string; name: string; icon?: string; damage: number; hits: number }>;
    incomingBoonMap: Map<string, { id: string; name: string; icon?: string; uptimePctWeightedMs: number; durationMs: number; stacking: boolean }>;
    fightRows: Array<{
        id: string;
        shortLabel: string;
        fullLabel: string;
        timestamp: number;
        mapName: string;
        durationMs: number;
        duration: string;
        isWin: boolean;
        squadCount: number;
        enemyCount: number;
        kills: number;
        downs: number;
        commanderDowns: number;
        commanderDeaths: number;
        alliesDown: number;
        alliesDead: number;
        damageTaken: number;
        damageTakenPerMinute: number;
        incomingBarrierAbsorbed: number;
        incomingBarrierAbsorbedPerMinute: number;
        incomingStrips: number;
        incomingStripsPerMinute: number;
        incomingCC: number;
        incomingCCPerMinute: number;
        timeToFirstEnemyDownMs: number | null;
        timeToFirstEnemyDeathMs: number | null;
        downToKillConversionMs: number | null;
        hadEarlyDown: boolean | null;
        wasStalledPush: boolean | null;
        downToKillConversionPct: number | null;
        failedDownEstimate: number;
        distanceTraveled: number | null;
        movementPerMinute: number | null;
        stationaryPct: number | null;
        movementBurstCount: number | null;
        commanderDiedAtMs: number | null;
        squadDeathsAfterTagDeath: number | null;
        enemyKillsAfterTagDeath: number | null;
        collapsedAfterTagDeath: boolean | null;
        recoveredAfterTagDeath: boolean | null;
        boonUptimePct: number;
        boonEntries: number;
        incomingDamageBySkill: Array<{ id: string; name: string; icon?: string; damage: number; hits: number }>;
        incomingBoonUptimes: Array<{ id: string; name: string; icon?: string; stacking: boolean; uptimePct: number; uptimeMs: number; buckets5s: number[] }>;
        incomingDamageBuckets5s: number[];
        incomingBoonBuckets5s: number[];
    }>;
};

const EARLY_PUSH_WINDOW_MS = 15_000;
const STALLED_PUSH_WINDOW_MS = 15_000;
/**
 * Start times of an entity's down or dead intervals. Squad members read
 * `replay.by_entity[id]` (always computed); enemies have no row there and read
 * their position track (`replay.tracks`, which needs `{ replay: true }`).
 * Both carry the same `[start, end]` intervals EI's `combatReplayData` did.
 */
const getReplayTimes = (details: any, entityId: number, key: 'down' | 'dead', tracks: Map<number, any>) => {
    const row = details?.native?.blocks?.replay?.by_entity?.[String(entityId)];
    const intervals: unknown = Array.isArray(row?.[key]) ? row[key] : tracks.get(entityId)?.[key];
    if (!Array.isArray(intervals)) return [] as number[];
    return intervals
        .map((pair: any) => Number(Array.isArray(pair) ? pair[0] : NaN))
        .filter((value: number) => Number.isFinite(value) && value >= 0);
};
const getFirstReplayTime = (details: any, entityIds: number[], key: 'down' | 'dead', tracks: Map<number, any>) => {
    if (entityIds.length === 0) return null;
    const times = entityIds.flatMap((id) => getReplayTimes(details, id, key, tracks));
    if (times.length === 0) return null;
    return Math.min(...times);
};
const averageDefined = (values: Array<number | null | undefined>) => {
    const filtered = values.filter((value): value is number => (
        typeof value === 'number' && Number.isFinite(value)
    ));
    if (filtered.length === 0) return null;
    return filtered.reduce((sum, value) => sum + value, 0) / filtered.length;
};
const percentFromFlags = (values: Array<boolean | null | undefined>) => {
    const filtered = values.filter((value): value is boolean => typeof value === 'boolean');
    if (filtered.length === 0) return null;
    const positive = filtered.reduce((sum, value) => sum + (value ? 1 : 0), 0);
    return (positive / filtered.length) * 100;
};
/**
 * The world-inch positions of the squad member holding `account`, or `[]`.
 *
 * Joined by account rather than by name: axilog's ei-json compat spells the
 * character name `character_name`, and arcdps emits one entry per agent
 * instance, so name is neither reliably present nor unique.
 */
const nativeTrackPositions = (details: any, account: unknown): Array<[number, number]> => {
    if (typeof account !== 'string' || !account) return [];
    const movement = buildNativeMovement(details);
    if (!movement) return [];
    for (const entity of squadEntities(details?.native ?? {})) {
        if (entity.account !== account) continue;
        const track = movement.tracks.get(entity.id);
        if (!track) return [];
        return track.samples.map(([, x, y]) => [x, y] as [number, number]);
    }
    return [];
};

/**
 * Movement metrics from a native position track.
 *
 * Native samples are world inches, so the per-step distance is a game-unit
 * distance directly. The EI predecessor measured in canvas pixels and divided
 * by `combatReplayMetaData.inchToPixel` — a value EI rounds to 3dp (0.009
 * against a true 0.008512) and collapses from a genuinely anisotropic
 * projection onto one axis, so every distance carried ~6% of scale error
 * before any rounding of the pixels themselves.
 *
 * The 1u / 25u thresholds are unchanged: they were already compared against
 * the converted, game-unit distance.
 */
const computeMovementMetrics = (positions: Array<[number, number]>, durationMs: number) => {
    if (positions.length < 2) {
        return {
            distanceTraveled: null,
            movementPerMinute: null,
            stationaryPct: null,
            movementBurstCount: null
        };
    }
    const stationaryThreshold = 1;
    const burstThreshold = 25;
    let totalDistance = 0;
    let stationarySegments = 0;
    let movementBurstCount = 0;
    let inBurst = false;
    let segmentCount = 0;
    for (let i = 1; i < positions.length; i += 1) {
        const [prevX, prevY] = positions[i - 1];
        const [nextX, nextY] = positions[i];
        const distance = Math.hypot(nextX - prevX, nextY - prevY);
        if (!Number.isFinite(distance)) continue;
        segmentCount += 1;
        totalDistance += Math.max(0, distance);
        if (distance <= stationaryThreshold) {
            stationarySegments += 1;
            inBurst = false;
        } else if (distance > burstThreshold) {
            if (!inBurst) movementBurstCount += 1;
            inBurst = true;
        }
    }
    if (segmentCount === 0) {
        return {
            distanceTraveled: null,
            movementPerMinute: null,
            stationaryPct: null,
            movementBurstCount: null
        };
    }
    return {
        distanceTraveled: totalDistance,
        movementPerMinute: asRatePerMinute(totalDistance, durationMs),
        stationaryPct: (stationarySegments / segmentCount) * 100,
        movementBurstCount
    };
};

export function ingestLogCommanderStats(log: any, idx: number, commanders: Map<string, CommanderEntry>): void {
    const details = log?.details;
    if (!details) return;
    // Unit 8b: the commander, the squad and every per-fight figure come from
    // native. The commander is the tagged squad entity (`commander.segments`)
    // with the longest active time, ties broken by account.
    const squad = squadEntities(details?.native ?? {});
    if (squad.length === 0) return;
    const activeOf = (entity: any) => getEntityActiveMs(details, entity.id, 0);
    const commander = squad
        .filter((entity: any) => hasEntityCommanderTag(entity))
        .sort((a: any, b: any) => {
            const delta = activeOf(b) - activeOf(a);
            if (delta !== 0) return delta;
            return String(a?.account || a?.character || '').localeCompare(String(b?.account || b?.character || ''));
        })[0];
    if (!commander) return;

    const account = String(commander?.account || commander?.character || `Commander ${idx + 1}`);
    const characterName = String(commander?.character || '');
    const profession = resolveProfessionLabel(getEntityProfession(commander));
    const durationMs = Math.max(0, Number(getEncounterDurationMs(details) ?? 0));
    // The commander's own world-inch track, joined by account. Nothing here
    // reads `combatReplayMetaData` any more.
    const commanderPositions = nativeTrackPositions(details, commander?.account);
    const timestamp = resolveFightTimestamp(details, log);
    const mapName = resolveMapName(details, log);
    const squadCount = getFightSquadCount(details);
    const enemyCount = getFightEnemyCount(details);
    const commanderDef = getEntityDefenseTotals(details, commander.id) ?? {} as Record<string, number>;
    const commanderDowns = Math.max(0, Number(commanderDef?.downCount || 0));
    const commanderDeaths = Math.max(0, Number(commanderDef?.deadCount || 0));
    const damageTaken = Math.max(0, Number(commanderDef?.damageTaken || 0));
    const incomingBarrierAbsorbed = Math.max(0, Number(commanderDef?.damageBarrier || 0));
    const incomingStrips = Math.max(0, Number(commanderDef?.boonStrips || 0));
    const incomingCC = Math.max(0, Number(commanderDef?.receivedCrowdControl || 0));
    const enemyIds = curatedTargetEntities(details).map((entity: any) => Number(entity.id));
    const tracks = getPositionTracks(details);
    const { enemyDeaths, enemyDownsDeaths } = getFightDownsDeaths(details);
    const kills = enemyDeaths;
    const downs = Math.max(0, enemyDownsDeaths - enemyDeaths);
    const timeToFirstEnemyDownMs = getFirstReplayTime(details, enemyIds, 'down', tracks);
    const timeToFirstEnemyDeathMs = getFirstReplayTime(details, enemyIds, 'dead', tracks);
    const commanderDiedAtMs = getFirstReplayTime(details, [commander.id], 'dead', tracks);
    const squadDeathTimes = squad.flatMap((entity: any) => getReplayTimes(details, entity.id, 'dead', tracks));
    const enemyDeathTimes = enemyIds.flatMap((id: number) => getReplayTimes(details, id, 'dead', tracks));
    const squadDeathsAfterTagDeath = commanderDiedAtMs !== null
        ? squadDeathTimes.filter((time: number) => time > commanderDiedAtMs).length
        : null;
    const enemyKillsAfterTagDeath = commanderDiedAtMs !== null
        ? (enemyDeathTimes.length > 0
            ? enemyDeathTimes.filter((time: number) => time > commanderDiedAtMs).length
            : null)
        : null;
    const downToKillConversionMs = timeToFirstEnemyDownMs !== null
        && timeToFirstEnemyDeathMs !== null
        && timeToFirstEnemyDeathMs >= timeToFirstEnemyDownMs
        ? timeToFirstEnemyDeathMs - timeToFirstEnemyDownMs
        : null;
    const downToKillConversionPct = downs > 0
        ? (kills / downs) * 100
        : null;
    const failedDownEstimate = Math.max(0, downs - kills);
    const hadEarlyDown = timeToFirstEnemyDownMs !== null
        ? timeToFirstEnemyDownMs <= EARLY_PUSH_WINDOW_MS
        : null;
    const wasStalledPush = timeToFirstEnemyDownMs !== null
        ? (timeToFirstEnemyDeathMs === null
            || (timeToFirstEnemyDeathMs - timeToFirstEnemyDownMs) > STALLED_PUSH_WINDOW_MS)
        : null;
    const collapsedAfterTagDeath = commanderDiedAtMs !== null
        ? (
            squadDeathsAfterTagDeath !== null
            && enemyKillsAfterTagDeath !== null
            ? squadDeathsAfterTagDeath > enemyKillsAfterTagDeath
            : null
        )
        : null;
    const recoveredAfterTagDeath = commanderDiedAtMs !== null
        ? (
            squadDeathsAfterTagDeath !== null
            && enemyKillsAfterTagDeath !== null
            ? enemyKillsAfterTagDeath > 0 && enemyKillsAfterTagDeath >= squadDeathsAfterTagDeath
            : null
        )
        : null;
    let alliesDown = 0;
    let alliesDead = 0;
    squad.forEach((entity: any) => {
        const defense = getEntityDefenseTotals(details, entity.id);
        alliesDown += Math.max(0, Number(defense?.downCount || 0));
        alliesDead += Math.max(0, Number(defense?.deadCount || 0));
    });
    const boonRows = readCommanderBoonRows(details, commander.id);
    const { boonCount, boonUptimePct } = parseCommanderBoonUptime(boonRows);
    const incomingDamageBySkill = collectIncomingSkillRows(details, commander.id);
    const incomingBoonUptimes = collectIncomingBoonRows(boonRows, durationMs);
    const movementMetrics = computeMovementMetrics(commanderPositions, durationMs);
    const bucketCount = Math.max(1, Math.ceil(Math.max(1, durationMs) / 5000));
    const incomingDamageCumulative = getEntityDamageTakenSeries(details, commander.id, { power: true });
    const incomingDamagePerSecond = toPerSecond(incomingDamageCumulative);
    const incomingDamageBuckets5s = bucket5s(incomingDamagePerSecond, bucketCount);
    const incomingBoonBuckets5s = (() => {
        const allBuffBuckets = incomingBoonUptimes
            .map((row: any) => Array.isArray(row?.buckets5s) ? row.buckets5s : [])
            .filter((buckets: number[]) => buckets.length > 0);
        if (allBuffBuckets.length === 0) {
            return Array.from({ length: bucketCount }, () => boonUptimePct);
        }
        return Array.from({ length: bucketCount }, (_, idx) => {
            const sum = allBuffBuckets.reduce((acc, buckets) => acc + Number(buckets[idx] || 0), 0);
            return sum / allBuffBuckets.length;
        });
    })();
    const isWin = getFightOutcome(details);
    const key = account;

    if (!commanders.has(key)) {
        commanders.set(key, {
            key,
            account,
            characterNames: new Set<string>(),
            primaryProfession: profession,
            professionTimeMs: {},
            fights: 0,
            wins: 0,
            losses: 0,
            totalDurationMs: 0,
            totalSquadCount: 0,
            totalEnemyCount: 0,
            totalKills: 0,
            totalDowns: 0,
            totalCommanderDowns: 0,
            totalCommanderDeaths: 0,
            totalAlliesDown: 0,
            totalAlliesDead: 0,
            totalDamageTaken: 0,
            totalIncomingBarrierAbsorbed: 0,
            totalIncomingStrips: 0,
            totalIncomingCC: 0,
            boonWeightedPctMs: 0,
            boonDurationMs: 0,
            boonEntriesSeen: 0,
            incomingSkillMap: new Map(),
            incomingBoonMap: new Map(),
            fightRows: []
        });
    }
    const row = commanders.get(key)!;
    if (characterName) row.characterNames.add(characterName);
    const activeMs = Math.max(0, getEntityActiveMs(details, commander.id, durationMs));
    row.professionTimeMs[profession] = (row.professionTimeMs[profession] || 0) + activeMs;
    row.fights += 1;
    row.wins += isWin ? 1 : 0;
    row.losses += isWin ? 0 : 1;
    row.totalDurationMs += durationMs;
    row.totalSquadCount += squadCount;
    row.totalEnemyCount += enemyCount;
    row.totalKills += kills;
    row.totalDowns += downs;
    row.totalCommanderDowns += commanderDowns;
    row.totalCommanderDeaths += commanderDeaths;
    row.totalAlliesDown += alliesDown;
    row.totalAlliesDead += alliesDead;
    row.totalDamageTaken += damageTaken;
    row.totalIncomingBarrierAbsorbed += incomingBarrierAbsorbed;
    row.totalIncomingStrips += incomingStrips;
    row.totalIncomingCC += incomingCC;
    row.boonWeightedPctMs += boonUptimePct * durationMs;
    row.boonDurationMs += durationMs;
    row.boonEntriesSeen += boonCount;
    incomingDamageBySkill.forEach((skillRow) => {
        const existing = row.incomingSkillMap.get(skillRow.id) || { ...skillRow, damage: 0, hits: 0 };
        existing.damage += Number(skillRow.damage || 0);
        existing.hits += Number(skillRow.hits || 0);
        if (existing.name.startsWith('Skill ') && !skillRow.name.startsWith('Skill ')) existing.name = skillRow.name;
        if (!existing.icon && skillRow.icon) existing.icon = skillRow.icon;
        row.incomingSkillMap.set(skillRow.id, existing);
    });
    incomingBoonUptimes.forEach((boonRow) => {
        const existing = row.incomingBoonMap.get(boonRow.id) || {
            id: boonRow.id,
            name: boonRow.name,
            icon: boonRow.icon,
            stacking: boonRow.stacking,
            uptimePctWeightedMs: 0,
            durationMs: 0
        };
        existing.uptimePctWeightedMs += Number(boonRow.uptimePct || 0) * durationMs;
        existing.durationMs += durationMs;
        if (!existing.icon && boonRow.icon) existing.icon = boonRow.icon;
        row.incomingBoonMap.set(boonRow.id, existing);
    });

    row.fightRows.push({
        id: String(log?.filePath || log?.id || `fight-${idx + 1}`),
        shortLabel: `F${idx + 1}`,
        fullLabel: buildFightLabelV2({
            zone: getEncounterEiFightName(details) || log?.fightName || log?.encounterName || `Fight ${idx + 1}`,
            durationMs,
            avgPosition: computeFightAvgPosition(details),
        }),
        timestamp,
        mapName,
        durationMs,
        duration: formatDurationMs(durationMs),
        isWin,
        squadCount,
        enemyCount,
        kills,
        downs,
        commanderDowns,
        commanderDeaths,
        alliesDown,
        alliesDead,
        damageTaken,
        damageTakenPerMinute: asRatePerMinute(damageTaken, durationMs),
        incomingBarrierAbsorbed,
        incomingBarrierAbsorbedPerMinute: asRatePerMinute(incomingBarrierAbsorbed, durationMs),
        incomingStrips,
        incomingStripsPerMinute: asRatePerMinute(incomingStrips, durationMs),
        incomingCC,
        incomingCCPerMinute: asRatePerMinute(incomingCC, durationMs),
        timeToFirstEnemyDownMs,
        timeToFirstEnemyDeathMs,
        downToKillConversionMs,
        hadEarlyDown,
        wasStalledPush,
        downToKillConversionPct,
        failedDownEstimate,
        distanceTraveled: movementMetrics.distanceTraveled,
        movementPerMinute: movementMetrics.movementPerMinute,
        stationaryPct: movementMetrics.stationaryPct,
        movementBurstCount: movementMetrics.movementBurstCount,
        commanderDiedAtMs,
        squadDeathsAfterTagDeath,
        enemyKillsAfterTagDeath,
        collapsedAfterTagDeath,
        recoveredAfterTagDeath,
        boonUptimePct,
        boonEntries: boonCount,
        incomingDamageBySkill,
        incomingBoonUptimes,
        incomingDamageBuckets5s,
        incomingBoonBuckets5s
    });
}

/**
 * Merge one fight's commander state into a running map.
 *
 * `ingestLogCommanderStats` only ever adds, so merging is addition: fight-row
 * arrays concatenate, counters and durations sum, identity strings are
 * first-wins, and the two per-skill/per-boon incoming maps fold entry-by-entry
 * using the same rules `ingestLogCommanderStats` itself uses when a second
 * fight touches the same skill/boon id. `finalizeCommanderStats` sorts fight
 * rows by timestamp itself, so nothing here renumbers labels.
 */
export function mergeCommanderStatsInto(
    target: Map<string, CommanderEntry>,
    source: Map<string, CommanderEntry>,
    labels: FrameFightLabels,
): void {
    // `ingestLogCommanderStats` bakes the running log ordinal into every fight
    // row's `id` / `shortLabel` / `fullLabel`, and `finalizeCommanderStats` only
    // re-SORTS those rows — it never renumbers them. A frame is built by a solo
    // aggregator, so restate them at the merge ordinal before folding.
    source.forEach((incoming) => {
        incoming.fightRows.forEach((row: any) => {
            applyLabel(row, 'id', labels.fightId);
            applyLabel(row, 'shortLabel', labels.shortLabel);
            applyLabel(row, 'fullLabel', labels.fullLabelWithEncounter);
        });
    });
    source.forEach((incoming, account) => {
        const existing = target.get(account);
        if (!existing) {
            // CommanderEntry is plain data (no Infinity/-Infinity/NaN seeds,
            // no functions), so structuredClone is safe here and also gives
            // us real Map/Set clones instead of shallow references.
            target.set(account, structuredClone(incoming));
            return;
        }

        // identity strings -> first-wins
        // key/account are defensive, not load-bearing: `existing` is only ever
        // reached via `target.get(account)` above, so `existing.key` and
        // `existing.account` are always already truthy (they equal the map
        // key `account` itself). These two lines can't be exercised by any
        // real call.
        if (!existing.key) existing.key = incoming.key;
        if (!existing.account) existing.account = incoming.account;
        if (!existing.primaryProfession || existing.primaryProfession === 'Unknown') {
            existing.primaryProfession = incoming.primaryProfession;
        }

        // characterNames -> union
        incoming.characterNames.forEach((name) => existing.characterNames.add(name));

        // professionTimeMs -> sum per profession key
        Object.entries(incoming.professionTimeMs).forEach(([profession, ms]) => {
            existing.professionTimeMs[profession] = (existing.professionTimeMs[profession] || 0) + ms;
        });

        // counters / totals -> sum
        existing.fights += incoming.fights;
        existing.wins += incoming.wins;
        existing.losses += incoming.losses;
        existing.totalDurationMs += incoming.totalDurationMs;
        existing.totalSquadCount += incoming.totalSquadCount;
        existing.totalEnemyCount += incoming.totalEnemyCount;
        existing.totalKills += incoming.totalKills;
        existing.totalDowns += incoming.totalDowns;
        existing.totalCommanderDowns += incoming.totalCommanderDowns;
        existing.totalCommanderDeaths += incoming.totalCommanderDeaths;
        existing.totalAlliesDown += incoming.totalAlliesDown;
        existing.totalAlliesDead += incoming.totalAlliesDead;
        existing.totalDamageTaken += incoming.totalDamageTaken;
        existing.totalIncomingBarrierAbsorbed += incoming.totalIncomingBarrierAbsorbed;
        existing.totalIncomingStrips += incoming.totalIncomingStrips;
        existing.totalIncomingCC += incoming.totalIncomingCC;
        existing.boonWeightedPctMs += incoming.boonWeightedPctMs;
        existing.boonDurationMs += incoming.boonDurationMs;
        existing.boonEntriesSeen += incoming.boonEntriesSeen;

        // incomingSkillMap -> per-id fold, mirroring ingestLogCommanderStats
        incoming.incomingSkillMap.forEach((skillRow, id) => {
            const existingSkill = existing.incomingSkillMap.get(id);
            if (!existingSkill) {
                existing.incomingSkillMap.set(id, { ...skillRow });
                return;
            }
            existingSkill.damage += skillRow.damage;
            existingSkill.hits += skillRow.hits;
            if (existingSkill.name.startsWith('Skill ') && !skillRow.name.startsWith('Skill ')) {
                existingSkill.name = skillRow.name;
            }
            if (!existingSkill.icon && skillRow.icon) existingSkill.icon = skillRow.icon;
        });

        // incomingBoonMap -> per-id fold, mirroring ingestLogCommanderStats
        incoming.incomingBoonMap.forEach((boonRow, id) => {
            const existingBoon = existing.incomingBoonMap.get(id);
            if (!existingBoon) {
                existing.incomingBoonMap.set(id, { ...boonRow });
                return;
            }
            existingBoon.uptimePctWeightedMs += boonRow.uptimePctWeightedMs;
            existingBoon.durationMs += boonRow.durationMs;
            if (!existingBoon.icon && boonRow.icon) existingBoon.icon = boonRow.icon;
        });

        // fightRows -> per-fight array, concatenate
        existing.fightRows.push(...incoming.fightRows);
    });
}

export function finalizeCommanderStats(commanders: Map<string, CommanderEntry>) {
const rows = Array.from(commanders.values())
    .map((entry) => {
        const professions = Object.keys(entry.professionTimeMs)
            .filter((name) => name && name !== 'Unknown')
            .sort((a, b) => (entry.professionTimeMs[b] || 0) - (entry.professionTimeMs[a] || 0));
        const primaryProfession = professions[0] || entry.primaryProfession || 'Unknown';
        const weightedBoonUptimePct = entry.boonDurationMs > 0
            ? entry.boonWeightedPctMs / entry.boonDurationMs
            : 0;
        const kdr = entry.totalAlliesDead > 0
            ? entry.totalKills / entry.totalAlliesDead
            : entry.totalKills;
        const totalMinutes = Math.max(1 / 60, entry.totalDurationMs / 60000);
        const fights = [...entry.fightRows].sort((a, b) => {
            if (a.timestamp > 0 && b.timestamp > 0 && a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
            return a.shortLabel.localeCompare(b.shortLabel, undefined, { numeric: true });
        });
        const avgTimeToFirstEnemyDownMs = averageDefined(fights.map((fight) => fight.timeToFirstEnemyDownMs));
        const avgTimeToFirstEnemyDeathMs = averageDefined(fights.map((fight) => fight.timeToFirstEnemyDeathMs));
        const avgDownToKillConversionMs = averageDefined(fights.map((fight) => fight.downToKillConversionMs));
        const pushesWithEarlyDownPct = percentFromFlags(fights.map((fight) => fight.hadEarlyDown));
        const stalledPushPct = percentFromFlags(fights.map((fight) => fight.wasStalledPush));
        const downToKillConversionPct = entry.totalDowns > 0
            ? (entry.totalKills / entry.totalDowns) * 100
            : null;
        const avgKillsPerFight = entry.fights > 0 ? entry.totalKills / entry.fights : null;
        const avgDownsPerFight = entry.fights > 0 ? entry.totalDowns / entry.fights : null;
        const failedDownEstimate = Math.max(0, entry.totalDowns - entry.totalKills);
        const avgCommanderDistanceTraveled = averageDefined(fights.map((fight) => fight.distanceTraveled));
        const avgCommanderMovementPerMinute = averageDefined(fights.map((fight) => fight.movementPerMinute));
        const avgTagStationaryPct = averageDefined(fights.map((fight) => fight.stationaryPct));
        const avgTagMovementBurstCount = averageDefined(fights.map((fight) => fight.movementBurstCount));
        const fightsWithCommanderDeath = fights.filter((fight) => fight.commanderDiedAtMs !== null).length;
        const deathFights = fights.filter((fight) => fight.commanderDiedAtMs !== null);
        const avgSquadDeathsAfterTagDeath = averageDefined(deathFights.map((fight) => fight.squadDeathsAfterTagDeath));
        const avgEnemyKillsAfterTagDeath = averageDefined(deathFights.map((fight) => fight.enemyKillsAfterTagDeath));
        const squadCollapseAfterTagDeathPct = percentFromFlags(deathFights.map((fight) => fight.collapsedAfterTagDeath));
        const recoveryAfterTagDeathPct = percentFromFlags(deathFights.map((fight) => fight.recoveredAfterTagDeath));
        return {
            key: entry.key,
            account: entry.account,
            characterNames: Array.from(entry.characterNames.values()).sort((a, b) => a.localeCompare(b)),
            profession: primaryProfession,
            professionList: professions,
            fights: entry.fights,
            wins: entry.wins,
            losses: entry.losses,
            winRatePct: entry.fights > 0 ? (entry.wins / entry.fights) * 100 : 0,
            totalDurationMs: entry.totalDurationMs,
            avgSquadSize: entry.fights > 0 ? entry.totalSquadCount / entry.fights : 0,
            avgEnemySize: entry.fights > 0 ? entry.totalEnemyCount / entry.fights : 0,
            kills: entry.totalKills,
            downs: entry.totalDowns,
            commanderDowns: entry.totalCommanderDowns,
            commanderDeaths: entry.totalCommanderDeaths,
            alliesDown: entry.totalAlliesDown,
            alliesDead: entry.totalAlliesDead,
            kdr,
            damageTaken: entry.totalDamageTaken,
            damageTakenPerMinute: entry.totalDamageTaken / totalMinutes,
            incomingBarrierAbsorbed: entry.totalIncomingBarrierAbsorbed,
            incomingBarrierAbsorbedPerMinute: entry.totalIncomingBarrierAbsorbed / totalMinutes,
            incomingStrips: entry.totalIncomingStrips,
            incomingStripsPerMinute: entry.totalIncomingStrips / totalMinutes,
            incomingCC: entry.totalIncomingCC,
            incomingCCPerMinute: entry.totalIncomingCC / totalMinutes,
            avgTimeToFirstEnemyDownMs,
            avgTimeToFirstEnemyDeathMs,
            avgDownToKillConversionMs,
            pushesWithEarlyDownPct,
            stalledPushPct,
            downToKillConversionPct,
            avgKillsPerFight,
            avgDownsPerFight,
            failedDownEstimate,
            avgCommanderDistanceTraveled,
            avgCommanderMovementPerMinute,
            avgTagStationaryPct,
            avgTagMovementBurstCount,
            fightsWithCommanderDeath,
            avgSquadDeathsAfterTagDeath,
            avgEnemyKillsAfterTagDeath,
            squadCollapseAfterTagDeathPct,
            recoveryAfterTagDeathPct,
            boonUptimePct: weightedBoonUptimePct,
            boonEntries: entry.boonEntriesSeen,
            incomingSkillBreakdown: Array.from(entry.incomingSkillMap.values())
                .sort((a, b) => b.damage - a.damage || b.hits - a.hits || a.name.localeCompare(b.name)),
            incomingBoonBreakdown: Array.from(entry.incomingBoonMap.values())
                .map((boon) => ({
                    id: boon.id,
                    name: boon.name,
                    icon: boon.icon,
                    stacking: boon.stacking,
                    uptimePct: boon.durationMs > 0 ? boon.uptimePctWeightedMs / boon.durationMs : 0
                }))
                .sort((a, b) => b.uptimePct - a.uptimePct || a.name.localeCompare(b.name)),
            fightsData: fights
        };
    })
    .sort((a, b) => {
        const durationDelta = Number(b.totalDurationMs || 0) - Number(a.totalDurationMs || 0);
        if (durationDelta !== 0) return durationDelta;
        const winsDelta = Number(b.wins || 0) - Number(a.wins || 0);
        if (winsDelta !== 0) return winsDelta;
        return String(a.account || '').localeCompare(String(b.account || ''));
    });

return { rows };

}

export function computeCommanderStats(sortedFightLogsWithDetails: any[]) {
    const commanders = new Map<string, CommanderEntry>();

    sortedFightLogsWithDetails.forEach(({ log }, idx) => {
        ingestLogCommanderStats(log, idx, commanders);
    });

    return finalizeCommanderStats(commanders);
}
