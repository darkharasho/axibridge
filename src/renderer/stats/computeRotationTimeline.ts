/**
 * Per-fight precomputed per-cast rotation for the Rotation section.
 *
 * Like `computeControlTimeline`, this must run during aggregation so the web
 * report — which has no log details at render time — can still draw it.
 *
 * The wire shape is columnar and delta-encoded on purpose. Verbatim EI
 * rotation measures ~70 bytes/cast: one 3m18s / 53-player fight is 405 KB
 * minified, which is ~8 MB for a 20-fight session against a ~38 MB GitHub
 * blob ceiling and a `report.json` that is already ~31 MB. The encoding
 * below is ~12 bytes/cast. `decodeRotation` is its only inverse; nothing
 * outside this module reads the raw arrays.
 */

import { getEncounterEiFightName } from '@axiapps/bridge-metrics/nativeEncounter';
import {
    canonicalNativeSkillId,
    getEncounterDurationMs,
    getEntityActiveMs,
    getEntityCasts,
    getEntityProfession,
    castsRecordInterruptSource,
    getSkillInfo,
    squadEntities,
} from '@axiapps/bridge-metrics';
import { isPlaceholderSkillName } from './computeSkillUsageData';
import { buildFightLabelV2, computeFightAvgPosition } from './utils/labelUtils';
import { resolveFightTimestamp } from './utils/timestampUtils';

/**
 * One palette entry. `icon` is spelled exactly that, on an object, because
 * the published-report build indexes icon URLs by walking `stats` for keys
 * literally named `icon` (`githubHandlers.ts`) and `expandIconIndex`
 * reverses it the same way. A parallel `icons: string[]` would silently miss
 * both passes and ship ~84 raw CDN chars per palette entry per fight.
 */
export interface RotationSkill {
    id: number;
    name: string;
    /** A number in a published report, expanded back to a URL on read. */
    icon?: string | number;
}

export interface RotationPlayerData {
    /** `${account}|${profession}`, matching `computeSkillUsageData`. */
    key: string;
    displayName: string;
    profession: string;
    group: number;
    /** Native `active_ms` (EI `activeTimes[0]`), for cast density. */
    activeMs: number;
    /** Palette indices, one per cast, in cast-time order. */
    skill: number[];
    /** Cast times: `dt[0]` absolute (may be negative), the rest deltas. */
    dt: number[];
    /** Cast durations, ms. */
    dur: number[];
    /** Sparse ascending indices into the arrays above: casts cut short
     *  before they fired. */
    interrupted: number[];
    /**
     * Parallel to `interrupted`: the palette slot of the enemy skill that
     * interrupted that cast, or -1 when the player cancelled it themselves.
     * Absent when the log can't tell the two apart (parsed by an older axilog,
     * or a frame saved before this existed).
     */
    interruptedBy?: number[];
}

export interface RotationFightData {
    id: string;
    /**
     * Human fight label, built here rather than in the section because the
     * web report has lost the zone and average position it derives from.
     */
    label: string;
    durationMs: number;
    palette: RotationSkill[];
    players: RotationPlayerData[];
    /** Fight start, for chronological ordering. */
    timestampMs?: number;
}

export interface RotationTimelineAccumulator {
    fights: RotationFightData[];
    /**
     * False until one ingested log carried rotation data. Lets the UI tell
     * "this history predates axilog / was parsed with rotation off" apart
     * from "the upload trimmer dropped this", which look identical
     * otherwise.
     */
    recorded: boolean;
}

export type RotationTimelineFrame = RotationTimelineAccumulator;

export function createRotationTimelineAccumulator(): RotationTimelineAccumulator {
    return { fights: [], recorded: false };
}

/**
 * Fallback for logs whose skill catalog lacks a name axilog now supplies.
 * (-28 is `RangerPetSpawned`, which axilog names; it is not a death.)
 */
const SPECIAL_SKILL_NAMES: Record<number, string> = {
    23275: 'Dodge',
};

/** Shown when no curated name exists. A raw id is never user-facing. */
const UNKNOWN_SKILL_NAME = 'Unknown Skill';

/**
 * How a cast ended. `cancelled`: the player cut it short themselves (dodged,
 * moved, swapped, cast something else). `interrupted`: an enemy stopped it.
 * `cut-short`: one of those two, but the log can't say which.
 */
export type CastOutcome = 'completed' | 'cancelled' | 'interrupted' | 'cut-short';

