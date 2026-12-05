// src/shared/commanderMetrics/sustainAndEngage.ts

import type { CommanderFightData, BombWindow } from '../commanderTypes';
import { getEntitySupportTotals, getEntityDefenseTotals } from '@axiapps/bridge-metrics/nativePlayerTotals';
import { getEntityCasts, getSkillInfo } from '@axiapps/bridge-metrics/nativeSkills';
import { getEntityHealthPercents } from '@axiapps/bridge-metrics/nativeSeries';
import {
  STAB_BUFF_ID,
  RESISTANCE_BUFF_ID,
  AEGIS_BUFF_ID,
  squadBuffUptimeAtSec,
  type CommanderMember,
} from './shared';

/**
 * Key skill name substrings for "engage readiness" classification.
 * A player is counted as having used a key CD in 0–10s if any rotation entry
 * whose castTime ∈ [0, 10000) ms matches one of these patterns.
 */
const KEY_SKILL_PATTERNS: readonly string[] = [
  'Stand Your Ground',
  'Wall of Reflection',
  'Stability',
  'Mantra of Solace',
  'Glyph of Tides',
  'Winds of Disenchantment',
  'Well of Precognition',
  'Lightning Storm',
  'Tome of Resolve',
  '"Stand Your Ground!"',
];

// ---------------------------------------------------------------------------
// Stab series
// ---------------------------------------------------------------------------

/**
 * Compute the per-second Stability uptime series across all squad players.
 *
 * For each second `t ∈ [0, seriesLen)`, the value is the fraction of squad
 * players who had Stability stacks > 0 at the *start* of that second.
 * Uses each member's native Stability (1122) `states` (EI's
 * `buffUptimes[id=1122].states`, `[timeMs, stackCount]` pairs).
 */
