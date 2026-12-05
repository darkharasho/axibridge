# axilog native unit 11 — the EI readers no unit owned

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** migrate the remaining EI readers listed under "No owner" in the cutover report (§5, after
unit 10) to the native report, one reviewable sub-unit at a time. Out of scope: the special-buff
output half (no native source) and Step N's parser and cache plumbing.

**Spec:** `docs/superpowers/specs/2026-08-16-axilog-native-format-migration-design.md`; inventory in
`docs/axilog-cutover-report.md` §5 (Unit 10, "Remaining EI JSON reads").

**Open product questions stay as they are:** follow-up 18 (Allies Revived = aftercast saves) and
follow-up 20 (Distance to Tag includes the commander) keep their current output.

## Split

Each sub-unit is its own branch off `main`, opened after the previous one merges (they touch
different files; the shared files are the corpus check index and the cutover report, which only
gain entries).

| Sub-unit | Scope |
|---|---|
| **11a — revives** | `reviveDerivation.ts` (`deriveReviveLogSummary` and helpers), `computeReviveDetail.ts` (Revives section), and the callers' keying: `computePlayerAggregation`'s revive key, the Discord Revives board |
| **11b — fight-level renderer stats** | `computeIncomingSkillsByPlayer`, `computeControlTimeline`, `computeStabPerformance`, `computeTagDistanceDeaths`, `computeFightBreakdown` |
| **11c — shared helpers** | `src/shared/commanderMetrics/*`, `movementData`, `squadGuilds`, `teamMapFromLog`'s `wvWMapData` fallback, the `skillMap` fallbacks in `nativeBoons` and `skillCanonicalId` |
| **11d — UI drill-downs** | `StatsView.tsx` drill-downs, `ExpandableLogCard.tsx` |

## 11a — revives

| EI read | Native source |
|---|---|
| roster: `players[]` minus `notInSquad` | `squadEntities(native)` |
| `combatReplayData.{down,dead}` | `blocks.replay.by_entity[id].{down,dead}` (interval half, every parse) |
| `rotation[].skills[].{castTime,duration}` | `blocks.rotation.by_entity[id].casts` (`getEntityCasts`) |
| `skillMap` names (name-matched utilities) and icons | `catalogs.skills` (`getSkillInfo`), only for ids the catalog knows |
| `instanceID` / `account` join for native hand channels | entity id / `instid`, then account |
| `activeTimes[0]`, else `durationMS` (rate denominator) | `getEntityActiveMs` (`replay.by_entity[id].active_ms`), else `encounter.duration_ms` |
| `account`/`name`/`profession` key | `reviveeEntityKey(entity)`: account, else character, `|` elite spec |

Tasks:

1. Freeze `src/test/legacy/reviveDerivationEi.ts` and `computeReviveDetailEi.ts`; repoint the
   legacy aggregation and Discord copies at the frozen derivation.
2. Rewrite the derivation over the native squad; `iolRevives` gains `entityId`; the
   `playerKey` option takes an entity. `computeReviveDetail` reads active time and later downs
   natively. Ties in the section break on key / skill id.
3. Restate the EI-shaped revive tests through `withPlayerStatsNative`; oracle
   `src/test/__tests__/unit11aRevives.oracle.test.ts` (summary, section, sentinels, profession trap).
4. Corpus check `scripts/corpus-oracle/checks/unit11a.ts`; full-corpus run of every check;
   cutover report; viewer rebuild (bridge-metrics changed).

## 11b — fight-level renderer stats

| Module | EI read | Native source |
|---|---|---|
| all five | roster `players[]` minus `notInSquad`; `account`/`name`, `group`, `profession` | `squadEntities`; `account`/`character`, `subgroup`, `elite_spec` (`getEntityProfession`) |
| all with labels/durations | `fightName`, `durationMS` | `getEncounterLabel`, `getEncounterDurationMs` (the slice frame label seed carries both) |
| `computeIncomingSkillsByPlayer` | `totalDamageTaken` (`totalDamage`, `hits`); `skillMap`/`buffMap` names and icons; `canonicalSkillId` over `skillMap` | `getEntityIncomingSkillDetail` (attempt hits); `getSkillInfo`, then `catalogs.buffs`; `canonicalNativeSkillId` |
| `computeStabPerformance` | `damageTaken1S` / `powerDamageTaken1S` | `getEntityDamageTakenSeries` (`damage_taken`, else `power_damage_taken`) |
| `computeTagDistanceDeaths`, `computeFightBreakdown` | `players.length > 0` outcome gate | `hasNativeSquad` |
| `computeFightBreakdown` | `partitionSquadPlayers` primaries; `targets[]` (no fakes/NPCs), professions, `teamID`; `dpsAll[0].damage`; `defenses[0].{damageTaken,downCount,deadCount}`; `statsAll[0].saved` (follow-up 18, kept); `boonsAppliedCount` (from `boonsStates`) | `getFightSquadMembers` / `getFightFriendlyMembers`; `curatedTargetEntities`, `getFightEnemyClassLabels`, entity team colour; `getEntityOutgoingDamage`; `getEntityDamageTakenTotal`, `getEntityDefenseTotals`; `rotation.aftercast.saved_count`; `countEntityBoonApplications` (new, `nativeBoons`) |

Tasks:

1. Freeze the five modules in `src/test/legacy/`.
2. Rewrite them over the native squad; `countEntityBoonApplications` folds `blocks.boons` states as
   axilog folds EI's `boonsStates`; the slice label seed gains the native zone and duration.
