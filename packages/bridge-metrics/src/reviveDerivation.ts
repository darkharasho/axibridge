import { classifyResurrectSkill, type ResurrectKind } from './resurrectCatalog';
import { normalizeAccountName } from './playerIdentity';
import { squadEntities, getEntityProfession, type NativeEntityLike, type NativeRevive } from './nativeRoster';
import { getEntityCasts, getSkillInfo, type NativeCast } from './nativeSkills';

/*
 * Unit 11a: everything here reads the native report. Down/dead intervals come
 * from `blocks.replay.by_entity[id].{down,dead}` (the interval half of the
 * replay block, computed on every parse — EI's `combatReplayData.down/dead`),
 * casts from `blocks.rotation` (EI's `rotation[].skills[]`), skill names and
 * icons from `catalogs.skills` (EI's `skillMap`), and the roster is the native
 * squad (EI's `players[]` minus `notInSquad`). The pre-migration EI copy is
 * src/test/legacy/reviveDerivationEi.ts.
 */

/**
 * A down interval that ended in a stand-up rather than a death.
 *
 * This is the atomic unit of revive tracking and it is ground truth from the
 * log: it depends on no attribution heuristic. `support[0].resurrects`, by
 * contrast, is a count of hand-resurrect CHANNEL STARTS — attempts, not
 * pickups — which is the defect this module exists to correct.
 */
export interface Recovery {
    playerKey: string;
    playerIndex: number;
    downStart: number;
    standUpAt: number;
}

/**
 * A death is recorded as a `dead` interval starting where the `down` interval
 * ended. Allow a small slop for ordering jitter between the two event streams.
 */
export const DEATH_MATCH_TOLERANCE_MS = 250;

const intervals = (value: unknown): number[][] =>
    Array.isArray(value) ? value.filter((entry) => Array.isArray(entry) && entry.length >= 2) : [];

/** One entity's down and dead intervals (encounter-relative ms). */
export interface LifeIntervals {
    down: unknown;
    dead: unknown;
}

const replayRowOf = (details: any, entityId: number): any =>
    details?.native?.blocks?.replay?.by_entity?.[String(entityId)] ?? null;

/** The entity's down/dead intervals, or null when the replay block has no row for it. */
export const getEntityLifeIntervals = (details: any, entityId: number): LifeIntervals | null => {
    const row = replayRowOf(details, entityId);
    if (!row) return null;
    return { down: row.down, dead: row.dead };
};

/**
 * True when this entity's data can support revive derivation at all.
 *
 * Requires BOTH life intervals (for recoveries) and rotation casts (for
 * attribution). Logs without the rotation casts or the replay row, and logs
 * cached before this feature shipped, have neither — for those, completed
 * revives must be reported as null, never as zero.
 */
export const hasReviveData = (details: any, entityId: number): boolean => {
    const life = getEntityLifeIntervals(details, entityId);
    return Array.isArray(life?.down) && Array.isArray(life?.dead) && getEntityCasts(details, entityId) !== null;
};

export const deriveRecoveries = (life: LifeIntervals | null, playerKey: string, playerIndex: number): Recovery[] => {
    const down = intervals(life?.down);
    const dead = intervals(life?.dead);
    const recoveries: Recovery[] = [];

    for (const [downStart, downEnd] of down) {
        const diedHere = dead.some(([deadStart]) => Math.abs(deadStart - downEnd) <= DEATH_MATCH_TOLERANCE_MS);
        if (diedHere) continue;
        recoveries.push({ playerKey, playerIndex, downStart, standUpAt: downEnd });
    }

    return recoveries;
};

export interface ResurrectCast {
    playerKey: string;
    playerIndex: number;
    skillId: number;
    skillName: string;
    kind: ResurrectKind;
    /** Skill icon URL from the log's own skill map, or null when it carries none. */
    skillIcon: string | null;
    start: number;
    end: number;
}

/**
 * One cast per native rotation entry (EI grouped every cast of one skill into a
 * single rotation entry with a `skills[]` array; native lists casts one by one).
 * Casts are taken grouped by skill id in first-cast order, then in time —
 * EI's rotation order — so equal-time attribution ties resolve as they did.
 *
 * Channelled resurrects use their real cast duration. Utilities use their
 * catalogued window instead: a banner is planted in an instant but keeps
 * reviving for its lifetime, so the cast duration is not the credit window.
 *
 * Skill names (for the name-matched utilities) and icons come from the native
 * skill catalog; an id the catalog does not know has neither.
 */
