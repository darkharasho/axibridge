# axilog native unit 8c — the aggregators' last EI reads

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close cutover-report follow-ups 16 and 17 so the unit-8 aggregators read no EI JSON: the rest of `computePlayerAggregation` (global skill-damage maps, mitigation, the roster loop and identity), the private fight-outcome copies in `computeFightDiffMode` and `computeTimelineAndMapData`, and — only where a native source exists — `incrementalAggregation`'s `fightName` and `durationMS` fallback.

**Architecture:** `nativePlayerTotals.ts` (unit 8a's reader) gains the remaining per-entity row readers: outgoing per-skill rows with EI's global-map semantics, incoming per-skill rows with outcomes and `player_total`, curated-enemy per-skill stats, and per-minion damage-taken outcome rows. `ingestLogPlayerData` iterates `squadEntities(native)` instead of EI `players[]`; identity comes from the entity (`account`, `character`, `elite_spec`). The special-buff `statesPerSource` output half keeps its EI join because native has no per-source special-buff states (unit 7 F3) — documented, not forced. Each step is pinned by the equality oracle against `src/test/legacy/computePlayerAggregationEi.ts` (and the 8b legacy copies), both parses of `test-fixtures/axilog/wvw-small.anon.zevtc` at axilog 1.24.0, EI shimmed.

**Spec:** `docs/superpowers/specs/2026-08-16-axilog-native-format-migration-design.md` (unit 8); units 8a/8b plans and cutover-report entries.

## Measured facts (fixture)

| EI read | Native source | Result |
|---|---|---|
| `targets[].totalDamageDist[0][]` `{totalDamage, connectedHits, min}` (mitigation's global enemy stats) | curated enemy `damage.by_entity[id].by_skill[id]` `{total, connected_hits, min}` | 323/323 rows |
| `players[].totalDamageTaken[0][]` `{blocked, evaded, glance, missed, invulned, interrupted, hits}` | `by_skill_taken[id].outcomes` + `attempt_hits` | exact on the sampled row; full oracle in Task 2 |
| `minions[].totalDamageTakenDist[0][]` outcomes | `blocks.minions…taken[id]` (inline outcome columns) | Task 2 |
| `totalDamageTaken[]` `{totalDamage, hits, playerTotal}` + `skillMap`/`buffMap` names | `by_skill_taken` `{total, outcomes.attempt_hits, player_total}` + `getSkillInfo` / buff fallback | Task 1 |
| `totalDamageDist` / `targetDamageDist` (global `skillDamageMap`) | `damage…by_skill` / curated `per_target…by_skill`, `contribution.downs_contribution_by_skill` | Task 1 |
| `players[]` loop, `name`, `profession`, `hasCommanderTag`, `combatReplayData` (distance fallback) | `squadEntities`, `character`, `elite_spec`, `commander.segments`, `createDistanceToTagResolver` (native `dist_to_com`) | Task 3 |

## Tasks

1. **Global skill-damage maps** — `skillDamageMap` and `incomingSkillDamageMap` from native rows; oracle per canonical skill id in both `skillDamageSource` modes; sentinel: no `blocks.damage` → empty maps.
2. **Mitigation** — global enemy stats from curated enemy `by_skill`; per-player and per-minion outcome counts from `by_skill_taken.outcomes` and `blocks.minions`; oracle on `damageMitigationPlayersMap`, `damageMitigationMinionsMap` and both cumulative maps; sentinel: no `blocks.minions` → no minion rows.
3. **Roster loop and identity** — iterate squad entities; identity, commander, character names, distance (native resolver; unknown → 0 as before), fight duration from the encounter, revive-summary key from the joined entity; the special-buff output half keeps its EI player join (no native source). Oracle: every accumulator equal or allowlisted; sentinels: no native squad → nothing ingested; relog stubs.
4. **Fight-outcome copies** — `computeFightDiffMode`, `computeTimelineAndMapData` call the shared helpers; oracle on their outcome/downs fields.
5. **`incrementalAggregation` `fightName` / `durationMS` fallback** — move only if native has a source; otherwise record why they stay.
6. **Corpus check `unit8c.ts`, cutover report, viewer, EI-read inventory.**

---

## Execution notes (2026-12-04)

- All six tasks shipped. Tasks 1-3 landed as one commit (the roster rewrite touches every slice).
- Task 5: both items had a native source. `fightName` → `getEncounterLabel` (`encounter_name` /
  `encounter.map`); the `durationMS` fallback was dead (the boon roster is native) and is removed.
- Allowlist: target-mode skill hits (EI double count), one merged-row icon, special-buff table order.
- The special-buff `statesPerSource` output half keeps its EI join (no native source).
- The EI-read inventory is in the cutover report (§5, Unit 8c).
