// src/shared/commanderMetrics/shared.ts
// Shared helpers used across multiple commanderMetrics sections.

import { PROFESSION_COLORS } from '../professionUtils';
import { buildNativeMovement, positionAtOrBefore, type PositionTrack } from '../movementData';
import { squadEntities, friendlyPlayerEntities, getEntityProfession } from '@axiapps/bridge-metrics/nativeRoster';
import { getEntityBuffStates } from '@axiapps/bridge-metrics/nativeBoons';

// ---------------------------------------------------------------------------
// Buff IDs
// ---------------------------------------------------------------------------

/** Stability buff id per EI GW2 buff data. Confirmed present in fixture buffMap as b1122. */
export const STAB_BUFF_ID = 1122;
export const RESISTANCE_BUFF_ID = 26980;
export const AEGIS_BUFF_ID = 743;

// ---------------------------------------------------------------------------
// Profession set
// ---------------------------------------------------------------------------

/** Set of all known playable profession/elite-spec names for NPC filtering. */
export const KNOWN_PROFESSIONS = new Set(Object.keys(PROFESSION_COLORS).filter(k => k !== 'Unknown'));

// ---------------------------------------------------------------------------
// Members (unit 11c: the native roster)
// ---------------------------------------------------------------------------

/**
 * One player entity, as every commander section reads it. Unit 11c: built from
 * the native report — `squadEntities` / `friendlyPlayerEntities` (EI's
 * `players[]` split on `notInSquad`), the down/dead intervals of
 * `blocks.replay.by_entity[id]` (EI's `combatReplayData`), and buff states from
 * `blocks.boons` (EI's `buffUptimes[].states`), fetched once per buff.
 */
export interface CommanderMember {
  /** The native entity. */
  entity: any;
  id: number;
  /** `account`, else `character` — EI's `account ?? name`. */
  account: string;
  /** The elite spec (EI's `profession`). */
  profession: string;
  down: Array<[number, number]>;
  dead: Array<[number, number]>;
  buffStates: (buffId: number) => Array<[number, number]>;
}

const intervalsOf = (raw: unknown): Array<[number, number]> =>
  (Array.isArray(raw) ? raw : [])
    .filter((e: unknown): e is [number, number] => Array.isArray(e) && e.length >= 2)
    .map(([a, b]) => [Number(a), Number(b)] as [number, number]);

const memberOf = (details: any, entity: any): CommanderMember => {
  const replay = details?.native?.blocks?.replay?.by_entity?.[String(entity.id)];
  const cache = new Map<number, Array<[number, number]>>();
  return {
    entity,
    id: entity.id,
    account: String(entity.account ?? entity.character ?? ''),
    profession: getEntityProfession(entity),
    down: intervalsOf(replay?.down),
    dead: intervalsOf(replay?.dead),
    buffStates: (buffId: number) => {
      let states = cache.get(buffId);
      if (!states) { states = getEntityBuffStates(details, entity.id, buffId); cache.set(buffId, states); }
      return states;
    },
  };
};

/** The squad, one member per native squad entity. */
export const squadMembers = (details: any): CommanderMember[] =>
  squadEntities(details?.native ?? {}).map((e) => memberOf(details, e));

/** The non-squad allies (EI's `notInSquad` players). */
export const allyMembers = (details: any): CommanderMember[] =>
  friendlyPlayerEntities(details?.native ?? {}).map((e) => memberOf(details, e));

// ---------------------------------------------------------------------------
// Buff-state helpers
// ---------------------------------------------------------------------------

/**
 * A member's stack count of a buff at `tMs` milliseconds into the fight (0 if
 * it never had it). `states` is a sorted step function of `[timeMs, stacks]`
 * pairs; the count at `tMs` is the last entry whose `timeMs <= tMs`.
 */
