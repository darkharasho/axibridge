# axilog native unit 7 — Rotation & skills Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Re-source skill usage, the rotation timeline and the three per-player skill tables `computeSpecialTables` finalizes (player skill breakdown, healing breakdown, special buffs) from axilog's native `blocks.rotation`, `blocks.squad_buffs`, `blocks.healing`, `blocks.damage`, `blocks.contribution` and `catalogs.skills`, instead of Elite Insights' `rotation` / `skillMap` / `extHealingStats.totalHealingDist` / `extBarrierStats.totalBarrierDist` / `targetDamageDist` / `totalDamageDist` / `buffUptimes` / `usedExtensions`.

**Architecture:** One new reader, `nativeSkills.ts`, owns `blocks.rotation` and the per-skill catalog facts (signed ids, labelled names, icons with the generic fallback, `auto_attack`, proc flags, the canonical-id merge). A second, `nativeSkillBreakdown.ts`, owns the three per-entity folds `computeSpecialTables` consumes. `computeSkillUsageData.ts` and `computeRotationTimeline.ts` are rewritten in place over `squadEntities(details.native)`, keeping every exported type. `computeSpecialTables.ts` itself **does not change**: it reads no log data at all (see Scope); its three inputs are produced in `computePlayerAggregation.ingestLogPlayerData`, and only those three slices move. Every block path a reader touches goes into `CARRIED_PATHS` in the same unit (Task 2), before any consumer switches.

**Tech Stack:** TypeScript, vitest, `@axiapps/axilog` 1.24.0 native container (schema 1.0), `@axiapps/bridge-metrics` workspace package.

**Spec:** `docs/superpowers/specs/2026-08-16-axilog-native-format-migration-design.md` (unit 7 in the migration-units table: "Rotation & skills — `computeSkillUsageData.ts`, `computeSpecialTables.ts`; picks up proc flags and icons")

## Scope

Spec unit 7 lists two modules.

- **`computeSkillUsageData.ts`** reads EI directly (`players[]`, `rotation`, `activeTimes`, `skillMap`, `durationMS`, plus `canonicalSkillId`, which reads `skillMap`). Covered by Task 3.
- **`computeSpecialTables.ts` reads no log data.** It is a pure finalizer over five maps (`specialBuffAgg`, `specialBuffOutputAgg`, `specialBuffMeta`, `playerSkillBreakdownMap`, `healingBreakdownMap`) plus `playerStats.supportActiveMs`. Its only caller is `incrementalAggregation.ts:1927`. The EI reads behind it live in `packages/bridge-metrics/src/computePlayerAggregation.ts` — the special-buff half of the `buffUptimes` loop (~855-965), the healing-breakdown block (~1257-1310) and the player-skill-breakdown block (~1330-1470). "Migrate `computeSpecialTables`" is only meaningful as "migrate those three slices", so Tasks 5-6 do exactly that and nothing else in `computePlayerAggregation.ts`. `computeSpecialTables.ts` is untouched.

One addition: **`computeRotationTimeline.ts`** (Task 4). It postdates the spec, reads the same `rotation` + `skillMap` surface, imports `isPlaceholderSkillName` from `computeSkillUsageData`, and keys players `${account}|${profession}` "matching `computeSkillUsageData`". Migrating one and not the other would leave the Rotation and Skill Usage sections reading two sources that must agree. It is a separate task and can be dropped without affecting the rest.

Callers that are **not** migrated here, because they belong to later units (each keeps reading EI `rotation`/`skillMap`):

| Caller | Read | Unit |
|---|---|---|
| `incrementalAggregation.ts` | calls `ingestLogSkillUsage`/`mergeSkillUsageFrame`/`finalizeSkillUsage`, `computeSpecialTables`, `ingestLogRotationTimeline` | 8 — call sites need no change |
| `computePlayerAggregation.ts` ~1095 | `rotation` res-utility cast counts (`isResUtilitySkill(rot.id, details.skillMap)`) | 8 |
| `computePlayerAggregation.ts` | `skillDamageMap` / `incomingSkillDamageMap` names via `skillMap`; incoming non-damaging conditions from `buffUptimes` | 8 |
| `dashboardMetrics.getVindicatorDodgeCasts` | `rotation` (Vindicator dodge id) | 8 |
| `reviveDerivation.extractResurrectCasts` | `rotation` + `skillMap` | 8 |
| `src/shared/commanderMetrics/sustainAndEngage.ts` | `rotation` + `skillMap` names | 8 (commander stats) |
| `src/shared/movementData.ts` | `rotation` + `skillIcons` for replay cast marks | not in the spec table — replay; record as a follow-up |
| `src/web/share/buildShareReport.ts`, `src/main/handlers/githubHandlers.ts` | the published `skillUsageData` shape | 9 — shape unchanged |
| `useApmStats.ts`, `ApmSection`, `SkillUsageSection`, `RotationSection` | the computed summaries | unchanged consumers |

## Global Constraints

- The native container is **schema 1.0, axilog 1.24.0** (`node_modules/@axiapps/axilog/package.json` matches the exact pin in `package.json`). This unit must not require a schema change; if it does, that is a finding to report, not a change to make silently. No change to axilog itself.
- Every task is pinned by the **equality oracle** (`src/test/axilogOracle.ts` in app tests; a direct `parseFile` + `parseFileEi` pair in `packages/bridge-metrics` tests): parse `test-fixtures/axilog/wvw-small.anon.zevtc` both ways at the same axilog version and assert equality, or an allowlist entry whose `reason` names which side is right.
- **The EI side of every app-level oracle is shimmed.** The shipping EI details pass through `applyEiCompatShims` (`src/main/axilogParser.ts`), which bakes `variant_label` into `skillMap` names and backfills every `skillMap`/`buffMap` icon (catalog art, else `GENERIC_SKILL_ICON`). Raw `parseFileEi` output has 0/515 icons and unlabelled names, so comparing against it would allowlist differences no user ever saw. App oracles do: `resetSkillNameCache(); const ei = clone(raw); ei.native = clone(native); applyEiCompatShims(ei, FIXTURE_PATH);`.
- Both oracle parses use `{ everything: true }`, never an enumerated option list.
- **Every task includes at least one sentinel test** — behaviour against an absent block, a `not_computed` coverage state, an absent `casts` field, or an absent catalog entry — not only populated data (spec gate).
- Join EI players to native entities by `instanceID` ↔ `instid`, **never** by `id` (EI `players[]` has no `id`; `instanceID === entity.id` holds for 0/37). EI `profession` is native `elite_spec` (`getEntityProfession`, 37/37; raw `entity.profession` 0/37).
- Consumer return types do not change: `SkillUsageSummary`, `SkillUsagePlayer`, `SkillUsageLogRecord`, `SkillUsageAccumulator`, `RotationFightData`, `RotationPlayerData`, `RotationSkill`, `PlayerSkillDamageEntry`, `PlayerHealingSkillEntry`, `PlayerAggregationAccumulators`, and `computeSpecialTables`' return.
- Skill keys stay `s<signed id>` (`s-2` for weapon swap), because persisted slice frames, published reports and `apmPseudoActions` all use the signed spelling.
- vitest always runs with `--maxWorkers=2` (`npx vitest run <path> --maxWorkers=2`); this machine runs heavy apps alongside dev work.
- `npm run validate` (typecheck + lint at `--max-warnings 0`) must pass before each commit.
- `packages/bridge-metrics` is consumed via `dist/`: after touching it, rebuild with `(cd packages/bridge-metrics && npx tsup)` or you get phantom TS2305 errors. A new module needs an entry in `packages/bridge-metrics/tsup.config.ts`, an `exports` entry in `packages/bridge-metrics/package.json`, and an `export *` line in `packages/bridge-metrics/src/index.ts`. Its own tests do not run under `npm run test:unit`; run `npm --prefix packages/bridge-metrics test` as well.
- Renderer stats code changes ship in the published viewer: rebuild it with `npm run build:viewer` and commit `docs/view` (Task 7).
- Commits are **unsigned**: `git -c commit.gpgsign=false commit ...`, ending with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Only anonymized fixtures: `test-fixtures/axilog/*.anon.zevtc`. Never add a raw `.zevtc` or an un-obfuscated details JSON.

---

## Measured facts this plan rests on

Probed against `test-fixtures/axilog/wvw-small.anon.zevtc` at axilog 1.24.0 (`schema: "1.0"`), parsed both ways with `{ everything: true }`, with the EI half also run through `applyEiCompatShims` (empty skill-name cache). Every mapping was confirmed per squad player, joining EI `players[].instanceID` to native `entities[].instid`. EI has 41 players (37 squad + 4 `notInSquad`); native has 37 `squad` + 4 `friendly_player`, and the 4 `notInSquad` join to exactly the 4 `friendly_player`. Encounter `duration_ms` = EI `durationMS` = 49285.

**Coverage.** `coverage.rotation`, `squad_buffs`, `self_effects`, `healing`, `damage`, `contribution`, `boons` are all `present`. `blocks.rotation.by_entity` has 41 rows (37 squad + 4 friendly), every one carrying a `casts` array. `blocks.squad_buffs.by_entity` has rows for the 37 squad entities only. `catalogs.skills` has 515 entries, the same id set as EI `skillMap` (515).

### Field map

| EI read (per squad player unless stated) | Native source | Result |
|---|---|---|
| `players[]` filtered `!notInSquad` | `squadEntities(native)` (`role === 'squad'`) | **37/37** |
| `account` | `entity.account` | **37/37** |
| `profession` | `getEntityProfession(entity)` (`elite_spec`) | **37/37**; raw `entity.profession` 0/37 |
| `name` (rotation `displayName`, heal-addon join) | `entity.character` | **37/37** |
| `group` | `entity.subgroup` | **37/37** |
| `activeTimes[0]` | `blocks.replay.by_entity[id].active_ms` (`getEntityActiveMs`) | **37/37 exact** |
| `durationMS` | `encounter.duration_ms` (`getEncounterDurationMs`) | equal (49285) |
| `rotation[].skills.length` per (player, skill id) | count of `blocks.rotation.by_entity[id].casts[]` by `skill_id` | raw **812/855** rows (all 41 players; 849 of them squad); **855/855 after signed conversion** — all 43 misses are the 6 negative ids (trap 1). Casts 1727/1727 (squad 1715/1715) |
| `rotation[].skills[].{castTime,duration,timeGained,quickness}` | `casts[].{cast_time_ms,duration_ms,time_gained_ms,quickness}` | **1579/1579** casts exact on all four fields over the rows matched by raw id; rotation timeline decoded **37/37 players exact** over all 1715 squad casts with signed ids |
| interrupted (`timeGained === -duration && duration > 0`) | `time_gained_ms === -duration_ms && duration_ms > 0` | **142/142** |
| `skillMap["s<id>"].name` (shimmed: `"Name (Label)"`) | `withVariantLabel(catalogs.skills[key].name, variant_label)`, key = unsigned id | **515/515**; 509/515 if looked up by the signed id (trap 1) |
| `skillMap` icon, raw | — | **0/515** — EI-shaped output carries no icons; the shim supplies all of them |
| `skillMap` icon, shimmed | `catalogs.skills[key].icon`, else `GENERIC_SKILL_ICON` | **515/515** (494 catalog art + 21 generic); of the 326 ids squad players cast, 320 + 6 generic |
| `skillMap["s<id>"].autoAttack` | `catalogs.skills[key].auto_attack` | **EI 0/515 → native 363/515** (69 `true`, 294 `false`, 152 absent). Absent → present |
| `skillMap["s<id>"].isTraitProc` | `is_trait_proc === true` | **515/515** (10 true) |
| `skillMap["s<id>"].isGearProc` | `is_gear_proc === true` | **515/515** by unsigned key (7 true); 514/515 by signed key (`-32`) |
| `skillMap["s<id>"].isUnconditionalProc` | `is_unconditional_proc === true` | **515/515** (1 true) |
| `canonicalSkillId(shimmedEi, id)` | `canonicalSkillId` over `{ "s<signed>": { name: labelled } }` built from `catalogs.skills` | **515/515**; over unlabelled catalog names 513/515 (trap 4) |
| `computeSkillUsageData` — 312 `skillOptions` | native prototype | `total` **312/312**, `name` **312/312**, proc flags **312/312**, `icon` **311/312** (s78312, trap 8) |
| `computeSkillUsageData` — 37 `players` | native prototype | `skillTotals` **37/37**, `totalActiveSeconds` **37/37** |
| `computeSkillUsageData` — `resUtilitySkills` | native prototype | equal (`s12569` Spirit of Nature) |
| `extHealingStats.totalHealingDist[0][]` `{totalHealing, hits, max}` | `healing.by_entity[id].detail.by_skill[id]` `{total, hits, max}` | **197/197 exact including `max`** |
| `extBarrierStats.totalBarrierDist[0][]` `{totalBarrier, hits, max}` | `healing.by_entity[id].detail.barrier_by_skill[id]` | **26/26 exact including `max`**; per-player skill count 37/37 |
| `usedExtensions["Healing Stats"].runningExtension ∋ name` (`hasHealAddon`) | `healing.by_entity[id].runs_extension` | **37/37** (22 running) |
| `healingBreakdownMap` entries (after canonical merge) | folded native rows | **216 entries**: total/hits/max/name 216/216; icon 212/216 (trap 8) |
| `targetDamageDist[t][0][]` per-skill damage sums | `damage.by_entity[id].per_target[t].by_skill` **filtered to `role === 'enemy_player'`** | **383/383**; unfiltered **165/383** (trap 6) |
| `totalDamageDist[0][].downContribution` | `contribution.by_entity[id].downs_contribution_by_skill[id]` | **529/529** |
| `playerSkillBreakdownMap` entries, `skillDamageSource: 'target'` and `'total'` | native fold (Task 5 rules) | **948 entries**, each mode: `damage`, `hits`, `casts`, `min`, `max`, `downContribution`, `name` **948/948**; `icon` 941/948 (trap 8) |
| `buffUptimes[]` non-boon `{uptime, presence}` (special buffs) | `squad_buffs.by_entity[id][buff]` — `avg_stacks` (intensity) / `uptime_pct` | **899/899 cells** → `specialBuffAgg` `totalMs`/`uptimeMs`/`durationMs` **899/899 exact**; all 899 are `kind: "effect"`; 0 of them in `self_effects` |
| `buffMap` name/stacking/icon → `specialBuffMeta` | `getBuffMeta` + `catalogs.buffs[id].icon` | **155/155** |
| `buffUptimes[].statesPerSource` (non-boon) → `specialBuffOutputAgg` | **none** | **No native source.** EI carries it on 0/899 non-boon cells (406/492 boon cells); `squad_buffs` rows carry `uptime_pct`/`avg_stacks` only. Output tables are empty on both sides today (finding F3) |
| `playerStats.supportActiveMs` | `active_ms` | 37/37 — already equal; not touched |