export interface DecodedCast {
    skillId: number;
    name: string;
    icon?: string | number;
    /** Absolute ms from fight start. Negative means it began before the log did. */
    castTime: number;
    duration: number;
    /** Cut short before it fired, by anyone: `outcome` says who. */
    interrupted: boolean;
    outcome: CastOutcome;
    /** The enemy skill that interrupted it, when `outcome` is `interrupted`. */
    interruptedBy?: { name: string; icon?: string | number };
}

export function ingestLogRotationTimeline(log: any, acc: RotationTimelineAccumulator): void {
    const details = log?.details;
    if (!details) return;
    // Squad entities and their blocks.rotation casts (signed ids; see
    // nativeSkills). An entity whose `casts` is absent was never measured and
    // is skipped like one that cast nothing, so a fight with no cast data is
    // omitted and `recorded` stays false.
    const members = squadEntities(details?.native ?? {});
    if (members.length === 0) return;
    const fightId = String(log?.filePath || log?.id || '');
    if (!fightId) return;
    const durationMs = Math.max(0, Number(getEncounterDurationMs(details) ?? 0));
    if (durationMs <= 0) return;

    // Palette slots are allocated on first use, so indices are dense and the
    // common skills land on single-digit numbers.
    const palette: RotationSkill[] = [];
    const slotById = new Map<number, number>();
    const slotFor = (rawId: number): number => {
        const skillId = canonicalNativeSkillId(details, rawId);
        const existing = slotById.get(skillId);
        if (existing !== undefined) return existing;
        const info = getSkillInfo(details, skillId);
        const name = isPlaceholderSkillName(info.name, skillId)
            ? (SPECIAL_SKILL_NAMES[skillId] || UNKNOWN_SKILL_NAME)
            : info.name;
        const skill: RotationSkill = { id: skillId, name };
        if (info.icon) skill.icon = info.icon;
        const slot = palette.length;
        palette.push(skill);
        slotById.set(skillId, slot);
        return slot;
    };

    const players: RotationPlayerData[] = [];
    const knowsInterrupter = castsRecordInterruptSource(details);

    members.forEach((entity) => {
        const casts = getEntityCasts(details, entity.id);
        if (!casts || casts.length === 0) return;
        const flat = casts
            .filter((c) => c.skillId)
            .map((c) => ({
                slot: slotFor(c.skillId),
                castTime: c.castTimeMs,
                duration: c.durationMs,
                // An interrupted/cancelled cast gives back exactly the time it
                // would have taken. `duration > 0` excludes instant casts
                // (duration 0, time gained 0), where `0 === -0` would
                // otherwise false-positive.
                interrupted: c.timeGainedMs === -c.durationMs && c.durationMs > 0,
                interruptedBy: c.interruptedBy,
            }));
        if (flat.length === 0) return;
        // Native casts are already time-ordered; the stable sort is a no-op
        // there and keeps equal-time neighbours in source order.
        flat.sort((a, b) => a.castTime - b.castTime);

        const skill: number[] = [];
        const dt: number[] = [];
        const dur: number[] = [];
        const interrupted: number[] = [];
        const interruptedBy: number[] = [];
        let prev = 0;
        flat.forEach((cast, i) => {
            skill.push(cast.slot);
            dt.push(i === 0 ? cast.castTime : cast.castTime - prev);
            prev = cast.castTime;
            dur.push(cast.duration);
            if (cast.interrupted) {
                interrupted.push(i);
                // Allocated after the player's own casts, so an enemy skill
                // never takes a low slot from one of theirs.
                interruptedBy.push(cast.interruptedBy ? slotFor(cast.interruptedBy) : -1);
            }
        });

        const account = String(entity?.account || entity?.character || 'Unknown');
        const profession = String(getEntityProfession(entity) || 'Unknown');
        players.push({
            key: `${account}|${profession}`,
            displayName: String(entity?.character || account),
            profession,
            group: Number(entity?.subgroup || 0),
            activeMs: getEntityActiveMs(details, entity.id, 0),
            skill, dt, dur, interrupted,
            ...(knowsInterrupter ? { interruptedBy } : {}),
        });
    });

    // A fight nobody cast in carries no information; omitting it keeps the
    // picker honest instead of offering an empty husk.
    if (players.length === 0) return;

    acc.recorded = true;
    acc.fights.push({
        id: fightId,
        label: buildFightLabelV2({
            zone: getEncounterEiFightName(details) || log?.fightName || `Fight ${acc.fights.length + 1}`,
            durationMs,
            avgPosition: computeFightAvgPosition(details),
        }),
        durationMs,
        palette,
        players,
        timestampMs: resolveFightTimestamp(details, log),
    });
}

/**
 * Expands one player's delta arrays back into absolute casts, in time order.
 * The only inverse of the encoding above; nothing outside this module should
 * read `dt`/`skill`/`interrupted` directly.
 */
