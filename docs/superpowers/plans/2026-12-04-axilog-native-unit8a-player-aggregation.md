# axilog native unit 8a — `computePlayerAggregation` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move `packages/bridge-metrics/src/computePlayerAggregation.ts` off Elite Insights' JSON and onto axilog's native blocks, slice by slice, the way units 6 and 7 moved their modules — every slice pinned by the equality oracle against the frozen EI copy (`src/test/legacy/computePlayerAggregationEi.ts`).

**Architecture:** One new reader, `nativePlayerTotals.ts`, projects the native `defenses` / `support` / `cc` / `contribution` / `damage.per_target[].detail` / `minions` rows onto the EI field names the metric spec (`DEFENSE_METRICS`, `SUPPORT_METRICS`, `OFFENSE_METRICS` in `statsMetrics.ts`) is keyed on. Those names are the published metric ids, not EI shape: the spec, `metrics-methods.json` and every persisted `playerStats` frame use them. `nativeHealing.ts` gains the per-ally rows. The aggregator keeps its `players.forEach` iteration and the `instanceID` ↔ `instid` join unit 7 introduced; each slice switches its reads to the joined entity. Replacing the iteration itself is the last task (Task 9), once nothing inside the loop reads the EI player.

**Tech Stack:** TypeScript, vitest, `@axiapps/axilog` 1.24.0 native container (schema 1.0), `@axiapps/bridge-metrics` workspace package.

**Spec:** `docs/superpowers/specs/2026-08-16-axilog-native-format-migration-design.md`, unit 8 ("The aggregators" — a bucket, to be split). Unit 8a is `computePlayerAggregation.ts`; unit 8b is `incrementalAggregation.ts`, `computeCommanderStats.ts`, `attendance.ts`.

## Scope

`ingestLogPlayerData` still reads EI in these slices (line numbers at `8ebd61bb`):

| # | Slice | EI reads | Task |
|---|---|---|---|
| A | per-player dashboard scalars (~789-838, 1238, 1253) | `defenses[0]`, `support[0]`, `statsAll[0]` (CC), `statsTargets` (kills/downs/interrupts), `dpsAll[0]`, `extHealingStats`/`extBarrierStats` (squad healing/barrier), `rotation` (Vindicator dodge), `stabGeneration` (via `applyStabilityGeneration(players, buffMap)`), `activeTimes`, `profession`, `durationMS` | 3 |
| B | `defenseTotals`, `defenseMinionDamageTaken` (~1001-1040) | `defenses[0]`, `minions[].totalDamageTakenDist` | 3 |
| C | `supportTotals` (~1041-1087) | `support[0]`, `defenses[0]` (moved stun fields) | 3 |
| D | `healingTotals` (~1089-1135) | `rotation` + `skillMap` (res utility), `outgoingHealingAllies` / `outgoingBarrierAllies` positional over `players[]` | 4 |
| E | `offenseTotals` (~1137-1236) | `statsTargets`, `statsAll` (rate fallback), `dpsAll`, `support`, `targetDamageDist` (Battle Standard) | 4 |
| F | fight-level: wins/losses, downs/deaths, squad size, enemy count, enemy professions | `players[].defenses`, `statsTargets`, `success`, `targets[]` | 5 |
| G | `skillDamageMap`, `incomingSkillDamageMap` | `totalDamageDist`, `targetDamageDist`, `totalDamageTaken`, `skillMap`, `buffMap` | 6 |
| H | `damageModTotals`, `incomingDamageModTotals` | `damageModifiers`, `incomingDamageModifiers` | 6 |
| I | incoming non-damaging conditions | `buffUptimes` | 7 |
| J | mitigation | `player_damage_mitigation` (absent on axilog), `totalDamageTaken` outcomes, `minions[]`, `targets[].totalDamageDist` | 8 |
| K | roster/identity: iteration, commander, distance fallback, `battleStandardSkillId`, revive summary key | `players[]`, `hasCommanderTag`, `combatReplayData`, `skillMap` | 9 |