3. Restate the EI-shaped unit tests natively; oracle
   `src/test/__tests__/unit11bFightStats.oracle.test.ts` with sentinels and the profession trap
   (both sides computed by `src/test/unit11bFightStats.ts`).
4. Corpus check `scripts/corpus-oracle/checks/unit11b.ts`; full-corpus run; cutover report; viewer
   rebuild.

## 11c — shared helpers

| Module | EI read | Native source |
|---|---|---|
| `commanderMetrics/*` | `durationMS`, `fightName` | `getEncounterDurationMs`, `getEncounterEiFightName` (new; EI's `Detailed WvW - <map>` spelling, which `fightId` keys on) |
| | `players[]` (squad / `notInSquad`), `account ?? name`, `profession`, `combatReplayData.{down,dead}` | `squadMembers` / `allyMembers` (new, `commanderMetrics/shared.ts`): native entities, `replay.by_entity[id].{down,dead}` |
| | `buffUptimes[].states` (Stability, Resistance, Aegis) | `getEntityBuffStates`, fetched once per member and buff |
| | `damageTaken1S[0]`, `extHealingStats.healing1S[0]`, `healthPercents` | `getEntityDamageTakenSeries`, `getEntityHealingSeries` / `getEntityHealthPercents` (new, `nativeSeries`) |
| | `support[0].{condiCleanse,boonStrips}`, `defenses[0].{conditionDamageTakenCount,boonStrips,damageTaken}`, `dpsAll[0].damage` | `getEntitySupportTotals`, `getEntityDefenseTotals`, `getEntityDamageTakenTotal`, `getEntityOutgoingDamage` |
| | `rotation` + `skillMap` names (key cooldowns) | `getEntityCasts` + `getSkillInfo` |
| | `partitionSquadPlayers` counts; `targets[]` (`enemyPlayer`), class from the target name, `teamID` | `getFightSquadMembers` / `getFightFriendlyMembers`; `enemyPlayerEntities`, `getEntityProfession`, entity team colour + `encounter.teams` |
| | `targets[].combatReplayData.dead` (kills) | **kept** (native tracks drop deaths that end in a despawn; follow-up 22), native tracks only as the fallback |
| `movementData.buildMovementData` | `durationMS`; `players[]` joined by account: `buffUptimes`, `rotation`, `healthPercents`, `damageTaken1S` | `getEncounterDurationMs`; the entity's own `blocks.boons` states, `blocks.rotation` casts, `health_percents`, `damage_taken` series |
| `squadGuilds.extractSquadGuilds` | `players[]` `guildID` (`partitionSquadPlayers`) | squad entities' `guild_id`, one per person; EI kept only for details with no native report (Step N) |
| `nativeBoons.resolveBoonSourceSkill` | `skillMap` names/icons | `getSkillInfo` name, the catalog's own icon, else the generic placeholder |
| `skillCanonicalId` | `canonicalSkillId(details)` over `details.skillMap` | `canonicalSkillIdInMap(nameMap)`; only `canonicalNativeSkillId` calls it. The EI version is a legacy-only copy |
| `wvwTeams.teamMapFromLog` | `wvWMapData` fallback | **kept for Step N**: native `encounter.teams` already wins and is present in all 184 corpus fights; the fallback is reached only by details with no native report (old cache entries) |

## 11d — UI drill-downs

Both surfaces were React components with their data shaping inline. Each is pulled out into a pure
function; the component renders its result. The pre-migration inline code is lifted verbatim into
legacy pure functions for the oracle and the corpus.

| Surface | EI read | Native source |
|---|---|---|
| `ExpandableLogCard.tsx` → `buildLogCardData` (`src/renderer/logCardData.ts`) | `players[]`, `targets[]`, `partitionSquadPlayers`, `dpsAll`, `defenses`, `support`, `statsTargets`, `teamID`, `stabGeneration` (after `applySquadStabilityGeneration`), the distance resolver over EI rows, the revive key over EI rows, `fightName`/`encounterDuration`/`durationMS` | the unit 10 Discord readers: squad/friendly entities, `getFightSquadMembers`/`getFightFriendlyMembers`, `curatedTargetEntities`, `getEntityOutgoingDamage`, `getEntityDefenseTotals`, `getEntitySupportTotals`, `getEntityTargetStats`, `computeEntityIncomingDisruptions`, the `computeEntity*` metrics, `computeSquadStabilityGenerationNative`, `buildNativeDistanceLookup` (rounded, as EI's resolver), `reviveeEntityKey`, entity team colour via `encounter.teams`, `getEncounterLabel`/`getEncounterDurationMs` |
| `StatsView.tsx` spike / incoming-strike fallbacks → `statsViewDrilldowns.ts` | inline duplicates of the spike aggregator over `players[]` (`targetDamageDist`, `totalDamageDist`, `targetDamage1S`, `damage1S`, `combatReplayData`), `targets[].totalDamageDist`, `skillMap`/`buffMap`, `durationMS`, `timeStartStd` | the aggregator modules themselves (`computeSpikeDamageData`, a solo `ingestLogSpikeDamage`, `ingestLogIncomingStrikeDamage`) and the entity's `blocks.replay.by_entity` row |

Tasks: extract both pure functions and their EI twins; oracle
`src/test/__tests__/unit11dUiDrilldowns.oracle.test.ts` (both sides from
`src/test/unit11dDrilldowns.ts`); corpus check `scripts/corpus-oracle/checks/unit11d.ts`;
cutover report with the final EI-read inventory; viewer rebuild.