export function decodeRotation(
    fight: RotationFightData, player: RotationPlayerData,
): DecodedCast[] {
    if (!fight || !player) return [];
    // cast index -> palette slot of the interrupter, or -1 for a self-cancel.
    const interrupted = new Map<number, number | undefined>();
    (player.interrupted || []).forEach((castIndex, k) => {
        interrupted.set(castIndex, player.interruptedBy?.[k]);
    });
    const out: DecodedCast[] = [];
    let t = 0;
    for (let i = 0; i < player.skill.length; i++) {
        t = i === 0 ? player.dt[i] : t + player.dt[i];
        const entry = fight.palette[player.skill[i]];
        const cutShort = interrupted.has(i);
        const by = interrupted.get(i);
        const enemy = by !== undefined && by >= 0 ? fight.palette[by] : undefined;
        let outcome: CastOutcome = 'completed';
        if (cutShort) outcome = by === undefined ? 'cut-short' : by >= 0 ? 'interrupted' : 'cancelled';
        const cast: DecodedCast = {
            skillId: entry?.id ?? 0,
            name: entry?.name || UNKNOWN_SKILL_NAME,
            icon: entry?.icon,
            castTime: t,
            duration: player.dur[i],
            interrupted: cutShort,
            outcome,
        };
        if (outcome === 'interrupted') {
            cast.interruptedBy = { name: enemy?.name || UNKNOWN_SKILL_NAME };
            if (enemy?.icon !== undefined) cast.interruptedBy.icon = enemy.icon;
        }
        out.push(cast);
    }
    return out;
}

/**
 * Extract frame from a per-log accumulator. A per-log accumulator holds at
 * most one fight; reuse across logs is an error.
 */
export function extractRotationTimelineFrame(
    acc: RotationTimelineAccumulator,
): RotationTimelineFrame {
    if (acc.fights.length > 1) {
        throw new Error(`extractRotationTimelineFrame expects at most one fight, got ${acc.fights.length}`);
    }
    return { fights: acc.fights, recorded: acc.recorded };
}

/**
 * The ids of `target.fights`, kept beside the accumulator so a merge doesn't
 * rebuild the set from every fight. Ingest pushes fights directly, so the set
 * catches up from the count it last saw; a shrunk array is rebuilt.
 */
const seenFightIdsByAcc = new WeakMap<RotationTimelineAccumulator, { ids: Set<string>; count: number }>();
const seenFightIds = (target: RotationTimelineAccumulator): { ids: Set<string>; count: number } => {
    let seen = seenFightIdsByAcc.get(target);
    if (!seen || seen.count > target.fights.length) {
        seen = { ids: new Set(), count: 0 };
        seenFightIdsByAcc.set(target, seen);
    }
    for (let i = seen.count; i < target.fights.length; i += 1) seen.ids.add(target.fights[i].id);
    seen.count = target.fights.length;
    return seen;
};

/**
 * Merge a frame into the target accumulator. Worker frames can be replayed
 * (a re-flush resends a log), so merge is idempotent per fight id rather than
 * a blind concat.
 */
export function mergeRotationTimelineFrame(
    target: RotationTimelineAccumulator,
    frame: RotationTimelineFrame,
): void {
    if (!frame) return;
    // Dedup by fight id, first-write-wins.
    const seen = seenFightIds(target);
    for (const fight of frame.fights || []) {
        if (seen.ids.has(fight.id)) continue;
        seen.ids.add(fight.id);
        target.fights.push(fight);
    }
    seen.count = target.fights.length;
    // Only set recorded to true if frame has it; do not turn it off.
    if (frame.recorded) target.recorded = true;
}

/**
 * Finalize the accumulator. Sort fights chronologically by timestampMs
 * (ascending), treating missing timestampMs as sort-last. Maintain stable
 * sort for equal values.
 */
export function finalizeRotationTimeline(
    acc: RotationTimelineAccumulator,
): { fights: RotationFightData[]; recorded: boolean } {
    // Stable sort: fights without timestampMs sort last, keeping their
    // relative order.
    const fights = [...acc.fights].sort((a, b) => {
        const aTs = Number(a.timestampMs) || 0;
        const bTs = Number(b.timestampMs) || 0;
        // Both have a timestamp: sort by it ascending.
        if (aTs > 0 && bTs > 0) return aTs - bTs;
        // Only a has a timestamp: it comes first.
        if (aTs > 0) return -1;
        // Only b has a timestamp: it comes first.
        if (bTs > 0) return 1;
        // Neither has a timestamp: keep stable order (return 0).
        return 0;
    });
    return { fights, recorded: acc.recorded };
}
