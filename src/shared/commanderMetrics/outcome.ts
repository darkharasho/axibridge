// src/shared/commanderMetrics/outcome.ts

import type { CommanderFightData } from '../commanderTypes';
import { getPositionTracks } from '@axiapps/bridge-metrics/nativePositioning';
import { getEntityOutgoingDamage } from '@axiapps/bridge-metrics/nativePlayerTotals';
import { getEntityDamageTakenTotal } from '@axiapps/bridge-metrics/nativeDamage';
import type { CommanderMember } from './shared';

/**
 * Unit 11c: native, except `kills`. Damage out/in are each squad entity's
 * `damage.total` / `damage.taken` (EI's `dpsAll[0].damage` /
 * `defenses[0].damageTaken`); ally deaths are the friendly entities' replay
 * dead intervals.
 *
 * `kills` still reads EI `targets[].combatReplayData.dead` when the details
 * carry it. Native enemy tracks (`blocks.replay.tracks`) record a dead
 * interval only when the enemy gets back up, so a death that ends in a
 * despawn or at the end of the log is missing: on the 184-fight corpus that
 * undercounts kills in 58 fights. GW2EI (and axilog's EI output) close such
 * an interval at the despawn / log end. Until axilog's native tracks do the
 * same (cutover follow-up 22), the native tracks are only the fallback for
 * details without EI targets.
 */
export function computeOutcome(
  details: any,
  enemyEntities: any[],
  squadPlayers: CommanderMember[],
  allyPlayers: CommanderMember[],
  survival: CommanderFightData['survival'],
  matchup: CommanderFightData['matchup'],
  cohesion: CommanderFightData['cohesion'],
  burst: CommanderFightData['burst'],
): {
  outcome: CommanderFightData['outcome'];
  verdictChips: CommanderFightData['verdictChips'];
} {
  // kills: enemy players who have at least one dead interval
  const eiTargets: any[] | null = Array.isArray(details?.targets) ? details.targets : null;
  let kills: number;
  if (eiTargets) {
    kills = eiTargets.filter((t) => t?.enemyPlayer === true
      && Array.isArray(t?.combatReplayData?.dead) && t.combatReplayData.dead.length > 0).length;
  } else {
    const tracks = getPositionTracks(details);
    kills = enemyEntities.filter(e => (tracks.get(e.id)?.dead.length ?? 0) > 0).length;
  }

  // squadDeaths = total squad members who died at least once
  const squadDeaths = survival.squadTotal - survival.squadAliveAtEnd;

  // allyDeaths = same calculation for off-squad allies (notInSquad === true)
  const allyDeaths = allyPlayers.filter(p => p.dead.length > 0).length;

  // damageOut: sum of damage dealt across all squad members
  let damageOut = 0;
  for (const p of squadPlayers) {
    damageOut += getEntityOutgoingDamage(details, p.id)?.damage ?? 0;
  }

  // damageIn: sum of damage taken across all squad members
  let damageIn = 0;
  for (const p of squadPlayers) {
    damageIn += getEntityDamageTakenTotal(details, p.id);
  }

  // netTrade: kills / max(1, squadDeaths), but if squadDeaths === 0 and kills > 0 use kills directly
  const netTrade = (squadDeaths === 0 && kills > 0)
    ? kills
    : kills / Math.max(1, squadDeaths);

  // damageOutInRatio: damageOut / max(1, damageIn)
  const damageOutInRatio = damageOut / Math.max(1, damageIn);

  const outcome: CommanderFightData['outcome'] = {
    kills,
    squadDeaths,
    allyDeaths,
    netTrade,
    damageOut,
    damageIn,
    damageOutInRatio,
  };

  // --- verdictChips -------------------------------------------------------
  const verdictChips: CommanderFightData['verdictChips'] = [];

  const isClean = squadDeaths === 0;
  const isWipe = squadDeaths >= Math.ceil(survival.squadTotal * 0.7);

  if (isClean) verdictChips.push('clean');
  if (isWipe) verdictChips.push('wipe');
  if (netTrade > 1.5) verdictChips.push('carry');
  if (netTrade >= 0.66 && netTrade <= 1.5 && !isClean && !isWipe) verdictChips.push('trade');
  if (matchup.effectiveRatio < 0.85 && matchup.enemyCount > 0) verdictChips.push('outnumbered');
  if (survival.firstSquadDeath && survival.firstSquadDeath.tSec < 15) verdictChips.push('caught-engage');
  if (cohesion.avgDistAtDeath > 700) verdictChips.push('caught-out');
  if (burst.bombWindows.some(w => w.outcome === 'broke')) verdictChips.push('bomb-broke-us');

  return { outcome, verdictChips };
}