export function buildStabUptimeSeries(
  squadPlayers: CommanderMember[],
  seriesLen: number,
): number[] {
  const out = new Array<number>(seriesLen).fill(0);
  for (let t = 0; t < seriesLen; t++) {
    out[t] = squadBuffUptimeAtSec(squadPlayers, STAB_BUFF_ID, t);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Sustain helpers
// ---------------------------------------------------------------------------

/**
 * Compute the mean of `series.stabUptime` over all seconds that fall inside
 * any bomb window.  Returns 0 if there are no bomb windows or the series is
 * empty.
 */
function stabThroughBombs(stabUptime: number[], bombWindows: BombWindow[]): number {
  if (bombWindows.length === 0 || stabUptime.length === 0) return 0;
  const values: number[] = [];
  for (const bw of bombWindows) {
    const tStart = Math.floor(bw.tSec);
    const tEnd = Math.min(Math.ceil(bw.tSec + bw.durationSec), stabUptime.length);
    for (let t = tStart; t < tEnd; t++) {
      values.push(stabUptime[t]);
    }
  }
  if (values.length === 0) return 0;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

/**
 * Compute the mean uptime of a buff across squad over a 3-second window
 * starting at `tStart`.
 */
function meanBuff3s(
  squadPlayers: CommanderMember[],
  buffId: number,
  tStart: number,
  seriesLen: number,
): number {
  const tEnd = Math.min(tStart + 3, seriesLen);
  if (tEnd <= tStart) return 0;
  let sum = 0;
  let count = 0;
  for (let t = tStart; t < tEnd; t++) {
    sum += squadBuffUptimeAtSec(squadPlayers, buffId, t);
    count++;
  }
  return count > 0 ? sum / count : 0;
}

export function computeSustain(
  details: any,
  squadPlayers: CommanderMember[],
  stabUptime: number[],
  bombWindows: BombWindow[],
  worst3sIncomingTSec: number,
  seriesLen: number,
): CommanderFightData['sustain'] {
  // cleansesApplied: sum of cleanses across squad (EI support[0].condiCleanse)
  let cleansesApplied = 0;
  // stripsLanded: sum of strips across squad (EI support[0].boonStrips)
  let stripsLanded = 0;
  // conditionsTaken: sum of condition hits taken (EI defenses[0].conditionDamageTakenCount)
  let conditionsTaken = 0;
  // stripsReceived: sum of boon strips taken (EI defenses[0].boonStrips)
  let stripsReceived = 0;

  for (const p of squadPlayers) {
    const sup = getEntitySupportTotals(details, p.id);
    if (sup) {
      cleansesApplied += sup.condiCleanse ?? 0;
      stripsLanded += sup.boonStrips ?? 0;
    }
    const def = getEntityDefenseTotals(details, p.id);
    if (def) {
      conditionsTaken += def.conditionDamageTakenCount ?? 0;
      stripsReceived += def.boonStrips ?? 0;
    }
  }

  const stabThroughBombsVal = stabThroughBombs(stabUptime, bombWindows);
  const resistanceAtBurst = meanBuff3s(squadPlayers, RESISTANCE_BUFF_ID, worst3sIncomingTSec, seriesLen);
  const aegisAtBurst = meanBuff3s(squadPlayers, AEGIS_BUFF_ID, worst3sIncomingTSec, seriesLen);

  return {
    cleansesApplied,
    conditionsTaken,
    stripsLanded,
    stripsReceived,
    stabThroughBombs: stabThroughBombsVal,
    resistanceAtBurst,
    aegisAtBurst,
  };
}

// ---------------------------------------------------------------------------
// Engage helpers
// ---------------------------------------------------------------------------

/**
 * Compute `keyCdsUsed0to10s`: fraction of squad players who cast at least one
 * "key" skill in the first 10 seconds (castTime ∈ [0, 10000) ms).
 *
 * Key skills are identified by matching the skill name from the native skill
 * catalog (variant-labelled, as EI's shimmed `skillMap` was) against
 * `KEY_SKILL_PATTERNS`; casts are the native rotation (`blocks.rotation`).
 */
function computeKeyCdsUsed0to10s(
  details: any,
  squadPlayers: CommanderMember[],
): number {
  if (squadPlayers.length === 0) return 0;
  const isKeySkill = new Map<number, boolean>();
  const keyOf = (id: number): boolean => {
    let key = isKeySkill.get(id);
    if (key === undefined) {
      const info = getSkillInfo(details, id);
      const skillName = info.known ? info.name : '';
      key = KEY_SKILL_PATTERNS.some(pat => skillName.includes(pat));
      isKeySkill.set(id, key);
    }
    return key;
  };
  let playersWithKey = 0;
  for (const p of squadPlayers) {
    const casts = getEntityCasts(details, p.id);
    if (!casts) continue;
    const usedKey = casts.some((cast) => keyOf(cast.skillId) && cast.castTimeMs >= 0 && cast.castTimeMs < 10_000);
    if (usedKey) playersWithKey++;
  }
  return playersWithKey / squadPlayers.length;
}

/**
 * Compute `squadHpAtEngage`: mean first health sample / 100 across squad.
 * Health is native `health_percents` (EI's `healthPercents`),
 * `Array<[timeMs, healthPct]>` where healthPct is 0–100. We use the first
 * sample (index 0) which corresponds to the fight start.
 * Defaults to 1.0 if no HP data is available.
 */
function computeSquadHpAtEngage(details: any, squadPlayers: CommanderMember[]): number {
  let sum = 0;
  let count = 0;
  for (const p of squadPlayers) {
    const hp = getEntityHealthPercents(details, p.id);
    if (Array.isArray(hp) && hp.length > 0) {
      sum += (hp[0][1] ?? 100) / 100;
      count++;
    }
  }
  return count > 0 ? sum / count : 1.0;
}

export function computeEngage(
  details: any,
  squadPlayers: CommanderMember[],
  stabUptime: number[],
  seriesLen: number,
): CommanderFightData['engage'] {
  const squadHpAtEngage = computeSquadHpAtEngage(details, squadPlayers);
  const keyCdsUsed0to10s = computeKeyCdsUsed0to10s(details, squadPlayers);

  // preEngageDowns: count squad down events with tSec < 3
  let preEngageDowns = 0;
  for (const p of squadPlayers) {
    for (const [startMs] of p.down) {
      if (startMs / 1000 < 3) preEngageDowns++;
    }
  }

  // stab0to10s: mean of stabUptime over [0, min(10, seriesLen))
  const stab0to10sLen = Math.min(10, seriesLen);
  const stab0to10s = stab0to10sLen > 0
    ? stabUptime.slice(0, stab0to10sLen).reduce((s, v) => s + v, 0) / stab0to10sLen
    : 0;

  return {
    squadHpAtEngage,
    keyCdsUsed0to10s,
    preEngageDowns,
    stab0to10s,
    dodgeStarvation: 'low', // TODO(task-8): real heuristic deferred
  };
}
