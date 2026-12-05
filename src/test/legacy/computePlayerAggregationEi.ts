/**
 * The pre-migration `computePlayerAggregation`, preserved verbatim from
 * `packages/bridge-metrics/src/computePlayerAggregation.ts` at b8bef3f9 (the
 * commit before unit 7 moved its three `computeSpecialTables` input slices to
 * native), with only its relative imports re-rooted at the package source.
 *
 * It exists only so the unit 7 oracle has something to compare the native
 * slices against, and it is unit 8's oracle baseline for the rest of the
 * aggregator. It is test-only and is deleted at Step N with the rest of the
 * EI path.
 *
 * DO NOT "fix" anything in here. Its value is that it is unchanged.
 */

import { getPlayerCleansesArcdps, getPlayerStrips, getPlayerOutgoingInterrupts, getPlayerDamageTaken, getPlayerBreakbarDamage, getPlayerBlocked, getPlayerEvaded, getPlayerMissed, getPlayerInvulned, getTargetStatTotal, createDistanceToTagResolver, getVindicatorDodgeCasts } from '../../../packages/bridge-metrics/src/dashboardMetrics';
import { applySquadStabilityGeneration as applyStabilityGeneration, computeDownContribution as getPlayerDownContribution, computeSquadHealing as getPlayerSquadHealing, computeSquadBarrier as getPlayerSquadBarrier, computeOutgoingCrowdControl as getPlayerOutgoingCrowdControl } from '../../../packages/bridge-metrics/src/combatMetrics';
import { Player } from '../../../packages/bridge-metrics/src/dpsReportTypes';
import { DisruptionMethod } from '../../../packages/bridge-metrics/src/metricsSettings';
import { buildConditionIconMap, computeOutgoingConditions, getDefaultConditionIcon, normalizeConditionLabel, resolveBuffMetaById } from '../../../packages/bridge-metrics/src/conditionsMetrics';
import { NON_DAMAGING_CONDITIONS, OFFENSE_METRICS, DEFENSE_METRICS, SUPPORT_METRICS } from '../../../packages/bridge-metrics/src/statsMetrics';
import { isResUtilitySkill } from '../../../packages/bridge-metrics/src/resUtility';
import { canonicalSkillId } from '../../../packages/bridge-metrics/src/skillCanonicalId';
import { PlayerSkillDamageEntry, PlayerHealingSkillEntry } from '../../../packages/bridge-metrics/src/aggregationTypes';
import { PROFESSION_COLORS } from '../../../packages/bridge-metrics/src/professionUtils';
import { resolveFightTimestamp } from '../../../packages/bridge-metrics/src/timestampUtils';
import { PlayerRoleClassification } from '../../../packages/bridge-metrics/src/roles';
import { normalizeAccountName, partitionSquadPlayers } from '../../../packages/bridge-metrics/src/playerIdentity';
import { getEntityProfession, squadEntities } from '../../../packages/bridge-metrics/src/nativeRoster';
import { getEntityConditionDamageTakenRows } from '../../../packages/bridge-metrics/src/nativeConditions';
import { getBuffMeta } from '../../../packages/bridge-metrics/src/nativeBoons';
import { deriveReviveLogSummary } from '../../../packages/bridge-metrics/src/reviveDerivation';

export interface PlayerStats {
    name: string;
    account: string;
    characterNames: Set<string>;
    downContrib: number;
    cleanses: number;
    strips: number;
    stab: number;
    healing: number;
    barrier: number;
    cc: number;
    interrupts: number;
    logsJoined: number;
    totalDist: number;
    distCount: number;
    stackedLogCount: number;
    dodges: number;
    downs: number;
    deaths: number;
    kills: number;
    enemyDowns: number;
    damageTaken: number;
    breakbar: number;
    blocks: number;
    evades: number;
    misses: number;
    invulns: number;
    totalFightMs: number;
    offenseTotals: Record<string, number>;
    offenseRateWeights: Record<string, number>;
    defenseActiveMs: number;
    defenseTotals: Record<string, number>;
    defenseMinionDamageTaken: Record<string, number>;
    supportActiveMs: number;
    supportTotals: Record<string, number>;
    healingActiveMs: number;
    healingTotals: Record<string, number>;
    hasHealAddon: boolean;
    profession: string;
    professions: Set<string>;
    professionList?: string[];
    professionTimeMs: Record<string, number>;
    squadActiveMs: number;
    firstSeenFightTs: number;
    lastSeenFightTs: number;
    lastSeenFightDurationMs: number;
    isCommander: boolean;
    damage: number;
    dps: number;
    revives: number;
    /**
     * Completed revives (hand + utility), derived from replay/rotation data via
     * `deriveReviveLogSummary`. `null`, never `0`, when no log contributing to
     * this player carried the replay data the derivation needs — a fabricated
     * zero would read as "revived nobody" instead of "unknown".
     */
    revivesCompleted: number | null;
    outgoingConditions: Record<string, any>;
    incomingConditions: Record<string, any>;
    damageModTotals: Record<string, { damageGain: number; hitCount: number; totalHitCount: number; totalDamage: number }>;
    incomingDamageModTotals: Record<string, { damageGain: number; hitCount: number; totalHitCount: number; totalDamage: number }>;
    roleClassification: PlayerRoleClassification;
}

export type DamageMitigationTotals = {
    totalHits: number;
    blocked: number;
    evaded: number;
    glanced: number;
    missed: number;
    invulned: number;
    interrupted: number;
    totalMitigation: number;
    minMitigation: number;
};

export type DamageMitigationRow = {
    account: string;
    name: string;
    profession: string;
    professionList: string[];
    activeMs: number;
    mitigationTotals: DamageMitigationTotals;
};

export type DamageMitigationMinionRow = DamageMitigationRow & { minion: string };

export type SpecialBuffAggEntry = {
    key: string;
    account: string;
    profession: string;
    professions: Set<string>;
    professionTimeMs: Record<string, number>;
    totalMs: number;
    uptimeMs: number;
    durationMs: number;
};

export const getFightDownsDeaths = (details: any) => {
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

export const getFightOutcome = (details: any) => {
    const { squadDownsDeaths, enemyDownsDeaths } = getFightDownsDeaths(details);
    if (squadDownsDeaths > 0 || enemyDownsDeaths > 0) {
        return enemyDownsDeaths > squadDownsDeaths;
    }
    if (typeof details?.success === 'boolean') return details.success;
    return false;
};

const knownProfessionNames = new Set(Object.keys(PROFESSION_COLORS));
const knownProfessionList = Object.keys(PROFESSION_COLORS)
    .filter((name) => name && name !== 'Unknown')
    .sort((a, b) => b.length - a.length);
const baseProfessionNames = [
    'Guardian',
    'Revenant',
    'Warrior',
    'Engineer',
    'Ranger',
    'Thief',
    'Elementalist',
    'Mesmer',
    'Necromancer'
];

export const resolveProfessionLabel = (name?: string) => {
    if (!name) return 'Unknown';
    const cleaned = String(name)
        .replace(/\s*\([^)]*\)\s*$/, '')
        .replace(/\s*\[[^\]]*\]\s*$/, '')
        .replace(/\s\d+$/, '')
        .trim();
    if (knownProfessionNames.has(cleaned)) return cleaned;
    const lower = cleaned.toLowerCase();
    for (const prof of knownProfessionList) {
        if (lower.includes(prof.toLowerCase())) return prof;
    }
    const baseMatch = baseProfessionNames.find((prof) => lower.includes(prof.toLowerCase()));
    return baseMatch || cleaned || 'Unknown';
};

/**
 * The class label for an ENEMY target, for class-breakdown grouping.
 *
 * Reads `profession` and nothing else. A WvW target's `name` is the player's
 * RANK TITLE ("Gold Invader", "Mithril Legend"), so falling back to it charts
 * rank titles as if they were professions -- plausible-looking nonsense in a
 * position where nothing signals to the reader that it is not a class.
 * "Unknown" is the honest answer when the source does not carry a profession.
 *
 * axilog supplies `targets[].profession` as a deliberate superset over EI
 * (GW2EI's `JsonNPC` has no profession member at all), so for axilog-parsed
 * logs this is present and was previously being discarded.
 *
 * A purely numeric profession is treated as absent: axilog before 0.3.3
 * rendered an elite-spec id it could not name as that id, and "79" is not a
 * class name.
 */
export const resolveEnemyClassLabel = (target?: any): string => {
    const raw = target && typeof target === 'object' ? target.profession : undefined;
    if (typeof raw !== 'string') return 'Unknown';
    const trimmed = raw.trim();
    if (!trimmed || /^\d+$/.test(trimmed)) return 'Unknown';
    return resolveProfessionLabel(trimmed);
};

// --- Module-level constants and helper functions (moved from closure) ---

const supportTimeSanityFields = new Set(['boonStripsTime', 'condiCleanseTime', 'condiCleanseTimeSelf']);

// EI v3.24 moved these from each player's `support[0]` to `defenses[0]` (breaking
// a stun is a defensive event). Older EI versions / dps.report still emit them on
// `support[0]`. We read from `defenses[0]` when it carries the field, falling back
// to `support[0]` so both old and new logs aggregate correctly.
const supportFieldsMovedToDefenses = new Set(['stunBreak', 'removedStunDuration']);

/**
 * Which bucket a buff falls in, asked of whichever backend parsed the log.
 *
 * EI states the bucket in a `classification` string; axilog never emits that
 * field and states `kind` in `catalogs.buffs` instead. The old gate read only
 * `classification` and defaulted a missing one to "boon", so under native
 * every buff answered boon, the special-buff pre-filter dropped all of them,
 * and the Special Buffs and Sigil/Relic Uptime sections rendered empty. Ask
 * the catalog first, fall back to `classification` for logs parsed by EI, and
 * keep the old default only when neither backend has an opinion.
 */
const makeBuffClassifier = (details: any) => {
    const hasCatalog = Boolean(details?.native?.catalogs?.buffs);
    return {
        isBoon: (buffId: number | string, meta?: { classification?: string }) => {
            if (hasCatalog) {
                const kind = getBuffMeta(details, buffId)?.kind;
                if (kind) return kind === 'boon';
            }
            if (!meta?.classification) return true;
            return meta.classification === 'Boon';
        },
        isCondition: (buffId: number | string, meta?: { classification?: string }) => {
            if (hasCatalog) {
                const kind = getBuffMeta(details, buffId)?.kind;
                if (kind) return kind === 'condition';
            }
            return !meta?.classification || meta.classification === 'Condition';
        },
    };
};

const createMitigationTotals = (): DamageMitigationTotals => ({
    totalHits: 0,
    blocked: 0,
    evaded: 0,
    glanced: 0,
    missed: 0,
    invulned: 0,
    interrupted: 0,
    totalMitigation: 0,
    minMitigation: 0
});

const readNumber = (value: any) => {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : 0;
};

const parseMitigationKey = (rawKey: string) => {
    const parts = String(rawKey).split('|');
    const name = parts[0] || 'Unknown';
    const profession = resolveProfessionLabel(parts[1] || 'Unknown');
    const account = parts[2] || name || 'Unknown';
    return { name, profession, account };
};