export const extractResurrectCasts = (
    details: any,
    nativeCasts: NativeCast[] | null,
    playerKey: string,
    playerIndex: number,
): ResurrectCast[] => {
    const bySkill = new Map<number, NativeCast[]>();
    for (const cast of Array.isArray(nativeCasts) ? nativeCasts : []) {
        if (!cast?.skillId) continue;
        (bySkill.get(cast.skillId) ?? bySkill.set(cast.skillId, []).get(cast.skillId)!).push(cast);
    }
    const casts: ResurrectCast[] = [];

    for (const [skillId, instances] of bySkill) {
        const info = getSkillInfo(details, skillId);
        const known = info.known ? { [`s${skillId}`]: { name: info.name } } : {};
        const skill = classifyResurrectSkill(skillId, known);
        if (!skill) continue;
        const icon = info.known ? getSkillInfo(details, skill.id).icon : null;

        for (const instance of instances) {
            const start = Number(instance.castTimeMs);
            if (!Number.isFinite(start)) continue;
            const duration = Number(instance.durationMs) || 0;
            const end = skill.kind === 'utility' ? start + skill.windowMs : start + duration;
            casts.push({
                playerKey, playerIndex,
                skillId: skill.id, skillName: skill.name, kind: skill.kind,
                skillIcon: icon,
                start, end,
            });
        }
    }

    return casts;
};

export interface AttributionOptions {
    /**
     * Optional proximity gate for ground-placed utilities. Omitted means
     * window-only attribution. Implementations must use the last known position
     * sample and never interpolate across a gap: a missing position sample
     * means the entity was stationary, not that it moved.
     *
     * NO PRODUCTION CALLER PASSES THIS TODAY. Utility attribution is therefore
     * time-window-only: a Battle Standard planted anywhere on the map is
     * credited with every squad stand-up inside its window, and one long-window
     * utility can be credited with several. That is the mechanism behind the
     * revives-per-cast figures above 1 in the spec's validation table, and the
     * Revives section carries a matching caveat. It is a known limitation of the
     * heuristic, not a defect in it; this option is the extension point.
     */
    isWithinRadius?: (casterIndex: number, revivedIndex: number, atMs: number) => boolean;
    /**
     * Overrides `reviveeEntityKey` for building the key each squad entity is
     * tracked under. A caller that keys its own player map differently (e.g.
     * `computePlayerAggregation`'s account-or-`account::profession` identity)
     * passes its own function here rather than reconciling two separate key
     * conventions after the fact.
     */
    playerKey?: (entity: NativeEntityLike) => string;
    /**
     * Exact hand channels from axilog's native `revives` list, already mapped
     * to player keys and encounter-relative ms (see {@link readNativeHandChannels}).
     * When given, the hand step uses ONLY channels whose target is the
     * recovered player, instead of any hand cast that covers the stand-up.
     * Omitted or null means the time-window heuristic, exactly as before.
     */
    handChannels?: HandChannel[] | null;
}

/** One hand resurrect channel with a known reviver and target. */
export interface HandChannel {
    reviverKey: string;
    reviverIndex: number;
    targetKey: string;
    start: number;
    end: number;
}

/** The hand resurrect skill every native `revives` entry is a channel of. */
export const HAND_RESURRECT_SKILL_ID = 1066;

/**
 * Slack around the stand-up for a native channel, matching axilog's own
 * `completed` window (`[start_ms, end_ms + 250]`) and covering ordering jitter
 * between the cast-end and life-state rows.
 */
export const HAND_CHANNEL_TOLERANCE_MS = 250;

const PLAYER_ROLES = new Set(['squad', 'friendly_player']);

/** One squad entity on the revive roster, at its position in the squad. */
export interface ReviveRosterEntry {
    entity: NativeEntityLike & { instid?: number };
    index: number;
}

/**
 * Map axilog's native `revives` (1.22.0+) onto the roster's player keys.
 *
 * Returns null — meaning "use the heuristic" — unless at least one entry has
 * a target and both its reviver and target are players (`squad` or
 * `friendly_player`). That covers logs without the list, and older logs
 * (before arcdps's 2026-05 cast change) where every `target` is null. Enemy
 * players' channels are dropped.
 *
 * Entities join to the roster by entity id, then by account (as the EI
 * version joined `instid` -> `instanceID`, then account). A usable channel
 * whose reviver or target is not on the roster (a pug) cannot be credited and
 * is dropped too. Times are rebased from EVTC absolute ms onto the
 * encounter-relative base the down intervals use.
 */
