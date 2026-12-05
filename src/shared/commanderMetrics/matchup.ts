// src/shared/commanderMetrics/matchup.ts

import type { CommanderFightData } from '../commanderTypes';
import type { PositionTrack } from '../movementData';
import { KNOWN_PROFESSIONS, squadPosAt, tagPosAt, dist2d, centroid, type SquadTrack, type CommanderMember } from './shared';
import { teamMapFromLog, type WvwTeamColor } from '../wvwTeams';
import { getFightSquadMembers, getFightFriendlyMembers } from '@axiapps/bridge-metrics/computePlayerAggregation';
import { getEntityProfession } from '@axiapps/bridge-metrics/nativeRoster';

/** An entity's native team colour (`red`/`green`/`blue`, else `unknown`). */
const teamColorOf = (entity: any): WvwTeamColor => {
  const color = typeof entity?.team === 'string' ? entity.team : '';
  return color === 'red' || color === 'green' || color === 'blue' ? color : 'unknown';
};

/**
 * Unit 11c: native. Head counts are the shared distinct-person helpers, the
 * enemies are `enemyEntities` (EI's `targets[]` with `enemyPlayer`), and teams
 * are each entity's native team COLOUR, with the id from `encounter.teams`.
 */
export function computeMatchup(
  details: any,
  enemyEntities: any[],
  squadPlayers: CommanderMember[],
  allyPlayers: CommanderMember[],
  squadTracks: SquadTrack[],
  pollMs: number,
  durationSec: number,
  tagTrack: PositionTrack | null,
): CommanderFightData['matchup'] {
  // squadCount/alliesCount are DISTINCT-PERSON counts: arcdps emits a new
  // players[] entry per agent instance, so one person who relogs/build-swaps/
  // changes subgroup mid-fight can appear as several raw entries. `squadPlayers`
  // itself is left untouched below — every downstream series/sum computation
  // (alive-time, positions, stab uptime, etc.) must keep iterating every entry,
  // since each entry is a real, disjoint time-slice of that player's fight.
  const squadCount = getFightSquadMembers(details).length;
  const alliesCount = getFightFriendlyMembers(details).length;

  // Enemy players are the native `enemy_player` entities; NPCs are not counted.
  const enemyCount = enemyEntities.length;

  // TODO: enemyPeak should be the maximum number of enemy players alive at any one second.
  // No per-second alive time-series for enemy targets is available in v1; leave equal to
  // enemyCount.
  const enemyPeak = enemyCount;

  const effectiveRatio = (squadCount + alliesCount) / Math.max(1, enemyPeak);

  // The enemy's elite spec (EI's target name "Tempest pl-2421" began with it),
  // validated against the known profession list.
  const profMap = new Map<string, number>();
  for (const t of enemyEntities) {
    const profCandidate = getEntityProfession(t);
    const prof = KNOWN_PROFESSIONS.has(profCandidate) ? profCandidate : 'Unknown';
    profMap.set(prof, (profMap.get(prof) ?? 0) + 1);
  }
  const enemyComp = Array.from(profMap.entries())
    .map(([profession, count]) => ({ profession, count }))
    .sort((a, b) => b.count - a.count);

  // Enemy split by native team colour. Native entities carry a colour, not a
  // team id: an id the WvW team table cannot colour reads `unknown`, like no
  // team, so all of those share one row (team id 0). The id of a coloured
  // team comes from `encounter.teams`.
  const wvwMap = teamMapFromLog(details);
  const colorCounts = new Map<WvwTeamColor, number>();
  for (const t of enemyEntities) {
    const color = teamColorOf(t);
    colorCounts.set(color, (colorCounts.get(color) ?? 0) + 1);
  }
  const enemyByTeam = Array.from(colorCounts.entries())
    .map(([color, count]) => ({
      teamID: color === 'unknown' ? 0 : Number(wvwMap?.[color] || 0),
      count,
      color,
    }))
    // Kept in body-count order (largest first) so the proportional bar reads naturally;
    // the Discord and per-log surfaces order teams by fixed color instead.
    .sort((a, b) => b.count - a.count);

  // Squad's own team color (from the first squad entity with a colour).
  const squadEntityColors = squadPlayers.map((p) => teamColorOf(p.entity));
  const squadColorResolved = squadEntityColors.find((c) => c !== 'unknown') ?? 'unknown';
  const squadColor = squadColorResolved === 'unknown' ? null : squadColorResolved;

  // ---- timeOutnumberedSec ----
  // If there are no enemy targets, we cannot compute outnumbered status → 0.
  // With real enemies, count seconds where (alive squad + alive allies) < alive enemies.
  // For now we only have squad alive-status from the replay dead ranges.
  let timeOutnumberedSec = 0;
  if (enemyCount > 0) {
    const alliesPlayers = allyPlayers;
    const seriesLen = Math.ceil(durationSec);

    // Precompute per-player alive[t] arrays once, then per second it's just a sum.
    // alive[t] = no dead range overlaps second t (in ms).
    const buildAliveArr = (p: CommanderMember): Uint8Array => {
      const arr = new Uint8Array(seriesLen).fill(1);
      const dead = p.dead;
      for (const [s, e] of dead) {
        const tStart = Math.max(0, Math.floor(s / 1000));
        const tEnd = Math.min(seriesLen - 1, Math.ceil(e / 1000) - 1);
        for (let t = tStart; t <= tEnd; t++) {
          // Match the exact original predicate: tMs >= s && tMs < e
          const tMs = t * 1000;
          if (tMs >= s && tMs < e) arr[t] = 0;
        }
      }
      return arr;
    };

    const squadAlive = squadPlayers.map(buildAliveArr);
    const alliesAlive = alliesPlayers.map(buildAliveArr);

    for (let t = 0; t < seriesLen; t++) {
      let aliveSquad = 0;
      for (const arr of squadAlive) aliveSquad += arr[t];
      let aliveAllies = 0;
      for (const arr of alliesAlive) aliveAllies += arr[t];
      if (aliveSquad + aliveAllies < enemyCount) {
        timeOutnumberedSec++;
      }
    }
  }

  // ---- inTagBubbleAtEngage ----
  // Count squad members within 600 GAME UNITS of the COMMANDER at
  // t = min(2, durationSec). Positions are native world inches, so 600 is the
  // familiar GW2 range it was always meant to be. Fed replay pixels, as the EI
  // path did, 600 spanned ~70,000u — wider than the map — so this counted the
  // entire squad on every fight and `tagPct` was unconditionally 100%.
  //
  // The origin is the tag itself, falling back to the squad centroid when the
  // tag has no position at that second — the same rule `computeCohesion` uses,
  // and for the same reason: a metric literally named "in the tag bubble"
  // measured from the centroid reads as a rout the moment one member is far
  // enough away to drag the centroid off the blob. On the reference fixture
  // that gap is 3 of 38 (centroid) against 36 of 38 (tag).
  //
  // Native tracks are already one-per-entity, and `SquadTrack.key` is the
  // account, so the distinct-person dedupe this metric needs (it is reported
  // against the distinct-person `squadCount`) falls out of the Set directly.
  const TAG_RADIUS = 600;
  const engageSec = Math.min(2, durationSec);
  const engagePts: [number, number][] = [];
  const engageKeys: string[] = [];
  for (const st of squadTracks) {
    const pos = squadPosAt(st, engageSec, pollMs);
    if (pos !== null) {
      engagePts.push(pos);
      engageKeys.push(st.key);
    }
  }
  const engageCentroid = tagPosAt(tagTrack, engageSec, pollMs) ?? centroid(engagePts);
  let inTagBubbleAtEngage = 0;
  if (engageCentroid !== null) {
    const onTagKeys = new Set<string>();
    engagePts.forEach((pos, i) => {
      if (dist2d(pos, engageCentroid) <= TAG_RADIUS) onTagKeys.add(engageKeys[i]);
    });
    inTagBubbleAtEngage = onTagKeys.size;
  }

  return {
    squadCount,
    alliesCount,
    enemyCount,
    enemyPeak,
    effectiveRatio,
    timeOutnumberedSec,
    enemyComp,
    enemyByTeam,
    squadColor,
    inTagBubbleAtEngage,
  };
}