**One field in scope has no native source: per-source special-buff output.** It is empty from EI too, so nothing displayed moves; populating it needs an axilog change (`squad_buffs` per-source states). Everything else maps exactly or within the reviewed allowlist below. No schema change is needed for this unit.

### Findings that change behaviour

- **F1 — APM's auto-attack exclusion starts working.** EI `skillMap` never carried `autoAttack` (0/515), so every `skillOptions[].autoAttack` is `undefined` and `useApmStats` falls back to `isAutoAttackName`, which matches no skill on this fixture. Native `auto_attack` marks **505 of 1,715 squad casts (29.4%)** as auto-attacks (top: 71892 `Friendly Fire` 77, 31796 `Cosmic Ray` 51, 31710 `Solar Beam` 36, 5928 `Flame Jet` 33). APM "no auto" and "no procs" columns drop accordingly; raw APM is unchanged. This is the spec's anticipated "Absent → present" entry — native is right.
- **F2 — proc flags and icons do not change.** The spec expected both to arrive with this unit. At 1.24.0 EI `skillMap` already carries `isTraitProc`/`isGearProc`/`isUnconditionalProc` as explicit booleans on 515/515 ids (cutover report §4.3 is stale on this point), and the shim already backfills every icon. Proc-filtered casts stay **108/108**. Only the merged-row icon rule (trap 8) moves art, on 12 rows.
- **F3 — special-buff "output" tables have no source on either side.** See the field map; record as an axilog follow-up, do not design around it.
- **F4 — side finding for unit 4, not fixed here.** `getEntitySkillRows(details, id, { perTarget: true })` sums every `per_target` row, including the 298 of 1,042 that target `npc` entities; EI's `targetDamageDist` covered only the 32 `enemy_player` targets. `computeAllDamageData`'s per-skill strike rows (unit 4) read that sum. Verify whether its pre-unit-4 EI path read `targetDamageDist` only; if so, its per-skill rows have included NPC-target damage since unit 4. Record as a follow-up (Task 7).

### Traps, each of which passes casual inspection