export const readNativeHandChannels = (
    details: any,
    roster: ReviveRosterEntry[],
    keyFor: (entity: NativeEntityLike) => string,
): HandChannel[] | null => {
    const native = details?.native;
    const revives: NativeRevive[] = Array.isArray(native?.revives) ? native.revives : [];
    if (revives.length === 0) return null;

    const entities: NativeEntityLike[] = Array.isArray(native?.entities) ? native.entities : [];
    const entityById = new Map<number, NativeEntityLike & { instid?: number }>();
    for (const entity of entities) {
        if (typeof entity?.id === 'number') entityById.set(entity.id, entity);
    }
    const isPlayer = (id: number | null | undefined) =>
        typeof id === 'number' && PLAYER_ROLES.has(String(entityById.get(id)?.role));

    const usable = revives.filter((entry) =>
        entry && isPlayer(entry.reviver) && isPlayer(entry.target)
        && Number.isFinite(Number(entry.start_ms)) && Number.isFinite(Number(entry.end_ms)));
    if (usable.length === 0) return null;

    const byInstid = new Map<number, ReviveRosterEntry>();
    const byAccount = new Map<string, ReviveRosterEntry>();
    for (const entry of roster) {
        const instid = Number(entry.entity?.instid);
        if (Number.isFinite(instid) && !byInstid.has(instid)) byInstid.set(instid, entry);
        const account = typeof entry.entity?.account === 'string' ? normalizeAccountName(entry.entity.account.trim()) : '';
        if (account && !byAccount.has(account)) byAccount.set(account, entry);
    }
    const rosterFor = (id: number) => {
        const entity = entityById.get(id);
        const instid = Number(entity?.instid);
        if (Number.isFinite(instid) && byInstid.has(instid)) return byInstid.get(instid)!;
        const account = typeof entity?.account === 'string' ? normalizeAccountName(entity.account.trim()) : '';
        return account ? byAccount.get(account) ?? null : null;
    };

    const origin = Number(native?.encounter?.log_start_ms ?? 0) || 0;
    const channels: HandChannel[] = [];
    for (const entry of usable) {
        const reviver = rosterFor(entry.reviver);
        const target = rosterFor(entry.target as number);
        if (!reviver || !target) continue;
        channels.push({
            reviverKey: keyFor(reviver.entity),
            reviverIndex: reviver.index,
            targetKey: keyFor(target.entity),
            start: Number(entry.start_ms) - origin,
            end: Number(entry.end_ms) - origin,
        });
    }
    return channels;
};

export interface Attribution {
    recovery: Recovery;
    kind: 'hand' | 'utility' | 'self' | 'unattributed';
    primaryKey: string | null;
    skillId: number | null;
    assistKeys: string[];
}

const covers = (cast: ResurrectCast, atMs: number) => cast.start <= atMs && cast.end >= atMs;

/**
 * Resolve one recovery through the attribution ladder: hand, then utility, then
 * self, then unattributed.
 *
 * Unattributed is a REPORTED outcome, not a dropped one. Its rate is how we
 * measure whether this heuristic is trustworthy, and it is displayed in the UI.
 */