Already native and untouched: outgoing conditions (5b), incoming condition damage (5c), the three `computeSpecialTables` inputs (7), distance scalars via `createDistanceToTagResolver` (3). The special-buff `statesPerSource` output half has no native source (unit 7 F3) and stays as is.

**PR boundary.** Tasks 1-4 + 10 move every per-player total in `playerStats` (slices A-E) and are one coherent PR. Tasks 5-9 are planned here in outline and re-measured when reached; if they do not fit the same PR they ship as a follow-up under this plan.

## Global constraints

- Native container is schema 1.0 at axilog 1.24.0. No axilog or schema change.
- Every task is pinned by the equality oracle: `shimmedOracleFixture()` (`src/test/shimmedOracle.ts`), `computePlayerAggregation` over `{ ...ei, native }` vs `computePlayerAggregationEi` (frozen) over `ei`, both `{ everything: true }`. Equality, or an allowlist entry naming the right side.
- **Every task has a sentinel test** — absent block, absent entity, `not_computed`/`unsupported` coverage, or an absent field — not only populated data.
- EI players join native entities by `instanceID` ↔ `instid`, never `id`. EI `profession` is native `elite_spec` (`getEntityProfession`). A squad player with no joined entity contributes no native-derived value (unit 7's rule).
- Do not change the EI helpers (`dashboardMetrics.ts`/`combatMetrics.ts` player functions): the frozen copy imports them live, so changing them moves the baseline. Native twins are added beside them.
- Accumulator and return types do not change (`PlayerStats`, `PlayerAggregationAccumulators`).
- vitest `--maxWorkers=2`; `npm run typecheck` clean; `(cd packages/bridge-metrics && npx tsup)` after touching the package; `npm --prefix packages/bridge-metrics test` as well as the app suite.
- Unsigned commits ending with the `Co-Authored-By` trailer; never commit `tsconfig.node.tsbuildinfo` or `.superpowers/`.

---

## Measured facts (fixture, axilog 1.24.0, 37 squad players joined)

### Defenses — `blocks.defenses.by_entity[id]` (+ `blocks.damage.taken`)

| EI `defenses[0]` | Native | Result |
|---|---|---|
| `blockedCount`, `evadedCount`, `dodgeCount`, `missedCount`, `interruptedCount`, `invulnedCount` | `blocked_count`, `evaded_count`, `dodge_count`, `missed_count`, `interrupted_count`, `invulned_count` | 37/37 each |
| `damageBarrier` / `damageBarrierCount` | `barrier_damage` / `barrier_count` | 37/37 |
| `conditionDamageTaken`/`Count`, `powerDamageTaken`/`Count` | `condition_damage`/`_count`, `power_damage`/`_count` | 37/37 |
| `downCount` / `deadCount` | `downs_taken` / `deaths` | 37/37 |
| `receivedCrowdControl` | `received_cc_count` | 37/37 |
| `boonStrips` (incoming) | `boon_strips_taken` | 37/37 |
| `damageTaken` | `blocks.damage.by_entity[id].taken` | 37/37 |
| `damageTakenCount`, `downedDamageTaken`, `downedDamageTakenCount`, `conditionCleanses` | none | absent on axilog EI too (`undefined` 37/37); both sides add 0 |

### Support — `blocks.support` + `blocks.cc` + `blocks.contribution`

| EI `support[0]` | Native | Result |
|---|---|---|
| `condiCleanse`, `condiCleanseSelf`, `condiCleanseMinions` | `cleanses`, `cleanses_self`, `cleanses_minions` | 37/37 |
| `condiCleanseArcdps{,ByMinion,OnMinion}` | `cleanses_arcdps{,_by_minion,_on_minion}` | 37/37 |
| `boonStrips`, `boonStripsArcdps{,ByMinion,OnMinion}` | `strips`, `strips_arcdps{,…}` | 37/37 |
| `boonStripsTime` (**seconds**) | `strips_duration_ms / 1000` | 37/37 |
| `boonStripDownContribution` / `…Time` (s) | `contribution.downs_contribution.strips` / `strips_duration_ms / 1000` | 37/37 |
| `stunBreak` | `cc.by_entity[id].stun_breaks` | 37/37 |
| `removedStunDuration` (**seconds**) | `cc…removed_stun_duration_ms / 1000` | 37/37 (raw ms 22/37 — the zeros) |
| `resurrects` | `resurrects` | 37/37 |
| `condiCleanseTime`, `condiCleanseTimeSelf`, `resurrectTime` | none | absent on axilog EI too; both add 0 |

### Per-target stats — `blocks.damage.by_entity[id].per_target[t].detail`, `t` curated

`curatedTargetPredicate` (unit 4 #90: `enemy_player` targets; on this fixture the 32 enemy entities are exactly EI's 32 `targets[]`).

| EI `statsTargets[t][0]` summed | Native `detail` summed over curated `t` | Curated | Unfiltered |
|---|---|---|---|
| `connectedDamageCount`, `connectedDmg` | `connected_hits`, `connected_damage` | 37/37 | 1/37 |
| `connectedDirectDamageCount`, `directDmg` | `direct_count`, `direct_damage` | 37/37 | 1/37 |
| `criticalRate`, `criticalDmg` | `crit_count`, `crit_damage` | 37/37 | 8/37 |
| `flankingRate`, `glanceRate` | `flank_count`, `glance_count` | 37/37 | 2/37, 35/37 |
| `missed`, `evaded`, `blocked`, `invulned` | same names | 37/37 | 34, 37, 12, 8 /37 |
| `interrupts`, `killed`, `downed` | same names | 37/37 | 33, 35, 31 /37 |
| `downContribution` | `downs_contribution_damage` | 37/37 | 37/37 |
| `againstDownedCount`/`Damage` | `against_downed_count`/`_damage` | 37/37 | 37/37 |
| `appliedCrowdControl`/`Duration` | `applied_total` / `applied_duration_ms` (EI ms too) | 37/37 | 25/37 |
| `appliedCrowdControl{,Duration}DownContribution` | `applied_downs_contribution` / `applied_duration_downs_contribution_ms` | 37/37 | 37/37 |
| `critableDirectDamageCount` | `critable_direct_count` | **EI absent** (0/37 carry it) | — |

### Other scalars

| EI | Native | Result |
|---|---|---|
| `dpsAll[0].damage` | `damage.total` | 37/37 |
| `dpsAll[0].dps` (integer) | `damage.dps` (= `total / duration_s`, unrounded) | 0/37 raw, 37/37 `Math.round`, max \|Δ\| 0.496 |
| `dpsAll[0].breakbarDamage` | `damage.breakbar_damage_dealt` | 37/37 |
| `computeDownContribution(p)` | `computeEntityDownContribution` (unit 6) | 37/37 |
| `computeSquadHealing/Barrier(p)` | `computeEntitySquadHealing/Barrier` (unit 6) | 37/37 |
| `computeOutgoingCrowdControl(p)` | `computeEntityOutgoingCrowdControl` (unit 6) | 37/37 |
| `stabGeneration` | `computeSquadStabilityGenerationNative` (unit 6) | 9/37 exact, max \|Δ\| 0.886 s (EI 3-dp rounding; allowlisted in unit 6) |
| `getVindicatorDodgeCasts` (`rotation` id 62730) | `getEntityCasts` filtered to 62730 | 37/37 (all 0 on the fixture — a stub test carries the non-zero case) |
| `activeTimes[0]` / `profession` / `hasCommanderTag` / `group` | `active_ms` / `elite_spec` / `entity.commander` / `subgroup` | 37/37 each |
| healing by ally, categorised (`healing`/`downedHealing`/`barrier` × `squad`/`group`/`self`/`offSquad`) | `healing…detail.by_ally[allyId]`, category from the ally entity's `role`/`subgroup` | 37/37 (all 12 category sums) |
| `minions[].totalDamageTakenDist` by normalized name | `blocks.minions.by_entity[id][].taken[*].total`, name via `catalogs.minions[minion_id].name` | 37/37 by name; 35/35 rows |

### Findings that change behaviour

- **F1 — Critical Rate uses the per-target denominator.** EI's `statsTargets` carries no `critableDirectDamageCount` (0/37), so the rate-denominator guard (`offenseRateDenominator.test.ts`) substitutes `statsAll`'s whole-fight pair (numerator 224 over 226 on entity 17) — every hit including NPCs. Native `detail` carries `critable_direct_count` per target, so Critical Rate becomes the enemy-player rate like every other offense column (131/131 on entity 17). Native is right: the substitution existed only because the per-target denominator was missing. Allowlisted (`offense.criticalRate`).
- **F2 — strips under the `duration`/`tiered` methods.** `getPlayerStrips` passes EI `boonStripsTime` (seconds) as ms — cutover-report follow-up 8. The native path feeds `strips_duration_ms`, as unit 6 did for incoming strips. The default `count` method is unchanged; `duration` reads 1000× higher (correct) and `tiered` stops putting every strip in the short tier. Allowlisted (`strips.durationUnits`).
- **F3 — DPS is unrounded.** EI rounds `dps` to an integer per log; native is `total / duration`. Sums differ by < 0.5 per player per log. Allowlisted with that bound (`dps.rounding`).
- **F4 — stability is the unit-6 native generation.** Same bounded 3-dp rounding difference unit 6 allowlisted, now in `playerStats.stab`.

### Traps

1. **Seconds vs ms.** `boonStripsTime`, `boonStripDownContributionTime` and `removedStunDuration` are EI seconds and are published as seconds (`isTime` support metrics). The projection divides native ms by 1000 for those three and nothing else. `appliedCrowdControlDuration` is ms on both sides.
2. **`per_target` includes NPCs.** Unfiltered sums match 1-37/37 depending on the field; always filter with `curatedTargetPredicate`, which also handles the WvW-with-no-enemies case (#92).
3. **`by_ally` category comes from the ALLY entity.** EI indexed `players[allyIdx]` positionally; native keys by ally entity id. `squad` = ally `role === 'squad'`; `group` = squad ally with `subgroup === healer.subgroup`; `self` = ally id = healer id; `offSquad` = any non-squad ally (EI's `notInSquad`). An ally id with no entity counts as off-squad.
4. **Availability counters test presence.** `condiCleanseMinionsLogs` / `condiCleanseArcdpsLogs` count logs whose support row *carried* the field. Native `SupportEntity` always has both, so they count every log with a support row — which is what EI-from-axilog did too.
5. **`if (p.defenses?.[0])` / `if (p.support?.[0])` guards become block-presence guards.** Absent `blocks.defenses` (not computed or not carried) must leave `defenseTotals` untouched — no zero keys — and likewise support. A present block with no row for this entity is a measured zero (the reader returns a zero row).
6. **Res-utility keys use the raw signed cast id**, not the canonical id: `resUtility_s<id>`. Names come from the labelled catalog name (`getSkillInfo`), which equals the shimmed `skillMap` name 515/515.
7. **`stabGeneration` is no longer mutated onto EI players.** `applyStabilityGeneration` stays called only while something else reads `p.stabGeneration` (nothing in this module after Task 3) — delete the call and its import.

### Carry-set (Task 2)

`blocks.minions` 61.7 KB and `catalogs.minions` 1.0 KB on the fixture. Everything else Tasks 1-4 read (`defenses`, `support`, `cc.by_entity`, `contribution`, `damage`, `healing`, `rotation`, `replay`, `boons`, `catalogs.skills`) is already carried. Not carried and not needed by Tasks 1-4: `hit_stats` (18.4 KB — only the EI rate fallback read its counterpart), `damage_mods` (62.3 KB, Task 6).

---

## Deliberate non-goals

1. No change to `PlayerStats`, the accumulators, or the metric ids.
2. Do not edit EI helpers the frozen copy imports; add twins.
3. No change to the published report shape.
4. `reviveDerivation.ts`, `dashboardMetrics.createDistanceToTagResolver` stay as they are (Task 9 decides).
5. No EI deletion; `parseFileEi` stays wired.

## File structure

| File | Responsibility |
|---|---|
| `packages/bridge-metrics/src/nativePlayerTotals.ts` (create) | Metric-field projections of `defenses`, `support`(+`cc`, `contribution`), curated `per_target.detail`, `minions`; native cleanses/strips/dodge helpers. |
| `packages/bridge-metrics/src/nativeHealing.ts` (modify) | `getEntityAllyRows`. |
| `packages/bridge-metrics/src/__tests__/nativePlayerTotals.test.ts` (create) | Reader oracle + sentinels. |
| `packages/bridge-metrics/src/computePlayerAggregation.ts` (modify) | Slices A-E. |
| `src/main/nativeCarrySet.ts` (+ test) | Carry `blocks.minions`, `catalogs.minions`. |
| `src/test/nativePlayerStubs.ts` (create) | `withPlayerStatsNative(details)` — restates hand-built EI fixtures as native rows. |
| `src/test/__tests__/unit8aPlayerAggregation.oracle.test.ts` (create) | App-level oracle. |
| `scripts/corpus-oracle/checks/unit8a.ts` (create), `checks/index.ts` | Corpus check. |
| `docs/axilog-cutover-report.md`, `docs/view` | Record + ship. |

---

### Task 1: The player-totals reader

**Interfaces (produced):**
- `getEntityDefenseTotals(details, id): Record<string, number> | null` — EI `defenses[0]` field names (the `DEFENSE_METRICS` fields) from `blocks.defenses` + `damage.taken`; `null` when `blocks.defenses` is absent; a zero row when the block is present and the entity has none.
- `getEntitySupportTotals(details, id): Record<string, number> | null` — EI `support[0]` names from `blocks.support`, `cc.by_entity` (`stunBreak`, `removedStunDuration` s) and `contribution` (`boonStripDownContribution`, `…Time` s); times in seconds; `null` when `blocks.support` is absent.
- `getEntityTargetStats(details, id): Record<string, number> | null` — Σ curated `per_target[t].detail` under EI `statsTargets` names, plus `critableDirectDamageCount`; `null` when `blocks.damage` is absent.
- `getEntityMinionDamageTaken(details, id): Record<string, number> | null` — damage taken per normalized minion name (`Juvenile ` stripped, `*UNKNOWN*` → `Unknown`); `null` when `blocks.minions` is absent.
- `computeEntityCleansesArcdps(details, id)`, `computeEntityStrips(details, id, method)`, `getEntityVindicatorDodgeCasts(details, id)`.
- `getEntityAllyRows(details, id): Array<{ allyId: number; healing: number; downedHealing: number; barrier: number }> | null` in `nativeHealing.ts`.

- [ ] **Step 1: failing test** `packages/bridge-metrics/src/__tests__/nativePlayerTotals.test.ts`: parse the fixture both ways; for all 37 joined players assert every field in the tables above (defense 21 fields, support 16, target stats 23, minions by name, ally rows categorised 12 sums, cleanses = `getPlayerCleansesArcdps(p)`, strips (`count`) = `getPlayerStrips(p,'count')`, strips (`duration`) = EI × 1000). Sentinels: no `blocks.defenses`/`support`/`damage`/`minions`/`healing` → `null`; block present, entity row absent → zero row / `[]`; WvW report with no `enemy_player` entities → target stats all zero (#92); `casts` absent → Vindicator dodges 0.
- [ ] **Step 2:** run, expect module-not-found.
- [ ] **Step 3:** implement; register in `tsup.config.ts`, `package.json` exports, `index.ts`.
- [ ] **Step 4:** `(cd packages/bridge-metrics && npx tsup) && npm --prefix packages/bridge-metrics test -- nativePlayerTotals nativeHealing` → PASS.
- [ ] **Step 5:** commit `feat(player-stats): read per-player totals from native`.

### Task 2: Carry `blocks.minions` and `catalogs.minions`

- [ ] Add both paths to `CARRIED_PATHS`; update the "never carries a catalog no migrated reader needs" case to expect `minions` and drop the stale "no reader yet" comment; add `getEntityMinionDamageTaken` to the real-seam guard (carry set == full parse, some player non-empty).
- [ ] `npx vitest run src/main/__tests__/nativeCarrySet.test.ts --maxWorkers=2` → PASS. Commit `feat(carry-set): carry minions for minion damage taken`.

### Task 3: Slices A-C — dashboard scalars, defense and support totals

- [ ] **Step 1:** create `src/test/__tests__/unit8aPlayerAggregation.oracle.test.ts`: `next = computePlayerAggregation({ validLogs: [{ details: { ...ei, native } }] })`, `prev = computePlayerAggregationEi(...)`, `method: 'count'`, both `skillDamageSource`s. Compare `playerStats` keyed, field by field, for the slice-A scalars, `defenseTotals`, `defenseMinionDamageTaken`, `supportTotals`, `professions`, `professionTimeMs`, `*ActiveMs`, `totalFightMs`; `stab` within 0.886; `dps` within 0.5 per player; everything else in `playerStats` untouched in this task. Sentinels: `blocks.defenses` removed → `defenseTotals` `{}` and `dodges`/`downs`/`deaths` 0 even though EI `defenses` is still present; `blocks.support` removed → `supportTotals` `{}`; a player whose entity is missing gets no native-derived increments; `method: 'duration'` → `strips` = EI × 1000 (allowlisted F2).
- [ ] **Step 2:** run, expect the sentinels to fail.
- [ ] **Step 3:** rewire: resolve `nativeEntity` at the top of the loop; replace the reads listed in slices A-C; delete `applyStabilityGeneration` call, `supportFieldsMovedToDefenses` and the minion closure. Rebuild.
- [ ] **Step 4:** port hand-built tests that now see zeros (`stunBreakSource.test.ts`, `computePlayerAggregation.test.ts`, renderer `computeStatsAggregation.*` suites, …) through `withPlayerStatsNative` (`src/test/nativePlayerStubs.ts`), keeping every expected value; EI-only behaviours with no native analogue (stun-break relocation) are restated against the native field.
- [ ] **Step 5:** `npm --prefix packages/bridge-metrics test`, the oracle, and the touched renderer suites → PASS. Commit.

### Task 4: Slices D-E — healing and offense totals

- [ ] **Step 1:** extend the oracle: `healingTotals` equal keyed (all 12 categories + `resUtility*`), `offenseTotals`/`offenseRateWeights` equal except `criticalRate` (allowlisted F1: assert native weight = Σ curated `critable_direct_count`, numerator = Σ curated `crit_count`). Sentinels: `coverage.healing: 'unsupported'` → no healing categories, but `resUtility` still counted from casts; casts absent → no `resUtility`; `blocks.damage` absent → offense statsTargets columns absent (not 0) and `damage` 0.
- [ ] **Step 2-3:** rewire; `offenseRateDenominator.test.ts` and `battleStandardHits.test.ts` are restated natively (the EI rate fallback is deleted — native always carries the per-target denominator; the Battle Standard count reads curated `per_target.by_skill[id].hits`, the value the EI-from-axilog path read).
- [ ] **Step 4-5:** run, commit.

### Task 5: Slice F — fight-level aggregates (outline)

`getFightDownsDeaths` (defenses + curated `detail.downed/killed`: measured 13/15/0/6 both sides), `getFightOutcome` (`details.success` → keep, it is shim-sourced), squad size (`partitionSquadPlayers` → squad entities deduped by account), enemy count (`enemy_player` entities, 32 = 32), enemy professions (`elite_spec`, 32/32 equal multiset). `getFightDownsDeaths`/`getFightOutcome` are exported and used by `computeFightBreakdown`, `computeAllDamageData`, `computeTagDistanceDeaths`, with private copies in `computeCommanderStats`, `computeFightDiffMode`, `computeTimelineAndMapData` — migrate the export here and leave the copies to their units (8b, 4). Sentinel: no `enemy_player` entities on a WvW log → enemy downs 0.

### Task 6: Slices G-H — skill damage maps and damage modifiers (outline)

`skillDamageMap` from `getEntitySkillRows` / curated `per_target.by_skill` (+ supplement), names/icons via `getSkillInfo`; `incomingSkillDamageMap` from `getEntityIncomingSkillRows` (+ `player_total`); damage modifiers from `blocks.damage_mods.by_entity[id].overall` (signed ids; 311/311 outgoing, 417/417 incoming rows equal) — needs carrying `blocks.damage_mods` (62.3 KB, `overall` only would do).

### Task 7: Slice I — incoming non-damaging conditions (outline)

`buffUptimes` non-boon condition rows on squad players → `applicationsFromUptime`. Measure against `blocks.boons`/`squad_buffs`/`conditions` when reached; if no native row carries condition uptime on the receiver, record it like unit 7 F3.

### Task 8: Slice J — mitigation (outline)

`precomputeGlobalEnemySkillStats` from enemy entities' `damage.by_skill` (`connected_hits`, `min`); per-skill outcomes from `by_skill_taken[].outcomes`; minion rows from `blocks.minions` (Task 2). `minMitigation` is the spec's expected native-right divergence.

### Task 9: Slice K — iterate `squadEntities` (outline)

Replace `players.forEach` with `squadEntities(native)`; identity from the entity (`account`, `character`, `elite_spec`); commander from `entity.commander`; distance fallback deleted if `createDistanceToTagResolver` already answers natively for every entity; `battleStandardSkillId` from `catalogs.skills`. Relog dedupe (`dedupe_players`) is the spec's expected native-right divergence.

### Task 10: Corpus check, report, viewer

- [ ] `scripts/corpus-oracle/checks/unit8a.ts` — one check per migrated slice, rows keyed `m<entityId>` via the `aggTags` pattern from `unit7.ts`; allowlisted differences routed to `*.excluded.*` twins with a `note`; registered in `checks/index.ts`.
- [ ] `docs/axilog-cutover-report.md`: `### Unit 8a — player aggregation` with the field map, F1-F4, traps, carry-set sizes and test counts; strike follow-up 8.
- [ ] `npm run build:viewer`, commit `docs/view`.

---

## Execution notes (2026-12-04)

- **Shipped in this PR:** Tasks 1-4, plus slices H (damage modifiers) and I (incoming non-damaging
  conditions) pulled forward from Tasks 6-7, because both write `playerStats` fields — so the PR
  boundary is "every per-player metric total in `playerStats`", not just A-E. Task 10 ran for what
  shipped. Remaining: Task 5 (F), the skill-damage-map half of Task 6 (G), Task 8 (J), Task 9 (K).
- **Slice I measured differently from the outline.** axilog's EI output carries no condition rows in
  squad `buffUptimes` (0 of 1,343), so there is nothing to compare against: the slice is an
  "absent -> present" entry, sourced from `blocks.self_effects` (carried, 47.9 KB) and asserted
  exactly against the EI formula. Its squad-wide total is summed per log, because adding each player
  straight into the cross-log total broke bit-exact frame-merge parity (`mergePlayerAggregation.test.ts`).
- **Slice H** carries `blocks.damage_mods.by_entity` only (61.9 KB); 728/728 rows equal.
- **Support projection keeps field presence.** An older axilog's support row without the arcdps
  family stays without those keys, because the cleanse-scope availability counters test presence;
  `computeEntityCleansesArcdps` falls back exactly as `getPlayerCleansesArcdps` does.
- **Res-utility, Battle Standard** moved with Task 4; `battleStandardSkillId` now comes from
  `catalogs.skills` (part of Task 9's list, done early because Task 4 needed it).