**1. Negative skill ids are unsigned in native.** EI uses arcdps's signed ids (`-2` Weapon Swap, `-20`, `-22`, `-23`, `-28` Ranger Pet Spawned, `-32` Relic of Fireworks (Buff Loss)); native writes them as u32 in **both** `casts[].skill_id` and the `catalogs.skills` keys (`-2` → `4294967294`, `-32` → `4294967264`). 148 of 1,715 squad casts carry one (134 weapon swaps). Unconverted, three things break silently: skill keys become `s4294967294` (orphaning persisted frames and published reports), `apmPseudoActions`' `-28`/`-32` entries stop matching so 8 non-press casts enter APM, and catalog lookups by the signed id miss (names, icons, `-32`'s gear-proc flag). Rule: convert to signed on read (`id > 0x7fffffff ? id - 2**32 : id`), look the catalog up by the unsigned key.

**2. Native proc flags are omitted when false; EI's are explicit.** `catalogs.skills` omits all five MPROC flags when false ("absence means false, not unknown", `types.d.ts`). EI emits `false` literally, so today every one of the 312 `skillOptions` carries all three keys. The native reader must materialize `false` or `skillOptions` loses keys and deep equality fails (behaviour is the same — `useApmStats` tests `=== true`).

**3. `auto_attack` absent is not `false`.** Unlike the proc flags, `auto_attack` absent means unknown (152/515 ids, 388 squad casts). Pass `undefined` so `useApmStats` keeps its name heuristic for those ids. Mapping absent → `false` would silently disable the heuristic.

**4. Apply `variant_label` before canonicalizing.** `canonicalSkillId` merges ids that share a name. `catalogs.skills` keeps `name` and `variant_label` separately; without the label 62813 `Deploy Jade Sphere (Fire)` and 62940 `(Air)` collapse into 62723 `(Water)` (513/515). The shim bakes the label into `skillMap` names, which is why the shimmed EI canonical is right. This is also why app oracles must shim EI: raw EI has the same 513/515 bug.

**5. `coverage.rotation` cannot say whether casts were collected.** `aftercast` is always-on, so `coverage.rotation` reads `present` even with the cast gate off. The gate record is the presence of `casts` on the row: an empty array means "ran, cast nothing", an absent field means "never ran" (`types.d.ts`, `RotationEntity`). Readers return `null` for absent `casts`.

**6. `per_target` includes NPC targets.** Restricted to `role === 'enemy_player'`, per-skill sums equal EI `targetDamageDist` 383/383; unrestricted, 165/383. The player breakdown takes Min/Max Hit from enemy-target rows precisely so a crit on a guard or critter cannot set them (comment at `computePlayerAggregation.ts` ~1349); an unfiltered port reintroduces that bug.

**7. Hits and down contribution come from different places per path.** `per_target` rows contribute native `hits` (EI's target rows carry the same number). Rows sourced from `by_skill` — `skillDamageSource: 'total'`, and target-mode skills with no enemy-target row — contribute `outcomes.attempt_hits ?? hits`, as in unit 6. The target-mode supplement adds deltas with 0 hits. Per-skill down contribution comes **only** from `contribution.downs_contribution_by_skill` (529/529); `per_target` rows carry none. Do not reuse `getEntitySkillRows` (no role filter, reads `hits`, pinned by unit 4).

**8. Icons need two rules that live in the shim today.** (a) `catalogs.skills` has no icon for 21/515 ids (the 6 negatives among them); the shim substitutes `GENERIC_SKILL_ICON`, defined in `src/main/axilogParser.ts`, which the renderer cannot import — the constant moves to `bridge-metrics` (Task 1). (b) A canonical-merged row (29 of the 312 skills cast here merge several ids) takes its icon from whichever member EI pushed first, so it depends on row order: EI shows `s78312` `Radiant Resolve` with generic art for one player and real art for another in the same log. Native uses one deterministic rule: the canonical id's own art, else the lowest-id member with art, else generic. That differs from EI on 1/312 skill options, 7/948 player-breakdown entries and 4/216 healing-breakdown entries, always on a merged row; it is allowlisted (native right: order-independent, never generic when real art exists).

**9. Output order differs where EI order was arbitrary.** EI's `players[]` order is not native's entity order, so `SkillUsageSummary.players`, `RotationFightData.players` and the palette come out in a different order, and 283 of 312 `skillOptions` sit in equal-total runs whose order is Map insertion order. Decoded content is identical. `RotationSection` sorts players by group/name (`RotationSection.tsx:93`). Oracles compare keyed and assert `skillOptions` is total-descending; they do not loosen to "roughly equal".

**10. Special-buff presence is stacking-dependent.** The aggregator uses `stacking ? presence : uptime` as the uptime percent. Native `uptime_pct` is EI `presence` for intensity buffs (101/101) and EI `uptime` for duration buffs; `avg_stacks` is EI `uptime` for intensity buffs. Use `getBuffMeta(...).stacking` to choose, as `getEntityBuffUptime` does for boons. `squad_buffs`, not `self_effects`, is the source (899/899 vs 0/899).

**11. `detailedWvW` never fires on an axilog parse.** axilog's EI output emits no `detailedWvW` (`fightName` says "Detailed WvW", the flag is `undefined`), and native has no equivalent. The target-mode supplement therefore always runs; keep reading `details.detailedWvW` exactly as `computeSpikeDamageData` and the EI aggregator do, so a real-EI cached log behaves the same.

### Reference values for the tests

| Entity / id | Fact |
|---|---|
| Weapon Swap | EI `-2`, native `4294967294`; 134 squad casts (`skillOptions` top row); entity 0 has 5 |
| `-28` / `-32` | 5 / 3 squad casts; both in `apmPseudoActions`; `-32` native key `4294967264`, `is_gear_proc: true`, no icon |
| 0 | Holosmith, 41 casts, `active_ms` 49263, `aftercast` `{ saved_count: 21, saved_ms: 4542, wasted_count: 1, wasted_ms: 464 }` |
| 20 | top caster, 94 casts, Druid, `active_ms` 49266 |
| 21 | `barrier_by_skill`: 72008 `Singularity Shot` `{ total: 42480, hits: 10, max: 4248 }`, 76931 `Crescendo` `{ total: 28451, hits: 5, max: 6288 }` |
| 9284 | canonical → 5931 `Flame Blast` |
| 62813 | `Deploy Jade Sphere (Fire)` — stays its own canonical id |
| 78312 | `Radiant Resolve`: no catalog icon; members 78514, 78604 have art |
| 13980 / 71356 / 24061 | `Windborne Notes` 22 casts (trait proc) / `Relic of Karakosa` 17 (gear proc) / `Healing Ripple` 2 (unconditional proc) |
| 0, buff 5579 | `Frost Aura`, duration stacking, `squad_buffs` `uptime_pct` 14.8788 |

Squad totals: 1,715 casts over 312 canonical skills (12 more casts by the 4 `friendly_player` entities, excluded); top options `s-2` 134, `s71892` `Friendly Fire` 77, `s23275` `Dodge` 56, `s31796` `Cosmic Ray` 51; auto-attack casts 0 → 505; proc casts 108 → 108; interrupted casts 142; equal-`castTime` neighbours 27; healing breakdown 216 entries; player breakdown 948 entries; special buffs 155 buffs / 899 cells.

### Carry-set cost (Task 2)

`blocks.rotation` 161.3 KB on the fixture (`casts` 158.1 KB, `aftercast` 2.9 KB — carry it whole; `aftercast` is unit 8's `saved`/`wasted`), `blocks.squad_buffs` 39.4 KB. Total addition ≈ 200.7 KB. `blocks.healing`, `blocks.damage`, `blocks.contribution`, `blocks.replay` and both catalogs are already carried. `blocks.self_effects` (47.9 KB) is **not** needed. EI's `rotation` (129.6 KB) keeps shipping until Step N.

### Fixture vacuity

`test-fixtures/native/*.json` (carry-set snapshots at axilog 1.10.2) have no `blocks.rotation`, `blocks.squad_buffs` or `blocks.healing`. After this unit, `mergeSkillUsage.test.ts`, the `skillUsage` slice of `aggregatorFrames.test.ts`, and the breakdown/special-buff slices of `mergePlayerAggregation.test.ts` would compare empty to empty and pass vacuously. Tasks 3 and 6 add non-vacuity guards over the anonymized fixture; regenerating `test-fixtures/native/` stays follow-up 11 in the cutover report. Separately, `specialBuffOutputAgg` is empty on every axilog parse (F3), so any output-table assertion is vacuous by construction — tests assert that emptiness explicitly rather than pretend to cover it.

---

## Deliberate non-goals

1. **No return-type change**, and skill keys stay `s<signed id>`.
2. **Do not edit `computeSpecialTables.ts`.** It reads no log data.
3. **Do not touch `getEntitySkillRows`, `resolveSkillMeta`, `canonicalSkillId` or any existing `native*.ts` export.** Units 4-6 pin them. New code goes in the two new modules.
4. **Do not migrate any other part of `computePlayerAggregation.ts`** — not `skillDamageMap`, `incomingSkillDamageMap`, res-utility casts, incoming conditions, or the special-buff `statesPerSource` output half. Unit 8 owns them.
5. **Do not fix F4** (unit 4's NPC per-target inclusion) here; record it.
6. **Do not remove `applyEiCompatShims`' icon/label backfill.** Unmigrated readers still use it.
7. **Do not hand-edit `test-fixtures/native/*.json`.**
8. **No EI deletion.** `parseFileEi` stays wired.

---

## File structure

| File | Responsibility |
|---|---|
| `packages/bridge-metrics/src/nativeSkills.ts` (create) | The only file that knows `blocks.rotation` and the per-skill catalog facts; owns `GENERIC_SKILL_ICON`. |
| `packages/bridge-metrics/src/nativeSkillBreakdown.ts` (create) | Per-entity healing breakdown, skill breakdown and special-buff rows. |
| `packages/bridge-metrics/{tsup.config.ts,package.json,src/index.ts}` (modify) | Register both modules. |
| `packages/bridge-metrics/src/__tests__/nativeSkills.test.ts`, `nativeSkillBreakdown.test.ts` (create) | Reader oracles and sentinels. |
| `packages/bridge-metrics/src/computePlayerAggregation.ts` (modify) | The three `computeSpecialTables` input slices only. |
| `src/main/axilogParser.ts` (modify) | Import `GENERIC_SKILL_ICON` from `@axiapps/bridge-metrics` and re-export it. |
| `src/main/nativeCarrySet.ts`, `src/main/__tests__/nativeCarrySet.test.ts` (modify) | Carry `blocks.rotation` and `blocks.squad_buffs`; real-seam guard. |
| `src/renderer/stats/computeSkillUsageData.ts` (modify) | Native rewrite of `ingestLogSkillUsage`. |
| `src/renderer/stats/computeRotationTimeline.ts` (modify) | Native rewrite of `ingestLogRotationTimeline`. |
| `src/test/legacy/computeSkillUsageDataEi.ts`, `computeRotationTimelineEi.ts`, `computePlayerAggregationEi.ts` (create) | Verbatim pre-migration copies, test-only, deleted at Step N. The last one is also unit 8's baseline. |
| `src/test/shimmedOracle.ts` (create) | `shimmedOracleFixture()` — the oracle pair with the EI half run through `applyEiCompatShims`. |
| `src/renderer/__tests__/computeSkillUsageData.test.ts`, `src/renderer/stats/__tests__/computeRotationTimeline.test.ts` (modify) | Hand-built EI details → native stubs. |
| `src/renderer/stats/slice/__tests__/mergeSkillUsage.test.ts`, `mergePlayerAggregation.test.ts` (modify) | Non-vacuity guards. |
| `src/test/__tests__/unit7RotationSkills.oracle.test.ts` (create) | The unit's app-level oracle. |
| `docs/axilog-cutover-report.md` (modify), `docs/view` (rebuild) | Record + ship. |

---

### Task 1: The native skills reader

**Files:**
- Create: `packages/bridge-metrics/src/nativeSkills.ts`
- Create: `packages/bridge-metrics/src/__tests__/nativeSkills.test.ts`
- Modify: `packages/bridge-metrics/src/index.ts`, `tsup.config.ts`, `package.json`
- Modify: `src/main/axilogParser.ts` (constant moves; value unchanged)

**Interfaces (produced):**
- `GENERIC_SKILL_ICON: string` — moved verbatim from `axilogParser.ts`
- `toSignedSkillId(id: number): number`
- `interface NativeSkillInfo { id: number; name: string; icon: string; autoAttack?: boolean; isTraitProc: boolean; isGearProc: boolean; isUnconditionalProc: boolean; known: boolean }`
- `getSkillInfo(details, signedId): NativeSkillInfo` — labelled name (`Skill <id>` when the catalog has no entry), icon by trap 8's rule, `autoAttack` only when boolean, proc flags always boolean
- `canonicalNativeSkillId(details, signedId): number`
- `interface NativeCast { skillId: number; castTimeMs: number; durationMs: number; timeGainedMs: number; quickness: number }` (`skillId` signed)
- `getEntityCasts(details, entityId): NativeCast[] | null` — `null` when `blocks.rotation` or the row's `casts` is absent; `[]` when the pass ran and found nothing
- `getEntityCastCounts(details, entityId): Map<number, number> | null` — keyed by canonical signed id, insertion order = first cast
- `hasRotationCasts(details): boolean`

- [ ] **Step 1: Write the failing test**

```ts
/**
 * Oracle + sentinels for nativeSkills. Four load-bearing rules:
 * negative ids are u32 in native (convert to signed, look up unsigned);
 * proc flags are omitted-when-false (materialize false); auto_attack absent
 * is unknown (leave undefined); canonicalize over LABELLED names.
 */
import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { parseFile, parseFileEi } from '@axiapps/axilog';
import { canonicalSkillId, withVariantLabel } from '../skillCanonicalId';
import { squadEntities } from '../nativeRoster';
import {
    GENERIC_SKILL_ICON, toSignedSkillId, getSkillInfo, canonicalNativeSkillId,
    getEntityCasts, getEntityCastCounts, hasRotationCasts,
} from '../nativeSkills';

const FIXTURE = path.resolve(__dirname, '../../../../test-fixtures/axilog/wvw-small.anon.zevtc');
const native: any = parseFile(FIXTURE, { everything: true } as any);
const ei: any = parseFileEi(FIXTURE, { everything: true } as any);
const details = { native };
// What applyEiCompatShims does to EI names (the shim itself lives in src/main).
const labelledEi = {
    skillMap: Object.fromEntries(Object.entries<any>(ei.skillMap).map(([k, v]) => {
        const key = String(Number(k.slice(1)) < 0 ? Number(k.slice(1)) + 2 ** 32 : Number(k.slice(1)));
        return [k, { ...v, name: withVariantLabel(v.name, native.catalogs.skills[key]?.variant_label) }];
    })),
};
const eiIds = Object.keys(ei.skillMap).map((k) => Number(k.slice(1)));
const pairs = ei.players
    .filter((p: any) => !p.notInSquad)
    .map((p: any) => [p, native.entities.find((e: any) => e.instid === p.instanceID)] as const);

describe('nativeSkills oracle', () => {
    it('converts u32 skill ids to the signed spelling EI and the app use', () => {
        expect(toSignedSkillId(4294967294)).toBe(-2);
        expect(toSignedSkillId(4294967264)).toBe(-32);
        expect(toSignedSkillId(5928)).toBe(5928);
    });

    it('matches EI cast counts per (player, skill) — 849/849 squad rows', () => {
        let rows = 0;
        for (const [p, e] of pairs as any) {
            const raw = new Map<number, number>();
            for (const c of getEntityCasts(details, e.id)!) raw.set(c.skillId, (raw.get(c.skillId) ?? 0) + 1);
            for (const r of p.rotation ?? []) {
                rows += 1;
                expect(raw.get(r.id)).toBe(r.skills.length);
            }
            expect([...raw.values()].reduce((a, b) => a + b, 0))
                .toBe((p.rotation ?? []).reduce((s: number, r: any) => s + r.skills.length, 0));
        }
        expect(rows).toBe(849);
    });

    it('matches EI per-cast fields', () => {
        for (const [p, e] of pairs as any) {
            const byId = new Map<number, any[]>();
            for (const c of getEntityCasts(details, e.id)!) (byId.get(c.skillId) ?? byId.set(c.skillId, []).get(c.skillId)!).push(c);
            for (const r of p.rotation ?? []) {
                const n = byId.get(r.id)!.map((c) => [c.castTimeMs, c.durationMs, c.timeGainedMs, c.quickness]);
                const x = r.skills.map((s: any) => [s.castTime, s.duration, s.timeGained, s.quickness]);
                const byTime = (a: any[], b: any[]) => a[0] - b[0] || a[1] - b[1];
                expect(n.sort(byTime)).toEqual(x.sort(byTime));
            }
        }
    });

    it('matches labelled EI names and proc flags on all 515 ids, materializing false', () => {
        for (const id of eiIds) {
            const info = getSkillInfo(details, id);
            const e = labelledEi.skillMap[`s${id}`];
            expect(info.name).toBe(e.name);
            expect([info.isTraitProc, info.isGearProc, info.isUnconditionalProc])
                .toEqual([e.isTraitProc, e.isGearProc, e.isUnconditionalProc]);
        }
        expect(getSkillInfo(details, -32)).toMatchObject({ name: 'Relic of Fireworks (Buff Loss)', isGearProc: true, icon: GENERIC_SKILL_ICON });
    });

    it('canonicalizes exactly like the shimmed EI skillMap (515/515)', () => {
        for (const id of eiIds) expect(canonicalNativeSkillId(details, id)).toBe(canonicalSkillId(labelledEi, id));
        expect(canonicalNativeSkillId(details, 9284)).toBe(5931);
        expect(canonicalNativeSkillId(details, 62813)).toBe(62813);
    });

    it('reports auto_attack where EI never did (absent -> present)', () => {
        expect(eiIds.filter((id) => typeof ei.skillMap[`s${id}`].autoAttack === 'boolean')).toHaveLength(0);
        expect(eiIds.filter((id) => getSkillInfo(details, id).autoAttack === true)).toHaveLength(69);
        expect(eiIds.filter((id) => getSkillInfo(details, id).autoAttack === false)).toHaveLength(294);
        expect(getSkillInfo(details, 71892).autoAttack).toBe(true);
    });

    it('counts squad casts by canonical signed id', () => {
        const total = new Map<number, number>();
        for (const e of squadEntities(native)) for (const [id, n] of getEntityCastCounts(details, e.id)!) total.set(id, (total.get(id) ?? 0) + n);
        expect(total.size).toBe(312);
        expect([...total.values()].reduce((a, b) => a + b, 0)).toBe(1715);
        expect(total.get(-2)).toBe(134);
        expect(total.has(4294967294)).toBe(false);
    });

    it('icons: catalog art, else the lowest same-name member, else generic', () => {
        expect(getSkillInfo(details, 78312).icon).toBe(native.catalogs.skills['78514'].icon);
        expect(getSkillInfo(details, -2).icon).toBe(GENERIC_SKILL_ICON);
        expect(getSkillInfo(details, 5928).icon).toBe(native.catalogs.skills['5928'].icon);
    });
});

describe('nativeSkills sentinels', () => {
    it('returns null — not [] — when the cast gate never ran (casts absent, aftercast present)', () => {
        const row = { aftercast: native.blocks.rotation.by_entity['0'].aftercast };
        const gateOff = { native: { ...native, blocks: { ...native.blocks, rotation: { by_entity: { 0: row } } } } };
        expect(getEntityCasts(gateOff, 0)).toBeNull();
        expect(getEntityCastCounts(gateOff, 0)).toBeNull();
        expect(hasRotationCasts(gateOff)).toBe(false);
    });

    it('returns [] when the pass ran and the entity cast nothing', () => {
        const ran = { native: { blocks: { rotation: { by_entity: { 0: { casts: [], aftercast: {} } } } } } };
        expect(getEntityCasts(ran, 0)).toEqual([]);
        expect(getEntityCastCounts(ran, 0)!.size).toBe(0);
    });

    it('returns null with no rotation block or no native container', () => {
        const { rotation: _omitted, ...blocks } = native.blocks;
        expect(getEntityCasts({ native: { ...native, blocks } }, 0)).toBeNull();
        expect(getEntityCasts({}, 0)).toBeNull();
    });

    it('leaves auto_attack undefined (unknown) when the catalog omits it', () => {
        const id = eiIds.find((x) => native.catalogs.skills[String(x < 0 ? x + 2 ** 32 : x)]?.auto_attack === undefined)!;
        expect(getSkillInfo(details, id).autoAttack).toBeUndefined();
    });

    it('falls back to the placeholder name and generic icon for an id the catalog lacks', () => {
        expect(getSkillInfo(details, 999_999)).toMatchObject({
            name: 'Skill 999999', icon: GENERIC_SKILL_ICON, known: false,
            isTraitProc: false, isGearProc: false, isUnconditionalProc: false,
        });
        expect(canonicalNativeSkillId({}, 9284)).toBe(9284);
    });
});
```

849 is EI's squad-only `rotation` row count (855 over all 41 players; the 4 friendly players hold 6). The assertion pins it so a silently-empty loop fails.

- [ ] **Step 2: Run it to verify it fails**

Run: `npm --prefix packages/bridge-metrics test -- nativeSkills`
Expected: FAIL — `Cannot find module '../nativeSkills'`.

- [ ] **Step 3: Write the reader**

```ts
/**
 * The only reader that knows `blocks.rotation` and the per-skill facts in
 * `catalogs.skills` (icon, auto_attack, proc flags, variant_label).
 *
 * Ids: arcdps's negative synthetic ids (-2 Weapon Swap, -28, -32, ...) are
 * written UNSIGNED in native, in both `casts[].skill_id` and the catalog keys
 * (-2 -> 4294967294). Everything this module returns is signed, which is the
 * spelling EI, persisted frames, published reports and apmPseudoActions use;
 * the catalog is looked up by the unsigned key.
 *
 * `casts` absent means the cast gate never ran (`coverage.rotation` cannot
 * say: `aftercast` is always on). Readers return `null` for that, `[]` for
 * "ran, cast nothing".
 */
import { canonicalSkillId, withVariantLabel } from './skillCanonicalId';

/** EI's own fallback art, shown where no catalog knows the id. Moved from the parse shim. */
export const GENERIC_SKILL_ICON = 'https://render.guildwars2.com/file/1D55D34FB4EE20B1962E315245E40CA5E1042D0E/62248.png';

const U32 = 2 ** 32;
export const toSignedSkillId = (id: number): number => (id > 0x7fffffff && id < U32 ? id - U32 : id);
const catalogKey = (signedId: number): string => String(signedId < 0 ? signedId + U32 : signedId);

export interface NativeSkillInfo {
    id: number;
    name: string;
    icon: string;
    /** Only when the catalog states it; absent means unknown, NOT false. */
    autoAttack?: boolean;
    /** Omitted-when-false in the catalog; always materialized here (EI parity). */
    isTraitProc: boolean;
    isGearProc: boolean;
    isUnconditionalProc: boolean;
    known: boolean;
}

export interface NativeCast { skillId: number; castTimeMs: number; durationMs: number; timeGainedMs: number; quickness: number }

const catalogOf = (details: any): Record<string, any> | null => details?.native?.catalogs?.skills ?? null;

/** `{ "s<signed>": { name: "Name (Label)" } }` — the shape canonicalSkillId already indexes. */
const labelledMapCache = new WeakMap<object, { skillMap: Record<string, { name: string }>; members: Map<number, number[]> }>();
const labelledOf = (catalog: Record<string, any>) => {
    let cached = labelledMapCache.get(catalog);
    if (cached) return cached;
    const skillMap: Record<string, { name: string }> = {};
    for (const [key, entry] of Object.entries<any>(catalog)) {
        if (typeof entry?.name !== 'string') continue;
        skillMap[`s${toSignedSkillId(Number(key))}`] = { name: withVariantLabel(entry.name, entry.variant_label) };
    }
    const members = new Map<number, number[]>();
    const holder = { skillMap };
    for (const key of Object.keys(skillMap)) {
        const id = Number(key.slice(1));
        const canonical = canonicalSkillId(holder, id);
        (members.get(canonical) ?? members.set(canonical, []).get(canonical)!).push(id);
    }
    members.forEach((ids) => ids.sort((a, b) => a - b));
    cached = { skillMap, members };
    labelledMapCache.set(catalog, cached);
    return cached;
};

export const canonicalNativeSkillId = (details: any, signedId: number): number => {
    const catalog = catalogOf(details);
    if (!catalog) return signedId;
    return canonicalSkillId({ skillMap: labelledOf(catalog).skillMap }, signedId);
};

export const getSkillInfo = (details: any, signedId: number): NativeSkillInfo => {
    const catalog = catalogOf(details);
    const entry = catalog?.[catalogKey(signedId)];
    let icon: string | undefined = typeof entry?.icon === 'string' && entry.icon ? entry.icon : undefined;
    if (!icon && catalog) {
        // A same-name member's art: same (labelled) name means same skill.
        const canonical = canonicalNativeSkillId(details, signedId);
        for (const member of labelledOf(catalog).members.get(canonical) ?? []) {
            const art = catalog[catalogKey(member)]?.icon;
            if (typeof art === 'string' && art) { icon = art; break; }
        }
    }
    return {
        id: signedId,
        name: entry?.name ? withVariantLabel(String(entry.name), entry.variant_label) : `Skill ${signedId}`,
        icon: icon ?? GENERIC_SKILL_ICON,
        ...(typeof entry?.auto_attack === 'boolean' ? { autoAttack: entry.auto_attack } : {}),
        isTraitProc: entry?.is_trait_proc === true,
        isGearProc: entry?.is_gear_proc === true,
        isUnconditionalProc: entry?.is_unconditional_proc === true,
        known: Boolean(entry),
    };
};

const rotationRowOf = (details: any, entityId: number): any =>
    details?.native?.blocks?.rotation?.by_entity?.[String(entityId)] ?? null;

export const hasRotationCasts = (details: any): boolean =>
    Object.values<any>(details?.native?.blocks?.rotation?.by_entity ?? {}).some((row) => Array.isArray(row?.casts));

export const getEntityCasts = (details: any, entityId: number): NativeCast[] | null => {
    const casts = rotationRowOf(details, entityId)?.casts;
    if (!Array.isArray(casts)) return null;
    return casts.map((c: any) => ({
        skillId: toSignedSkillId(Number(c?.skill_id)),
        castTimeMs: Number(c?.cast_time_ms ?? 0),
        durationMs: Number(c?.duration_ms ?? 0),
        timeGainedMs: Number(c?.time_gained_ms ?? 0),
        quickness: Number(c?.quickness ?? 0),
    }));
};

export const getEntityCastCounts = (details: any, entityId: number): Map<number, number> | null => {
    const casts = getEntityCasts(details, entityId);
    if (!casts) return null;
    const out = new Map<number, number>();
    for (const c of casts) {
        if (!c.skillId) continue;
        const id = canonicalNativeSkillId(details, c.skillId);
        out.set(id, (out.get(id) ?? 0) + 1);
    }
    return out;
};
```

The `members` index is built over the labelled map the canonical index uses, so a member list is exactly the set `canonicalSkillId` merges.

- [ ] **Step 4: Move the constant and register the module**

In `src/main/axilogParser.ts` replace the `GENERIC_SKILL_ICON` definition with `import { GENERIC_SKILL_ICON } from '@axiapps/bridge-metrics';` plus `export { GENERIC_SKILL_ICON };` so `axilogParser.test.ts` keeps importing it from there. Add `nativeSkills: 'src/nativeSkills.ts'` to `tsup.config.ts`, an `"./nativeSkills"` export in `package.json` (same shape as `./nativeHealing`), and `export * from './nativeSkills';` to `src/index.ts`.

Run: `(cd packages/bridge-metrics && npx tsup)`

- [ ] **Step 5: Run the tests**

Run: `npm --prefix packages/bridge-metrics test -- nativeSkills && npx vitest run src/main/__tests__/axilogParser.test.ts --maxWorkers=2`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/bridge-metrics/src/nativeSkills.ts packages/bridge-metrics/src/__tests__/nativeSkills.test.ts \
        packages/bridge-metrics/src/index.ts packages/bridge-metrics/tsup.config.ts packages/bridge-metrics/package.json \
        src/main/axilogParser.ts
git -c commit.gpgsign=false commit -m "feat(skills): read casts and skill catalog facts from native

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Carry `blocks.rotation` and `blocks.squad_buffs` — before anything reads them in the app

Units 4, 5a and 5b each shipped a reader whose block was not in `CARRIED_PATHS`. This lands before any consumer switches.

**Files:**
- Modify: `src/main/nativeCarrySet.ts`
- Modify: `src/main/__tests__/nativeCarrySet.test.ts`

- [ ] **Step 1: Write the failing tests**

Add a describe:

```ts
describe('carry-set — unit 7 (rotation & skills)', () => {
    const base = { axilog: { schema: '1.0' }, entities: [], coverage: {} };

    it('declares the two unit-7 paths and not self_effects', () => {
        expect(CARRIED_PATHS).toContain('blocks.rotation');
        expect(CARRIED_PATHS).toContain('blocks.squad_buffs');
        expect(CARRIED_PATHS).not.toContain('blocks.self_effects');
    });

    it('carries a gate-off rotation row as-is (aftercast without casts), not an invented empty list', () => {
        const out = buildNativeCarrySet({
            ...base,
            blocks: { rotation: { by_entity: { 0: { aftercast: { saved_count: 1, saved_ms: 2, wasted_count: 0, wasted_ms: 0 } } } } },
        }) as any;
        expect(out.blocks.rotation.by_entity['0'].casts).toBeUndefined();
    });
});
```

In the real-seam regression guard, after the unit 6 block:

```ts
// Unit 7 — blocks.rotation / squad_buffs. Equality against a full parse.
for (const e of squad) {
    expect(getEntityCasts(details, e.id)).toEqual(getEntityCasts(full, e.id));
    expect(getEntitySpecialBuffRows(details, e.id)).toEqual(getEntitySpecialBuffRows(full, e.id));
    expect(getEntityHealingBreakdown(details, e.id)).toEqual(getEntityHealingBreakdown(full, e.id));
}
expect(squad.reduce((s: number, e: any) => s + (getEntityCasts(details, e.id)?.length ?? 0), 0)).toBe(1715);
```

`getEntitySpecialBuffRows`/`getEntityHealingBreakdown` arrive in Task 5; add those two lines in Task 5 Step 6 and only the `getEntityCasts` lines now, imported from `@axiapps/bridge-metrics/nativeSkills`.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run src/main/__tests__/nativeCarrySet.test.ts --maxWorkers=2`
Expected: FAIL — paths not declared; `getEntityCasts(details, …)` is `null` on the carry set.

- [ ] **Step 3: Add the paths**

Append `'blocks.rotation'` and `'blocks.squad_buffs'` to `CARRIED_PATHS`. Add a doc-comment paragraph: "Unit 7 (rotation & skills) adds `blocks.rotation` (161.3 KB on `wvw-small.anon.zevtc` — whole: `casts` is 158.1 KB and `aftercast`, 2.9 KB, is unit 8's `saved`/`wasted`) and `blocks.squad_buffs` (39.4 KB, the special-buff uptimes). `blocks.self_effects` (47.9 KB) is not read. Skill names, icons, auto-attack and proc flags come from `catalogs.skills`, already carried for unit 4." Confirm `parse({ blocks })` keeps both (`CARRIED_BLOCK_PATHS` derives from the list; check `src/main/axilogDetailsParse.ts`). The details cache key already includes the sorted carry set (unit 6), so cached details re-parse.

- [ ] **Step 4: Run to verify pass**

Run: `npx vitest run src/main/__tests__/nativeCarrySet.test.ts --maxWorkers=2`
Expected: PASS, including the real-seam guard.

- [ ] **Step 5: Commit**

```bash
git add src/main/nativeCarrySet.ts src/main/__tests__/nativeCarrySet.test.ts
git -c commit.gpgsign=false commit -m "fix(carry-set): carry rotation and squad buffs for unit 7

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: `computeSkillUsageData` reads native

**Files:**
- Create: `src/test/legacy/computeSkillUsageDataEi.ts` (verbatim copy, made **before** editing)
- Create: `src/test/shimmedOracle.ts`
- Modify: `src/renderer/stats/computeSkillUsageData.ts` (only `ingestLogSkillUsage`)
- Modify: `src/renderer/__tests__/computeSkillUsageData.test.ts`
- Modify: `src/renderer/stats/slice/__tests__/mergeSkillUsage.test.ts`
- Create: `src/test/__tests__/unit7RotationSkills.oracle.test.ts`

**Decisions:**
- Identity: `account = entity.account || entity.character || 'Unknown'`, `profession = getEntityProfession(entity) || 'Unknown'` (37/37 each).
- Active seconds: `getEntityActiveMs(details, id, 0) / 1000` (37/37). `durationSeconds`: `getEncounterDurationMs(details) / 1000`.
- Skill metadata from `getSkillInfo(details, canonicalId)`; the placeholder/`SPECIAL_SKILL_NAMES` logic and `isPlaceholderSkillName` stay. `autoAttack` is set only when `getSkillInfo` returns a boolean. The proc entry always has all three booleans.
- `label` keeps reading `details.fightName`, as unit 6 kept its label code.
- **Sentinel rule:** an entity whose `casts` is absent (`getEntityCastCounts` → `null`) contributes nothing — no `logs++`, no active seconds — so a log without cast data cannot dilute APM denominators. The log record is still pushed. An entity with `casts: []` counts (it played and cast nothing).

- [ ] **Step 1: Freeze the EI implementation and add the shimmed oracle**

```bash
mkdir -p src/test/legacy
git show HEAD:src/renderer/stats/computeSkillUsageData.ts \
  | sed "s#from './statsTypes'#from '../../renderer/stats/statsTypes'#; s#from './utils/#from '../../renderer/stats/utils/#" \
  | sed 's/export function ingestLogSkillUsage/export function ingestLogSkillUsageEi/; s/export const computeSkillUsageData /export const computeSkillUsageDataEi /; s/ingestLogSkillUsage(log, acc)/ingestLogSkillUsageEi(log, acc)/' \
  > src/test/legacy/computeSkillUsageDataEi.ts
```

Header comment: test-only, pre-unit-7 EI implementation, deleted at Step N. Remove the non-ingest exports from the copy (`isPlaceholderSkillName`, the accumulator/frame helpers) and import them from the renderer module so both sides share one finalize.

`src/test/shimmedOracle.ts`:

```ts
/**
 * The oracle pair with the EI half run through applyEiCompatShims, which is
 * what the app actually displays from: variant labels baked into skillMap
 * names and every skillMap/buffMap icon backfilled. Raw parseFileEi carries
 * 0/515 icons and unlabelled names.
 */
import { oracleFixture, FIXTURE_PATH } from './axilogOracle';
import { applyEiCompatShims } from '../main/axilogParser';
import { resetSkillNameCache } from '../main/skillNameCache';

let cached: { ei: any; native: any } | null = null;
export const shimmedOracleFixture = () => {
    if (cached) return cached;
    const { ei, native } = oracleFixture();
    resetSkillNameCache();
    const shimmed = structuredClone(ei);
    shimmed.native = structuredClone(native);
    applyEiCompatShims(shimmed, FIXTURE_PATH);
    cached = { ei: shimmed, native: shimmed.native };
    return cached;
};
```

Both halves come from the shimmed object so the name cache's writes into `native.catalogs` (it learns into both, `skillNameCache.ts` `nameMapsOf`) are seen by both sides.

- [ ] **Step 2: Write the failing oracle + sentinels**

```ts
/**
 * Unit 7 oracle. Old compute over SHIMMED EI (frozen copy) vs new compute
 * over native, on the committed fixture parsed both ways at one axilog version.
 */
import { describe, expect, it } from 'vitest';
import { type DivergenceAllowlist } from '../axilogOracle';
import { shimmedOracleFixture } from '../shimmedOracle';
import { computeSkillUsageData } from '../../renderer/stats/computeSkillUsageData';
import { computeSkillUsageDataEi } from '../legacy/computeSkillUsageDataEi';

const ALLOWLIST: DivergenceAllowlist = {
    'skillUsage.autoAttack': {
        reason: 'Native is right. EI skillMap never carried autoAttack (0/515), so APM fell back to a name '
            + 'heuristic that matched nothing; catalogs.skills.auto_attack marks 505/1715 squad casts.',
    },
    'skillUsage.mergedIcon': {
        reason: 'Native is right. A canonical-merged row took the art of whichever id EI pushed first; '
            + 'native uses the canonical id, else the lowest same-name id with art, else generic. s78312 only.',
    },
    'skillUsage.order': {
        reason: 'Neither is wrong. players[] follows EI player order vs entity order, and equal-total '
            + 'skillOptions follow insertion order (283/312 are in ties). Compared keyed.',
    },
};

const byKey = <T extends { key: string }>(rows: T[]) => Object.fromEntries(rows.map((r) => [r.key, r]));
const optionsById = (opts: any[], drop: string[]) =>
    Object.fromEntries(opts.map((o) => [o.id, Object.fromEntries(Object.entries(o).filter(([k]) => !drop.includes(k)))]));

describe('unit 7 oracle — skill usage', () => {
    const { ei, native } = shimmedOracleFixture();
    const next = computeSkillUsageData([{ filePath: 'f', details: { ...ei, native } }]);
    const prev = computeSkillUsageDataEi([{ filePath: 'f', details: ei }]);

    it('matches EI on players, keyed', () => {
        expect(ALLOWLIST['skillUsage.order']).toBeDefined();
        expect(byKey(next.players)).toEqual(byKey(prev.players));
        expect(next.players).toHaveLength(37);
    });

    it('matches EI on every skill option except the two allowlisted fields', () => {
        expect(optionsById(next.skillOptions, ['autoAttack', 'icon'])).toEqual(optionsById(prev.skillOptions, ['autoAttack', 'icon']));
        expect(next.skillOptions).toHaveLength(312);
        const totals = next.skillOptions.map((o) => o.total);
        expect(totals).toEqual([...totals].sort((a, b) => b - a));
        expect(next.skillOptions.reduce((s, o) => s + o.total, 0)).toBe(1715);
        expect(next.skillOptions[0]).toMatchObject({ id: 's-2', name: 'Weapon Swap', total: 134 });
        expect(next.resUtilitySkills).toEqual(prev.resUtilitySkills);
    });

    it('keeps explicit false proc flags on every option (EI parity)', () => {
        expect(next.skillOptions.every((o: any) => 'isTraitProc' in o && 'isGearProc' in o && 'isUnconditionalProc' in o)).toBe(true);
        expect(next.skillOptions.find((o) => o.id === 's-32')).toMatchObject({ isGearProc: true, total: 3 });
    });

    it('icons differ only on the allowlisted merged row', () => {
        const prevIcons = optionsById(prev.skillOptions, []);
        const diff = next.skillOptions.filter((o) => o.icon !== prevIcons[o.id].icon).map((o) => o.id);
        expect(diff).toEqual(['s78312']);
        expect(ALLOWLIST['skillUsage.mergedIcon']).toBeDefined();
    });

    it('fills auto-attack where EI never did (allowlisted)', () => {
        expect(prev.skillOptions.every((o) => o.autoAttack === undefined)).toBe(true);
        const autoCasts = next.skillOptions.filter((o) => o.autoAttack === true).reduce((s, o) => s + o.total, 0);
        expect(autoCasts).toBe(505);
        expect(ALLOWLIST['skillUsage.autoAttack']).toBeDefined();
    });

    it('matches the per-log record keyed', () => {
        expect(next.logRecords[0].durationSeconds).toBe(prev.logRecords[0].durationSeconds);
        expect(next.logRecords[0].playerActiveSeconds).toEqual(prev.logRecords[0].playerActiveSeconds);
        const strip = (e: any) => Object.fromEntries(Object.entries(e).map(([k, v]: any) => [k, { name: v.name, players: v.players }]));
        expect(strip(next.logRecords[0].skillEntries)).toEqual(strip(prev.logRecords[0].skillEntries));
    });
});

describe('unit 7 sentinels — skill usage', () => {
    const { native } = shimmedOracleFixture();

    it('pushes the record but no players when the cast gate never ran', () => {
        const byEntity = Object.fromEntries(Object.entries<any>(native.blocks.rotation.by_entity)
            .map(([id, row]) => [id, { aftercast: row.aftercast }]));
        const n = { ...native, blocks: { ...native.blocks, rotation: { by_entity: byEntity } } };
        const out = computeSkillUsageData([{ filePath: 'f', details: { native: n } }]);
        expect(out.logRecords).toHaveLength(1);
        expect(out.players).toEqual([]);
        expect(out.skillOptions).toEqual([]);
    });

    it('reads nothing from EI fields when the native container is absent', () => {
        const out = computeSkillUsageData([{ filePath: 'f', details: {
            players: [{ account: 'a.1234', profession: 'Guardian', activeTimes: [1000], rotation: [{ id: 1, skills: [{}] }] }],
            skillMap: { s1: { name: 'X' } },
        } }]);
        expect(out.players).toEqual([]);
    });
});
```

- [ ] **Step 3: Run to verify failure**

Run: `npx vitest run src/test/__tests__/unit7RotationSkills.oracle.test.ts --maxWorkers=2`
Expected: FAIL — auto-attack 0, the absent-container sentinel sees a player.

- [ ] **Step 4: Rewrite `ingestLogSkillUsage`**

Keep the accumulator, `finalizeSkillUsage`, the frame helpers, `isPlaceholderSkillName` and `SPECIAL_SKILL_NAMES` byte-for-byte. Replace the body after `record` is built:

```ts
// Casts come from blocks.rotation (signed ids; see nativeSkills), metadata
// from catalogs.skills. An entity whose `casts` is absent was never
// measured and contributes nothing — not a zero-cast player.
squadEntities(details?.native ?? {}).forEach((entity) => {
    const counts = getEntityCastCounts(details, entity.id);
    if (!counts) return;
    const account = String(entity?.account || entity?.character || 'Unknown');
    const profession = String(getEntityProfession(entity) || 'Unknown');
    const key = `${account}|${profession}`;
    let pr = acc.playerMap.get(key);
    if (!pr) {
        pr = { key, account, displayName: account, profession, professionList: [profession], logs: 0, totalActiveSeconds: 0, skillTotals: {} };
        acc.playerMap.set(key, pr);
    }
    pr.logs++;
    const activeSec = getEntityActiveMs(details, entity.id, 0) / 1000;
    pr.totalActiveSeconds = (pr.totalActiveSeconds || 0) + activeSec;
    record.playerActiveSeconds![key] = activeSec;

    counts.forEach((count, skillId) => {
        const sId = `s${skillId}`;
        const info = getSkillInfo(details, skillId);
        const sName = isPlaceholderSkillName(info.name, skillId)
            ? (SPECIAL_SKILL_NAMES[skillId] || `Skill ${skillId}`)
            : info.name;
        const sIcon = info.icon;
        pr!.skillTotals[sId] = (pr!.skillTotals[sId] || 0) + count;
        acc.skillTotals.set(sId, (acc.skillTotals.get(sId) || 0) + count);
        acc.skillNameMap.set(sId, sName);
        if (sIcon && !acc.skillIconMap.has(sId)) acc.skillIconMap.set(sId, sIcon);
        if (!acc.skillAutoAttackMap.has(sId) && typeof info.autoAttack === 'boolean') acc.skillAutoAttackMap.set(sId, info.autoAttack);
        if (!acc.skillProcMap.has(sId)) {
            acc.skillProcMap.set(sId, {
                isTraitProc: info.isTraitProc, isGearProc: info.isGearProc, isUnconditionalProc: info.isUnconditionalProc,
            });
        }
        if (!record.skillEntries[sId]) record.skillEntries[sId] = { name: sName, icon: sIcon, players: {} };
        record.skillEntries[sId].players[key] = (record.skillEntries[sId].players[key] || 0) + count;
    });
});
```

`durationSeconds` becomes `(getEncounterDurationMs(details) ?? 0) / 1000`. Import `squadEntities`, `getEntityProfession`, `getEntityActiveMs`, `getEncounterDurationMs`, `getEntityCastCounts`, `getSkillInfo` from `@axiapps/bridge-metrics`; drop the `canonicalSkillId` import (still used by `computeRotationTimeline` until Task 4). Update the `isPlaceholderSkillName` doc comment: "axilog names a skill from the arcdps log's own skill table" is still true; add that the native catalog is the source now.

- [ ] **Step 5: Port the unit test and de-vacuate the frame test**

`computeSkillUsageData.test.ts` (35 cases): change `makeLog` to emit `details.native` — `entities` (`role: 'squad'`, `'friendly_player'` for the old `notInSquad` case, `account`, `character`, `elite_spec`), `encounter: { duration_ms }`, `blocks.replay.by_entity[id].active_ms`, `blocks.rotation.by_entity[id].casts` (one `{ skill_id, cast_time_ms, duration_ms, time_gained_ms: 0, quickness: 0 }` per old `skills[]` entry), and `catalogs.skills` restated from the old `skillMap` (bare keys, `auto_attack`/`is_*_proc` spellings; a negative id's key as `String(id + 2**32)`). Keep every expected value. Cases that asserted an absent icon now expect `GENERIC_SKILL_ICON`; cases asserting a missing proc entry now expect `{ isTraitProc: false, isGearProc: false, isUnconditionalProc: false }` — list each such case in the commit message.

`mergeSkillUsage.test.ts`: its `test-fixtures/native/*.json` logs have no `blocks.rotation`, so after this task every log contributes no players. Add:

```ts
it('is not vacuous: frame parity holds over logs that actually carry casts', () => {
    const native = require('@axiapps/axilog').parseFile(
        resolve(process.cwd(), 'test-fixtures/axilog/wvw-small.anon.zevtc'), { everything: true });
    const logs = [0, 1, 2].map((i) => ({ id: `anon-${i}`, filePath: `anon-${i}.zevtc`, details: { native } }));
    const direct = directFinalize(logs);
    expect(direct.skillOptions.reduce((s, o) => s + o.total, 0)).toBe(1715 * 3);
    expect(framedFinalize(logs)).toEqual(direct);
});
```

and a one-line comment on `LOGS` that those fixtures predate the unit-7 carry set (follow-up 11). Do not hand-edit them. Check `aggregatorFrames.test.ts`' `skillUsageData` case the same way; if it now compares empty to empty, add the same guard there.

- [ ] **Step 6: Run**

```bash
npx vitest run src/test/__tests__/unit7RotationSkills.oracle.test.ts src/renderer/__tests__/computeSkillUsageData.test.ts \
  src/renderer/stats/slice/__tests__/mergeSkillUsage.test.ts src/renderer/stats/slice/__tests__/aggregatorFrames.test.ts --maxWorkers=2
```
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/renderer/stats/computeSkillUsageData.ts src/renderer/__tests__/computeSkillUsageData.test.ts \
        src/renderer/stats/slice/__tests__/mergeSkillUsage.test.ts src/renderer/stats/slice/__tests__/aggregatorFrames.test.ts \
        src/test/legacy/computeSkillUsageDataEi.ts src/test/shimmedOracle.ts src/test/__tests__/unit7RotationSkills.oracle.test.ts
git -c commit.gpgsign=false commit -m "refactor(skill-usage): compute from the native container

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: `computeRotationTimeline` reads native

**Files:**
- Create: `src/test/legacy/computeRotationTimelineEi.ts` (verbatim copy, made **before** editing)
- Modify: `src/renderer/stats/computeRotationTimeline.ts` (only `ingestLogRotationTimeline`)
- Modify: `src/renderer/stats/__tests__/computeRotationTimeline.test.ts`
- Modify: `src/test/__tests__/unit7RotationSkills.oracle.test.ts`

**Decisions:** casts from `getEntityCasts` (already time-ordered on 37/37; keep the stable `sort` by `castTimeMs` — a no-op on sorted input, and it preserves the 27 equal-time neighbours, which decode identically); palette slot by `canonicalNativeSkillId`, name/icon from `getSkillInfo` with the existing placeholder → `SPECIAL_SKILL_NAMES` → `'Unknown Skill'` rule; `interrupted` = `timeGainedMs === -durationMs && durationMs > 0`; `group` = `entity.subgroup`, `activeMs` = `getEntityActiveMs(details, id, 0)`, `displayName` = `entity.character || account`. A squad entity whose casts are `null` is skipped like one with no casts, and a fight with nobody left is still omitted, so `recorded` stays false when no log carried cast data — the behaviour the accumulator's doc comment already describes.

- [ ] **Step 1: Freeze the EI implementation**

```bash
git show HEAD:src/renderer/stats/computeRotationTimeline.ts \
  | sed "s#from './computeSkillUsageData'#from '../../renderer/stats/computeSkillUsageData'#; s#from './utils/#from '../../renderer/stats/utils/#g" \
  | sed 's/export function ingestLogRotationTimeline/export function ingestLogRotationTimelineEi/' \
  > src/test/legacy/computeRotationTimelineEi.ts
```

Keep only `ingestLogRotationTimelineEi` in the copy and import the types and `decodeRotation` from the renderer module.

- [ ] **Step 2: Write the failing oracle + sentinel**

Append:

```ts
import { createRotationTimelineAccumulator, ingestLogRotationTimeline, decodeRotation } from '../../renderer/stats/computeRotationTimeline';
import { ingestLogRotationTimelineEi } from '../legacy/computeRotationTimelineEi';

describe('unit 7 oracle — rotation timeline', () => {
    const { ei, native } = shimmedOracleFixture();
    const run = (fn: any, details: any) => { const acc = createRotationTimelineAccumulator(); fn({ filePath: 'f', details }, acc); return acc; };
    const next = run(ingestLogRotationTimeline, { ...ei, native });
    const prev = run(ingestLogRotationTimelineEi, ei);
    const decoded = (acc: any) => Object.fromEntries(acc.fights[0].players.map((p: any) => [p.key, {
        group: p.group, displayName: p.displayName, profession: p.profession, activeMs: p.activeMs,
        casts: decodeRotation(acc.fights[0], p),
    }]));

    it('decodes to the same casts for every player (palette and player order allowlisted)', () => {
        expect(decoded(next)).toEqual(decoded(prev));
        expect(next.fights[0].players).toHaveLength(37);
        const casts = next.fights[0].players.flatMap((p: any) => decodeRotation(next.fights[0], p));
        expect(casts).toHaveLength(1715);
        expect(casts.filter((c) => c.interrupted)).toHaveLength(142);
    });

    it('matches the fight header and the palette as a set', () => {
        const { palette: np, players: _a, ...nh } = next.fights[0];
        const { palette: pp, players: _b, ...ph } = prev.fights[0];
        expect(nh).toEqual(ph);
        const byId = (p: any[]) => Object.fromEntries(p.map((s) => [s.id, s]));
        expect(Object.keys(byId(np)).sort()).toEqual(Object.keys(byId(pp)).sort());
        const iconDiff = np.filter((s: any) => s.icon !== byId(pp)[s.id].icon || s.name !== byId(pp)[s.id].name).map((s: any) => s.id);
        expect(iconDiff.every((id: number) => id === 78312)).toBe(true);
    });
});

describe('unit 7 sentinels — rotation timeline', () => {
    const { native } = shimmedOracleFixture();

    it('omits the fight and stays unrecorded when no entity carries casts', () => {
        const byEntity = Object.fromEntries(Object.entries<any>(native.blocks.rotation.by_entity)
            .map(([id, row]) => [id, { aftercast: row.aftercast }]));
        const acc = createRotationTimelineAccumulator();
        ingestLogRotationTimeline({ filePath: 'f', details: { native: { ...native, blocks: { ...native.blocks, rotation: { by_entity: byEntity } } } } }, acc);
        expect(acc.fights).toEqual([]);
        expect(acc.recorded).toBe(false);
    });
});
```

The `decodeRotation` comparison includes the palette-resolved `name`/`icon` per cast, so if the palette `iconDiff` check finds `78312`, the decoded comparison will also differ on those casts. In that case compare decoded casts with `icon` stripped and assert the icon difference is confined to skill 78312 — the same allowlist entry as Task 3 (`skillUsage.mergedIcon`), extended to name this module.

- [ ] **Step 3: Run to verify failure**

Run: `npx vitest run src/test/__tests__/unit7RotationSkills.oracle.test.ts --maxWorkers=2`
Expected: FAIL on the sentinel (EI path still reads `players[].rotation`).

- [ ] **Step 4: Rewrite the ingest**

Replace the `allPlayers`/`squadPlayers` setup with `const members = squadEntities(details?.native ?? {}); if (members.length === 0) return;`, `durationMs` with `getEncounterDurationMs(details) ?? 0`, `slotFor` with the native lookup, and the per-player flatten with:

```ts
members.forEach((entity) => {
    const casts = getEntityCasts(details, entity.id);
    if (!casts || casts.length === 0) return;
    const flat = casts
        .filter((c) => c.skillId)
        .map((c) => ({
            slot: slotFor(c.skillId),
            castTime: c.castTimeMs,
            duration: c.durationMs,
            interrupted: c.timeGainedMs === -c.durationMs && c.durationMs > 0,
        }));
    if (flat.length === 0) return;
    flat.sort((a, b) => a.castTime - b.castTime);
    // ... delta encoding unchanged ...
    const account = String(entity?.account || entity?.character || 'Unknown');
    const profession = String(getEntityProfession(entity) || 'Unknown');
    players.push({
        key: `${account}|${profession}`,
        displayName: String(entity?.character || account),
        profession,
        group: Number(entity?.subgroup || 0),
        activeMs: getEntityActiveMs(details, entity.id, 0),
        skill, dt, dur, interrupted,
    });
});
```

`slotFor(rawId)`: `const skillId = canonicalNativeSkillId(details, rawId); … const info = getSkillInfo(details, skillId); const name = isPlaceholderSkillName(info.name, skillId) ? (SPECIAL_SKILL_NAMES[skillId] || UNKNOWN_SKILL_NAME) : info.name; skill.icon = info.icon;`. The label, timestamp, decode, merge and finalize code is unchanged. Drop the `canonicalSkillId` import.

- [ ] **Step 5: Port the unit test**

`computeRotationTimeline.test.ts`: `makeLog(details)` builds native stubs as in Task 3 Step 5 (`casts` with `time_gained_ms: -duration_ms` for the interrupted cases). Keep every expected value.

- [ ] **Step 6: Run**

```bash
npx vitest run src/test/__tests__/unit7RotationSkills.oracle.test.ts src/renderer/stats/__tests__/computeRotationTimeline.test.ts \
  src/renderer/stats/__tests__/RotationSection.test.tsx --maxWorkers=2
```
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/renderer/stats/computeRotationTimeline.ts src/renderer/stats/__tests__/computeRotationTimeline.test.ts \
        src/test/legacy/computeRotationTimelineEi.ts src/test/__tests__/unit7RotationSkills.oracle.test.ts
git -c commit.gpgsign=false commit -m "refactor(rotation): build the rotation timeline from native casts

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: The native skill-breakdown reader

**Files:**
- Create: `packages/bridge-metrics/src/nativeSkillBreakdown.ts`
- Create: `packages/bridge-metrics/src/__tests__/nativeSkillBreakdown.test.ts`
- Modify: `packages/bridge-metrics/src/index.ts`, `tsup.config.ts`, `package.json`
- Modify: `src/main/__tests__/nativeCarrySet.test.ts` (the two deferred guard lines from Task 2)

**Interfaces (produced):**
- `getEntityHealingBreakdown(details, entityId): { healingSkills: Map<string, PlayerHealingSkillEntry>; barrierSkills: Map<string, PlayerHealingSkillEntry>; hasHealAddon: boolean } | null` — `null` when `blocks.healing` is absent; rows with `total <= 0` skipped; keys `s<canonical>`; `max` is the max over merged ids
- `getEntitySkillBreakdown(details, entityId, opts: { source: 'target' | 'total'; supplement: boolean }): Map<string, PlayerSkillDamageEntry>` — trap 6/7 rules; `min` stays `Infinity` when no enemy-target row set it (the accumulator's own convention — `computeSpecialTables` maps it to 0)
- `interface NativeSpecialBuffRow { buffId: number; name: string; stacking: boolean; icon?: string; uptime: number; presence: number }`
- `getEntitySpecialBuffRows(details, entityId): NativeSpecialBuffRow[] | null` — non-boon rows of `blocks.squad_buffs`; `uptime` = `avg_stacks` (intensity) / `uptime_pct` (duration), `presence` = `uptime_pct`; `null` when the block is absent

**Skill-breakdown rules, all measured 948/948:**
- Enemy range: per skill, min (over `min > 0`) and max of `per_target[t].by_skill` for `t` with `role === 'enemy_player'`. It sets `min`/`max` for every row of that skill whenever the log has any enemy-target rows (`logHasTargetRows`); otherwise rows keep their own `min`/`max`.
- `source: 'total'`: one row per `by_skill` id — `damage = total`, `hits = outcomes?.attempt_hits ?? hits`, `downContribution = downs_contribution_by_skill[id] ?? 0`.
- `source: 'target'`: one row per enemy-target `by_skill` entry — `damage = total`, `hits = hits`, no down contribution. Then, when `supplement`: for each `by_skill` id with no enemy-target row, a full row as in `total`; for ids with one, a delta row with `damage = max(0, total − Σtarget)`, `hits = 0`, `downContribution = downs_contribution_by_skill[id]`, pushed only when the damage delta or down contribution is positive.
- Casts: `getEntityCastCounts` added to the same canonical key, creating a zero-damage row for a cast-only skill.
- Name and icon from `getSkillInfo(details, canonicalId)`.

- [ ] **Step 1: Write the failing test**

```ts
/**
 * Numbers only, against raw EI (icons and labels need the parse shim, which
 * lives in src/main; the app-level oracle in Task 6 covers them). The traps:
 * per_target includes NPC targets (filter to enemy_player, 383/383 vs 165/383),
 * hits come from different fields per path, and special-buff uptime is
 * stacking-dependent.
 */
import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { parseFile, parseFileEi } from '@axiapps/axilog';
import { getEntityHealingBreakdown, getEntitySkillBreakdown, getEntitySpecialBuffRows } from '../nativeSkillBreakdown';
import { canonicalNativeSkillId } from '../nativeSkills';

const FIXTURE = path.resolve(__dirname, '../../../../test-fixtures/axilog/wvw-small.anon.zevtc');
const native: any = parseFile(FIXTURE, { everything: true } as any);
const ei: any = parseFileEi(FIXTURE, { everything: true } as any);
const details = { native };
const pairs = ei.players
    .filter((p: any) => !p.notInSquad)
    .map((p: any) => [p, native.entities.find((e: any) => e.instid === p.instanceID)] as const);
const canon = (id: number) => `s${canonicalNativeSkillId(details, id)}`;

describe('nativeSkillBreakdown oracle', () => {
    it('healing and barrier skill rows match EI including max (197 + 26 raw rows)', () => {
        for (const [p, e] of pairs as any) {
            const bd = getEntityHealingBreakdown(details, e.id)!;
            for (const [rows, map, field] of [
                [p.extHealingStats?.totalHealingDist?.[0] ?? [], bd.healingSkills, 'totalHealing'],
                [p.extBarrierStats?.totalBarrierDist?.[0] ?? [], bd.barrierSkills, 'totalBarrier'],
            ] as const) {
                const folded = new Map<string, { total: number; hits: number; max: number }>();
                for (const r of rows as any[]) {
                    if (!(r[field] > 0)) continue;
                    const f = folded.get(canon(r.id)) ?? { total: 0, hits: 0, max: 0 };
                    f.total += r[field]; f.hits += r.hits; f.max = Math.max(f.max, r.max);
                    folded.set(canon(r.id), f);
                }
                expect(Object.fromEntries([...(map as Map<string, any>)].map(([k, v]) => [k, { total: v.total, hits: v.hits, max: v.max }])))
                    .toEqual(Object.fromEntries(folded));
            }
        }
        expect(getEntityHealingBreakdown(details, 21)!.barrierSkills.get('s72008')).toMatchObject({ total: 42480, hits: 10, max: 4248 });
    });

    it('heal-addon flag matches EI usedExtensions (37/37)', () => {
        const running = new Set(ei.usedExtensions.find((x: any) => x.name === 'Healing Stats').runningExtension);
        for (const [p, e] of pairs as any) expect(getEntityHealingBreakdown(details, e.id)!.hasHealAddon).toBe(running.has(p.character_name));
    });

    it('enemy-target per-skill damage matches EI targetDamageDist only when NPC targets are excluded', () => {
        for (const [p, e] of pairs as any) {
            const eiSum = new Map<number, number>();
            for (const tg of p.targetDamageDist ?? []) for (const l of tg ?? []) for (const r of l ?? []) eiSum.set(r.id, (eiSum.get(r.id) ?? 0) + r.totalDamage);
            const rows = getEntitySkillBreakdown(details, e.id, { source: 'target', supplement: false });
            const byCanon = new Map<string, number>();
            for (const [id, d] of eiSum) byCanon.set(canon(id), (byCanon.get(canon(id)) ?? 0) + d);
            for (const [k, d] of byCanon) expect(rows.get(k)?.damage).toBe(d);
        }
    });

    it('special-buff rows match EI non-boon buffUptimes cell for cell (899)', () => {
        let cells = 0;
        for (const [p, e] of pairs as any) {
            const rows = new Map(getEntitySpecialBuffRows(details, e.id)!.map((r) => [r.buffId, r]));
            for (const b of p.buffUptimes) {
                if (native.catalogs.buffs[String(b.id)]?.kind === 'boon') continue;
                cells += 1;
                const r = rows.get(b.id)!;
                expect(r.uptime).toBeCloseTo(b.buffData[0].uptime, 9);
                if (r.stacking) expect(r.presence).toBeCloseTo(b.buffData[0].presence, 9);
            }
        }
        expect(cells).toBe(899);
    });
});

describe('nativeSkillBreakdown sentinels', () => {
    it('healing breakdown is null — not empty maps — when coverage.healing is unsupported', () => {
        const { healing: _omitted, ...blocks } = native.blocks;
        expect(getEntityHealingBreakdown({ native: { ...native, blocks, coverage: { ...native.coverage, healing: 'unsupported' } } }, 21)).toBeNull();
    });

    it('special-buff rows are null when squad_buffs was not computed or carried', () => {
        const { squad_buffs: _omitted, ...blocks } = native.blocks;
        expect(getEntitySpecialBuffRows({ native: { ...native, blocks } }, 0)).toBeNull();
    });

    it('skill breakdown keeps damage rows with casts 0 when the cast gate never ran', () => {
        const { rotation: _omitted, ...blocks } = native.blocks;
        const rows = getEntitySkillBreakdown({ native: { ...native, blocks } }, 17, { source: 'target', supplement: true });
        expect(rows.size).toBeGreaterThan(0);
        expect([...rows.values()].every((r) => r.casts === 0)).toBe(true);
    });

    it('takes no min/max from an NPC-target row', () => {
        const npcOnly = { native: { ...native, blocks: { ...native.blocks, damage: { by_entity: { 17: {
            ...native.blocks.damage.by_entity['17'],
            per_target: Object.fromEntries(Object.entries<any>(native.blocks.damage.by_entity['17'].per_target)
                .filter(([t]) => native.entities[Number(t)].role === 'npc')),
        } } } } } };
        const rows = getEntitySkillBreakdown(npcOnly, 17, { source: 'target', supplement: false });
        expect(rows.size).toBe(0);
    });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npm --prefix packages/bridge-metrics test -- nativeSkillBreakdown`
Expected: FAIL — `Cannot find module '../nativeSkillBreakdown'`.

- [ ] **Step 3: Write the reader**

Implement the three functions in `packages/bridge-metrics/src/nativeSkillBreakdown.ts` following the interface notes and rules above. The module header states the traps (NPC per-target rows; hits per path; down contribution only from `contribution`; stacking-dependent uptime; `squad_buffs` not `self_effects`; no per-source states — F3). It imports `getSkillInfo`, `canonicalNativeSkillId`, `getEntityCastCounts`, `toSignedSkillId` from `./nativeSkills`, `getBuffMeta` from `./nativeBoons`, and types from `./aggregationTypes`; nothing from `computePlayerAggregation` (no cycle). Every `by_skill`/`per_target`/`barrier_by_skill` key passes through `toSignedSkillId` before canonicalizing. The special-buff icon is `native.catalogs.buffs[id].icon` (present on all 155 special buffs here; the `nativeBoons.ts` comment saying `catalogs.buffs` has no icon field is stale — correct it in passing).

- [ ] **Step 4: Register the module and rebuild**

As Task 1 Step 4, for `nativeSkillBreakdown`. Run: `(cd packages/bridge-metrics && npx tsup)`

- [ ] **Step 5: Run the tests**

Run: `npm --prefix packages/bridge-metrics test -- nativeSkillBreakdown nativeSkills`
Expected: PASS.

- [ ] **Step 6: Finish the carry-set guard**

Add the two deferred lines from Task 2 Step 1 to the real-seam guard, importing from `@axiapps/bridge-metrics/nativeSkillBreakdown`. Run `npx vitest run src/main/__tests__/nativeCarrySet.test.ts --maxWorkers=2`; expected PASS.

- [ ] **Step 7: Commit**

```bash
git add packages/bridge-metrics/src/nativeSkillBreakdown.ts packages/bridge-metrics/src/__tests__/nativeSkillBreakdown.test.ts \
        packages/bridge-metrics/src/nativeBoons.ts packages/bridge-metrics/src/index.ts packages/bridge-metrics/tsup.config.ts \
        packages/bridge-metrics/package.json src/main/__tests__/nativeCarrySet.test.ts
git -c commit.gpgsign=false commit -m "feat(skills): native per-player skill, healing and special-buff breakdowns

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: `computeSpecialTables`' three inputs come from native

**Files:**
- Create: `src/test/legacy/computePlayerAggregationEi.ts` (verbatim copy, made **before** editing)
- Modify: `packages/bridge-metrics/src/computePlayerAggregation.ts` (three slices only)
- Modify: `src/test/__tests__/unit7RotationSkills.oracle.test.ts`
- Modify: `src/renderer/stats/slice/__tests__/mergePlayerAggregation.test.ts`
- Modify (if they assert moved fields): `packages/bridge-metrics/src/__tests__/computePlayerAggregation.test.ts`, `specialBuffs.native.test.ts`

**What moves, inside `ingestLogPlayerData`'s per-player loop** (resolve the player's entity once: `native.entities.find((e) => e.instid === p.instanceID)`; with no entity, none of the three slices is written for that player):

1. **Healing breakdown** (~1257-1310): the `healingBd` key/profession bookkeeping stays; the two `extractPhase0(...).forEach(pushHealingSkillEntry)` calls and the `healAddonCharacters` check are replaced by folding `getEntityHealingBreakdown(details, entity.id)` into `healingBd` (same name-upgrade and first-icon rules as `pushHealingSkillEntry`, `max` by `Math.max`). `hasHealAddon` (and `playerStats.hasHealAddon`) come from its `hasHealAddon`. The `usedExtensions` parse stays only if something else reads it — it does not today, so delete `healAddonCharacters`.
2. **Player skill breakdown** (~1330-1470): every `pushPlayerSkillEntry` call and the rotation cast injection are replaced by folding `getEntitySkillBreakdown(details, entity.id, { source: skillDamageSource === 'total' ? 'total' : 'target', supplement: !details?.detailedWvW })` into `playerBreakdown.skills` (sum `damage`/`hits`/`casts`/`downContribution`, `min`/`max` by min/max, same name/icon upgrade rules). `pushSkillDamageEntry` (the global `skillDamageMap`) and its loops stay on EI exactly as they are — the loops keep running, they just stop calling `pushPlayerSkillEntry`. `targetHitRange` moves into the reader and is deleted here if nothing else uses it.
3. **Special buffs, received half** (~912-933): `specialBuffMeta` and `specialBuffAgg` are written from `getEntitySpecialBuffRows(details, entity.id)` with the existing `totalMs`/`uptimeMs` math (`activeMs` = `getEntityActiveMs(details, entity.id, details.durationMS || 0)`, equal to `activeTimes[0]` 37/37) and the existing `ensureSpecialBuffEntry` / profession bookkeeping, `prof = getEntityProfession(entity)`. The EI `buffUptimes` loop keeps its incoming-conditions half and its `statesPerSource` → `specialBuffOutputAgg` half untouched (it fires on 0/899 cells on an axilog parse; unit 8 decides its fate — F3). Its `specialBuffMeta` write becomes `has`-guarded so the native write wins.

- [ ] **Step 1: Freeze the EI aggregator**

```bash
git show HEAD:packages/bridge-metrics/src/computePlayerAggregation.ts \
  | sed "s#from '\./#from '../../../packages/bridge-metrics/src/#g" \
  > src/test/legacy/computePlayerAggregationEi.ts
```

Header comment: test-only, pre-unit-7 EI aggregator; the unit 8 oracle baseline; deleted at Step N. If lint rejects the cross-package relative imports, add a file-level disable naming this reason rather than rewriting the copy.

- [ ] **Step 2: Write the failing oracle + sentinels**

Append:

```ts
import { computePlayerAggregation } from '@axiapps/bridge-metrics';
import { computePlayerAggregation as computePlayerAggregationEi } from '../legacy/computePlayerAggregationEi';
import { computeSpecialTables } from '../../renderer/stats/computeSpecialTables';

const AGG_ALLOWLIST: DivergenceAllowlist = {
    'breakdown.mergedIcon': {
        reason: 'Native is right; same rule as skillUsage.mergedIcon. EI took a merged row\'s art from the first id '
            + 'pushed, so s78312 showed generic art for one player and real art for another in one log. '
            + '7/948 player-breakdown and 4/216 healing-breakdown entries, all on canonical-merged rows.',
    },
};

const withoutIcons = (m: Map<string, any>) => Object.fromEntries([...m].map(([k, v]) => [k, {
    ...v,
    skills: v.skills && Object.fromEntries([...v.skills].map(([sk, s]: any) => [sk, { ...s, icon: undefined }])),
    healingSkills: v.healingSkills && Object.fromEntries([...v.healingSkills].map(([sk, s]: any) => [sk, { ...s, icon: undefined }])),
    barrierSkills: v.barrierSkills && Object.fromEntries([...v.barrierSkills].map(([sk, s]: any) => [sk, { ...s, icon: undefined }])),
}]));

describe.each(['target', 'total'])('unit 7 oracle — computeSpecialTables inputs (skillDamageSource=%s)', (source) => {
    const { ei, native } = shimmedOracleFixture();
    const opts = { method: 'count' as any, skillDamageSource: source, splitPlayersByClass: false };
    const next = computePlayerAggregation({ validLogs: [{ details: { ...ei, native } }], ...opts });
    const prev = computePlayerAggregationEi({ validLogs: [{ details: ei }], ...opts });

    it('player skill breakdown matches EI on every numeric field and name (948 entries)', () => {
        expect(withoutIcons(next.playerSkillBreakdownMap)).toEqual(withoutIcons(prev.playerSkillBreakdownMap));
        expect([...next.playerSkillBreakdownMap.values()].reduce((s, p) => s + p.skills.size, 0)).toBe(948);
    });

    it('healing breakdown matches EI (216 entries)', () => {
        expect(withoutIcons(next.healingBreakdownMap)).toEqual(withoutIcons(prev.healingBreakdownMap));
    });

    it('special buffs match EI exactly; output stays empty on both sides (F3)', () => {
        expect(next.specialBuffAgg).toEqual(prev.specialBuffAgg);
        expect(next.specialBuffMeta).toEqual(prev.specialBuffMeta);
        expect(next.specialBuffAgg.size).toBe(155);
        expect(prev.specialBuffOutputAgg.size).toBe(0);
        expect(next.specialBuffOutputAgg.size).toBe(0);
    });

    it('icon differences are confined to canonical-merged rows (allowlisted)', () => {
        expect(AGG_ALLOWLIST['breakdown.mergedIcon']).toBeDefined();
        let diffs = 0;
        next.playerSkillBreakdownMap.forEach((bd, key) => bd.skills.forEach((s, sk) => {
            const p = prev.playerSkillBreakdownMap.get(key)!.skills.get(sk)!;
            if (s.icon !== p.icon) diffs += 1;
        }));
        expect(diffs).toBe(7);
    });

    it('everything else the aggregator produces is untouched', () => {
        const strip = ({ playerSkillBreakdownMap: _a, healingBreakdownMap: _b, specialBuffAgg: _c, specialBuffMeta: _d, ...rest }: any) => rest;
        expect(strip(next)).toEqual(strip(prev));
    });

    it('computeSpecialTables output matches modulo merged-row icons', () => {
        const run = (r: any) => computeSpecialTables(r.specialBuffAgg, r.specialBuffOutputAgg, r.specialBuffMeta, r.playerStats,
            r.playerSkillBreakdownMap, true, r.healingBreakdownMap);
        const n = run(next); const p = run(prev);
        expect(n.specialTables).toEqual(p.specialTables);
        const noIcon = (rows: any[]) => JSON.parse(JSON.stringify(rows, (k, v) => (k === 'icon' ? undefined : v)));
        expect(noIcon(n.playerSkillBreakdowns)).toEqual(noIcon(p.playerSkillBreakdowns));
        expect(noIcon(n.healingBreakdownPlayers)).toEqual(noIcon(p.healingBreakdownPlayers));
    });
});

describe('unit 7 sentinels — computeSpecialTables inputs', () => {
    const { ei, native } = shimmedOracleFixture();
    const opts = { method: 'count' as any, skillDamageSource: 'target', splitPlayersByClass: false };

    it('no healing rows and no heal-addon flag when coverage.healing is unsupported', () => {
        const { healing: _omitted, ...blocks } = native.blocks;
        const n = { ...native, blocks, coverage: { ...native.coverage, healing: 'unsupported' } };
        const r = computePlayerAggregation({ validLogs: [{ details: { ...ei, native: n } }], ...opts });
        r.healingBreakdownMap.forEach((bd) => { expect(bd.healingSkills.size).toBe(0); expect(bd.hasHealAddon).toBe(false); });
    });

    it('no special-buff rows when squad_buffs is absent, even though EI buffUptimes still has them', () => {
        const { squad_buffs: _omitted, ...blocks } = native.blocks;
        const r = computePlayerAggregation({ validLogs: [{ details: { ...ei, native: { ...native, blocks } } }], ...opts });
        expect(r.specialBuffAgg.size).toBe(0);
    });
});
```

If the "everything else is untouched" case fails on a field this task did not mean to move, that is a bug in the slice boundaries, not an allowlist candidate. If `playerStats.hasHealAddon` shows up there, it is the intended move — exclude it from `strip` explicitly and assert it equals EI separately (37/37).

- [ ] **Step 3: Run to verify failure**

Run: `npx vitest run src/test/__tests__/unit7RotationSkills.oracle.test.ts --maxWorkers=2`
Expected: FAIL on both sentinels (the slices still read EI).

- [ ] **Step 4: Rewire the three slices**

As described above. Do not reorder or reformat the surrounding code; the diff should touch only the three slices and the entity lookup. Rebuild: `(cd packages/bridge-metrics && npx tsup)`.

- [ ] **Step 5: Port tests and de-vacuate**

- `computePlayerAggregation.test.ts` (`Hitter.1234`, `Swapper.1234` cases near lines 306/350) and `specialBuffs.native.test.ts`: if they hand-build EI `targetDamageDist`/`rotation`/`buffUptimes` and assert the breakdown, port those fixtures to native stubs (`blocks.damage.by_entity[id].per_target` with an `enemy_player` target, `blocks.rotation`, `blocks.squad_buffs`, `catalogs`), keeping expected values. `specialBuffs.native.test.ts` already parses the real fixture and keeps passing.
- `mergePlayerAggregation.test.ts`: its `test-fixtures/native` logs have no `rotation`/`squad_buffs`/`healing`, so the breakdown/special-buff slices become empty. Add a frame-parity case over three copies of the anonymized fixture asserting `playerSkillBreakdownMap` has 37 players and `specialBuffAgg.size === 155`, plus framed === direct.

- [ ] **Step 6: Run**

```bash
(cd packages/bridge-metrics && npx tsup) && npm --prefix packages/bridge-metrics test
npx vitest run src/test/__tests__/unit7RotationSkills.oracle.test.ts src/renderer/stats/slice/__tests__/mergePlayerAggregation.test.ts \
  src/renderer/stats/slice/__tests__/aggregatorFrames.test.ts --maxWorkers=2
```
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add packages/bridge-metrics/src/computePlayerAggregation.ts packages/bridge-metrics/src/__tests__/ \
        src/test/legacy/computePlayerAggregationEi.ts src/test/__tests__/unit7RotationSkills.oracle.test.ts \
        src/renderer/stats/slice/__tests__/mergePlayerAggregation.test.ts
git -c commit.gpgsign=false commit -m "refactor(aggregation): skill, healing and special-buff breakdowns from native

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Full verification, viewer rebuild, findings

**Files:**
- Modify: `docs/axilog-cutover-report.md`
- Rebuild: `docs/view`

- [ ] **Step 1: Full suites + validate**

```bash
(cd packages/bridge-metrics && npx tsup)
npm --prefix packages/bridge-metrics test
npx vitest run --maxWorkers=2
npm run validate
```
Expected: all green. Any oracle mismatch is either a bug or a new allowlist entry with a `reason` naming the right side — never a loosened assertion.

- [ ] **Step 2: Rebuild the viewer**

```bash
npm run build:viewer
git add docs/view
git -c commit.gpgsign=false commit -m "chore: rebuild viewer bundle

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

- [ ] **Step 3: Record the unit**

Append `### Unit 7 — rotation & skills, migrated` to section 5 of `docs/axilog-cutover-report.md` with: the field-map table above; that `computeSpecialTables` reads no log data and its three input slices moved; trap 1 (u32 negative ids, 148 casts, APM pseudo-actions); traps 2-3 (proc flags vs `auto_attack` absence semantics); trap 4 (label before canonicalizing); trap 5 (`casts` presence is the gate); trap 6 (NPC per-target rows); trap 8 (generic icon moved to `bridge-metrics`, the merged-row icon rule and its allowlist counts); F1 (auto-attack: 505/1715 casts, APM no-auto/no-procs columns drop); F2 (proc flags and icons were already present; strike the stale "Auto-attack & proc classification" bullet in §4.3 down to auto-attack only and mark it resolved); the carry-set additions and sizes. Add to section 7 (Follow-ups):

1. **Special-buff output tables have no source** (F3): EI carries no `statesPerSource` for non-boon buffs on any axilog parse and `blocks.squad_buffs` has no per-source states. Needs an axilog addition if the output view is wanted; until then `rowsOutput` is always empty.
2. **Unit 4 per-target NPC rows** (F4): `getEntitySkillRows({ perTarget: true })` sums `npc` targets; EI `targetDamageDist` did not (383/383 filtered vs 165/383). Verify `computeAllDamageData`'s per-skill rows against the pre-unit-4 EI path and fix in a unit-4 follow-up.
3. **`src/shared/movementData.ts` still reads EI `rotation`/`skillIcons`** for replay cast marks — not in the spec's unit table; migrate with the replay surfaces.
4. **Regenerate `test-fixtures/native/*.json`** (extends follow-up 11) so frame tests carry `blocks.rotation` and `blocks.squad_buffs`.

```bash
git add docs/axilog-cutover-report.md
git -c commit.gpgsign=false commit -m "docs(axilog): record unit 7 measured findings

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Self-review

**Spec coverage.** `computeSkillUsageData.ts`: Task 3 (reader in Task 1). `computeSpecialTables.ts`: reads no log data, so it is unchanged; its three inputs move in Task 6 (readers in Task 5). "Picks up proc flags and icons": measured — proc flags and icons were already present through EI and the shim at 1.24.0 (F2); what this unit actually picks up is `auto_attack` (F1), and icons stop depending on the shim for migrated readers (the generic fallback moves into `bridge-metrics`). Addition: `computeRotationTimeline.ts` (Task 4), separable. Carry set in Task 2, before any app consumer switches.

**Gate.** Every task has an oracle (EI vs native on the anonymized fixture, EI shimmed where the app shims it) and a sentinel (`casts` absent with `aftercast` present, absent `rotation`/`squad_buffs`/`healing` block, `coverage.healing: unsupported`, absent catalog entry, absent `auto_attack`, absent container, NPC-only per-target rows).

**Allowlist.** Four reviewed entries: `auto_attack` absent → present (native right); merged-row icon rule in skill usage, rotation palette and both breakdowns (native right, order-independent; 1 + 7 + 4 entries); output order of players/tied skill options (neither wrong, compared keyed). Special buffs, every numeric breakdown field, cast counts, cast fields and names are exact — no tolerance anywhere.

**No native source.** One: per-source special-buff output (F3). Stated as a finding with an axilog follow-up, not designed around.

**Type consistency.** Readers return signed skill ids and `s<signed>` keys; `null` means "not measured" (absent block or `casts`) up to the consumer boundary, where skill usage and the rotation timeline drop the entity and the aggregator writes nothing. Proc flags are always boolean, `autoAttack` only when known. Durations are ms throughout; `computeSkillUsageData` converts to seconds exactly where it did before.
