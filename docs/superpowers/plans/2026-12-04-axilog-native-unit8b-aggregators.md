# axilog native unit 8b — fight-level results, commander stats, incremental aggregation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish the aggregator bucket of the axilog native migration (spec unit 8): one shared native answer for fight-level results (outcome, squad/enemy downs and deaths, squad size, enemy count, enemy professions), `computeCommanderStats` on native, and `incrementalAggregation`'s own EI reads moved slice by slice. Confirm `attendance.ts` needs nothing.

**Architecture:** The fight-level helpers live once, in `packages/bridge-metrics/src/computePlayerAggregation.ts` (already exported to the renderer through `src/renderer/stats/computePlayerAggregation.ts`), built on unit 8a's `nativePlayerTotals` readers and a new `curatedTargetEntities` beside `curatedTargetPredicate` in `nativeDamage.ts`. The private copies in `computeCommanderStats.ts` and `incrementalAggregation.ts` are deleted and call the shared ones. `computeCommanderStats` keeps its exported `CommanderEntry` type and selects the commander from native entities (`entity.commander`). Each step is pinned by an equality oracle against a frozen EI copy (`src/test/legacy/`), both parses of `test-fixtures/axilog/wvw-small.anon.zevtc` at axilog 1.24.0, `{ everything: true }`, EI half shimmed.

**Spec:** `docs/superpowers/specs/2026-08-16-axilog-native-format-migration-design.md` (unit 8). Unit 8a's plan: `2026-12-04-axilog-native-unit8a-player-aggregation.md`.

## Scope (in order)

| # | Slice | EI reads today | Task |
|---|---|---|---|
| 1 | Fight-level results | `players[].defenses[0].{downCount,deadCount}`, `statsTargets[t][].{downed,killed}`, `success`, `partitionSquadPlayers(players)`, `targets[].isFake`/`profession`; three copies (bridge-metrics, `computeCommanderStats`, `incrementalAggregation.resolveFightOutcomeForDisplay`) plus the timeline entry and enemy-class fallback in `incrementalAggregation.ingest` | 1-2 |
| 2 | `computeCommanderStats` | commander pick (`hasCommanderTag`, `activeTimes`), identity, `defenses[0]`, `buffUptimes` (boon uptime, incoming boon rows, `statesPerSource` 5 s buckets), `totalDamageTaken` + `skillMap`/`buffMap` names, `powerDamageTaken1S`, `combatReplayData.{down,dead}` for squad, commander and enemy targets | 3 |
| 3 | `incrementalAggregation` slices | `processIncomingDamagePerSecond` (`damageTaken1S`, `defenses`), `processSquadComp` (roster/group/profession), replay damage samples (`damage1S`), `damageModMap`/`personalDamageMods`, the `boonTableLogs` EI player projection, `logHasDetailedRoster` | 4+ |
| 4 | `attendance.ts` | none — reads the published rollup payload | 5 (record only) |

## Global constraints

Same as unit 8a: oracle equality or a reviewed allowlist entry naming the right side; at least one sentinel per task (absent block / absent entity / gate off); EI `profession` is native `elite_spec` (`getEntityProfession`); join EI players to entities by `instanceID` ↔ `instid`; do not edit EI helpers the frozen copies import; exported types unchanged; `--maxWorkers=2` (1 for full suites); rebuild `packages/bridge-metrics` with `npx tsup`; unsigned commits with the trailer; no tsbuildinfo, no `.superpowers/`.

## Measured facts (fixture)

| EI | Native | Result |
|---|---|---|
| squad downs+deaths / deaths | Σ `defenses.downs_taken + deaths` / `deaths` over squad entities | 13 / 0 both |
| enemy downs+kills / kills | Σ curated `per_target.detail.downed + killed` / `killed` | 15 / 6 both |
| `partitionSquadPlayers(players).squadPrimaries.length` | distinct account keys over active squad entities | 37 = 37 |
| `targets.filter(!isFake).length` | `enemy_player` entities (curated targets) | 32 = 32 (`targets[].instanceID` ↔ `instid`, all `enemy_player`) |
| `resolveProfessionLabel(t.profession)` | `resolveProfessionLabel(getEntityProfession(e))` | 32/32 equal multiset |
| commander `hasCommanderTag` + `activeTimes[0]` | `entity.commander` + `replay.by_entity[id].active_ms` | 1 commander, same entity, 49264 ms |
| `targets[].combatReplayData.down` / `.dead` | `replay.tracks.by_entity[id].down_intervals` / `dead_intervals` | 32/32 each, identical intervals |
| `players[].combatReplayData.dead` | `replay.by_entity[id].dead` | 37/37 |
| boon `buffUptimes` raw (`stacking ? presence : uptime`) | `boons.by_entity[id][buff].uptime_pct` | (both are uptime_pct; measured in Task 3) |
| boon `statesPerSource` | `boons…per_source.by_source` | summed per bucket; keys unused (Task 3) |
| `totalDamageTaken` rows | `getEntityIncomingSkillRows` (unit 6, 1391/1391) | names via catalog (Task 3) |
| `powerDamageTaken1S` | `series.by_entity[id].power_damage_taken` (`getEntityDamageTakenSeries`) | measured in Task 3 |