export function buffStackAtMs(member: CommanderMember, buffId: number, tMs: number): number {
  const states = member.buffStates(buffId);
  if (!states || states.length === 0) return 0;
  let stackCount = 0;
  for (const [stateMs, count] of states) {
    if (stateMs <= tMs) {
      stackCount = count;
    } else {
      break;
    }
  }
  return stackCount;
}

/**
 * Return 1 if the given buff was active (stack > 0) for a member at second `t`,
 * or 0 otherwise.
 */
export function buffActiveAtSec(member: CommanderMember, buffId: number, t: number): number {
  return buffStackAtMs(member, buffId, t * 1000) > 0 ? 1 : 0;
}

/**
 * Compute the mean uptime (0..1) of a given buff across all `squad` members
 * at the given second `t`.
 */
export function squadBuffUptimeAtSec(
  squad: CommanderMember[],
  buffId: number,
  t: number,
): number {
  if (squad.length === 0) return 0;
  let active = 0;
  for (const m of squad) {
    active += buffActiveAtSec(m, buffId, t);
  }
  return active / squad.length;
}

// ---------------------------------------------------------------------------
// Position helpers
// ---------------------------------------------------------------------------

/**
 * A squad member's native position track, tagged with the identity key the
 * rest of the commander metrics join on (`DeathEvent.account`, straggler sets).
 */
export interface SquadTrack {
  key: string;
  track: PositionTrack;
}

/**
 * Total time a native `commander.segments` list covers, in ms.
 *
 * Segments are raw arcdps SESSION time, not fight-relative — see
 * `encounter.log_start_ms` in axilog's NATIVE-FORMAT.md. That does not matter
 * here: this is a span, so the unknown origin cancels. It is used only to rank
 * two tag-holders against each other, never as a timestamp.
 */
function taggedMs(entity: { commander?: { segments?: unknown } } | null | undefined): number {
  const segments = entity?.commander?.segments;
  if (!Array.isArray(segments)) return 0;
  let total = 0;
  for (const seg of segments) {
    if (Array.isArray(seg) && seg.length >= 2) total += Math.max(0, Number(seg[1]) - Number(seg[0]));
  }
  return total;
}

/**
 * Collect the squad's native position tracks, plus the commander's.
 *
 * Every distance these tracks produce is in WORLD INCHES — game units — which
 * is the unit every threshold in `commanderThresholds.ts` is written in (600u
 * tag radius, 900u spread, 1500u straggler). The EI predecessor fed replay
 * PIXELS into those same comparisons; at ~0.0085 px/inch, 900u is 7.7px on a
 * 523×750 canvas, so `timeSpread900PlusSec` and `stragglersAtBomb` were
 * always 0 and `inTagBubbleAtEngage` was always the whole squad.
 *
 * `tagTrack` is the commander's own track, which native makes available for the
 * first time: EI exposed no per-player tag evidence positionally, so "distance
 * from tag" had to be approximated by distance from the squad CENTROID. That
 * approximation degrades exactly when it matters — one member far away displaces
 * the centroid itself, inflating everyone else's reading, while the tag's
 * position is unmoved by them. On the reference fixture the switch takes median
 * distance from 571u to 208u and the share of player-seconds inside the 600u
 * bubble from 57% to 92%.
 *
 * When several squad members hold a tag, the one who held it longest wins
 * (ties broken by account), matching the commander-row selection in
 * `computeCommanderStats`. `null` when nobody carries a tag, or when the tag
 * holder has no position track — callers fall back to the centroid.
 */
export function buildSquadTracks(
  json: unknown,
): { tracks: SquadTrack[]; pollMs: number; tagTrack: PositionTrack | null } {
  const movement = buildNativeMovement(json);
  if (!movement) return { tracks: [], pollMs: 300, tagTrack: null };
  const tracks: SquadTrack[] = [];
  let tag: { entity: { id: number; account?: string | null }; tagged: number } | null = null;
  for (const entity of squadEntities((json as { native?: unknown })?.native ?? {})) {
    const track = movement.tracks.get(entity.id);
    if (!track) continue;
    tracks.push({ key: entity.account ?? String(entity.id), track });

    const tagged = taggedMs(entity as { commander?: { segments?: unknown } });
    if (tagged <= 0) continue;
    if (
      tag === null
      || tagged > tag.tagged
      || (tagged === tag.tagged
        && String(entity.account ?? '') < String(tag.entity.account ?? ''))
    ) {
      tag = { entity, tagged };
    }
  }
  return {
    tracks,
    pollMs: movement.pollMs,
    tagTrack: tag ? (movement.tracks.get(tag.entity.id) ?? null) : null,
  };
}