const ensureMitigationRow = (
    map: Map<string, DamageMitigationRow>,
    key: string,
    base: { account: string; name: string; profession: string }
) => {
    let row = map.get(key);
    if (!row) {
        row = {
            account: base.account,
            name: base.name,
            profession: base.profession,
            professionList: base.profession ? [base.profession] : [],
            activeMs: 0,
            mitigationTotals: createMitigationTotals()
        };
        map.set(key, row);
    } else if (base.profession && !row.professionList.includes(base.profession)) {
        row.professionList.push(base.profession);
    }
    return row;
};

const ensureMitigationMinionRow = (
    map: Map<string, DamageMitigationMinionRow>,
    key: string,
    base: { account: string; name: string; profession: string; minion: string }
) => {
    let row = map.get(key);
    if (!row) {
        row = {
            account: base.account,
            name: base.name,
            profession: base.profession,
            professionList: base.profession ? [base.profession] : [],
            activeMs: 0,
            mitigationTotals: createMitigationTotals(),
            minion: base.minion
        };
        map.set(key, row);
    } else if (base.profession && !row.professionList.includes(base.profession)) {
        row.professionList.push(base.profession);
    }
    return row;
};

const addMitigationTotals = (totals: DamageMitigationTotals, entry: any) => {
    totals.totalHits += readNumber(entry?.skill_hits ?? entry?.skillHits);
    totals.blocked += readNumber(entry?.blocked);
    totals.evaded += readNumber(entry?.evaded);
    totals.glanced += readNumber(entry?.glanced);
    totals.missed += readNumber(entry?.missed);
    totals.invulned += readNumber(entry?.invulned);
    totals.interrupted += readNumber(entry?.interrupted);
    totals.totalMitigation += readNumber(entry?.avoided_damage ?? entry?.avoidedDamage);
    totals.minMitigation += readNumber(entry?.min_avoided_damage ?? entry?.minAvoidedDamage);
};

const resolveGlobalEnemyStats = (globalEnemySkillStats: Map<number, { totalDamage: number; connectedHits: number; minTotal: number; minCount: number }>, skillId: number) => {
    const bucket = globalEnemySkillStats.get(skillId);
    if (!bucket) {
        return { hasSkill: false, avg: 1, min: 1, hits: 0 };
    }
    const hits = bucket.connectedHits || 0;
    const avg = hits > 0 ? bucket.totalDamage / hits : 0;
    const min = bucket.minCount > 0 ? bucket.minTotal / bucket.minCount : 0;
    return { hasSkill: true, avg, min, hits };
};

const updateCumulativeCounts = (map: Map<string, DamageMitigationTotals>, key: string, delta: DamageMitigationTotals) => {
    const existing = map.get(key) || createMitigationTotals();
    existing.totalHits += delta.totalHits;
    existing.blocked += delta.blocked;
    existing.evaded += delta.evaded;
    existing.glanced += delta.glanced;
    existing.missed += delta.missed;
    existing.invulned += delta.invulned;
    existing.interrupted += delta.interrupted;
    map.set(key, existing);
    return existing;
};

const getPlayerIdentity = (player: any, splitPlayersByClass: boolean) => {
    // `normalizeAccountName` folds the pre-axilog-0.3.7 `:Name.1234` spelling
    // onto `Name.1234`, so a persisted log parsed before that fix keys and
    // labels the same person as a fresh one.
    const rawAccount = (player?.account && player.account !== 'Unknown') ? player.account : (player?.name || 'Unknown');
    const baseAccount = normalizeAccountName(String(rawAccount));
    const profession = resolveProfessionLabel(player?.profession || 'Unknown');
    const isSplit = splitPlayersByClass && profession !== 'Unknown';
    const key = isSplit ? `${baseAccount}::${profession}` : baseAccount;
    const accountLabel = baseAccount;
    return { key, baseAccount, profession, accountLabel, isSplit };
};