### Traps

1. **`combat_participant` is always true for squad members**, so it cannot stand in for EI's `isCombatInactiveEntry`. Native's relog dedupe means idle relog stubs do not exist; a squad entity counts as inactive only when its damage, defenses, support, cc and healing rows are all zero and it generated no boon.
2. **Enemy count on a non-WvW log.** EI's `targets[]` there are bosses. `curatedTargetEntities` follows `curatedTargetPredicate`: enemy players when there are any, none on a WvW log without them, else combat-participant NPCs. No PvE fixture exists, so that branch is unmeasured and documented as such.
3. **Enemy down/dead times live on the position tracks** (`replay.tracks`), which are gated on `{ replay: true }`, not on `replay.by_entity` (squad only). Absent tracks must read as "unknown" (`null`), as absent `combatReplayData` did.

## Tasks

### Task 1: shared native fight-level helpers
- [ ] Freeze nothing new (the EI versions live in `src/test/legacy/computePlayerAggregationEi.ts`).
- [ ] Add `curatedTargetEntities` (nativeDamage) and, in `computePlayerAggregation.ts`, native `getFightDownsDeaths`, `getFightOutcome`, `getFightSquadCount`, `getFightEnemyCount`, `getFightEnemyProfessionCounts`; use them for `wins/losses`, the downs/deaths totals, `totalSquadSizeAccum`, `totalEnemiesAccum`, `enemyProfessionCounts`.
- [ ] Oracle (`src/test/__tests__/unit8bAggregators.oracle.test.ts`): each helper equals the EI version; the aggregator's fight-level fields equal the frozen copy. Sentinels: no `blocks.defenses` → squad downs 0; no enemy players on a WvW log → enemy count 0 and enemy downs 0; no native → outcome falls back to `details.success`.

### Task 2: point the copies at the shared helpers
- [ ] Delete the private `getFightDownsDeaths`/`getFightOutcome` in `computeCommanderStats.ts` and the inline copy in `incrementalAggregation.resolveFightOutcomeForDisplay` (roster gate becomes "has squad entities"); the timeline entry's squad/friendly/enemy counts and the enemy-class fallback use the shared helpers.

### Task 3: `computeCommanderStats` on native
- [ ] Freeze `src/test/legacy/computeCommanderStatsEi.ts` first. Commander from `entity.commander` (longest `active_ms`, then account); identity from the entity; defenses via `getEntityDefenseTotals`; allies down/dead via defenses; boon uptime and incoming boon rows from `blocks.boons` (`uptime_pct`, `per_source`); incoming skill rows from `getEntityIncomingSkillRows`; incoming damage buckets from the `power_damage_taken` series; replay times from `replay.by_entity` (squad) and `replay.tracks` (enemies). Oracle: every `CommanderEntry` field equal or allowlisted; sentinels for absent tracks and absent boons.

### Task 4+: `incrementalAggregation` slices
- [ ] One commit per slice, each with an oracle against a frozen copy of the slice: incoming damage per second, squad composition, replay damage samples, damage-mod catalogs, the boon-table projection and the detailed-roster gate. Stop at a clean slice boundary if the PR grows too large.

### Task 5: `attendance.ts`, corpus check, report, viewer
- [ ] Record why `attendance.ts` needs no change; `scripts/corpus-oracle/checks/unit8b.ts`; cutover-report entry; `npm run build:viewer`.

---

## Execution notes (2026-12-04)

- Tasks 1-3 shipped as planned; the commander entry is deep-equal to the frozen EI copy with no
  allowlist entry at all.
- Task 4 shipped five slices: incoming damage per second, squad composition, replay DPS samples and
  damage spikes, the damage-modifier catalog (carrying `catalogs.damage_mods` and
  `damage_mods.personal`), and the detailed-roster gate plus the dead EI boon-table projection; and
  the fight duration reads `encounter.duration_ms`. The one allowlist entry is same-second spike
  order.
- Not done: `fightName` labels and the boon-table `durationMS` fallback (shim fields); the private
  fight-outcome copies in `computeFightDiffMode`/`computeTimelineAndMapData` (outside this scope).
- `attendance.ts` confirmed unchanged (reads the published rollup only).
