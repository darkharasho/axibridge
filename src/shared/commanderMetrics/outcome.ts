// src/shared/commanderMetrics/outcome.ts

import type { CommanderFightData } from '../commanderTypes';
import { getPositionTracks } from '@axiapps/bridge-metrics/nativePositioning';
import { getEntityOutgoingDamage } from '@axiapps/bridge-metrics/nativePlayerTotals';
import { getEntityDamageTakenTotal } from '@axiapps/bridge-metrics/nativeDamage';
import type { CommanderMember } from './shared';

/**
 * Native. Damage out/in are each squad entity's `damage.total` /
 * `damage.taken` (EI's `dpsAll[0].damage` / `defenses[0].damageTaken`); ally
 * deaths are the friendly entities' replay dead intervals; kills are enemy
 * players with a dead interval on their native replay track.
 *
 * Kills read EI `targets[].combatReplayData.dead` until follow-up 22: native
 * tracks used to drop a death that ended in a despawn or at the end of the
 * log. axilog 1.25.0 keeps those deaths, and on the 184-fight corpus the
 * native count equals the EI one in every fight. The pre-migration copy is
 * src/test/legacy/commanderMetricsEi/outcome.ts.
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
  const tracks = getPositionTracks(details);
  const kills = enemyEntities.filter(e => (tracks.get(e.id)?.dead.length ?? 0) > 0).length;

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