const getMitigationIdentity = (account: string, profession: string, splitPlayersByClass: boolean) => {
    const resolvedProfession = resolveProfessionLabel(profession || 'Unknown');
    const isSplit = splitPlayersByClass && resolvedProfession !== 'Unknown';
    const key = isSplit ? `${account}::${resolvedProfession}` : account;
    const accountLabel = account;
    return { key, accountLabel, profession: resolvedProfession };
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

const resolveNonStackingFactor = (rawValue: number) => {
    const safeValue = Math.max(0, Number(rawValue || 0));
    if (!Number.isFinite(safeValue) || safeValue <= 0) return 0;
    if (safeValue <= 1) return safeValue;
    if (safeValue <= 100) return safeValue / 100;
    return 1;
};

const integrateSourceStates = (states: any, durationMs: number, stacking: boolean) => {
    const normalized = normalizeStatePairs(states);
    if (normalized.length === 0 || durationMs <= 0) return { totalMs: 0, uptimeMs: 0 };
    const resolvedDurationMs = Math.max(1, Number(durationMs || 0));
    const clampTime = (value: number) => Math.max(0, Math.min(resolvedDurationMs, Number(value || 0)));
    let totalMs = 0;
    let uptimeMs = 0;
    const addSegment = (startMs: number, endMs: number, value: number) => {
        const start = clampTime(startMs);
        const end = clampTime(endMs);
        if (end <= start) return;
        const segmentMs = Math.max(0, end - start);
        if (segmentMs <= 0) return;
        const safeValue = Math.max(0, Number(value || 0));
        if (safeValue <= 0) return;
        uptimeMs += segmentMs;
        if (stacking) {
            totalMs += segmentMs * safeValue;
        } else {
            totalMs += segmentMs * resolveNonStackingFactor(safeValue);
        }
    };
    let prevTime = clampTime(normalized[0][0]);
    let prevValue = Math.max(0, Number(normalized[0][1] || 0));
    for (let idx = 1; idx < normalized.length; idx += 1) {
        const [timeMs, rawValue] = normalized[idx];
        const currentTime = clampTime(timeMs);
        addSegment(prevTime, currentTime, prevValue);
        prevTime = currentTime;
        prevValue = Math.max(0, Number(rawValue || 0));
    }
    addSegment(prevTime, resolvedDurationMs, prevValue);
    return { totalMs, uptimeMs };
};

const ensureSpecialBuffEntry = (
    map: Map<string, Map<string, SpecialBuffAggEntry>>,
    buffId: string,
    key: string,
    account: string,
    profession: string
) => {
    if (!map.has(buffId)) {
        map.set(buffId, new Map());
    }
    const bucket = map.get(buffId)!;
    let agg = bucket.get(key);
    if (!agg) {
        agg = {
            key,
            account,
            profession: profession || 'Unknown',
            professions: new Set<string>(),
            professionTimeMs: {},
            totalMs: 0,
            uptimeMs: 0,
            durationMs: 0
        };
        bucket.set(key, agg);
    }
    return agg;
};

// --- Accumulator interface and factory ---

export interface PlayerAggregationAccumulators {
    playerStats: Map<string, PlayerStats>;
    skillDamageMap: Record<number, { name: string; icon?: string; damage: number; hits: number; downContribution: number }>;
    // `playerDamage`/`splitDamage` carry axilog's `playerTotal` refinement (see
    // the fold below). They are always present on a freshly-built accumulator
    // but read as absent off older persisted state, which is what lets the UI
    // detect that the split is unavailable rather than render it as zero.
    incomingSkillDamageMap: Record<number, { name: string; icon?: string; damage: number; hits: number; playerDamage: number; splitDamage: number }>;
    playerSkillBreakdownMap: Map<string, {
        key: string;
        account: string;
        displayName: string;
        profession: string;
        professionList: string[];
        totalFightMs: number;
        skills: Map<string, PlayerSkillDamageEntry>;
    }>;
    healingBreakdownMap: Map<string, {
        key: string;
        account: string;
        displayName: string;
        profession: string;
        professionList: string[];
        healingSkills: Map<string, PlayerHealingSkillEntry>;
        barrierSkills: Map<string, PlayerHealingSkillEntry>;
        hasHealAddon: boolean;
    }>;
    outgoingCondiTotals: Record<string, any>;
    incomingCondiTotals: Record<string, any>;
    enemyProfessionCounts: Record<string, number>;
    specialBuffMeta: Map<string, { name?: string; stacking?: boolean; icon?: string }>;
    specialBuffAgg: Map<string, Map<string, SpecialBuffAggEntry>>;
    specialBuffOutputAgg: Map<string, Map<string, SpecialBuffAggEntry>>;
    damageMitigationPlayersMap: Map<string, DamageMitigationRow>;
    damageMitigationMinionsMap: Map<string, DamageMitigationMinionRow>;
    globalEnemySkillStats: Map<number, { totalDamage: number; connectedHits: number; minTotal: number; minCount: number }>;
    mitigationCumulativeCounts: Map<string, DamageMitigationTotals>;
    mitigationMinionCumulativeCounts: Map<string, DamageMitigationTotals>;
    /**
     * Rotation cast counts that found no matching skill row when their log was
     * ingested, keyed by player then skill. Ingest no longer writes it (a
     * cast-only skill now gets its own zero-damage row); it stays so the slice
     * merge can still replay frames from sidecars built before that change.
     */
    pendingSkillCasts: Map<string, Map<string, number>>;
    wins: number;
    losses: number;
    totalSquadSizeAccum: number;
    totalEnemiesAccum: number;
    totalSquadDeaths: number;
    totalSquadKills: number;
    totalEnemyDeaths: number;
    totalEnemyKills: number;
    totalSquadDowns: number;
    totalEnemyDowns: number;
}

export const createPlayerAggregationAccumulators = (): PlayerAggregationAccumulators => ({
    playerStats: new Map<string, PlayerStats>(),
    skillDamageMap: {},
    incomingSkillDamageMap: {},
    playerSkillBreakdownMap: new Map(),
    healingBreakdownMap: new Map(),
    outgoingCondiTotals: {},
    incomingCondiTotals: {},
    enemyProfessionCounts: {},
    specialBuffMeta: new Map(),
    specialBuffAgg: new Map(),
    specialBuffOutputAgg: new Map(),
    damageMitigationPlayersMap: new Map(),
    damageMitigationMinionsMap: new Map(),
    globalEnemySkillStats: new Map(),
    mitigationCumulativeCounts: new Map(),
    mitigationMinionCumulativeCounts: new Map(),
    pendingSkillCasts: new Map(),
    wins: 0,
    losses: 0,
    totalSquadSizeAccum: 0,
    totalEnemiesAccum: 0,
    totalSquadDeaths: 0,
    totalSquadKills: 0,
    totalEnemyDeaths: 0,
    totalEnemyKills: 0,
    totalSquadDowns: 0,
    totalEnemyDowns: 0,
});

export interface PlayerAggregationOptions {
    method: DisruptionMethod;
    skillDamageSource: string;
    splitPlayersByClass: boolean;
}

// --- Extracted functions ---

export const precomputeGlobalEnemySkillStats = (log: any, acc: PlayerAggregationAccumulators) => {
    const details = log.details;
    if (!details) return;
    const targets = details.targets || [];
    targets.forEach((target: any) => {
        const dist = target?.totalDamageDist || [];
        const list = Array.isArray(dist) ? dist[0] : null;
        list?.forEach((entry: any) => {
            if (!entry?.id) return;
            const skillId = Number(entry.id);
            const globalBucket = acc.globalEnemySkillStats.get(skillId) || { totalDamage: 0, connectedHits: 0, minTotal: 0, minCount: 0 };
            globalBucket.totalDamage += Number(entry.totalDamage || 0);
            globalBucket.connectedHits += Number(entry.connectedHits || 0);
            const minValueGlobal = Number.isFinite(Number(entry.min)) ? Number(entry.min) : 0;
            globalBucket.minTotal += minValueGlobal;
            globalBucket.minCount += 1;
            acc.globalEnemySkillStats.set(skillId, globalBucket);
        });
    });
};

const targetRowsByLog = new WeakMap<object, boolean>();
/** Whether any player in the log has an enemy-target damage row. */
const logHasTargetRows = (details: any): boolean => {
    if (!details || typeof details !== 'object') return false;
    const cached = targetRowsByLog.get(details);
    if (cached !== undefined) return cached;
    const has = (details.players ?? []).some((pl: any) =>
        (pl?.targetDamageDist ?? []).some((group: any) =>
            (group ?? []).some((list: any) => Array.isArray(list) && list.length > 0)));
    targetRowsByLog.set(details, has);
    return has;
};

export const ingestLogPlayerData = (log: any, acc: PlayerAggregationAccumulators, options: PlayerAggregationOptions) => {
    const { method, skillDamageSource, splitPlayersByClass } = options;
    const details = log.details;
    if (!details) return;
    // Derived once per log -- deriveReviveLogSummary walks the whole roster,
    // so calling it inside the per-player loop below would redo that work for
    // every player. Keyed with this module's own player identity (not
    // reviveePlayerKey's `account|profession`) so the derivation and this
    // accumulator's playerStats map can never drift onto two conventions.
    const reviveSummary = deriveReviveLogSummary(details, {
        playerKey: (player: any) => getPlayerIdentity(player, splitPlayersByClass).key,
    });
    const players = details.players as unknown as Player[];
    const squadPlayers = players.filter((player: any) => !player?.notInSquad);
    const allPlayers = Array.isArray(players) ? players : [];
    const specialBuffSourceIdentityByName = new Map<string, { key: string; accountLabel: string; profession: string }>();
    const specialBuffSourceIdentityByInstanceId = new Map<number, { key: string; accountLabel: string; profession: string }>();
    const specialBuffSourceActiveMsByKey = new Map<string, number>();
    const specialBuffOutputDurationSeen = new Set<string>();
    const registerSpecialSourceIdentity = (value: any, identity: { key: string; accountLabel: string; profession: string }) => {
        const normalized = String(value || '').trim().toLowerCase();
        if (!normalized) return;
        if (!specialBuffSourceIdentityByName.has(normalized)) {
            specialBuffSourceIdentityByName.set(normalized, identity);
        }
    };
    allPlayers.forEach((player: any) => {
        const identity = getPlayerIdentity(player, splitPlayersByClass);
        const sourceActiveMs = Array.isArray(player?.activeTimes) && typeof player.activeTimes[0] === 'number'
            ? Number(player.activeTimes[0] || 0)
            : Number(details?.durationMS || 0);
        specialBuffSourceActiveMsByKey.set(identity.key, Math.max(0, sourceActiveMs));
        const instanceId = Number(player?.instanceID);
        if (Number.isFinite(instanceId) && instanceId > 0 && !specialBuffSourceIdentityByInstanceId.has(instanceId)) {
            specialBuffSourceIdentityByInstanceId.set(instanceId, identity);
        }
        [player?.name, player?.display_name, player?.character_name, player?.account].forEach((candidate) => {
            registerSpecialSourceIdentity(candidate, identity);
        });
    });
    const targets = details.targets || [];

    // Basic Setup (Commander Tag, Distance Util)
    const replayMeta = (details as any).combatReplayMetaData || {};
    const inchesToPixel = replayMeta?.inchToPixel > 0 ? replayMeta.inchToPixel : 1;
    const pollingRate = replayMeta?.pollingRate > 0 ? replayMeta.pollingRate : 1;
    const RUN_BACK_RANGE = 5000;

    const toPairs = (value: any): Array<[number, number]> => {
        if (!Array.isArray(value)) return [];
        return value.map((entry: any) => (Array.isArray(entry) ? [Number(entry[0]), Number(entry[1])] as [number, number] : null))
            .filter((entry: any): entry is [number, number] => !!entry && Number.isFinite(entry[0]));
    };

    let commanderTagPositions: Array<[number, number]> = [];
    let deadTagMark = details.durationMS || 0;
    let deadTag = false;
    const commanderPlayer = players.find((player: any) => player?.hasCommanderTag && !player?.notInSquad);
    if (commanderPlayer?.combatReplayData?.positions) {
        commanderTagPositions = commanderPlayer.combatReplayData.positions as Array<[number, number]>;
        const commanderDeaths = toPairs(commanderPlayer.combatReplayData.dead);
        commanderDeaths.forEach(([deathTime]) => {
            if (deathTime > 0) {
                deadTag = true;
                deadTagMark = Math.min(deadTagMark, deathTime);
            }
        });
    }

    /**
     * `statsAll` first, then the native replay block's `dist_to_com`/`stack_dist`.
     *
     * axilog's ei-json emits NEITHER scalar in `statsAll` — verified against
     * `wvw-small.anon.zevtc` on axilog 0.3.12 — so on a native parse every EI
     * branch falls through to the combat-replay reconstruction below, which only
     * ever assigns a distance inside its death/down loops. Players who never went
     * down scored 0, which is why Closest to Tag read 0 for the whole squad. Real
     * EI parses populate `statsAll` and are unaffected.
     */
    const resolveDistanceToTag = createDistanceToTagResolver(details);

    const getDistanceToTag = (p: any) => {
        const resolved = resolveDistanceToTag(p);
        if (resolved !== null) return resolved;

        if (p.hasCommanderTag) return 0;

        const combatData = p.combatReplayData;
        if (!combatData?.positions || !commanderTagPositions.length) return 0;

        const playerPositions = combatData.positions as Array<[number, number]>;
        const playerDeaths = toPairs(combatData.dead);
        const playerDowns = toPairs(combatData.down);
        const playerOffset = Math.floor((combatData.start || 0) / pollingRate);
        let playerDistToTag = 0;

        if (playerDeaths.length && playerDowns.length) {
            for (const [deathKey] of playerDeaths) {
                if (deathKey < 0) continue;
                const positionMark = Math.max(0, Math.floor(deathKey / pollingRate)) - playerOffset;
                for (const [downKey, downValue] of playerDowns) {
                    if (deathKey !== downValue) continue;
                    const playerDeadPoll = deadTag && downKey > deadTagMark
                        ? Math.max(1, Math.floor(deadTagMark / pollingRate))
                        : positionMark;

                    const limit = Math.max(0, Math.min(playerDeadPoll, playerPositions.length, commanderTagPositions.length));
                    if (limit <= 0) continue;
                    let sum = 0;
                    for (let i = 0; i < limit; i++) {
                        const [px, py] = playerPositions[i];
                        const [tx, ty] = commanderTagPositions[i];
                        sum += Math.hypot(px - tx, py - ty);
                    }
                    playerDistToTag = Math.round((sum / limit) / inchesToPixel);
                }
            }
        }
        return playerDistToTag;
    };

    // Distinct people, not entries: relogs/build-swaps/subgroup moves emit a
    // new players[] entry for the same person and must not inflate the
    // average squad size (see partitionSquadPlayers doc comment).
    acc.totalSquadSizeAccum += partitionSquadPlayers(players).squadPrimaries.length;
    acc.totalEnemiesAccum += targets.filter((t: any) => !t.isFake).length;

    applyStabilityGeneration(players, { durationMS: details.durationMS, buffMap: details.buffMap });

    const { squadDownsDeaths, enemyDownsDeaths, squadDeaths, enemyDeaths } = getFightDownsDeaths(details);
    acc.totalSquadDeaths += squadDeaths;
    acc.totalSquadKills += enemyDeaths;
    acc.totalEnemyKills += squadDeaths;
    acc.totalEnemyDeaths += enemyDeaths;
    acc.totalSquadDowns += Math.max(0, squadDownsDeaths - squadDeaths);
    acc.totalEnemyDowns += Math.max(0, enemyDownsDeaths - enemyDeaths);

    const isWin = getFightOutcome(details);
    if (isWin) acc.wins++; else acc.losses++;

    const battleStandardSkillId = details.skillMap
        ? Number(Object.keys(details.skillMap).find((key) => details.skillMap?.[key]?.name === 'Battle Standard')?.replace(/^s/, ''))
        : null;

    // Per-log set of character names running the arcdps heal addon, sourced from
    // EI's `usedExtensions`. This is ground truth — empty extHealingStats are emitted
    // for every player regardless of addon presence, so we can't infer from those.
    const healAddonCharacters = new Set<string>();
    const usedExtensions = Array.isArray((details as any).usedExtensions) ? (details as any).usedExtensions : [];
    usedExtensions.forEach((ext: any) => {
        if (ext?.name !== 'Healing Stats') return;
        const running = Array.isArray(ext.runningExtension) ? ext.runningExtension : [];
        running.forEach((charName: any) => {
            if (typeof charName === 'string' && charName.length > 0) healAddonCharacters.add(charName);
        });
    });

    // One increment per person per log: duplicate entries for the same
    // identity (relog / build swap / subgroup move) must not inflate attendance.
    const joinedIdentityKeys = new Set<string>();
    const stackedIdentityKeys = new Set<string>();
    // `reviveSummary.players` is keyed by identity, so every `players[]` entry
    // for the same person re-fetches the SAME merged counts -- crediting each
    // one would multiply revivesCompleted by however many duplicate entries
    // this log has (relog / build swap / subgroup move), exactly like
    // `joinedIdentityKeys` guards attendance above.
    const revivesCreditedKeys = new Set<string>();

    players.forEach((p, playerIndex) => {
        if (p.notInSquad) return;
        const identity = getPlayerIdentity(p, splitPlayersByClass);
        const key = identity.key;
        const name = p.name || 'Unknown';

        if (!acc.playerStats.has(key)) {
            acc.playerStats.set(key, {
                name, account: identity.accountLabel, characterNames: new Set<string>(), downContrib: 0, cleanses: 0, strips: 0, stab: 0, healing: 0, barrier: 0, cc: 0, interrupts: 0, logsJoined: 0,
                totalDist: 0, distCount: 0, stackedLogCount: 0, dodges: 0, downs: 0, deaths: 0,
                kills: 0, enemyDowns: 0, damageTaken: 0, breakbar: 0, blocks: 0, evades: 0, misses: 0, invulns: 0, totalFightMs: 0,
                offenseTotals: {}, offenseRateWeights: {}, defenseActiveMs: 0, defenseTotals: {}, defenseMinionDamageTaken: {}, supportActiveMs: 0, supportTotals: {},
                healingActiveMs: 0, healingTotals: {}, hasHealAddon: false, profession: identity.profession, professions: new Set(),
                professionTimeMs: {}, squadActiveMs: 0, firstSeenFightTs: 0, lastSeenFightTs: 0, lastSeenFightDurationMs: 0, isCommander: false, damage: 0, dps: 0, revives: 0, revivesCompleted: null, outgoingConditions: {}, incomingConditions: {}, damageModTotals: {}, incomingDamageModTotals: {}
                , roleClassification: { role: 'damage' as const, supportScore: 0, confidenceScore: 0, threshold: 0, factors: [] }
            });
        }
        const s = acc.playerStats.get(key)!;
        if (p.hasCommanderTag) s.isCommander = true;
        if (name && name !== 'Unknown') s.characterNames.add(String(name));
        if (p.profession && p.profession !== 'Unknown') {
            s.profession = p.profession;
            s.professions.add(p.profession);
            const activeMs = Array.isArray(p.activeTimes) && typeof p.activeTimes[0] === 'number' ? p.activeTimes[0] : details.durationMS || 0;
            s.professionTimeMs[p.profession] = (s.professionTimeMs[p.profession] || 0) + activeMs;
        }
        if (!joinedIdentityKeys.has(key)) {
            joinedIdentityKeys.add(key);
            s.logsJoined++;
        }
        s.downContrib += getPlayerDownContribution(p);
        s.cleanses += getPlayerCleansesArcdps(p);
        s.strips += getPlayerStrips(p, method);
        s.healing += getPlayerSquadHealing(p);
        s.barrier += getPlayerSquadBarrier(p);
        s.cc += getPlayerOutgoingCrowdControl(p, method);
        s.interrupts += getPlayerOutgoingInterrupts(p);
        s.stab += p.stabGeneration || 0;

        const dist = getDistanceToTag(p);
        if (dist <= RUN_BACK_RANGE) {
            s.totalDist += dist;
            s.distCount++;
        }
        if (dist <= 600 && !stackedIdentityKeys.has(key)) {
            stackedIdentityKeys.add(key);
            s.stackedLogCount++;
        }
        if (p.defenses?.[0]) {
            s.dodges += (p.defenses[0].dodgeCount || 0) + getVindicatorDodgeCasts(p);
            s.downs += p.defenses[0].downCount || 0;
            s.deaths += p.defenses[0].deadCount || 0;
        }
        s.damageTaken += getPlayerDamageTaken(p);
        s.breakbar += getPlayerBreakbarDamage(p);
        s.blocks += getPlayerBlocked(p);
        s.evades += getPlayerEvaded(p);
        s.misses += getPlayerMissed(p);
        s.invulns += getPlayerInvulned(p);
        s.kills += getTargetStatTotal(p, 'killed');
        s.enemyDowns += getTargetStatTotal(p, 'downed');
        if (details.durationMS) s.totalFightMs += details.durationMS;
        const activeMs = Array.isArray(p.activeTimes) && typeof p.activeTimes[0] === 'number' ? p.activeTimes[0] : details.durationMS || 0;
        s.squadActiveMs += activeMs;
        const fightTs = resolveFightTimestamp(details, log);
        const fightDurationMs = Number(details?.durationMS || 0);
        if (fightTs > 0) {
            if (s.firstSeenFightTs <= 0 || fightTs < s.firstSeenFightTs) {
                s.firstSeenFightTs = fightTs;
            }
            if (s.lastSeenFightTs <= 0 || fightTs > s.lastSeenFightTs) {
                s.lastSeenFightTs = fightTs;
                s.lastSeenFightDurationMs = fightDurationMs;
            } else if (fightTs === s.lastSeenFightTs && fightDurationMs > s.lastSeenFightDurationMs) {
                s.lastSeenFightDurationMs = fightDurationMs;
            }
        }
        s.defenseActiveMs += activeMs;
        s.supportActiveMs += activeMs;
        s.healingActiveMs += activeMs;

        if (Array.isArray(p.buffUptimes) && p.buffUptimes.length > 0) {
            const classifier = makeBuffClassifier(details);
            // OPTIMIZATION: Pre-filter to non-damaging buffs only to skip 30-40 of 50 buffs upfront
            const nonDamagingBuffs = p.buffUptimes.filter((buff: any) => {
                if (typeof buff?.id !== 'number') return false;
                const buffId = `b${buff.id}`;
                const meta = details.buffMap?.[buffId] || details.buffMap?.[String(buff.id)];
                if (!meta || classifier.isBoon(buff.id, meta)) return false;
                return true;
            });

            nonDamagingBuffs.forEach((buff: any) => {
                if (typeof buff?.id !== 'number') return;
                const buffId = `b${buff.id}`;
                const meta = details.buffMap?.[buffId] || details.buffMap?.[String(buff.id)];
                const uptime = Number(buff.buffData?.[0]?.uptime ?? 0);
                const presence = Number(buff.buffData?.[0]?.presence ?? 0);
                if ((!Number.isFinite(uptime) || uptime <= 0) && (!Number.isFinite(presence) || presence <= 0)) return;
                const stacking = meta?.stacking ?? false;
                const uptimeFactor = stacking ? (Number.isFinite(uptime) ? uptime : 0) : (Number.isFinite(uptime) ? uptime / 100 : 0);
                const totalMs = uptimeFactor * activeMs;
                const uptimePercentRaw = stacking ? presence : uptime;
                const uptimePercentFactor = Math.min(Math.max(Number.isFinite(uptimePercentRaw) ? uptimePercentRaw : 0, 0), 100) / 100;
                const uptimeMs = uptimePercentFactor * activeMs;
                const hasTotalMs = Number.isFinite(totalMs) && totalMs > 0;
                const hasUptimeMs = Number.isFinite(uptimeMs) && uptimeMs > 0;
                if (!hasTotalMs && !hasUptimeMs) return;

                const conditionName = normalizeConditionLabel(meta?.name);
                if (conditionName && NON_DAMAGING_CONDITIONS.has(conditionName) && classifier.isCondition(buff.id, meta)) {
                    // buffUptimes on squad players = conditions ON the player = incoming from enemies.
                    // Outgoing non-damaging conditions are sourced from target.buffs.statesPerSource
                    // via computeOutgoingConditions() (applicationsFromBuffs / applicationsFromBuffsActive).
                    const seconds = totalMs / 1000;
                    const conditionIcon = meta?.icon;

                    const incomingSummary = acc.incomingCondiTotals[conditionName] || {
                        name: conditionName,
                        icon: conditionIcon,
                        applications: 0,
                        damage: 0
                    };
                    incomingSummary.applicationsFromUptime = (incomingSummary.applicationsFromUptime || 0) + seconds;
                    if (!incomingSummary.icon && conditionIcon) incomingSummary.icon = conditionIcon;
                    acc.incomingCondiTotals[conditionName] = incomingSummary;

                    const incomingEntry = s.incomingConditions[conditionName] || {
                        applications: 0,
                        damage: 0,
                        skills: {},
                        icon: conditionIcon
                    };
                    incomingEntry.applicationsFromUptime = (incomingEntry.applicationsFromUptime || 0) + seconds;
                    if (!incomingEntry.icon && conditionIcon) incomingEntry.icon = conditionIcon;
                    s.incomingConditions[conditionName] = incomingEntry;
                }

                if (!acc.specialBuffMeta.has(buffId)) {
                    acc.specialBuffMeta.set(buffId, { name: meta?.name, stacking, icon: meta?.icon });
                }

                const specialBucketKey = identity.key;
                const agg = ensureSpecialBuffEntry(
                    acc.specialBuffAgg,
                    buffId,
                    specialBucketKey,
                    identity.accountLabel,
                    s.profession || p.profession || 'Unknown'
                );
                const prof = p.profession || s.profession;
                if (prof && prof !== 'Unknown') {
                    agg.professions.add(prof);
                    agg.professionTimeMs[prof] = (agg.professionTimeMs[prof] || 0) + activeMs;
                    agg.profession = prof;
                }
                agg.totalMs += hasTotalMs ? totalMs : 0;
                agg.uptimeMs += hasUptimeMs ? uptimeMs : 0;
                agg.durationMs += activeMs;

                const statesPerSource = (buff?.statesPerSource && typeof buff.statesPerSource === 'object')
                    ? buff.statesPerSource
                    : null;
                // OPTIMIZATION: Early-exit if statesPerSource is empty to avoid unnecessary Object.entries iteration
                if (!statesPerSource || Object.keys(statesPerSource).length === 0) {
                    // Continue to next buff iteration
                } else {
                    Object.entries(statesPerSource).forEach(([sourceName, states]) => {
                        const sourceNameText = String(sourceName || '').trim();
                        const sourceNameLower = sourceNameText.toLowerCase();
                        const instanceMatch = sourceNameText.match(/\bpl-(\d+)\b/i);
                        const sourceIdentity = specialBuffSourceIdentityByName.get(sourceNameLower)
                            || (instanceMatch ? specialBuffSourceIdentityByInstanceId.get(Number(instanceMatch[1])) : undefined)
                            || {
                                key: `source:${sourceNameLower || 'unknown'}`,
                                accountLabel: sourceNameText || 'Unknown Source',
                                profession: resolveProfessionLabel(sourceNameText.replace(/\s+pl-\d+\s*$/i, '').trim() || 'Unknown')
                            };
                        const sourceDurationMs = Number(specialBuffSourceActiveMsByKey.get(sourceIdentity.key) || details?.durationMS || 0);
                        if (!Number.isFinite(sourceDurationMs) || sourceDurationMs <= 0) return;
                        const sourceContribution = integrateSourceStates(states, sourceDurationMs, stacking);
                        const hasSourceTotal = Number.isFinite(sourceContribution.totalMs) && sourceContribution.totalMs > 0;
                        const hasSourceUptime = Number.isFinite(sourceContribution.uptimeMs) && sourceContribution.uptimeMs > 0;
                        if (!hasSourceTotal && !hasSourceUptime) return;
                        const sourceAgg = ensureSpecialBuffEntry(
                            acc.specialBuffOutputAgg,
                            buffId,
                            sourceIdentity.key,
                            sourceIdentity.accountLabel,
                            sourceIdentity.profession
                        );
                        const sourceProf = sourceIdentity.profession || 'Unknown';
                        if (sourceProf && sourceProf !== 'Unknown') {
                            sourceAgg.professions.add(sourceProf);
                            sourceAgg.profession = sourceProf;
                        }
                        sourceAgg.totalMs += hasSourceTotal ? sourceContribution.totalMs : 0;
                        sourceAgg.uptimeMs += hasSourceUptime ? sourceContribution.uptimeMs : 0;
                        const durationSeenKey = `${buffId}::${sourceIdentity.key}`;
                        if (!specialBuffOutputDurationSeen.has(durationSeenKey)) {
                            specialBuffOutputDurationSeen.add(durationSeenKey);
                            if (sourceProf && sourceProf !== 'Unknown') {
                                sourceAgg.professionTimeMs[sourceProf] = (sourceAgg.professionTimeMs[sourceProf] || 0) + sourceDurationMs;
                            }
                            sourceAgg.durationMs += sourceDurationMs;
                        }
                    });
                }
            });
        }

        if (p.defenses?.[0]) {
            const normalizeMinionName = (rawName: any) => {
                let minionName = String(rawName || 'Unknown').replace(/^Juvenile\s+/i, '') || 'Unknown';
                if (minionName.toUpperCase().includes('UNKNOWN')) minionName = 'Unknown';
                return minionName;
            };
            const getMinionDamageTaken = () => {
                const minions = Array.isArray((p as any)?.minions) ? (p as any).minions : [];
                if (minions.length === 0) return { total: 0, byMinion: {} as Record<string, number> };
                let total = 0;
                const byMinion: Record<string, number> = {};
                minions.forEach((minion: any) => {
                    const dist = Array.isArray(minion?.totalDamageTakenDist) ? minion.totalDamageTakenDist : [];
                    const entries = Array.isArray(dist[0]) ? dist[0] : [];
                    const minionName = normalizeMinionName(minion?.name);
                    entries.forEach((entry: any) => {
                        const damage = Number(entry?.totalDamage ?? entry?.damageTaken ?? 0);
                        if (Number.isFinite(damage)) {
                            total += damage;
                            byMinion[minionName] = (byMinion[minionName] || 0) + damage;
                        }
                    });
                });
                return { total, byMinion };
            };
            const minionDamage = getMinionDamageTaken();
            if (minionDamage.byMinion && typeof minionDamage.byMinion === 'object') {
                Object.entries(minionDamage.byMinion).forEach(([minionName, damage]) => {
                    const numeric = Number(damage || 0);
                    if (!Number.isFinite(numeric) || numeric <= 0) return;
                    s.defenseMinionDamageTaken[minionName] = (s.defenseMinionDamageTaken[minionName] || 0) + numeric;
                });
            }
            DEFENSE_METRICS.forEach(m => {
                const val = m.id === 'minionDamageTaken'
                    ? minionDamage.total
                    : Number((p.defenses![0] as any)[m.field!] ?? 0);
                if (Number.isFinite(val)) s.defenseTotals[m.id] = (s.defenseTotals[m.id] || 0) + val;
            });
        }
        if (p.support?.[0]) {
            SUPPORT_METRICS.forEach(m => {
                if (m.id === 'boonStrips') return; // handled below with disruption method
                const defense = p.defenses?.[0] as any;
                const source = supportFieldsMovedToDefenses.has(m.field!) && defense && m.field! in defense
                    ? defense
                    : (p.support![0] as any);
                let val = Number(source[m.field!] ?? 0);
                if (Number.isFinite(val)) {
                    if (supportTimeSanityFields.has(m.field!) && val > 999999) val = 0;
                    s.supportTotals[m.id] = (s.supportTotals[m.id] || 0) + val;
                }
            });
            // Availability counter for the arcdps-parity cleanse scope. The
            // SUPPORT_METRICS loop above reads a MISSING `condiCleanseMinions`
            // as 0, which is indistinguishable from a genuine zero — but the
            // field only exists on logs parsed locally by axilog, not on
            // Elite-Insights-parsed or dps.report-hydrated ones. Counting the
            // logs that actually carried it lets the UI tell "no minion
            // cleanses happened" from "this log can't answer the question",
            // and lets it flag a mixed-backend aggregation as partial rather
            // than quietly under-reporting.
            if ('condiCleanseMinions' in (p.support[0] as any)) {
                s.supportTotals.condiCleanseMinionsLogs = (s.supportTotals.condiCleanseMinionsLogs || 0) + 1;
            }
            // axilog's arcdps-methodology counters. Summed explicitly rather
            // than through SUPPORT_METRICS so they stay a backing store for the
            // cleanse-scope toggle instead of appearing as their own metric
            // rows. Same availability problem as above, same counter shape.
            const supportRow = p.support[0] as any;
            if ('condiCleanseArcdps' in supportRow) {
                s.supportTotals.condiCleanseArcdpsLogs = (s.supportTotals.condiCleanseArcdpsLogs || 0) + 1;
                for (const field of [
                    'condiCleanseArcdps',
                    'condiCleanseArcdpsByMinion',
                    'condiCleanseArcdpsOnMinion',
                    'boonStripsArcdps',
                    'boonStripsArcdpsByMinion',
                    'boonStripsArcdpsOnMinion'
                ]) {
                    const val = Number(supportRow[field] ?? 0);
                    if (Number.isFinite(val)) s.supportTotals[field] = (s.supportTotals[field] || 0) + val;
                }
            }
            // Apply disruption method to support boonStrips for consistency
            s.supportTotals.boonStrips = (s.supportTotals.boonStrips || 0) + getPlayerStrips(p, method);
        }

        // Healing
        const addHealing = (key: string, val: number) => {
            if (Number.isFinite(val)) s.healingTotals[key] = (s.healingTotals[key] || 0) + val;
        };
        const sumPhaseValue = (phases: any[] | undefined, field: string) => {
            if (!Array.isArray(phases)) return 0;
            return phases.reduce((sum, phase) => sum + Number(phase?.[field] ?? 0), 0);
        };
        const addHealingByCategory = (fieldBase: 'healing' | 'downedHealing' | 'barrier', allyIdx: number, value: number) => {
            if (!Number.isFinite(value) || value <= 0) return;
            const ally = players[allyIdx];
            const isSelf = allyIdx === playerIndex;
            const isOffSquad = ally?.notInSquad;
            const isSquad = !isOffSquad;
            const isGroup = isSquad && ally?.group != null && ally.group === p.group;

            addHealing(fieldBase, value);
            if (isSquad) addHealing(`squad${fieldBase[0].toUpperCase()}${fieldBase.slice(1)}`, value);
            if (isGroup) addHealing(`group${fieldBase[0].toUpperCase()}${fieldBase.slice(1)}`, value);
            if (isSelf) addHealing(`self${fieldBase[0].toUpperCase()}${fieldBase.slice(1)}`, value);
            if (isOffSquad) addHealing(`offSquad${fieldBase[0].toUpperCase()}${fieldBase.slice(1)}`, value);
        };
        if (Array.isArray(p.rotation)) {
            let resCasts = 0;
            p.rotation.forEach((rot: any) => {
                if (!rot?.id || !isResUtilitySkill(rot.id, details.skillMap)) return;
                const count = rot.skills?.length || 0;
                if (count > 0) { resCasts += count; addHealing(`resUtility_s${rot.id}`, count); }
            });
            if (resCasts > 0) addHealing('resUtility', resCasts);
        }
        const outgoingHealingAllies = p.extHealingStats?.outgoingHealingAllies;
        if (Array.isArray(outgoingHealingAllies)) {
            outgoingHealingAllies.forEach((allyPhases, allyIdx) => {
                const healing = sumPhaseValue(allyPhases, 'healing');
                const downedHealing = sumPhaseValue(allyPhases, 'downedHealing');
                addHealingByCategory('healing', allyIdx, healing);
                addHealingByCategory('downedHealing', allyIdx, downedHealing);
            });
        }
        const outgoingBarrierAllies = p.extBarrierStats?.outgoingBarrierAllies;
        if (Array.isArray(outgoingBarrierAllies)) {
            outgoingBarrierAllies.forEach((allyPhases, allyIdx) => {
                const barrier = sumPhaseValue(allyPhases, 'barrier');
                addHealingByCategory('barrier', allyIdx, barrier);
            });
        }

        // Offense
        const statsAll = p.statsAll?.[0];
        const dpsAll = p.dpsAll?.[0];
        const support = p.support?.[0];
        OFFENSE_METRICS.forEach(m => {
            if (m.id === 'downContributionPercent' || m.id === 'downContribution' || m.id === 'boonStrips') return;
            if (!m.field) return;
            let val = 0;
            let denom = 0;
            if (m.source === 'dpsAll' && dpsAll) val = Number((dpsAll as any)[m.field!] ?? 0);
            else if (m.source === 'statsAll' && statsAll) {
                val = Number((statsAll as any)[m.field!] ?? 0);
                denom = Number((statsAll as any)[m.denomField || m.weightField || 'connectedDamageCount'] ?? 0);
            } else if (m.source === 'support' && support) {
                val = Number((support as any)[m.field!] ?? 0);
            } else {
                // source: 'statsTargets' — summed over EVERY target this rollup
                // sees, with no predicate.
                const denomField = m.denomField || m.weightField || 'connectedDamageCount';
                let sawTarget = false;
                let sawDenomField = false;
                if (p.statsTargets) {
                    p.statsTargets.forEach((t: any) => {
                        if (!t?.[0]) return;
                        sawTarget = true;
                        if (t[0][denomField] !== undefined) sawDenomField = true;
                        val += Number(t[0][m.field!] ?? 0);
                        denom += Number(t[0][denomField] ?? 0);
                    });
                }
                // A rate whose DENOMINATOR is not reported per target renders a
                // hard 0 however good the numerator is. axilog splits
                // `criticalRate` (the count of critical hits) per target but
                // keeps its denominator `critableDirectDamageCount` on
                // `statsAll[0]` only, which zeroed the Critical Rate column for
                // every player. Where the whole-fight pair exists, use it.
                //
                // Substituting BOTH halves is the point: a whole-fight
                // numerator over a per-target denominator — or the reverse —
                // is not a rate, it is a ratio of two different populations.
                //
                // THREE guards, all load-bearing:
                //
                // `sawTarget` — there must be a populated per-target entry to
                // have been silent about. An empty or absent statsTargets is a
                // fight with no tracked target roster, not a field-subset
                // payload, and substituting there would swap in statsAll's
                // NPC/guard/siege-inclusive whole-fight numbers with nothing to
                // justify them. Same guard, same reasoning as the enemy
                // downs/kills substitution in detailsProcessing.ts.
                //
                // `!sawDenomField` — presence, never value. A player who took
                // no critable swing at any tracked target has a real 0
                // denominator and must keep it. Elite Insights emits the full
                // per-target set with zeroes included, so this branch cannot
                // fire on an EI payload that carries a target roster.
                //
                // `statsAll[denomField] !== undefined` — never trade a missing
                // denominator for another missing one, which would leave the
                // numerator whole-fight and the weight 0.
                if (
                    m.isRate
                    && sawTarget
                    && !sawDenomField
                    && statsAll
                    && (statsAll as any)[denomField] !== undefined
                ) {
                    val = Number((statsAll as any)[m.field!] ?? 0);
                    denom = Number((statsAll as any)[denomField] ?? 0);
                }
            }
            if (Number.isFinite(val)) {
                s.offenseTotals[m.id] = (s.offenseTotals[m.id] || 0) + val;
                if (m.isRate && denom > 0) s.offenseRateWeights[m.id] = (s.offenseRateWeights[m.id] || 0) + denom;
            }
        });
        // Use computeDownContribution for offenseTotals.downContribution — it falls back to
        // totalDamageDist when EI uses the aggregate "Enemy Players" target (which zeroes statsTargets.downContribution)
        s.offenseTotals.downContribution = (s.offenseTotals.downContribution || 0) + getPlayerDownContribution(p);
        // Use getPlayerStrips for offenseTotals.boonStrips so the Offense Detailed
        // table applies the disruption method consistently with the sidebar total.
        s.offenseTotals.boonStrips = (s.offenseTotals.boonStrips || 0) + getPlayerStrips(p, method);
        if (p.targetDamageDist && Number.isFinite(battleStandardSkillId)) {
            const connectedHits = p.targetDamageDist
                .flatMap((group: any) => group || [])
                .flatMap((list: any) => list || [])
                .reduce((sum: number, entry: any) => {
                    if (!entry?.id) return sum;
                    if (entry.id !== battleStandardSkillId) return sum;
                    // `connectedHits` when the backend reports it (Elite
                    // Insights always does, zeroes included — a real 0 must
                    // stay 0). axilog's targetDamageDist entries carry only
                    // `hits`; its miss/block/evade/invuln flags live on
                    // totalDamageDist alone, so `hits` is both the best
                    // available count and, per target, the connected one.
                    const hits = entry.connectedHits ?? entry.hits;
                    return sum + (Number(hits) || 0);
                }, 0);
            s.offenseTotals.battleStandardHits = (s.offenseTotals.battleStandardHits || 0) + connectedHits;
        }

        s.revives += p.support?.[0]?.resurrects || 0;

        // Completed revives: null, never 0, when the log cannot support the
        // derivation (no rotation/replay data). Self-revives are excluded --
        // `totalRevives` is hand + utility only. Credited once per key per
        // log -- see `revivesCreditedKeys` above.
        if (reviveSummary.hasData && !revivesCreditedKeys.has(key)) {
            revivesCreditedKeys.add(key);
            const reviveCounts = reviveSummary.players.get(key);
            if (reviveCounts) {
                const totalRevives = reviveCounts.handRevives + reviveCounts.utilityRevives;
                s.revivesCompleted = (s.revivesCompleted ?? 0) + totalRevives;
                s.supportTotals.revivesCompleted = (s.supportTotals.revivesCompleted || 0) + totalRevives;
            }
        }
        if (dpsAll) {
            s.damage += dpsAll.damage || 0;
            s.dps += dpsAll.dps || 0;
        }

        // Skill Damage (Global + Player Breakdown)
        const resolveSkillMeta = (entry: any) => {
            let name = `Skill ${entry.id}`;
            const mapped = details.skillMap?.[`s${entry.id}`] || details.skillMap?.[`${entry.id}`];
            let icon = mapped?.icon;
            if (mapped?.name) name = mapped.name;
            const buffMeta = resolveBuffMetaById(details.buffMap, entry.id);
            if (name.startsWith('Skill ') && buffMeta?.name) {
                name = buffMeta.name;
                icon = buffMeta.icon || icon;
            }
            return { name, icon };
        };
        const playerProfession = p.profession || 'Unknown';

        // Healing Breakdown (per-skill)
        const extractPhase0 = (dist: any) => {
            if (!Array.isArray(dist)) return [];
            const phase0 = dist[0];
            return Array.isArray(phase0) ? phase0 : [];
        };
        const healingPlayerKey = identity.key;
        let healingBd = acc.healingBreakdownMap.get(healingPlayerKey);
        if (!healingBd) {
            healingBd = {
                key: healingPlayerKey,
                account: identity.accountLabel,
                displayName: identity.accountLabel,
                profession: playerProfession,
                professionList: [playerProfession],
                healingSkills: new Map(),
                barrierSkills: new Map(),
                hasHealAddon: false,
            };
            acc.healingBreakdownMap.set(healingPlayerKey, healingBd);
        }
        if (playerProfession && !healingBd.professionList.includes(playerProfession)) {
            healingBd.professionList.push(playerProfession);
        }
        if (typeof p.name === 'string' && healAddonCharacters.has(p.name)) {
            healingBd.hasHealAddon = true;
            const ps = acc.playerStats.get(healingPlayerKey);
            if (ps) ps.hasHealAddon = true;
        }
        const pushHealingSkillEntry = (entry: any, skillMap: Map<string, PlayerHealingSkillEntry>, totalField: string) => {
            if (!entry?.id) return;
            const amount = Number(entry[totalField] || 0);
            if (!Number.isFinite(amount) || amount <= 0) return;
            const { name, icon } = resolveSkillMeta(entry);
            const skillId = `s${canonicalSkillId(details, entry.id)}`;
            let existing = skillMap.get(skillId);
            if (!existing) {
                existing = { id: skillId, name, icon, total: 0, hits: 0, max: 0 };
                skillMap.set(skillId, existing);
            }
            if (existing.name.startsWith('Skill ') && !name.startsWith('Skill ')) existing.name = name;
            if (!existing.icon && icon) existing.icon = icon;
            existing.total += amount;
            existing.hits += Number(entry.hits || 0);
            existing.max = Math.max(existing.max, Number(entry.max || 0));
        };
        extractPhase0(p.extHealingStats?.totalHealingDist).forEach((entry: any) => {
            pushHealingSkillEntry(entry, healingBd!.healingSkills, 'totalHealing');
        });
        extractPhase0(p.extBarrierStats?.totalBarrierDist).forEach((entry: any) => {
            pushHealingSkillEntry(entry, healingBd!.barrierSkills, 'totalBarrier');
        });

        const pushSkillDamageEntry = (entry: any) => {
            if (!entry?.id) return;
            const { name, icon } = resolveSkillMeta(entry);
            const key = canonicalSkillId(details, entry.id);
            if (!acc.skillDamageMap[key]) acc.skillDamageMap[key] = { name, icon, damage: 0, hits: 0, downContribution: 0 };
            if (acc.skillDamageMap[key].name.startsWith('Skill ') && !name.startsWith('Skill ')) acc.skillDamageMap[key].name = name;
            if (!acc.skillDamageMap[key].icon && icon) acc.skillDamageMap[key].icon = icon;
            acc.skillDamageMap[key].damage += Number(entry.totalDamage || 0);
            // `?? entry.hits`, and unguarded arithmetic was rendering "NaN hits".
            //
            // `targetDamageDist` rows carry no `connectedHits` -- axilog's
            // per-target damage split has no connected-hits column at all
            // (`per_target.by_skill` is crit/flank/hits/min/max/total) -- while
            // `totalDamageDist` rows do. One `undefined` poisons the whole
            // accumulator, and this was the only `+=` here without a guard.
            //
            // `hits` is the right fallback rather than 0: native `hits` counts
            // LANDED hits, which is precisely what EI calls `connectedHits`
            // (EI's own `hits` is the attempt count, native's `attempt_hits`).
            // So a per-target row's `hits` already IS the value this wants.
            acc.skillDamageMap[key].hits += Number(entry.connectedHits ?? entry.hits ?? 0);
            acc.skillDamageMap[key].downContribution += Number(entry.downContribution || 0);
        };
        const playerKey = identity.key;
        let playerBreakdown = acc.playerSkillBreakdownMap.get(playerKey);
        if (!playerBreakdown) {
            playerBreakdown = {
                key: playerKey,
                account: identity.accountLabel,
                displayName: identity.accountLabel,
                profession: playerProfession,
                professionList: [playerProfession],
                totalFightMs: 0,
                skills: new Map()
            };
            acc.playerSkillBreakdownMap.set(playerKey, playerBreakdown);
        }
        if (playerProfession && !playerBreakdown.professionList.includes(playerProfession)) {
            playerBreakdown.professionList.push(playerProfession);
        }
        playerBreakdown.totalFightMs += details.durationMS || 0;
        // Min/Max Hit come from enemy-target rows only. `totalDamageDist` also
        // counts hits on NPCs — lords, guards, siege, ambient critters — and a
        // crit on a critter can read 150k+, so a total row (the 'total' source,
        // or the supplement below) must not set them. The fallback is decided
        // per LOG: a player who only hit NPCs in a log with enemy targets has
        // no real max, but a log with no target rows at all (golem, PvE) keeps
        // the total rows' min/max.
        const targetHitRange = new Map<number, { min: number; max: number }>();
        p.targetDamageDist?.forEach((targetGroup: any) => {
            targetGroup?.forEach((list: any) => {
                list?.forEach((entry: any) => {
                    const id = Number(entry?.id);
                    if (!Number.isFinite(id)) return;
                    const range = targetHitRange.get(id) || { min: Infinity, max: 0 };
                    const entryMin = Number(entry?.min);
                    if (Number.isFinite(entryMin) && entryMin > 0) range.min = Math.min(range.min, entryMin);
                    range.max = Math.max(range.max, Number(entry?.max || 0));
                    targetHitRange.set(id, range);
                });
            });
        });
        const hasTargetRows = logHasTargetRows(details);
        const pushPlayerSkillEntry = (entry: any) => {
            if (!entry?.id) return;
            const { name, icon } = resolveSkillMeta(entry);
            const skillId = `s${canonicalSkillId(details, entry.id)}`;
            let skillEntry = playerBreakdown!.skills.get(skillId);
            if (!skillEntry) {
                skillEntry = { id: skillId, name, icon, damage: 0, downContribution: 0, hits: 0, casts: 0, min: Infinity, max: 0 };
                playerBreakdown!.skills.set(skillId, skillEntry);
            }
            if (skillEntry.name.startsWith('Skill ') && !name.startsWith('Skill ')) skillEntry.name = name;
            if (!skillEntry.icon && icon) skillEntry.icon = icon;
            skillEntry.damage += Number(entry.totalDamage || 0);
            skillEntry.downContribution += Number(entry.downContribution || 0);
            skillEntry.hits += Number(entry.hits || 0);
            const range = hasTargetRows ? targetHitRange.get(Number(entry.id)) : undefined;
            const entryMin = hasTargetRows ? Number(range?.min ?? Infinity) : Number(entry.min);
            if (Number.isFinite(entryMin) && entryMin > 0) {
                skillEntry.min = Math.min(skillEntry.min, entryMin);
            }
            skillEntry.max = Math.max(skillEntry.max, hasTargetRows ? Number(range?.max ?? 0) : Number(entry.max || 0));
        };
        if (skillDamageSource === 'total') {
            p.totalDamageDist?.forEach((list: any) => {
                list?.forEach((entry: any) => {
                    pushSkillDamageEntry(entry);
                    pushPlayerSkillEntry(entry);
                });
            });
        } else {
            const targetSkillTotals = new Map<number, { damage: number; hits: number; downContribution: number }>();
            p.targetDamageDist?.forEach((targetGroup: any) => {
                targetGroup?.forEach((list: any) => {
                    list?.forEach((entry: any) => {
                        const skillId = Number(entry?.id);
                        if (Number.isFinite(skillId)) {
                            const existing = targetSkillTotals.get(skillId) || { damage: 0, hits: 0, downContribution: 0 };
                            existing.damage += Number(entry?.totalDamage || 0);
                            existing.hits += Number(entry?.connectedHits || 0);
                            existing.downContribution += Number(entry?.downContribution || 0);
                            targetSkillTotals.set(skillId, existing);
                        }
                        pushSkillDamageEntry(entry);
                        pushPlayerSkillEntry(entry);
                    });
                });
            });
            const allowTotalSupplement = !details?.detailedWvW;
            if (allowTotalSupplement) {
                // Some logs under-report or omit entries in targetDamageDist; supplement from totalDamageDist.
                p.totalDamageDist?.forEach((list: any) => {
                    list?.forEach((entry: any) => {
                        const skillId = Number(entry?.id);
                        if (!Number.isFinite(skillId)) return;
                        const target = targetSkillTotals.get(skillId);
                        if (!target) {
                            pushSkillDamageEntry(entry);
                            pushPlayerSkillEntry(entry);
                            return;
                        }
                        const totalDamage = Number(entry?.totalDamage || 0);
                        const totalHits = Number(entry?.connectedHits || 0);
                        const totalDownContribution = Number(entry?.downContribution || 0);
                        const deltaDamage = totalDamage - Number(target.damage || 0);
                        const deltaHits = totalHits - Number(target.hits || 0);
                        const deltaDownContribution = totalDownContribution - Number(target.downContribution || 0);
                        if (deltaDamage <= 0 && deltaHits <= 0 && deltaDownContribution <= 0) return;
                        const reconciledEntry = {
                            ...entry,
                            totalDamage: Math.max(0, deltaDamage),
                            connectedHits: Math.max(0, deltaHits),
                            downContribution: Math.max(0, deltaDownContribution),
                            hits: 0,
                            min: 0,
                            max: 0
                        };
                        pushSkillDamageEntry(reconciledEntry);
                        pushPlayerSkillEntry(reconciledEntry);
                    });
                });
            }
        }
        // Inject cast counts from rotation data. A skill that was cast but
        // dealt no damage (weapon swap, utilities, heals, boon skills) gets a
        // zero-damage row of its own, so the breakdown lists every cast.
        if (Array.isArray(p.rotation)) {
            p.rotation.forEach((rot: any) => {
                if (!rot?.id) return;
                const count = rot.skills?.length || 0;
                if (count <= 0) return;
                const skillId = `s${canonicalSkillId(details, rot.id)}`;
                let skillEntry = playerBreakdown!.skills.get(skillId);
                if (!skillEntry) {
                    const { name, icon } = resolveSkillMeta(rot);
                    skillEntry = { id: skillId, name, icon, damage: 0, downContribution: 0, hits: 0, casts: 0, min: Infinity, max: 0 };
                    playerBreakdown!.skills.set(skillId, skillEntry);
                }
                skillEntry.casts += count;
            });
        }
        if (p.totalDamageTaken) {
            p.totalDamageTaken.forEach((list: any) => {
                list?.forEach((entry: any) => {
                    if (!entry?.id) return;
                    let name = `Skill ${entry.id}`;
                    const mapped = details.skillMap?.[`s${entry.id}`] || details.skillMap?.[`${entry.id}`];
                    let icon = mapped?.icon;
                    if (mapped?.name) name = mapped.name;
                    const buffMeta = resolveBuffMetaById(details.buffMap, entry.id);
                    if (name.startsWith('Skill ') && buffMeta?.name) {
                        name = buffMeta.name;
                        icon = buffMeta.icon || icon;
                    }
                    const incomingKey = canonicalSkillId(details, entry.id);
                    if (!acc.incomingSkillDamageMap[incomingKey]) acc.incomingSkillDamageMap[incomingKey] = { name, icon, damage: 0, hits: 0, playerDamage: 0, splitDamage: 0 };
                    if (!acc.incomingSkillDamageMap[incomingKey].name.startsWith('Skill ') || name.startsWith('Skill ')) acc.incomingSkillDamageMap[incomingKey].name = name;
                    if (!acc.incomingSkillDamageMap[incomingKey].icon && icon) acc.incomingSkillDamageMap[incomingKey].icon = icon;
                    acc.incomingSkillDamageMap[incomingKey].damage += entry.totalDamage;
                    acc.incomingSkillDamageMap[incomingKey].hits += entry.hits;
                    // axilog >= 1.13.1 refines `totalDamage` with `playerTotal`:
                    // the slice dealt by players and their minions, the rest
                    // being siege, guards and NPCs. It is a REFINEMENT, not a
                    // partition, so it is summed alongside `damage` rather than
                    // subtracted from it.
                    //
                    // `splitDamage` tracks the `totalDamage` of the rows that
                    // actually carried the field. Comparing it to `damage` is
                    // how a consumer tells "no player damage" (0 with full
                    // coverage) apart from "not measured" (a log parsed by an
                    // axilog that predates the field). Anything short of full
                    // coverage would silently understate the player total, so
                    // the UI hides the view rather than showing a wrong number.
                    if (typeof entry.playerTotal === 'number') {
                        acc.incomingSkillDamageMap[incomingKey].playerDamage += entry.playerTotal;
                        acc.incomingSkillDamageMap[incomingKey].splitDamage += entry.totalDamage;
                    }
                });
            });
        }

        // Aggregate outgoing damage modifiers
        if (p.damageModifiers) {
            for (const entry of p.damageModifiers) {
                const phase0 = entry.damageModifiers?.[0];
                if (!phase0) continue;
                const key = `d${entry.id}`;
                const existing = s.damageModTotals[key];
                if (existing) {
                    existing.damageGain += phase0.damageGain;
                    existing.hitCount += phase0.hitCount;
                    existing.totalHitCount += phase0.totalHitCount;
                    existing.totalDamage += phase0.totalDamage;
                } else {
                    s.damageModTotals[key] = {
                        damageGain: phase0.damageGain,
                        hitCount: phase0.hitCount,
                        totalHitCount: phase0.totalHitCount,
                        totalDamage: phase0.totalDamage,
                    };
                }
            }
        }

        // Aggregate incoming damage modifiers
        if (p.incomingDamageModifiers) {
            for (const entry of p.incomingDamageModifiers) {
                const phase0 = entry.damageModifiers?.[0];
                if (!phase0) continue;
                const key = `d${entry.id}`;
                const existing = s.incomingDamageModTotals[key];
                if (existing) {
                    existing.damageGain += phase0.damageGain;
                    existing.hitCount += phase0.hitCount;
                    existing.totalHitCount += phase0.totalHitCount;
                    existing.totalDamage += phase0.totalDamage;
                } else {
                    s.incomingDamageModTotals[key] = {
                        damageGain: phase0.damageGain,
                        hitCount: phase0.hitCount,
                        totalHitCount: phase0.totalHitCount,
                        totalDamage: phase0.totalDamage,
                    };
                }
            }
        }
    });

    targets.forEach((t: any) => {
        if (t?.isFake) return;
        const name = resolveProfessionLabel(t?.profession || t?.name || t?.id);
        if (!name) return;
        acc.enemyProfessionCounts[name] = (acc.enemyProfessionCounts[name] || 0) + 1;
    });

    // Conditions Logic
    // The key must be spelled exactly as `acc.playerStats` is keyed, so the
    // native entity is mapped onto the fields `getPlayerIdentity` reads:
    // EI's `name` is native's `character`, and EI's `profession` is native's
    // `elite_spec` (see `getEntityProfession`).
    const conditionResult = computeOutgoingConditions({
        details,
        getPlayerKey: (e: any) => getPlayerIdentity(
            { account: e?.account, name: e?.character, profession: getEntityProfession(e) },
            splitPlayersByClass
        ).key
    });
    const conditionIconMap = buildConditionIconMap(details.buffMap);
    Object.entries(conditionResult.playerConditions).forEach(([k, totals]) => {
        const ps = acc.playerStats.get(k);
        if (!ps) return;
        Object.entries(totals).forEach(([cName, v]) => {
            const ex = ps.outgoingConditions[cName] || { applications: 0, damage: 0, skills: {}, icon: v.icon };
            ex.applications += Number(v.applications || 0);
            ex.damage += Number(v.damage || 0);
            if (v.applicationsFromBuffs) ex.applicationsFromBuffs = (ex.applicationsFromBuffs || 0) + v.applicationsFromBuffs;
            if (v.applicationsFromBuffsActive) ex.applicationsFromBuffsActive = (ex.applicationsFromBuffsActive || 0) + v.applicationsFromBuffsActive;
            if (v.uptimeMs) ex.uptimeMs = (ex.uptimeMs || 0) + v.uptimeMs;
            Object.entries(v.skills || {}).forEach(([sn, sv]) => {
                const sk = ex.skills[sn] || { name: sv.name, hits: 0, damage: 0, icon: sv.icon };
                sk.hits += Number(sv.hits || 0);
                sk.damage += Number(sv.damage || 0);
                if (!sk.icon && sv.icon) sk.icon = sv.icon;
                ex.skills[sn] = sk;
            });
            if (!ex.icon && v.icon) ex.icon = v.icon;
            ps.outgoingConditions[cName] = ex;
        });
    });
    Object.entries(conditionResult.summary).forEach(([cName, v]) => {
        const ex = acc.outgoingCondiTotals[cName] || { name: v.name || cName, icon: v.icon, applications: 0, damage: 0 };
        ex.applications += Number(v.applications || 0);
        ex.damage += Number(v.damage || 0);
        if (v.applicationsFromBuffs) ex.applicationsFromBuffs = (ex.applicationsFromBuffs || 0) + v.applicationsFromBuffs;
        if (v.applicationsFromBuffsActive) ex.applicationsFromBuffsActive = (ex.applicationsFromBuffsActive || 0) + v.applicationsFromBuffsActive;
        if (v.uptimeMs) ex.uptimeMs = (ex.uptimeMs || 0) + v.uptimeMs;
        if (!ex.icon && v.icon) ex.icon = v.icon;
        acc.outgoingCondiTotals[cName] = ex;
    });

    // Incoming conditions, from `blocks.damage.by_entity[].by_skill_taken`.
    //
    // The EI path this replaces decided whether an entry WAS a condition by
    // tokenizing the skill name, so any strike skill named after a condition
    // was counted as incoming condition damage. On the reference fixture that
    // was not a rounding error: `Burning Speed`, an Elementalist strike skill,
    // contributed 74000 of the squad's 87397 reported incoming Burning
    // "condition" damage -- 85% of the number. `Bleeding Edge` added 155 to
    // Bleeding the same way. Native decides membership by
    // `catalogs.buffs[id].kind === 'condition'`, so those are gone and the
    // incoming condition-damage figures drop accordingly.
    //
    // Applications read `outcomes.attempt_hits`, not native `hits`: EI's
    // `hits` counted attempts including invulned/blocked/evaded, and native
    // splits the two.
    for (const entity of squadEntities(details.native)) {
        const key = getPlayerIdentity(
            { account: entity?.account, name: entity?.character, profession: getEntityProfession(entity) },
            splitPlayersByClass
        ).key;
        const ps = acc.playerStats.get(key);
        if (!ps) continue;
        for (const row of getEntityConditionDamageTakenRows(details, entity.id)) {
            const finalName = row.conditionName;
            // Native `catalogs.buffs` carries no icon field, so these come from
            // DEFAULT_CONDITION_ICONS -- which is where every icon the EI path
            // produced came from too. `conditionIconMap` returns an EMPTY map
            // when built from no buffMap, so it must not be consulted here.
            const conditionIcon = getDefaultConditionIcon(finalName);
            // For condition damage the skill IS the buff, so the per-skill
            // breakdown carries exactly one row, named after the condition.
            const sName = finalName;
            const hits = row.attemptHits;
            const dmg = row.damage;

            const summ = acc.incomingCondiTotals[finalName] || { name: finalName, icon: conditionIcon, applications: 0, damage: 0 };
            summ.applications += Number.isFinite(hits) ? hits : 0;
            summ.damage += Number.isFinite(dmg) ? dmg : 0;
            if (!summ.icon && conditionIcon) summ.icon = conditionIcon;
            acc.incomingCondiTotals[finalName] = summ;

            const pEntry = ps.incomingConditions[finalName] || { applications: 0, damage: 0, skills: {}, icon: conditionIcon };
            pEntry.applications += Number.isFinite(hits) ? hits : 0;
            pEntry.damage += Number.isFinite(dmg) ? dmg : 0;
            const skEntry = pEntry.skills[sName] || { name: sName, hits: 0, damage: 0, icon: conditionIcon };
            skEntry.hits += Number.isFinite(hits) ? hits : 0;
            skEntry.damage += Number.isFinite(dmg) ? dmg : 0;
            if (!skEntry.icon && conditionIcon) skEntry.icon = conditionIcon;
            pEntry.skills[sName] = skEntry;
            if (!pEntry.icon && conditionIcon) pEntry.icon = conditionIcon;
            ps.incomingConditions[finalName] = pEntry;
        }
    }

    const mitigationSource = (details as any).player_damage_mitigation || (details as any).playerDamageMitigation;
    const hasMitigationSource = mitigationSource && typeof mitigationSource === 'object' && Object.keys(mitigationSource).length > 0;
    if (hasMitigationSource) {
        Object.entries(mitigationSource).forEach(([rawKey, skillMap]) => {
            if (!skillMap || typeof skillMap !== 'object') return;
            const base = parseMitigationKey(rawKey);
            const identity = getMitigationIdentity(base.account, base.profession, splitPlayersByClass);
            const row = ensureMitigationRow(acc.damageMitigationPlayersMap, identity.key, { ...base, account: identity.accountLabel, profession: identity.profession });
            Object.values(skillMap as any).forEach((entry: any) => {
                const avoided = readNumber(entry?.avoided_damage ?? entry?.avoidedDamage);
                if (avoided <= 0) return;
                addMitigationTotals(row.mitigationTotals, entry);
            });
        });
    }
    const mitigationMinionSource = (details as any).player_minion_damage_mitigation || (details as any).playerMinionDamageMitigation;
    const hasMitigationMinionSource = mitigationMinionSource && typeof mitigationMinionSource === 'object' && Object.keys(mitigationMinionSource).length > 0;
    if (hasMitigationMinionSource) {
        Object.entries(mitigationMinionSource).forEach(([rawKey, minionMap]) => {
            if (!minionMap || typeof minionMap !== 'object') return;
            const base = parseMitigationKey(rawKey);
            const identity = getMitigationIdentity(base.account, base.profession, splitPlayersByClass);
            Object.entries(minionMap as any).forEach(([minionName, skillMap]) => {
                if (!skillMap || typeof skillMap !== 'object') return;
                const rowKey = `${identity.key}::${minionName}`;
                const row = ensureMitigationMinionRow(acc.damageMitigationMinionsMap, rowKey, {
                    ...base,
                    account: identity.accountLabel,
                    profession: identity.profession,
                    minion: String(minionName || 'Unknown')
                });
                Object.values(skillMap as any).forEach((entry: any) => {
                    addMitigationTotals(row.mitigationTotals, entry);
                });
            });
        });
    }

    if (!hasMitigationSource || !hasMitigationMinionSource) {

        if (!hasMitigationSource) {
            squadPlayers.forEach((player: any) => {
                const entries = player?.totalDamageTaken || [];
                if (!Array.isArray(entries) || entries.length === 0) return;
                const identity = getPlayerIdentity(player, splitPlayersByClass);
                const base = {
                    account: identity.accountLabel,
                    name: player.name || identity.accountLabel,
                    profession: identity.profession
                };
                ensureMitigationRow(acc.damageMitigationPlayersMap, identity.key, base);
                const list = Array.isArray(entries) ? entries[0] : null;
                list?.forEach((entry: any) => {
                    if (!entry?.id) return;
                    const blocked = readNumber(entry.blocked);
                    const evaded = readNumber(entry.evaded);
                    const glanced = readNumber(entry.glance ?? entry.glanced);
                    const missed = readNumber(entry.missed);
                    const invulned = readNumber(entry.invulned);
                    const interrupted = readNumber(entry.interrupted);
                    const skillHits = readNumber(entry.hits ?? entry.connectedHits);
                    const skillId = Number(entry.id);
                    updateCumulativeCounts(
                        acc.mitigationCumulativeCounts,
                        `${identity.key}::${skillId}`,
                        {
                            totalHits: skillHits,
                            blocked,
                            evaded,
                            glanced,
                            missed,
                            invulned,
                            interrupted,
                            totalMitigation: 0,
                            minMitigation: 0
                        }
                    );
                });
            });
        }

        if (!hasMitigationMinionSource) {
            squadPlayers.forEach((player: any) => {
                const minions = player?.minions || [];
                if (!Array.isArray(minions) || minions.length === 0) return;
                const identity = getPlayerIdentity(player, splitPlayersByClass);
                const base = {
                    account: identity.accountLabel,
                    name: player.name || identity.accountLabel,
                    profession: identity.profession
                };
                minions.forEach((minion: any) => {
                    const minionEntries = minion?.totalDamageTakenDist || [];
                    if (!Array.isArray(minionEntries) || minionEntries.length === 0) return;
                    let minionName = String(minion?.name || 'Unknown').replace(/^Juvenile\s+/i, '') || 'Unknown';
                    if (minionName.toUpperCase().includes('UNKNOWN')) minionName = 'Unknown';
                    const rowKey = `${identity.key}::${minionName}`;
                    ensureMitigationMinionRow(acc.damageMitigationMinionsMap, rowKey, { ...base, minion: minionName });
                    const list = Array.isArray(minionEntries) ? minionEntries[0] : null;
                    list?.forEach((entry: any) => {
                        if (!entry?.id) return;
                        const blocked = readNumber(entry.blocked);
                        const evaded = readNumber(entry.evaded);
                        const glanced = readNumber(entry.glance ?? entry.glanced);
                        const missed = readNumber(entry.missed);
                        const invulned = readNumber(entry.invulned);
                        const interrupted = readNumber(entry.interrupted);
                        const skillHits = readNumber(entry.hits ?? entry.connectedHits);
                        const skillId = Number(entry.id);
                        updateCumulativeCounts(
                            acc.mitigationMinionCumulativeCounts,
                            `${rowKey}::${skillId}`,
                            {
                                totalHits: skillHits,
                                blocked,
                                evaded,
                                glanced,
                                missed,
                                invulned,
                                interrupted,
                                totalMitigation: 0,
                                minMitigation: 0
                            }
                        );
                    });
                });
            });
        }
    }
};

// --- Post-loop finalization ---

const recomputeMitigationTotals = (
    rows: Map<string, DamageMitigationRow>,
    cumulative: Map<string, DamageMitigationTotals>,
    globalEnemySkillStats: Map<number, { totalDamage: number; connectedHits: number; minTotal: number; minCount: number }>
) => {
    const aggregate = new Map<string, DamageMitigationTotals>();
    const ensureAggregate = (key: string) => {
        let bucket = aggregate.get(key);
        if (!bucket) {
            bucket = createMitigationTotals();
            aggregate.set(key, bucket);
        }
        return bucket;
    };
    cumulative.forEach((counts, key) => {
        const splitIndex = key.lastIndexOf('::');
        const rowKey = splitIndex > -1 ? key.slice(0, splitIndex) : key;
        const skillId = splitIndex > -1 ? Number(key.slice(splitIndex + 2)) : Number.NaN;
        const enemy = Number.isFinite(skillId) ? resolveGlobalEnemyStats(globalEnemySkillStats, skillId) : { hasSkill: false, avg: 0, min: 0, hits: 0 };
        if (!enemy.hasSkill || enemy.hits <= 0) return;
        const avg = enemy.avg;
        const min = enemy.min;
        const avoid = counts.glanced * avg / 2 + (counts.blocked + counts.evaded + counts.missed + counts.invulned + counts.interrupted) * avg;
        const avoidMin = counts.glanced * min / 2 + (counts.blocked + counts.evaded + counts.missed + counts.invulned + counts.interrupted) * min;
        if (avoid <= 0) return;
        const bucket = ensureAggregate(rowKey);
        bucket.totalHits += counts.totalHits;
        bucket.blocked += counts.blocked;
        bucket.evaded += counts.evaded;
        bucket.glanced += counts.glanced;
        bucket.missed += counts.missed;
        bucket.invulned += counts.invulned;
        bucket.interrupted += counts.interrupted;
        bucket.totalMitigation += avoid;
        bucket.minMitigation += avoidMin;
    });
    rows.forEach((row, rowKey) => {
        const totals = aggregate.get(rowKey) || createMitigationTotals();
        row.mitigationTotals.totalHits = totals.totalHits;
        row.mitigationTotals.blocked = totals.blocked;
        row.mitigationTotals.evaded = totals.evaded;
        row.mitigationTotals.glanced = totals.glanced;
        row.mitigationTotals.missed = totals.missed;
        row.mitigationTotals.invulned = totals.invulned;
        row.mitigationTotals.interrupted = totals.interrupted;
        row.mitigationTotals.totalMitigation = totals.totalMitigation;
        row.mitigationTotals.minMitigation = totals.minMitigation;
    });
};

export const finalizePlayerAggregation = (acc: PlayerAggregationAccumulators) => {
    recomputeMitigationTotals(acc.damageMitigationPlayersMap, acc.mitigationCumulativeCounts, acc.globalEnemySkillStats);
    recomputeMitigationTotals(acc.damageMitigationMinionsMap, acc.mitigationMinionCumulativeCounts, acc.globalEnemySkillStats);
};

// --- Main entry point (refactored to use extracted functions) ---

export const computePlayerAggregation = ({
    validLogs,
    method,
    skillDamageSource,
    splitPlayersByClass,
}: {
    validLogs: any[];
    method: DisruptionMethod;
    skillDamageSource: string;
    splitPlayersByClass: boolean;
}) => {
    const acc = createPlayerAggregationAccumulators();
    const options: PlayerAggregationOptions = { method, skillDamageSource, splitPlayersByClass };

    // Precompute global enemy stats (cross-log, needed before main loop)
    for (const log of validLogs) {
        precomputeGlobalEnemySkillStats(log, acc);
    }

    // Main per-log ingestion
    for (const log of validLogs) {
        ingestLogPlayerData(log, acc, options);
    }

    // Post-loop processing (recomputeMitigationTotals etc.)
    finalizePlayerAggregation(acc);

    return {
        playerStats: acc.playerStats,
        skillDamageMap: acc.skillDamageMap,
        incomingSkillDamageMap: acc.incomingSkillDamageMap,
        playerSkillBreakdownMap: acc.playerSkillBreakdownMap,
        healingBreakdownMap: acc.healingBreakdownMap,
        outgoingCondiTotals: acc.outgoingCondiTotals,
        incomingCondiTotals: acc.incomingCondiTotals,
        enemyProfessionCounts: acc.enemyProfessionCounts,
        specialBuffMeta: acc.specialBuffMeta,
        specialBuffAgg: acc.specialBuffAgg,
        specialBuffOutputAgg: acc.specialBuffOutputAgg,
        damageMitigationPlayersMap: acc.damageMitigationPlayersMap,
        damageMitigationMinionsMap: acc.damageMitigationMinionsMap,
        mitigationCumulativeCounts: acc.mitigationCumulativeCounts,
        mitigationMinionCumulativeCounts: acc.mitigationMinionCumulativeCounts,
        wins: acc.wins,
        losses: acc.losses,
        totalSquadSizeAccum: acc.totalSquadSizeAccum,
        totalEnemiesAccum: acc.totalEnemiesAccum,
        totalSquadDeaths: acc.totalSquadDeaths,
        totalSquadKills: acc.totalSquadKills,
        totalEnemyDeaths: acc.totalEnemyDeaths,
        totalEnemyKills: acc.totalEnemyKills,
        totalSquadDowns: acc.totalSquadDowns,
        totalEnemyDowns: acc.totalEnemyDowns,
    };
};

export {
    mergePlayerAggregationAccumulators,
    PLAYER_STATS_MERGE_RULES,
    deepSumInto,
    type MergeRule,
} from '../../../packages/bridge-metrics/src/mergePlayerAggregation';