/**
 * Where a squad member was at second `tSec`, in world inches, or null.
 *
 * Whole seconds do not land on the polling grid (t=1s sits between the 900ms
 * and 1200ms samples), so this asks "where were they last seen" with a
 * one-poll staleness bound rather than demanding an exact hit. Past that bound
 * — a tracking gap, or the end of the track — the answer is null, not a stale
 * position carried forward forever.
 *
 * There is no start-frame derivation here: native samples carry their own
 * timestamps. The mid-fight joiner that the EI path resolved to null at every
 * second of the fight is structurally impossible.
 */
export function squadPosAt(
  t: SquadTrack,
  tSec: number,
  pollMs: number,
): [number, number] | null {
  return positionAtOrBefore(t.track, tSec * 1000, pollMs);
}

/**
 * Where the commander was at second `tSec`, in world inches, or null.
 *
 * Same one-poll staleness bound as {@link squadPosAt}: past it the answer is
 * null rather than a stale tag position carried forward, and the caller falls
 * back to the centroid for that second. On the reference fixture the tag
 * resolves for 49 of 50 seconds.
 */
export function tagPosAt(
  tagTrack: PositionTrack | null,
  tSec: number,
  pollMs: number,
): [number, number] | null {
  if (!tagTrack) return null;
  return positionAtOrBefore(tagTrack, tSec * 1000, pollMs);
}

/**
 * Compute the Euclidean distance between two 2-D points.
 */
export function dist2d(a: [number, number], b: [number, number]): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * Compute the population standard deviation of an array of numbers.
 * Returns 0 for arrays with fewer than 2 elements.
 */
export function stdev(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

/**
 * Compute the centroid (mean position) of an array of [x, y] points.
 * Returns null if the array is empty.
 */
export function centroid(pts: [number, number][]): [number, number] | null {
  if (pts.length === 0) return null;
  let sx = 0, sy = 0;
  for (const [x, y] of pts) { sx += x; sy += y; }
  return [sx / pts.length, sy / pts.length];
}

/**
 * Build per-second position data for the squad, in world inches.
 *
 * Returns an array of length `seriesLen`, where each entry is the positions of
 * the squad members tracked at that second — empty when nobody is.
 */
export function buildSquadPositionSeries(
  tracks: SquadTrack[],
  pollMs: number,
  seriesLen: number,
): Array<[number, number][]> {
  const perSecondPositions: Array<[number, number][]> = [];
  for (let t = 0; t < seriesLen; t++) {
    const pts: [number, number][] = [];
    for (const st of tracks) {
      const pos = squadPosAt(st, t, pollMs);
      if (pos !== null) pts.push(pos);
    }
    perSecondPositions.push(pts);
  }
  return perSecondPositions;
}

// ---------------------------------------------------------------------------
// Series helpers
// ---------------------------------------------------------------------------

/**
 * Convert a cumulative per-second array (EI `*1S` format) into a per-second
 * delta array of length `len`.  EI stores running totals; adjacent-element
 * differences give the value for each individual second.
 */
export function cumulativeToDelta(arr: number[], len: number): number[] {
  const out = new Array<number>(len).fill(0);
  for (let i = 0; i < len; i++) {
    const cur = arr[i] ?? 0;
    const prev = i > 0 ? (arr[i - 1] ?? 0) : 0;
    out[i] = cur - prev;
  }
  return out;
}
