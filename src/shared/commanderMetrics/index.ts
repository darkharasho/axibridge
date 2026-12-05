// src/shared/commanderMetrics/index.ts
// Orchestrator: calls each section helper and assembles the final CommanderFightData.

import type { ComputeCommanderFightData, DeathEvent } from '../commanderTypes';
import { computeMatchup } from './matchup';
import { computeSurvival, buildDeathsTimeline } from './survival';
import { buildSeries, computeBurst } from './burstAndSeries';
import { computeCohesion } from './cohesion';
import { buildStabUptimeSeries, computeSustain, computeEngage } from './sustainAndEngage';
import { computeOutcome } from './outcome';
import { buildSquadTracks, squadMembers, allyMembers } from './shared';
import { computeFocus } from './focus';
import { getEncounterDurationMs, getEncounterEiFightName } from '@axiapps/bridge-metrics/nativeEncounter';
import { enemyPlayerEntities } from '@axiapps/bridge-metrics/nativeRoster';

/**
 * Unit 11c: every section reads the native report (`json.native`). The
 * pre-migration copy is src/test/legacy/commanderMetricsEi/.
 */
export const computeCommanderFightData: ComputeCommanderFightData = (json, options) => {
  const details = json as any;
  // --- root fields -------------------------------------------------------
  const duration = (getEncounterDurationMs(details) ?? 0) / 1000;
  // EI's `fightName` spelling ("Detailed WvW - <map>"), which `fightId` keys on.
  const map = getEncounterEiFightName(details);
  const startedAt = json.uploadTime ?? 0;
  const fightId = `${map}|${startedAt}`;

  const seriesLen = Math.ceil(duration);

  // Positions come from native tracks, in world inches. Nothing here reads
  // `combatReplayMetaData` any more — not its pollingRate, not its pixel space.
  const { tracks: squadTracks, pollMs, tagTrack } = buildSquadTracks(json);

  // Build the squad, ally and enemy lists early — shared across many sub-computations
  const squadPlayers = squadMembers(details);
  const allyPlayers = allyMembers(details);
  const enemies = enemyPlayerEntities(details?.native ?? {});

  const matchup = computeMatchup(details, enemies, squadPlayers, allyPlayers, squadTracks, pollMs, duration, tagTrack);

  const survival = computeSurvival(squadPlayers, options);

  // Build the deathsTimeline early so burst and cohesion can reference it.
  // distFromTag fields are 0 at this point and will be filled by computeCohesion.
  const deathsTimeline = buildDeathsTimeline(squadPlayers, options);

  // Build per-second series for burst computation
  const { incomingDps, healingThroughput } = buildSeries(details, squadPlayers, seriesLen);

  const burst = computeBurst(
    incomingDps,
    healingThroughput,
    seriesLen,
    duration,
    deathsTimeline,
    squadPlayers,
  );

  // Compute cohesion & positioning (also mutates deathsTimeline.distFromTag in place)
  const { cohesion, spreadStdev } = computeCohesion({
    squadTracks,
    pollMs,
    seriesLen,
    bombWindows: burst.bombWindows,
    deathsTimeline,
    tagTrack,
  });

  // `computeSurvival` and `buildDeathsTimeline` each construct their own
  // DeathEvent objects from the same source, and computeCohesion fills
  // distFromTag on the timeline's copies only. Re-point survival's two fields
  // at the timeline entries so the value is shared rather than duplicated and
  // stale — `firstSquadDeathEarly` renders
  // `survival.firstSquadDeath.distFromTag`, which was therefore always 0 and
  // its far-from-tag flag consequently dead.
  const linkDeath = (d: DeathEvent | null): DeathEvent | null =>
    d ? (deathsTimeline.find(e => e.account === d.account && e.tSec === d.tSec) ?? d) : d;
  survival.firstSquadDeath = linkDeath(survival.firstSquadDeath);
  survival.firstSupportDeath = linkDeath(survival.firstSupportDeath);

  // Build per-second Stability uptime series (needed by sustain, engage, and burst)
  const stabUptime = buildStabUptimeSeries(squadPlayers, seriesLen);

  // Patch burst.stabUptimeInSpike now that stabUptime is available
  const spikeT = burst.worst3sIncomingTSec;
  const spikeWindow = stabUptime.slice(spikeT, spikeT + 3);
  burst.stabUptimeInSpike = spikeWindow.length > 0
    ? spikeWindow.reduce((s, v) => s + v, 0) / spikeWindow.length
    : 0;

  const sustain = computeSustain(
    details,
    squadPlayers,
    stabUptime,
    burst.bombWindows,
    burst.worst3sIncomingTSec,
    seriesLen,
  );

  const engage = computeEngage(
    details,
    squadPlayers,
    stabUptime,
    seriesLen,
  );

  const { outcome, verdictChips } = computeOutcome(
    details,
    enemies,
    squadPlayers,
    allyPlayers,
    survival,
    matchup,
    cohesion,
    burst,
  );

  const focus = computeFocus(json);

  const series: import('../commanderTypes').CommanderFightData['series'] = {
    incomingDps,
    healingThroughput,
    stabUptime,
    spreadStdev,
    deathsTimeline,
  };

  return {
    fightId,
    map,
    startedAt,
    duration,
    matchup,
    survival,
    burst,
    cohesion,
    sustain,
    engage,
    outcome,
    focus,
    series,
    verdictChips,
  };
};