export const attributeRecovery = (
    recovery: Recovery,
    casts: ResurrectCast[],
    opts: AttributionOptions = {}
): Attribution => {
    const at = recovery.standUpAt;
    const base = { recovery, assistKeys: [] as string[] };

    if (opts.handChannels) {
        // Exact pairing: only channels on THIS player, covering the stand-up.
        const hands = opts.handChannels.filter((channel) =>
            channel.targetKey === recovery.playerKey
            && channel.reviverKey !== recovery.playerKey
            && channel.start - HAND_CHANNEL_TOLERANCE_MS <= at
            && channel.end + HAND_CHANNEL_TOLERANCE_MS >= at);
        if (hands.length > 0) {
            const overlap = (channel: HandChannel) =>
                Math.min(channel.end, at) - Math.max(channel.start, recovery.downStart);
            const sorted = [...hands].sort((a, b) => (overlap(b) - overlap(a)) || (a.start - b.start));
            const [primary, ...assists] = sorted;
            return {
                ...base,
                kind: 'hand',
                primaryKey: primary.reviverKey,
                skillId: HAND_RESURRECT_SKILL_ID,
                assistKeys: assists.map((channel) => channel.reviverKey),
            };
        }
    } else {
        const hands = casts.filter((cast) =>
            cast.kind === 'hand' && cast.playerKey !== recovery.playerKey && covers(cast, at));

        if (hands.length > 0) {
            // Every candidate covers the stand-up; the one that channelled longest
            // over this down did the work. Earliest start breaks a tie.
            const overlap = (cast: ResurrectCast) =>
                Math.min(cast.end, at) - Math.max(cast.start, recovery.downStart);
            const sorted = [...hands].sort((a, b) => (overlap(b) - overlap(a)) || (a.start - b.start));
            const [primary, ...assists] = sorted;
            return {
                ...base,
                kind: 'hand',
                primaryKey: primary.playerKey,
                skillId: primary.skillId,
                assistKeys: assists.map((cast) => cast.playerKey),
            };
        }
    }

    const utilities = casts.filter((cast) =>
        cast.kind === 'utility'
        && covers(cast, at)
        && (!opts.isWithinRadius || opts.isWithinRadius(cast.playerIndex, recovery.playerIndex, at)));

    if (utilities.length > 0) {
        // Most recent activation wins: it is the one that plausibly did it.
        const primary = utilities.reduce((best, cast) => (cast.start > best.start ? cast : best));
        return { ...base, kind: 'utility', primaryKey: primary.playerKey, skillId: primary.skillId };
    }

    const self = casts.find((cast) =>
        cast.kind === 'self' && cast.playerKey === recovery.playerKey && covers(cast, at));
    if (self) {
        return { ...base, kind: 'self', primaryKey: self.playerKey, skillId: self.skillId };
    }

    return { ...base, kind: 'unattributed', primaryKey: null, skillId: null };
};

export const ILLUSION_OF_LIFE_ID = 10244;

export interface RevivePlayerCounts {
    attempts: number;
    attemptTimeMs: number;
    handRevives: number;
    utilityCasts: number;
    utilityRevives: number;
    selfRevives: number;
    assists: number;
}

/**
 * Per-utility tally. `byCaster` holds BOTH casts and revives, keyed by caster,
 * because a per-caster breakdown that carried revives alone could not show
 * revives per cast — and a caster who cast without ever landing one would
 * vanish from the breakdown entirely while still counting toward the total.
 */
export interface ReviveUtilityTally {
    name: string;
    icon: string | null;
    casts: number;
    revives: number;
    byCaster: Map<string, { casts: number; revives: number }>;
}

export interface ReviveLogSummary {
    hasData: boolean;
    downs: number;
    recovered: number;
    died: number;
    byKind: Record<'hand' | 'utility' | 'self' | 'unattributed', number>;
    players: Map<string, RevivePlayerCounts>;
    utilities: Map<number, ReviveUtilityTally>;
    /** `entityId` is the revived squad entity (its replay row holds the later downs). */
    iolRevives: Array<{ playerKey: string; playerIndex: number; entityId: number; at: number }>;
}

const emptyCounts = (): RevivePlayerCounts => ({
    attempts: 0, attemptTimeMs: 0, handRevives: 0,
    utilityCasts: 0, utilityRevives: 0, selfRevives: 0, assists: 0,
});

/**
 * The single source of truth for how a player is keyed across revive
 * derivation, the renderer accumulator (Task 7), and the aggregation layer
 * (Task 9). Exported so every consumer builds and splits the same string
 * instead of keeping its own private copy of this convention.
 *
 * Takes any `{ account, name, profession }` row (an EI-shaped player or a
 * display row). {@link reviveeEntityKey} builds the same string from a native
 * entity.
 */
export const reviveePlayerKey = (player: any): string =>
    `${player?.account || player?.name || 'Unknown'}|${player?.profession || 'Unknown'}`;

/**
 * `reviveePlayerKey` for a native entity: account, else character name, then
 * the elite spec (EI's `profession` is the elite spec, not the base class).
 */
export const reviveeEntityKey = (entity: NativeEntityLike | null | undefined): string =>
    reviveePlayerKey({ account: entity?.account, name: entity?.character, profession: getEntityProfession(entity) });

export const deriveReviveLogSummary = (details: any, opts: AttributionOptions = {}): ReviveLogSummary => {
    const summary: ReviveLogSummary = {
        hasData: false, downs: 0, recovered: 0, died: 0,
        byKind: { hand: 0, utility: 0, self: 0, unattributed: 0 },
        players: new Map(), utilities: new Map(), iolRevives: [],
    };

    const roster: ReviveRosterEntry[] = squadEntities(details?.native ?? {})
        .map((entity, index) => ({ entity, index }));
    if (roster.length === 0) return summary;

    summary.hasData = roster.some(({ entity }) => hasReviveData(details, entity.id));
    if (!summary.hasData) return summary;

    const keyFor = opts.playerKey || reviveeEntityKey;

    const counts = (key: string) => {
        let entry = summary.players.get(key);
        if (!entry) { entry = emptyCounts(); summary.players.set(key, entry); }
        return entry;
    };

    const utilityTally = (skillId: number, name: string, icon: string | null): ReviveUtilityTally => {
        let utility = summary.utilities.get(skillId);
        if (!utility) {
            utility = { name, icon, casts: 0, revives: 0, byCaster: new Map() };
            summary.utilities.set(skillId, utility);
        }
        return utility;
    };

    const casterTally = (utility: ReviveUtilityTally, casterKey: string) => {
        let entry = utility.byCaster.get(casterKey);
        if (!entry) { entry = { casts: 0, revives: 0 }; utility.byCaster.set(casterKey, entry); }
        return entry;
    };

    const allCasts: ResurrectCast[] = [];
    const allRecoveries: Recovery[] = [];

    const entityIdAt: number[] = [];
    for (const { entity, index } of roster) {
        entityIdAt[index] = entity.id;
        const key = keyFor(entity);
        counts(key);

        const casts = extractResurrectCasts(details, getEntityCasts(details, entity.id), key, index);
        allCasts.push(...casts);

        for (const cast of casts) {
            const entry = counts(key);
            if (cast.kind === 'hand') {
                entry.attempts += 1;
                entry.attemptTimeMs += Math.max(0, cast.end - cast.start);
            } else if (cast.kind === 'utility') {
                entry.utilityCasts += 1;
                const utility = utilityTally(cast.skillId, cast.skillName, cast.skillIcon);
                utility.casts += 1;
                casterTally(utility, key).casts += 1;
            }
        }

        const life = getEntityLifeIntervals(details, entity.id);
        const downCount = Array.isArray(life?.down) ? (life!.down as unknown[]).length : 0;
        summary.downs += downCount;
        allRecoveries.push(...deriveRecoveries(life, key, index));
    }

    summary.recovered = allRecoveries.length;
    summary.died = summary.downs - summary.recovered;

    // Exact hand pairing when axilog reports targeted channels; otherwise the
    // heuristic. A caller-supplied `handChannels` wins.
    const attributionOpts: AttributionOptions = opts.handChannels !== undefined
        ? opts
        : { ...opts, handChannels: readNativeHandChannels(details, roster, keyFor) };

    for (const recovery of allRecoveries) {
        const attribution = attributeRecovery(recovery, allCasts, attributionOpts);
        summary.byKind[attribution.kind] += 1;

        if (attribution.primaryKey) {
            const entry = counts(attribution.primaryKey);
            if (attribution.kind === 'hand') entry.handRevives += 1;
            if (attribution.kind === 'self') entry.selfRevives += 1;
            if (attribution.kind === 'utility') {
                entry.utilityRevives += 1;
                const utility = summary.utilities.get(attribution.skillId!);
                if (utility) {
                    utility.revives += 1;
                    casterTally(utility, attribution.primaryKey).revives += 1;
                }
                if (attribution.skillId === ILLUSION_OF_LIFE_ID) {
                    summary.iolRevives.push({
                        playerKey: recovery.playerKey,
                        playerIndex: recovery.playerIndex,
                        entityId: entityIdAt[recovery.playerIndex],
                        at: recovery.standUpAt,
                    });
                }
            }
        }

        for (const assistKey of attribution.assistKeys) counts(assistKey).assists += 1;
    }

    return summary;
};

/**
 * "Allies Revived": how many times a downed squad member was picked back up by
 * another player — a hand revive or a revive skill — under the same
 * attribution the Revives page uses. Self-revives and recoveries nobody can be
 * credited with are not counted. Follow-up 18: this metric used to read the
 * aftercast-save count, which is not a revive count at all.
 */
export const countAllyRevives = (details: any): number => {
    const summary = deriveReviveLogSummary(details);
    return summary.byKind.hand + summary.byKind.utility;
};
