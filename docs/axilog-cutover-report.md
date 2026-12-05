# axilog parser cutover

> **Historical.** This is the read-surface audit that decided the axilog cutover, kept as
> the record of *why* each field was judged safe to move. It describes a world with two
> selectable backends; the Elite Insights binary was removed on 2026-08-27 and there is
> no `parserBackend` setting or Parse Engine card any more. Read it for the field-by-field
> findings, not for how the app is wired today — see
> `docs/superpowers/specs/2026-08-16-axilog-native-format-migration-design.md` §"Step N"
> for that.

axibridge can parse logs in-process with
**[axilog](https://github.com/darkharasho/axilog)** (`@axiapps/axilog` 0.3.2, native Rust bindings)
instead of spawning the Elite Insights .NET CLI. Both backends are fully wired behind one
`parserBackend` setting, surfaced in the UI at **Settings → Parser Settings → Parse Engine**.

**Status: owner-gated, default `elite-insights`.** axilog is *capability complete* — what it is
waiting on is a repo-owner go, not more engineering. The first cutover left it opt-in because 30 of
the EI-JSON paths axibridge reads were not emitted, and four whole features rendered blank:
boon-generation attribution, incoming conditions, damage mitigation and the incoming-strike-damage
chart. axilog's MEIGAP and MEIGAP2 work closed all four. The re-audit in §1 — re-run against 0.3.2,
on the same anonymized fixture, through the same flag set — leaves **5 residual gaps out of 83
audited rows**, none of which produces a wrong number and all of which are null-guarded at the read
site. Of the other 78 rows, 67 carry data from axilog and 11 are absent by design with no consumer
consequence.

> **Updated for 0.3.2** (was 0.3.0, 8 residuals). The bump closed three documented gaps —
> `statsAll[0].saved`, boon-overstack `wasted` and `targets[].profession` — and fixed a roster bug
> that was producing two **wrong numbers**, not blanks: squad-side pets, spirits, banners, conjures
> and food were being enumerated as enemy targets. See §1.6.

Flipping the default is a change to `DEFAULT_PARSER_BACKEND` in `src/main/axilogParser.ts`, plus
its pinning assertion in `axilogParser.test.ts`, plus **one mirror**:
`SHIPPED_DEFAULT_BACKEND` in `src/renderer/SettingsView.tsx`, which exists because the renderer
cannot import from the main process at runtime. That mirror is the one place an engine is hardcoded
twice, so it has a drift guard — `SettingsView.test.tsx`'s web-build case asserts the rendered
default against the imported `DEFAULT_PARSER_BACKEND` rather than a literal, and fails if a flip
misses the mirror. Everything else reads the default or is written default-neutral: the EI
auto-install stand-down, the radio-group ordering, and the walkthrough copy.

| | axilog (opt-in) | Elite Insights CLI (default) |
|---|---|---|
| Delivery | npm dependency with prebuilt per-platform binaries | ~90 MB download at first run (`GW2EICLI.zip` + a .NET 8 runtime on Linux) into `userData/elite-insights` |
| Parse of the anonymized WvW fixture | **0.45 s**, in-process | seconds–minutes (10 min timeout) |
| External processes | none | `dotnet` child process per log |
| Update machinery | none (versioned with the app) | GitHub release polling, auto-install/update |
| Read-surface coverage | 5 residual gaps of 83 rows | no gaps |

Two things are present but **not EI-identical**, and they are the part of this document most worth
reading before trusting a number: per-skill `downContribution` and the mitigation aggregate's
`minMitigation` column. See §2.

---

## 1. Read-surface audit (re-run against axilog 0.3.2)

**Verdict: 5 of the 83 audited read-surface rows are residual gaps. Of the other 78, 67 carry data
from axilog and 11 are absent by design with no consumer consequence.** Every gap degrades to `0` / `null` / an
empty list rather than throwing — the read surface is uniformly null-guarded (`?.[0]?.field || 0`,
`Number(x ?? 0)`, `Array.isArray(...) ? ... : []`), and the metrics spec states this contract
explicitly (`src/shared/metrics-spec.md:1393-1403`, "missing fields always fall back to 0").

> **On the row count.** The original report quoted "118 paths"; that figure bundled some multi-field
> table rows and expanded others, and is not reproducible from the tables themselves. This re-audit
> counts **table rows**, one status per row, so the arithmetic below can be checked against §1.1-§1.4
> directly. It is a re-basing of the denominator, not a change in what was measured.

Method, unchanged from the original: `EiManager.parseLog` (`src/main/eiParser.ts:266-297`) reads
nothing itself — it returns the gunzipped JSON opaquely. The real consumers are, in order:
`attachConditionMetrics` → `pruneDetailsForStats` (`src/main/detailsProcessing.ts:157`) → IPC /
`dpsReportCache` → `pruneDetailsForWorker`
(`src/renderer/stats/hooks/useStatsAggregationWorker.ts:73`) → `@axiapps/bridge-metrics` +
`src/renderer/stats/*`. The declared input contract lives at `src/shared/metrics-spec.md:11-46`.
Each row below was probed against a real 0.3.2 parse of
`axilog/fixtures/wvw-small.anon.zevtc` (42 players, 32 targets — all of them real enemy players
since 0.3.2; see §1.6) with
`{ replay, skillDamage, timeseries, rotation, modifiers }` all on — the exact option set
`mapEiSettingsToAxilogOptions` produces from the default settings — and cross-checked against the
real (PII, uncommitted) capture where anonymization could mask a value.

Legend: **E** = axilog emits it always · **F** = axilog emits it under a `ParseOptions` flag (all of
which this integration turns on) · **D** = derived in `axilogParser.ts` · **·** = absent by design,
no consumer consequence · **—** = residual gap. ✅ marks a row the first audit listed as missing.

### 1.1 Top level — 22 rows: 14 covered, 8 absent by design

| Path | axilog | Notes |
|---|---|---|
| `durationMS` | E | exact vs EI |
| `fightName` | E | `"Detailed WvW - <map>"` |
| `success` | E | |
| `recordedBy` | E | |
| `targets[]` | E | full unfiltered enemy roster — 80 entries, of which 32 `enemyPlayer` |
| `players[]` | E | |
| `skillMap` | E | scoped to referenced ids; `name`/`isSwap`/`canCrit` only |
| `buffMap` | E | 26 ids on the fixture (was 12 pre-MEIGAP) |
| `wvWMapData.{red,green,blue}TeamID` | E | |
| `combatReplayMetaData.{pollingRate,inchToPixel,sizes,maps[].url}` | F `replay` | omitted for maps GW2EI ships no image for |
| `damageModMap` | F `modifiers` | 59 ids on this fixture, text-identical to EI |
| `zone` / `mapName` / `map` / `location` | **D** | split out of `fightName` |
| `encounterDuration` | **D** | formatted from `durationMS` in EI's `"0m 49s 285ms"` spelling |
| `timeStart` / `timeStartStd` / `timeEnd` / `timeEndStd` | **D** | from the `.zevtc` mtime (fight end) minus `durationMS`; approximate, and only ever consulted after `uploadTime` |
| `uploadTime` | · | never came from EI — supplied by the dps.report upload result |
| `id` | · | `buildManifestEntry` falls back to `dev-log-N` |
| `uploadLinks` | · | dps.report concept; `computeFightBreakdown.ts:11` is `?.`-guarded |
| `personalDamageMods` | · | pure re-index of `damageModMap` + per-player arrays; axilog omits rather than fake EI's `Spec` spelling |
| `logStartOffset` | · | `Number(... \|\| 0)` |
| `detailedWvW` | · | falsy ⇒ consumers take their non-detailed branch. **Load-bearing** — see §2.2 |
| `evtc` | · | existence probe in `discord.ts:331` |
| `{red,green,blue}ShardID` | · | `wvwTeams.ts` validates numerically and skips |
| `phases`, `logErrors`, `mechanics` | n/a | pruned before any consumer; **never read** (not counted) |

### 1.2 `players[]` — 48 rows: 43 covered, 3 absent by design, 2 residual

| Path | axilog | Notes |
|---|---|---|
| `account`, `profession`, `elite_spec`, `group`, `teamID`, `notInSquad`, `hasCommanderTag`, `character_name` | E | |
| `name` | **D** | aliased from `character_name` |
| `activeTimes[0]` | E | 0.0000 % max error vs EI on the golden fixture |
| `dpsAll[0].damage`, `.dps` | E | |
| `dpsAll[0].breakbarDamage` | E ✅ | in EI units (MEIGAP2 converted them). **Field-presence only**: all 42 players read 0 on the fixture, as does `defenses[0].breakbarDamageTaken`, so the *conversion* is unverified here. Expected — breakbar is irrelevant in WvW |
| `dpsAll[0].downContribution` | · | inert: `combatMetrics.ts:99-130` reads `statsAll[0].downContribution` first, which *is* emitted |
| `statsAll[0].downContribution` | E | **arcdps methodology, not EI's — see §2.1** |
| `statsAll[0].appliedCrowdControl`, `.appliedCrowdControlDuration` | E | exact vs EI |
| `statsAll[0].downed`, `.killed` | E | whole-fight, incl. NPCs/guards/siege |
| `statsAll[0].distToCom`, `.stackDist` | **A** ✅ | never emitted by `to_ei_json`, and no longer needed: unit 3 reads `blocks.replay.by_entity[].{dist_to_com,stack_dist}` in world inches. See §5. |
| `statsAll[0].saved` | E ✅ | closed in 0.3.2; 37/42 players non-zero on the fixture. Still not in `dpsReportTypes`, so the read stays `Number(... \|\| 0)` |
| `statsAll[0]` hit-quality family (`criticalRate`/`criticalDmg`/`flankingRate`/`glanceRate`/`againstMovingRate`/`connected*`/`critableDirectDamageCount`/`againstDowned*`) | E | exact vs EI both eras |
| `defenses[0].damageTaken`, `.downCount`, `.deadCount` | E | |
| `defenses[0].blockedCount`/`evadedCount`/`dodgeCount`/`missedCount`/`interruptedCount`/`invulnedCount` | E | exact vs EI |
| `defenses[0].strike*/power*/condition*/lifeLeech*/damageBarrier*/breakbar*` | E | exact (one deliberate divergence: `lifeLeechDamageTakenCount`, where axilog is correct and EI has a known counting bug) |
| `defenses[0].receivedCrowdControl`, `.receivedCrowdControlDuration` | E ✅ | incoming CC |
| `defenses[0].boonStrips`, `.boonStripsTime` | E ✅ | incoming strips |
| `support[0].condiCleanse`, `.condiCleanseSelf`, `.boonStrips`, `.resurrects`, `.stunBreak`, `.removedStunDuration` | E | exact vs EI |
| `support[0].boonStripsTime` | E ✅ | strip duration now modelled |
| `statsTargets[i][0].totalDmg` | E | |
| `statsTargets[i][0].killed`, `.downed`, `.downContribution`, `.againstDownedCount`, `.interrupts`, `.connectedDamageCount`, `.connectedDmg` | E ✅ | the per-target split. Fixes the original audit's `isWin` problem outright — see §4.2 |
| `statsTargets[i][0]` — `directDmg`, `connectedDirectDamageCount`, `criticalRate`, `criticalDmg`, `flankingRate`, `glanceRate`, `missed`, `evaded`, `blocked`, `invulned`, `againstDownedDamage`, `appliedCrowdControl*` | E ✅ | **closed at axilog 0.3.4.** All 15 affected Offense Detailed columns read real per-target numbers; the `statsAll[0]` fallback that stood in for 8 of them is deleted. See §4.1 |
| `buffUptimes[].id`, `.buffData[0].uptime`, `.buffData[0].presence` | E | 0/444 cells over the 2 pp tolerance vs EI |
| `buffUptimes[].states`, `.statesPerSource` | E ✅ | 504/504 entries carry both |
| `selfBuffs`, `groupBuffs`, `squadBuffs` — `[].buffData[0].generation` | E ✅ | boon-generation attribution |
| `selfBuffs`, `groupBuffs`, `squadBuffs` — `[].buffData[0].wasted` | E ✅ | closed in 0.3.2; 524 of 908 cells non-zero on the fixture. Overstack attribution is no longer blank |
| `totalDamageDist[phase][]` (`id`/`totalDamage`/`min`/`max`/`hits`/`crit`/`flank`) | F `skillDamage` | every shared skill id exact vs the golden |
| `totalDamageDist[][].connectedHits`, `.downContribution`, `.indirectDamage`, `.glance`, `.missed`, `.evaded`, `.blocked`, `.invulned`, `.interrupted` | F ✅ | the outcome columns. `downContribution` here is arcdps-methodology — **§2.1** |
| `targetDamageDist[target][phase][]` | F `skillDamage` | 872 non-empty cells across 37/42 players |
| `targetDamageDist[][][]` outcome columns | · | carries the 7 core columns only. Benign: `computePlayerAggregation.ts:1166-1200` reconciles hits and down-contribution from `totalDamageDist` by delta, so the per-skill totals still come out right |
| `totalDamageTaken[phase][]` | F `skillDamage` | |
| `damage1S[0]`, `damageTaken1S[0]`, `targetDamage1S[t][phase]` | F `timeseries` | cumulative, matching EI's `*1S` semantics |
| `powerDamageTaken1S`, `targetPowerDamage1S` | F ✅ | the power/condi split; unblanks the incoming-strike-damage chart |
| `dpsTargets[t][phase]` | F `timeseries` | pruned away by `PLAYER_DENY` anyway |
| `rotation[].id`, `.skills[].castTime`, `.duration` | F `rotation` | per-player cast count exact vs the golden; documented ~29 % `InstantCastEvent` scope gap |
| `damageModifiers[]`, `incomingDamageModifiers[]` | F `modifiers` | text-identical ids plus a measured, pinned residual on the rest |
| `extHealingStats.outgoingHealing`, `extBarrierStats.outgoingBarrier` | E | |
| `extHealingStats.outgoingHealingAllies`, `.totalHealingDist`, `.healing1S` | E ✅ | per-ally and per-skill healing |
| `extBarrierStats.outgoingBarrierAllies`, `.totalBarrierDist` | E ✅ | |
| `minions[]` | E ✅ | with `totalDamageTakenDist`; 15/42 players have any, which is correct (only minion-bearing specs) |
| `guildID` | E ✅ | real uppercase GUIDs on the PII capture (9 distinct guilds / 42 players). On the committed **anonymized** fixture 38/42 are zeroed and 4/42 omit the key entirely — anonymizer artifacts, not a parser gap. Both shapes are already handled: `extractSquadGuilds` skips `ZERO_GUILD_ID` and requires `typeof === 'string'`, so a guildless or absent entry is dropped rather than counted |
| `instanceID` | E ✅ | |
| `display_name` | **—** | every reader falls back to `character_name`/`name` (`computeAllDamageData.ts:207`, `computePlayerAggregation.ts:540`, …) |
| `healthPercents` | E ✅ | pruned by `PLAYER_DENY` on the stats path; replay-mode consumers now get it |
| `isFake`, `friendlyNPC` | · | absent ⇒ falsy ⇒ the entry counts as real, which is correct: axilog enumerates no synthetic actors |
| `boonsAppliedCount` (from `boonsStates`) | E ✅ | `boonsStates` is emitted for 41/42 players, so `countBoonApplications` (`detailsProcessing.ts:128`) produces a real count |
| `combatReplayData.{start,end,down,dead,dc}` | E | `down`/`dead` byte-exact vs the golden |
| `combatReplayData.{positions,orientations,iconURL}` | F `replay` | GW2EI's own pixel grid, text-exact vs two real EI exports |

### 1.3 `targets[]` — 7 rows: 7 covered, 0 residual

| Path | axilog | Notes |
|---|---|---|
| `id`, `name`, `teamID`, `enemyPlayer`, `isFake`, `instanceID` | E | `isFake` always `false` — every target is a real tracked agent |
| `profession` | E ✅ | closed in 0.3.2; 32/32 enemies resolve a class, elite spec folded into the field EI-style (`"Harbinger"`, `"Dragonhunter"`, `"Luminary"`). The five `name`/`id` fallbacks (`computeFightDiffMode.ts:98`, `computeIncomingStrikeDamageData.ts:307`, …) stay as guards but are no longer the live path |
| `totalDamageDist[0][]` | E ✅ | the enemy-skill averages behind damage mitigation. 31/32 targets (the one omission dealt no damage) |
| `damage1S`, `powerDamage1S` | E ✅ | incoming-strike-damage chart's primary source; 32/32 targets |
| `buffs[].id`, `.statesPerSource` | E ✅ | incoming-conditions attribution; 31/32 targets |
| `dpsAll[0].damage` | E ✅ | 32/32 |
| `combatReplayData.{positions,start,down,dead}` | F `replay` | |
| `totalHealth`, `healthPercentBurned`, `defenses`, `statsAll` | n/a | declared in the `Target` interface, **never read** (not counted) |

### 1.4 Map leaves — 6 rows: 3 covered, 3 residual

| Path | axilog | Notes |
|---|---|---|
| `skillMap[s<id>].name` | E | this log's own skill table, best-effort (falls back to `"Skill <id>"`) |
| `skillMap[s<id>].icon`, `.autoAttack`, `.isTraitProc`, `.isGearProc`, `.isUnconditionalProc` | **—** | needs EI's bundled/live GW2 skill DB. APM's auto-attack exclusion and proc filtering see every skill as a non-auto, non-proc cast |
| `buffMap[b<id>].name`, `.stacking` | E | |
| `buffMap[b<id>].icon` | **—** | |
| `buffMap[b<id>].classification` | **—** | **benign**: all three readers (`computePlayerAggregation.ts:190`, `boonGeneration.ts:49`, `computeCommanderStats.ts:8`) treat a missing classification as `Boon`, which is right for axilog's boon-only map |
| `damageModMap[d<id>].{name,icon,description,nonMultiplier,isCounter,skillBased,approximate,incoming}` | F `modifiers` | all eight fields, character-identical to a real export |

### 1.5 What closed since the first audit

Of the original gap list. **Section numbers below are the *original* report's**, which this rewrite
re-numbered; forward references are to the current §4.

- **Original §4.2, boon-generation attribution** — closed. `selfBuffs`/`groupBuffs`/`squadBuffs`
  carry `generation`; `buffUptimes[].statesPerSource` carries the per-source timelines. Only
  `wasted` remains (now §4.3).
- **Original §4.3, incoming conditions, damage mitigation, incoming-strike chart** — closed.
  `targets[].buffs[].statesPerSource`, `targets[].totalDamageDist` and
  `targets[].damage1S`/`powerDamage1S` all land, as does `players[].powerDamageTaken1S`.
- **Original §4.4, smaller degradations** — 6 of 8 closed: incoming CC, incoming strips, per-ally
  healing/barrier, minions, guild auto-detection, boon applications and breakbar damage. Skill
  icons/proc flags and enemy profession remain (now §4.3).
- **Original §4.1, per-target downs/kills** — closed, and better than the mitigation it replaced.
  See §4.2 below.

Newly identified by this re-audit, not present in the original: the **`statsTargets` field-subset
residual** (§4.1) and the two methodology caveats in §2. Neither is a regression — both were true at
the first cutover too; the first audit simply did not reach them, because the fields they concern
were entirely absent back then.

### 1.6 What the 0.3.0 → 0.3.2 bump changed

Three of the eight residuals closed — `statsAll[0].saved`, boon-overstack `wasted`, and
`targets[].profession`. Only the last is in axilog's release notes; the first two shipped silently in
0.3.1, which has no notes at all. All three were re-probed on the same fixture and carry real values,
not just keys: `saved` is non-zero for 37/42 players, `wasted` for 524 of 908 buff cells, and
`profession` resolves for 32/32 enemies.

The fourth change is not a gap closing and matters more, because it was producing **wrong numbers
rather than blanks**. 0.3.0 enumerated squad-side entities as enemy targets: of its 80 `targets[]`
entries, **48 were friendly** — 15 ranger pets (`Juvenile Brown Bear`, `Juvenile Siege Turtle`, …),
7 spirits, 8 Ventari `Tablet` instances, `Blood Fiend`, `Continuum Rift`, `Black Hole`,
`Function Gyro`, `Binding Roots`, warrior and guild banners, and three plates of food. 0.3.2 emits
32, all of them real `enemyPlayer` agents, and the 32 enemy ids are identical across both versions —
so nothing was lost, only pollution removed. Two consumer-visible consequences:

- **Damage mitigation.** `precomputeGlobalEnemySkillStats` (`computePlayerAggregation.ts:491-509`)
  folds every `targets[].totalDamageDist[0][]` entry into one global per-skill bucket. Under 0.3.0,
  11 friendly minions carried a damage distribution, contributing 14 skill ids and 3,029 damage of
  *squad pet* output into the buckets behind "what enemy skills hit us". Now gone.
- **Enemy downs/kills.** The per-target split summed 25 on this fixture under 0.3.0; it sums **15**
  under 0.3.2. The entire difference is 10 downs credited against squad members' own pets —
  `Juvenile Brown Bear` ×4, `Juvenile Polar Bear` ×2, `Blood Fiend`, `Function Gyro`,
  `Juvenile Black Bear`, `Juvenile Siege Turtle` — each counted as an *enemy* down. Every one of the
  32 real enemy targets carries byte-identical downs/kills across the two versions, so 15 is the
  correct figure and 0.3.0's 25 was inflating enemy downs by 67 %. §4.2's numbers are updated
  accordingly.

`statsTargets[]` and `targetDamageDist[]` are positionally indexed against `targets[]`, and both
shrank in lockstep (80 → 32), so index alignment holds and no per-target read misattributes. That
invariant is now pinned by a test rather than left to inspection — see §6.

This also reduces, but does not remove, §2.2's `minMitigation` roster-shape sensitivity: the
per-skill `minCount` now spans 32 buckets instead of 80, against EI's 1. The column is still biased
high, and follow-up 6 still stands.

---

## 2. Numbers that are present but not EI-identical

These are the failure mode the gap table cannot show: not a blank, but a different number under the
same field name. Both are documented rather than corrected, because in both cases axilog's figure is
internally correct and the divergence is a definitional one.

### 2.1 Per-skill `downContribution` is the arcdps figure, under EI's name

`downContribution` is emitted at three levels — `statsAll[0]`, `statsTargets[i][0]` and, since
MEIGAP2, per skill in `totalDamageDist[][]`. **All three are
`axilog_core::analysis::contribution`'s arcdps methodology, not GW2EI's**
(`axilog/crates/axilog-ei/src/lib.rs:199-210`). The field name is EI's; the number is not.

axilog's own calibration puts **114 of 344 shared skills** matching EI's per-skill figure exactly —
so a consumer reading a per-skill down-contribution as "EI's number" will differ **roughly two times
in three**. The scalar `statsAll[0].downContribution` carried the same divergence from the very
first cutover; MEIGAP2 did not introduce it, it extended it to a per-skill slice that axibridge
displays directly.

This is a real consumer-facing surface, not an internal detail. It reaches the UI through:

- `computeAllDamageData.ts:144-174` and `computePlayerAggregation.ts:1102/1134` — the **All Damage**
  and **Player Breakdown** per-skill tables, both of which offer a "Down Contribution" mode that
  sorts and ranks skills by this number.
- `computeSpikeDamageData.ts:154-205` / `StatsView.tsx` — the **Spike Damage** chart's
  down-contribution basis.
- `incrementalAggregation.ts:1349` — **Top Skills** by down contribution.
- `combatMetrics.ts:100-130`'s `getPlayerDownContribution`, which prefers `statsAll[0]` and so has
  been on the arcdps number all along.

Nothing degrades and nothing throws — the values are finite, non-negative and internally consistent
(the per-skill slices sum to the scalar). Rankings between skills are broadly preserved; individual
figures are not comparable to an Elite Insights export of the same log. **A UI that labels this
"Down Contribution" without qualification is making an EI claim axilog does not honour**, and that
is worth a tooltip. Filed as follow-up 1.

### 2.2 `minMitigation` is roster-shape sensitive; `totalMitigation` is not

`precomputeGlobalEnemySkillStats` (`computePlayerAggregation.ts:491-509`) folds every
`targets[].totalDamageDist[0][]` entry into one global per-skill bucket, and
`resolveGlobalEnemyStats` (line 277) derives two numbers from it:

- `avg = totalDamage / connectedHits` — a ratio of two sums, therefore **invariant** to how the
  enemy roster is partitioned. This is the term behind `totalMitigation`, the headline
  damage-mitigation figure, and it is unaffected.
- `min = minTotal / minCount`, where `minCount` increments **once per (target, skill) entry**. This
  one is not invariant.

Under Elite Insights the enemy roster is folded into a single aggregate `"Enemy Players"` target
(verified on `test-fixtures/boon/20260128-190427.json`: 55 players, `targets.length === 1`), so
`minCount` is 1 per skill and `min` is the true global minimum. axilog emits one target per real
enemy agent (80 on the fixture), so `min` becomes the **mean of the per-enemy minima**, which is
biased high. Only the `minMitigation` column (`statsMetrics.ts:81`, "Min Damage Mitigation") reads
it; `totalMitigation` and every mitigation count column are exact.

---

## 3. Settings mapping

`src/main/axilogParser.ts`'s `mapEiSettingsToAxilogOptions` translates the existing user-facing
`EiParserSettings` onto axilog's `ParseOptions`.

| `EiParserSettings` | axilog `ParseOptions` | Rationale |
|---|---|---|
| *(none — hardcoded `true`)* | `replay` | Mirrors `generateEiConf`, which hardcodes `ParseCombatReplay=True` for the same reason. Since unit 3 it gates `blocks.replay.tracks` (the self-timestamped world-inch samples) and the in-core `dist_to_com`/`stack_dist` pass. Note the interval half of `blocks.replay` is computed on **every** parse, so `coverage.replay === "present"` does **not** imply positions exist — only this flag does. The user's `parseCombatReplay` setting means *retain the samples post-parse* and is applied downstream by `pruneDetailsForStats`, which since unit 3 drops **both** EI's `positions` and native's `tracks`. |
| `computeDamageModifiers` | `modifiers` | Gates `damageModifiers`/`incomingDamageModifiers` **and** the top-level `damageModMap`, which doubles as `get-log-details`' cache-freshness marker (`uploadHandlers.ts:152`). |
| `rawTimelineArrays` | `timeseries` | `damage1S`/`damageTaken1S`/`targetDamage1S`/`dpsTargets` — the direct analogue of EI's own `RawTimelineArrays` conf key. |
| *(none — hardcoded `true`)* | `skillDamage` | Real EI always emits `totalDamageDist`/`targetDamageDist`/`totalDamageTaken`; axilog makes them opt-in purely for payload size. Forced on to keep the read surface identical. |
| *(none — hardcoded `true`)* | `rotation` | Same reasoning; `rotation[]` feeds skill-usage, APM and the Vindicator dodge count. |

Ignored, with no axilog counterpart: `detailledWvW`, `parsePhases`, `skipFailedTries`, `anonymous`,
`customTooShort`, `saveOutHTML`, `lightTheme`, `singleThreaded`, `memoryLimit`.

### Backend selection

The store key `parserBackend: 'axilog' | 'elite-insights'` defaults to **`'elite-insights'`** —
the axilog flip is owner-gated, not blocked. `normalizeParserBackend` honours only the two exact
ids; everything else — unset, empty, mis-cased, whitespace-padded, unknown — coerces to
`DEFAULT_PARSER_BACKEND`, so a corrupt or hand-edited store can never land a user on an engine they
did not pick. The hardening is written symmetrically on purpose: it does the right thing whichever
way the default points, so flipping it stays a one-line change.

The flip was audited against the residual gaps specifically, and that audit stands: each of the 8 in
§1 was traced to its read site and confirmed null-guarded (`statsAll[0].saved` →
`Number(... || 0)`; the `statsTargets` subset → `Number(t[0][field] ?? 0)`, and 8 of its 15 blank
columns now take the `statsAll` fallback in §4.1 instead; `wasted` → the generation readers skip
absent buff data; `display_name`, `targets[].profession`, `buffMap[].classification` → all have
explicit fallbacks; `skillMap` icons/flags → falsy defaults). Under axilog the worst case is a few
blank columns, never a throw or an invented value.

`src/main/index.ts` resolves the backend through one `getActiveParser()` helper, and
`getParserBackend()` re-reads the store on **every** call — so a change takes effect on the next
parse with no restart. `AxilogManager` mirrors `EiManager`'s shape
(`isInstalled`/`getStatus`/`get|setSettings`/`setParseProgressCallback`/`parseLog`/
`killActiveProcess`), with an inert install/update surface.

Two safety behaviours:

- If axilog's native binding fails to load (a platform npm has no prebuilt binary for),
  `getActiveParser()` silently falls back to `EiManager`. Both the selection and the binding's real
  availability are reported over `parser:get-backend`, and the settings UI disables the axilog
  option and says so rather than letting the choice look like it took.
- The EI auto-install/auto-update machinery (`shouldAutoManageEi()`) is skipped entirely while the
  axilog backend is *selected and available*. Under the current EI default that means a fresh
  install downloads and auto-manages the EI CLI exactly as it always has; a user who opts into
  axilog stops paying for a ~90 MB download they no longer use. Flipping the default would extend
  the second case to fresh installs, which is much of the point of flipping it.

### Renderer UI

`src/renderer/SettingsView.tsx` renders a **Parse Engine** card at the top of Parser Settings — a
two-option radio group (`role="radio"` + `aria-checked`), Elite Insights first, following the
existing CC/Strip Methodology
pattern, listing each engine's real consequences rather than a feature list. It reads
`parser:get-backend` on mount, writes through `parser:set-backend`, and adopts the
`parser:backend-changed` broadcast so the card shows what was actually persisted (post-normalization)
rather than what was clicked. Before the IPC resolves — and in the web build, which exposes no
parser methods at all — it falls back to rendering the shipped default as selected
(`SHIPPED_DEFAULT_BACKEND`, a hand-kept renderer-side mirror of `DEFAULT_PARSER_BACKEND`, since the
renderer cannot import from the main process), so the group is never empty. The three channels are newly exposed in `src/preload/index.ts` and typed in
`src/renderer/global.d.ts` (`IParserBackendInfo`, `ParserBackendId`); the main-process handlers
already existed.

The card carries a note that the choice applies to the next parse, with no restart, and that
existing history keeps whatever it was parsed with — which is accurate, per `getParserBackend()`
above. "No restart" is unconditional only in the axilog direction, though: the native binding ships
with the app, whereas Elite Insights may never have been downloaded, because `shouldAutoManageEi()`
is skipped while axilog is live. So when the selection is Elite Insights and `eiStatus.installed` is
false, the note adds a line pointing at the Install button directly below it.

---

## 4. Residual gaps and graceful degradation

Every gap in §1 is null-guarded at the read site — the re-audit found no path that throws or
produces `NaN`. Worst first.

### 4.1 ~~`statsTargets`' field subset — 15 blank columns, now 7~~ RESOLVED (axilog 0.3.4)

**Closed upstream.** axilog's EI adapter now emits the full per-target offensive split on every
`statsTargets[i][0]` row — all 15 columns, including the 7 that had no `statsAll[0]` equivalent to
borrow from (`directDmg`, `missed`, `evaded`, `blocked`, `invulned` and both
`appliedCrowdControl*DownContribution`s). The numbers come from
`axilog_core::analysis::per_target::PerTargetOffense`, serialized as `PerTargetDetail` on the v1
native format's `blocks.damage.by_entity[].per_target[].detail` and joined onto the EI shape by
`crates/axilog-ei/src/lib.rs`; they are gated on `skill_damage` (which `axilogParser.ts` forces on),
and omitted rather than zero-filled when the gate is off.

The `statsAll[0]` fallback described below, and its two guards, were deleted in `80433f66`
("refactor: drop the statsAll offense fallback, dead at axilog 0.3.4") along with
`offenseStatsAllFallback.test.ts`. `computePlayerAggregation.ts` now reads `p.statsTargets`
unconditionally. **The rest of this section is history**, kept for the reasoning trail.

Historically, axilog emitted 8 of the 38 fields EI puts on each `statsTargets[i][0]` entry:
`totalDmg`, `connectedDmg`, `connectedDamageCount`, `downed`, `killed`, `downContribution`,
`againstDownedCount`, `interrupts`.

`computePlayerAggregation.ts` routes `OFFENSE_METRICS` by declared `source`, and 15 of them declare
`source: 'statsTargets'` without an axilog counterpart. Those 15 columns of the **Offense Detailed**
table used to read `0` under axilog. **8 of them now fall back to the whole-fight `statsAll[0]`
figure; 7 remain blank.**

- **Filled from `statsAll[0]` (8):** `connectedDirectDamageCount`, `criticalRate`, `criticalDmg`,
  `flankingRate`, `glanceRate`, `againstDownedDamage`, `appliedCrowdControl`,
  `appliedCrowdControlDuration`. Each was verified present field-by-field on a live payload, first on
  0.3.0 and re-verified on 0.3.2.
  The three rates bring their denominators with them — `critableDirectDamageCount` for
  `criticalRate`, `connectedDirectDamageCount` for `flankingRate`/`glanceRate` — so numerator and
  denominator always come from the same scope and a ratio is never mixed.
- **Still blank — genuinely needs axilog (7):** `directDmg` (axilog spells the nearest thing
  `connectedDirectDmg`, which is not the same quantity), `missed`, `evaded`, `blocked`, `invulned`,
  `appliedCrowdControlDownContribution`, `appliedCrowdControlDurationDownContribution`. None exists
  on `statsAll[0]` either, and none is faked from a near-miss field.

`downed`/`killed`/`downContribution`/`interrupts` were never affected — those are among the 8 axilog
emits per target.

#### Why the substitution is sound, and where it stops being sound

A whole-fight number standing in where a per-target one was asked for is only correct if the
consumer wanted *every* target. It does here, and that is a property of the code, not an assumption:

- the sole consumer of the `source: 'statsTargets'` branch is `computePlayerAggregation.ts`'s
  `offenseTotals`/`offenseRateWeights` rollup, which sums `p.statsTargets` with **no target
  predicate at all**;
- nothing upstream filters `statsTargets` on the way into that rollup. The Offense Detailed table,
  the comparison view and `reportMetrics` all read the same all-targets result.

Per-target filtering *does* exist elsewhere — `discord.ts:232` and `ExpandableLogCard.tsx:533` both
index-filter `statsTargets` by `targetIndexTeamId` — but neither reads `OFFENSE_METRICS`, so neither
is downstream of this. So *for these columns* "summed over every target" and "whole fight" denote
the same scope, and the substitution changes only whether the cell is blank. **The boundary: if a
per-target or per-enemy filter is ever introduced over these columns, or over the `offenseTotals`
rollup, the fallback must not be applied inside it** — it would report whole-fight figures under a
filtered heading. That caveat is recorded on `OFFENSE_METRICS_STATS_ALL_FALLBACK` in
`packages/bridge-metrics/src/statsMetrics.ts`, next to the list itself.

#### Two guards, both load-bearing

`sawField` — the trigger is **field presence, never value**. A summed `0` can mean "no criticals
landed", which must stay `0`; only "no `statsTargets` entry carries this key at all" selects the
fallback. EI emits the full 38-field set with zeroes included, so a value-triggered version would
have quietly inflated real EI zeroes — its `statsAll` counts NPCs, guards and siege while its
aggregate `"Enemy Players"` target does not.

`sawTarget` — there must be a **populated per-target entry** to have been silent about. An empty or
absent `statsTargets` is not axilog's field-subset shape; it is a fight with no tracked target
roster, and substituting there would swap in those same NPC/guard/siege-inclusive whole-fight
numbers with nothing to justify them. This is the identical failure mode
`detailsProcessing.ts:238-262` already guards for enemy downs/kills, where the divergence was
measured on a real EI payload at 63 per-target vs 136 `statsAll`. The guard costs axilog nothing —
its roster is always populated.

Together the two make the fallback unreachable on an EI payload that carries a roster, and inert on
one that does not.

The underlying cause is structural rather than a missing computation: EI folds the enemy roster into
one aggregate `"Enemy Players"` target, so for EI "per-target" and "whole-fight" coincide and
sourcing from `statsTargets` costs nothing; axilog emits one entry per real enemy, so the two
genuinely differ. Fully closing it still needs axilog to fill the per-target stat set — follow-up 2,
now scoped to the remaining 7.

Tests (deleted with the fallback): `src/renderer/stats/__tests__/offenseStatsAllFallback.test.ts` (11), covering both backends
and both guards — the axilog shape filling all 8 (once, not once per target) with matched rate
denominators and the 7 staying blank; the EI shape leaving genuine per-target zeroes alone; and an
empty, absent or wholly unpopulated `statsTargets` getting no substitution at all.

### 4.2 Per-target downs/kills — closed, and the fallback is no longer reached

The original report's §4.1 described a mitigation in `buildDashboardSummaryFromDetails`: when
`statsTargets` was populated but carried no `downed`/`killed` on any entry (axilog's old shape), the
enemy counters fell back to `statsAll[0].downed`/`.killed`. That fallback was explicitly a
high-biased trade — `statsAll` counts every foe including NPCs, guards and siege (measured on a real
EI payload: per-target sum 63 vs `statsAll` 136, 18 of 55 players disagreeing) — accepted only
because the alternative was a hard `0` that made `isWin` false on every fight the squad took a down
in.

**axilog 0.3.0 emits the split, so `sawTargetSplit` is now true and the fallback is not reached.**
The dashboard takes the same branch as Elite Insights. On the fixture the split totals **15** enemy
downs+kills against `statsAll`'s 49 — the fallback would have more than tripled the count, so this
is a straight accuracy win, not just a tidier code path.

(That 15 was 25 under 0.3.0. The 10-count difference was downs credited against squad members' own
pets, which 0.3.0 listed as enemy targets; see §1.6. The real enemy figures are unchanged.)

The guard stays exactly as it was, and both halves still earn their place: it now covers only older
cached axilog payloads and the empty-roster EI case. `axilogParser.test.ts` pins the new behaviour
(the split is present, and its total is strictly below the `statsAll` total), and
`detailsProcessing.test.ts`'s 6 tests still pin both sides of the guard itself.

Still degrading to `0` for per-target consumers: `dashboardMetrics.ts:80-92`'s
`againstDownedCount`/`interrupts` rollups where they read fields outside the emitted 8.
`computeFightDiffMode.ts:78-90`'s per-target damage split labels were also listed here; 0.3.2's
`targets[].profession` closes that one.

### 4.3 Smaller degradations

- ~~**Boon overstack**~~, ~~**`statsAll[0].saved`**~~, ~~**enemy profession**~~ — **all three closed
  by axilog 0.3.2** (§1.6). Overstack attribution, the `saved` counter and enemy class labels now
  carry real data.
- ~~**Skill icons**~~ and ~~**`buffMap[].icon`**~~ — **closed 2026-08-18**, by backfilling both EI
  maps from `native.catalogs` in `applyEiCompatShims` rather than re-pointing each reader. This was
  not a cosmetic gap: ~20 surfaces read an icon straight off `skillMap`/`buffMap` — Top Outgoing and
  Incoming Skills, the boon selector, skill usage, heal effectiveness, commander stats, the player
  breakdown, the replay squad panel — and every one of them rendered blank for the whole time axilog
  was the parser, because `to_ei_json` emits **zero** icons (0 of 508 skills, 0 of 26 buffs).
  Coverage is now 491 of 508 skills and 26 of 26 buffs. Three catalogs feed it, in axilog 0.3.9:
  GW2EI's skill-icon override table first, then `/v2/skills`, then GW2EI's buff table.
  The residual 17 are 6 arcdps synthetic ids plus 11 that neither ArenaNet nor GW2EI carries.
  **Reaches new parses only** — re-parse history to backfill stored logs.
- ~~**Auto-attack classification**~~ (`skillMap[].autoAttack`) — **resolved by unit 7** (§5,
  Unit 7). Skill usage now reads native `catalogs.skills[].auto_attack` (363 of 515 ids on the
  anonymized fixture), so APM's auto-attack exclusion works. Proc classification was never missing at
  axilog 1.24.0: EI `skillMap` already carried `isTraitProc`/`isGearProc`/`isUnconditionalProc` on
  515/515 ids (this bullet was stale on that point).
- **`buffMap[].classification`** → absent, but benign (all readers default to `Boon`, correct for a
  boon-only map).
- **`players[].display_name`** → every reader falls back to `character_name`.

These are documented rather than faked, matching axilog's own stated policy: `ei-json` only emits
fields backed by a real computed metric.

### 4.4 One cache interaction worth knowing

`get-log-details`' `detailsTargetsHaveBuffs` freshness probe (`uploadHandlers.ts:151`) checks for
>1 target with `buffs`. axilog now emits `buffs` on 31/32 targets, so cached axilog payloads
**no longer** always look stale — the redundant dps.report re-fetch the original report described is
gone.

---

## 5. Distance scalars: `distToCom` / `stackDist` — reconstruction DELETED (unit 3)

**Status: closed.** axilog measures both in-core and emits them on
`blocks.replay.by_entity[id].{dist_to_com,stack_dist}`, in world inches.
`deriveDistanceScalars` is gone (`src/main/axilogParser.ts`, ~245 lines), and readers take the
native values through `getDistanceScalars` (`@axiapps/bridge-metrics/nativePositioning`).

The follow-up that tracked this section's **"3.7 % / 4.3 % mean error"** is closed, and the
breakdown is worth recording, because most of it was not the approximation we thought:

| Source of error | Share | Fate |
|---|---|---|
| EI's `inchToPixel` rounded to 3 decimals — `0.009` against a true `750/86016 = 0.0087193` | **3.12 %, systematic, every distance in the app** | Gone. Native samples are already world inches; the division is deleted, not corrected. |
| First-`hasCommanderTag`-player's whole track standing in for EI's per-segment commander timeline | the remainder | Gone. axilog computes against real `commander.segments`. |

The rounding term was the dominant one and it was **not** confined to the derived scalars: every
`hypot(pixels) / inchToPixel` in the renderer carried it, so Distance-to-Tag, On-Tag Review,
Tag-Distance Deaths and Stab Performance all read 3.12 % short. That is fixed by construction now,
not by a correction factor.

### The poll-offset off-by-one, also deleted

axilog emits `positions[i]` for the i-th multiple of `pollingRate` falling **inside**
`[start, end]`, so sample `i` sits at absolute poll `ceil(start / pollingRate) + i`. Verified
directly against the committed fixture at 0.3.5: an actor with `start_ms = 3` has its first sample
at `t = 300`, where `floor` would say `0`.

Only `movementData.ts` and the parser's own `readTrack` used `ceil`. **Five call sites used
`floor`** — `positioning.ts` (5 loops), `computeDistanceToTag.ts:70`, `computeOnTagReview.ts:90`,
`computeTagDistanceDeaths.ts:77`, `computeStabPerformance.ts:106,177` — so those tracks were
compared against a tag position from a different 300 ms tick. **36 of 42 players (86 %) on the
committed fixture have a `start` that is not a multiple of the poll rate**, so this was the common
case, not an edge case.

Native samples are `[t_ms, x, y]`. There is no index to derive, so the bug class is eliminated
structurally rather than fixed in five places.

### EI semantics (retained for reference)

The behaviour axilog now reproduces in-core, verified against GW2EI source:
`JsonStatisticsBuilder.cs:153-154` maps `StackDist = gameStats.DistanceToCenterOfSquad` and
`DistToCom = gameStats.DistanceToCommander`, both from
`GameplayStatistics.cs:140-141` via `GetDistanceToTarget` (lines 29-69): iterate the actor's
**active** polled positions (nulling every poll spent down, dead or disconnected), pair each with
the reference at the **same poll timestamp**, take the **XY-plane** length (Z discarded), and
return the mean or **`-1`** when nothing qualified. `NO_DISTANCE = -1` is preserved verbatim by
axilog and still rejected by every reader.

### Carry-set and payload

The carry-set gained `blocks.replay` and `CARRIED_KEYS` became `CARRIED_PATHS` (dotted paths), so
`blocks` can hold `replay` and nothing else. Measured on `wvw-small.anon.zevtc`:

| | Size |
|---|---|
| Full native report | 2441.5 KB |
| Carry-set, units 1+2 | 22.8 KB |
| Carry-set, unit 3 | **313.3 KB** |
| — of which `tracks` | 284.4 KB |
| — of which intervals + arena + `poll_ms` | 6.3 KB |

The 284.4 KB of tracks **replaces** EI's `combatReplayData.positions`, which the details object
already carried, so the net is roughly flat. `pruneDetailsForStats` now drops both sample surfaces
in coarse mode (`parseCombatReplay` off) and keeps the 6.3 KB — without that, coarse mode would
have been *larger* after the migration than before it.

### Oracle allowlist — two reviewed divergences

`src/test/__tests__/unit3Positioning.oracle.test.ts`:

1. **`per-instant position`** — GW2EI's `ei_replay::handle_position` freezes an actor across a
   >600 ms gap whose last velocity reads ~zero, then snaps; axilog's downsampler interpolates
   through. A genuine sampling difference, not a projection error: native world coordinates pushed
   through `worldToPixel` land on EI's own pixel positions to a **sub-pixel median across >1000
   samples**. Native's trajectory is the more faithful reconstruction and is golden-tested in
   axilog.
2. **`distance scalars`** — there is no EI side to compare: `to_ei_json` never emitted
   `statsAll[0].distToCom`/`.stackDist`, measured absent for all 42 players. A guard test asserts
   that absence, so the entry fails rather than surviving on faith if a future axilog starts
   emitting them.

### Unit 3b — the replay map, migrated (2026-08-17)

The renderer's **visual** replay surface now reads native positions. The decision that made this
small: **keep the calibrated pixel space, change its source.**

Every landmark in `wvwLandmarks.ts` (523x750 alpine, 716x750 EBG) and every `pixelOffset` in
`wvwTiles.ts` is hand-calibrated against EI's canvas, whose max dimension is 750. Native emits the
arena un-squeezed. Measured on the fixture at 0.3.5:

| | value |
|---|---|
| native `blocks.replay.tracks.arena` image | 697 x 1000 |
| scaled so max dimension = 750 | 522.75 x 750 |
| EI `combatReplayMetaData.sizes` | **523 x 750** |

`replayCanvas(arena)` reproduces that, rounding included, and `worldToPixel(arena, x, y, canvas)`
then lands within a **median 0.01 px** of EI's own positions over >1000 compared samples. So every
calibrated constant stays exact while EI stops being read. Re-calibrating the overlay into world
inches would have been a large, risky, purely cosmetic change.

**`inchToPixel` is replaced by a per-axis pair, not a corrected scalar.** The projection is
genuinely anisotropic: the fixture's world rect is 61440 x 86016 (ratio 0.714) against an image of
697 x 1000 (ratio 0.697), so the axes differ by ~2.4%. EI collapsed that to `0.009`, against true
scales of 0.008512 (x) and 0.008719 (y). The commander range rings were therefore both oversized
and wrongly circular; they are now ellipses scaled per axis.

**The dense `positions[]` encoding survives, deliberately.** All 74 tracks on the fixture step by
exactly `poll_ms` and every track's first sample is an exact multiple of it, so `positions[] +
firstPoll` remains valid. Storing `[t, x, y]` triples instead would have inflated `replayFights` --
~66% of `report.json` -- by roughly half for no gain. `firstPoll` is now READ from the first
sample's timestamp rather than derived, so the `ceil`-vs-`floor` error unit 3 found at five call
sites cannot recur. The no-gap invariant is asserted against the real fixture in the unit 3b
oracle, so a future axilog that introduces gaps fails loudly.

**A latent dependency removed.** The EI path joined and deduped allies on `players[].name`, which
axilog's ei-json compat does not emit (it spells it `character_name`). Production was fine only
because `applyEiCompatShims` back-fills it -- but that shim is scheduled for deletion with its
readers in unit 8, at which point all 42 allies would have collided on `undefined` and the map
would have drawn one. Entity ids make the join total.

Also migrated off EI: `computeFightAvgPosition` (which feeds the landmark lookup), the payload's
`mapSize`/`mapImageUrl` (now from the arena), and `computeRallyEvents` (which re-read EI down/dead
intervals the movement members already carried natively).

**Oracle:** `src/test/__tests__/unit3bReplayMap.oracle.test.ts`, 8 tests, two allowlist entries
(`ally member count`, `inch scale`).

### Commander positions, migrated (2026-08-17)

`src/shared/commanderMetrics/*` was the last EI-position reader. `playerPosAt` and its
`combatReplayData.start` frame derivation are deleted; `buildSquadTracks` joins native squad
entities to their tracks and `squadPosAt` resolves at-or-before with a one-poll staleness bound.
`computeCommanderFightData` no longer reads `combatReplayMetaData` at all -- not its `pollingRate`,
not its pixel space.

**The unit bug this exposed was worse than "thresholds need re-tuning".** Native samples are world
inches, which is what every threshold in `commanderThresholds.ts` was already written in, so the
fix was to stop projecting rather than to convert. Measured on `wvw-small.anon.zevtc` (38 squad,
49s), at 0.008512 px/inch on a 523x750 canvas:

| metric | EI (pixels) | native (game units) |
|---|---|---|
| `avgDistFromTag` | 10.20, rendered as "10u" | 1101u |
| `peakSpreadStdev` | 58.82 vs `spreadBad` 600 | 5228u |
| `timeSpread900PlusSec` | 0 of 50s | 0 < n <= duration |
| `stragglersAtBomb` | 0 | discriminating |
| `matchup.inTagBubbleAtEngage` | whole squad, always | < squadCount |

`900u` is **7.66px** and `1500u` is **12.77px** on this arena, so those comparisons were
unsatisfiable and the metrics were constants, not measurements. `600u` for the tag bubble spans
~70,000 units in pixel space -- wider than the 61440x86016 map -- so `tagPct` was pinned at 100%.
Four detectors (`fragmentedAtBomb`, `caughtOutDeaths`, `firstSquadDeathEarly`'s far-flag,
`outcome`'s `caught-out` chip) could never fire.

Thresholds were left unchanged. The per-player-second distance distribution in game units -- median
599u, p75 778u, p90 992u -- lands squarely on the existing 600/900/1500 values, which is the
evidence they were always game units and only the input scale was wrong.

`computeCommanderStats.ts` moved too, and it was the one place already producing game units --
it measured in pixels and divided by `combatReplayMetaData.inchToPixel`. That divisor is EI's
3dp-rounded 0.009 against a true 0.008512, collapsed from an anisotropic projection onto one axis,
so `distanceTraveled` / `movementPerMinute` / `stationaryPct` / `movementBurstCount` carried ~6% of
scale error before any pixel rounding. Native samples need no divisor. The 1u / 25u
stationary/burst thresholds are unchanged, since they were already compared against the converted
value.

With that, **no file under `src/renderer` or `src/shared` reads `combatReplayData.positions` or
`combatReplayMetaData` any more.** The remaining `combatReplayMetaData` references in `src/main`
are cache-validation markers, not position reads.

**A second, independent defect surfaced while testing.** `computeSurvival` and
`buildDeathsTimeline` each construct their own `DeathEvent` objects, and `computeCohesion` fills
`distFromTag` on the timeline's only. `firstSquadDeathEarly` reads
`survival.firstSquadDeath.distFromTag`, so it compared a permanent 0 against 900 and its evidence
string always read `"0u from tag"`. The orchestrator now re-points survival's two death fields at
the timeline entries, so the two surfaces share one object. Fixing the units alone would not have
revived that detector.

**Not addressed, and now visible.** Absent squad members distort the aggregates: one alive member
sits ~18,000u away (a scout, or an afk in spawn), which is what drags the mean to 1101u against a
median of 572u and inflates `peakSpreadStdev` to 5228u against a `spreadBad` of 600. Excluding
dead and downed players was measured and moves nothing. Whether cohesion should use robust
statistics or exclude non-participants is a product decision about what these cards mean, not a
migration question -- but until it is answered, `fragmentedAtBomb` will fire at max severity on
most fights.

### Distance from the tag now means distance from the TAG (2026-08-17)

`distFromTag` measured distance from the squad **centroid**, because EI exposed no positional
commander evidence. Native `commander.segments` identifies the tag holder, and their own replay
track puts them somewhere, so `buildSquadTracks` now returns a `tagTrack` alongside the squad's
and every cohesion distance is measured from it -- `avgDistFromTag`, `spreadStdev`,
`timeSpread900PlusSec`, `distFromTag` on each death, `stragglersAtBomb`, and
`matchup.inTagBubbleAtEngage`. When several members hold a tag, the one who held it longest wins
(ties by account), matching `computeCommanderStats`' commander-row selection. Seconds where the
tag has no position fall back to the centroid, as does a fight with no tag at all; on the
reference fixture the tag resolves for 49 of 50 seconds.

The centroid is not a neutral stand-in. It is *displaced by the very outlier the metric exists to
catch*, which inflates the reading for everyone who actually stacked; the tag's own position is
unmoved by them. Per-player-second distance on `wvw-small.anon.zevtc`:

| | centroid | commander |
|---|---|---|
| mean | 1102u | 793u |
| median | 571u | **207u** |
| p90 | 857u | 545u |
| within the 600u bubble | 57.0% | **91.8%** |
| `matchup.inTagBubbleAtEngage` | 3 of 38 | **36 of 38** |

`inTagBubbleAtEngage` is the clearest case: in EI pixels it counted the whole squad every time,
and fixing only the units swung it to the opposite error -- 3 of 38 at engage, a rout, on a fight
where the squad was stacked. 36 of 38 is what the fight actually was.

**This does NOT fix the absent-member problem above.** `peakSpreadStdev` goes 5228u -> 5512u
against a `spreadBad` of 600, and `timeSpread900PlusSec` stays at 49 of 50 seconds, because both
are tail statistics and the ~18,000u member is still in the tail wherever the origin sits. Only
the central tendency moved. `fragmentedAtBomb` will still fire at max severity, and robust
statistics vs. a non-participant filter remains the open product decision.

### The absent member was a roster problem, not a statistics problem (2026-08-17)

Measuring the distribution settled the "robust statistics vs. filter" question above: it is not a
heavy tail, it is a member who was not in the fight. Distance-to-tag on `wvw-small.anon.zevtc` is
bimodal with nothing in between -- 37 of 38 members have medians from 0u to 392u, and the 38th has
a **19,912u median and a 34,743u maximum**, with full position coverage for all 49 seconds. A
robust estimator would have hidden them. `computeCohesion` now excludes them and reports the count
as `cohesion.detachedMembers`, rendered as its own card.

Two things this cost a probe to learn:

- **`combat_participant` does not identify them.** Native reports it `true` for all 38, so the
  ready-made non-participant flag is a dead end and geometry is the only available test.
- **The straggler radius cannot be reused as the cut.** 1500u was the obvious no-new-constant
  choice, but `stragglersAtBomb` exists to count members past 1500u -- excluding them upstream
  leaves that metric able to see only members who wandered back inside at some other second.
  `DETACHED_RADIUS` is 5000u, beyond the footprint of a fight rather than inside it. The fixture
  has no near-misses either way: the detached member's *closest approach all fight* is 11,896u,
  and the worst single moment of the next-worst member is 67u.

The test is the **minimum** over the fight, so coming within 5000u even once keeps a member
permanently, far seconds included -- a genuine straggler who runs back is still measured in full.
Scope is cohesion only; `matchup.inTagBubbleAtEngage` keeps all 38 deliberately, because it is
reported against the distinct-person `squadCount` and the absent member *should* show as missing
from "36 of 38".

| | all 38 | 37 kept |
|---|---|---|
| `avgDistFromTag` | 793u | **245u** |
| `timeSpread900PlusSec` | 49 of 50 | **6 of 50** |
| `peakSpreadStdev` (vs `spreadBad` 600) | 5512u @1s | **234u @49s** |

That last row is the point: `fragmentedAtBomb` was pinned at maximum severity on a fight whose
squad was in fact stacked, and it now does not fire.

**A geometric fact the oracle surfaced while this landed.** With the outlier gone, the
centroid-relative mean (172u) is *lower* than the tag-relative one (245u), reversing an assertion
that had held. This is not the centroid winning: it is by construction the minimum-mean-distance
point of the set it summarises, so no origin can beat it. It measures how tight the blob is around
itself; the tag measures whether the blob is on the commander, which is the question the card
asks. The old ordering was an artifact of the outlier dragging the centroid.

**axilog gained `encounter.log_start_ms` for this (0.3.6, not yet consumed here).** The change uses
segment PRESENCE, not segment timing, which is why it does not need that field: `commander.segments`
are raw arcdps session-time ms (`[[33847418, 33847418], [33847418, 33896600]]` against a
`duration_ms` of 49285) and the native container carried no `t0` to rebase them against, so from
JSON alone they were uninterpretable. axilog 0.3.6 emits that `t0`. Consuming it would buy
mid-fight tag handoff and dropped-tag handling; deferred because the only fixture has exactly one
tag holder for the whole fight, so neither behaviour is testable here yet.

`computePositioning` in `packages/bridge-metrics/src/positioning.ts` remains migrated-but-unused
inside axibridge -- it is live public API of a published package, which is why it was ported rather
than deleted. Still worth a decision of its own.

### Unit 4 — damage, migrated (2026-08-17)

`computeAllDamageData`, `computeSpikeDamageData`, `computeIncomingStrikeDamageData` and the damage
half of `computeFightDiffMode` now read `blocks.damage`, `blocks.series`, `blocks.contribution` and
`catalogs.skills`. The oracle
(`src/test/__tests__/damageNative.oracle.test.ts`) has an **empty allowlist**: squad total damage is
identical on both paths, and equals axilog's own `by_entity[].total` sum. This unit changed sources,
not numbers.

**What was deleted, and why it existed.** Both series extractors were mostly a coin-flip between
`[phase][target][time]` and `[target][phase][time]` — EI emitted either shape and the code guessed
from the nesting depth of element 0. Native has one shape, so ~80 lines of shape-guessing went with
it, along with the `skillMap`/`buffMap` double lookup (`s{id}` then `b{id}`, because EI filed some
damaging skills under buffs) which `catalogs.skills[id]` replaces outright.

**The trap this unit turns on: `per_target.by_skill` carries no `outcomes`, so it carries no
`indirect`.** Every damage module filters condition ticks out of strike damage, and the per-target
slices — the preferred source, because they exclude minions and untracked splash — cannot answer
the question. The flag is joined from the same entity's top-level `by_skill`. Verified on the
fixture: all **2105** per-target skill ids are present there, so the join never misses. It fails
*silently* if dropped — Bleeding and Burning would simply appear in the strike tables looking like
damage — which is why the oracle asserts the five common condition names never appear in a strike
row, and separately that the flag is really present on this fixture so the assertion cannot pass
vacuously.

Two related facts, both measured:

- **`outcomes` is squad-only.** 529 of 529 squad `by_skill` entries carry it; 0 of 323 enemy and 0
  of 22 npc entries do. Enemy rows therefore come back `indirect: false` and nothing is filtered,
  which is the correct default — with no flag there is nothing to exclude.
- **`indirect` is a per-(entity, skill) fact, not a per-skill one.** Skill 19426 (Torment) reports
  both values across entities in this one fixture. The `false` belongs to a squad entity whose
  `total` is 0, i.e. a meaningless flag on a zero-damage record — but a global skill→flag map would
  have adopted it. Joining per entity, which is the shape native already gives, is right regardless.

**The new shared primitive: `decodeSeries` (`packages/bridge-metrics/src/nativeSeries.ts`).** Every
native 1s series is `{ data, enc, interval_ms, len }` with `enc` of `"rle"` (a list of
`[value, runLength]` pairs) or `"raw"`. Nothing in axibridge decoded them before; units 5 and 6
consume the identical encoding, which is why it is its own module rather than a helper inside
`nativeDamage.ts`. **`len` is authoritative, not `data.length`**, and the series are CUMULATIVE — so
a run that stops short of `len` must be padded by **repeating the last value**. Padding with zero
would make the next `toPerSecond` delta negative and silently blank a player's tail, with every
shape check still passing. The decoder is pinned against the real container: decoded length equals
`len`, the series is monotonic, and its last sample equals `by_entity[id].total`.

**Down/death markers moved too, and got simpler.** `blocks.replay.by_entity[id].{down,dead}` are
`[startMs, endMs]` pairs in **fight-relative** time. EI reported them in session time against a
replay start that had to be inferred per player, so both spike modules carried a
`normalizeEventTimes` that tried unit conversions and a set of candidate offsets and scored each by
how many results landed in range. All of that is deleted; the native path is `Math.floor(t / 5000)`.

**One EI behaviour deliberately reproduced.** EI reconciled `targetDamageDist` against
`totalDamageDist`, adding back per-skill deltas *unless* the log was `detailedWvW`. That is not an
EI quirk: the remainder is real damage that landed on nothing curated, and on detailed WvW logs the
totals carry outliers EI never resolved. `getEntitySkillRows(..., { supplement })` reproduces it
from native's own numbers. The peak-hit rule is the sharper half — **when per-target slices exist
they are the only source of the peak**, even where `by_skill` reports a larger `max` for some skill,
because that larger figure is by definition damage against something untracked.

**Preserved, not endorsed:** `computeIncomingStrikeDamageData`'s per-enemy-class series is built
from squad players' *outgoing* power damage against that enemy, not from enemy outgoing damage.
Native maps it 1:1 (`series.by_entity[squadId].per_target[enemyId].power_damage`), keyed by entity
id rather than EI's target-array index, so the index join disappears. Whether the proxy is the right
metric is a product question, not a migration one.

**Left for later:** per-second down-contribution buckets. Native's
`contribution.by_entity[].downs_contribution_by_skill` gives real per-skill attribution — now used
for the per-skill column — but the 5s buckets still scale total damage by a flat
`downContribution / damage` ratio, as they did on EI. Also unconsumed: `blocks.hit_stats` and
`blocks.damage_mods` (unit 7).

`computeFightDiffMode` is **half-migrated on purpose**: damage totals and per-target focus read
native, while `defenses`, `extBarrierStats`, `stabGeneration` and `statsTargets` stay on EI rows for
units 5 and 6. Finishing them here would leave those units' work done in a way their own oracles
never checked.

### Unit 5a — boons, migrated (2026-08-17)

`buildBoonTables`/`getEntityBoonGenerationMs` (`packages/bridge-metrics/src/boonGeneration.ts`),
`computeStabPerformance`, `computeBoonUptimeTimeline` and `computeBoonTimeline` now read
`blocks.boons` and `catalogs.buffs` through a new module,
`packages/bridge-metrics/src/nativeBoons.ts`. The oracle
(`src/test/__tests__/boonsNative.oracle.test.ts`) has an **empty allowlist**, 6/6 tests green: the
same 12 boon tables with identical row membership per table, every per-source join key resolving to
a real entity (1462/1462), a condition never reaching the boon path, and a strip test that deletes
EI's buff payload entirely with no number changing.

**Boon uptime is migrated in code, not in production.** `getEntityBuffUptime` and
`getEntityBuffPresence` exist in `nativeBoons.ts` and are unit-tested, but grep confirms their only
callers are their own tests — nothing in `src/` or `packages/bridge-metrics/src` outside the test
file calls them. None of 5a's four modules needed uptime: the tables read `generation`, both
timelines read `states`. The real uptime consumer is
`packages/bridge-metrics/src/computePlayerAggregation.ts` plus `src/shared/commanderMetrics/*`,
which still read EI's `buffUptimes` and belong to the aggregators unit, not this one. The oracle's
504-pair "matches EI uptime under the intensity/duration rule" assertion is easy to misread as
proof this is done — it isn't. It validates the rule's **premise** (EI `uptime` equals native
`avg_stacks` for intensity buffs and `uptime_pct` for duration buffs, checked against raw
`blocks.boons`/`ei.players` data directly) so the aggregators unit can lean on it later, but it
exercises no migrated reader today.

**What retired, and why it was there.** `catalogs.buffs` states `kind` (`'boon' | 'condition'`) and
`stacking` outright, which retires two things inside `boonGeneration.ts`: the hardcoded per-boon-id
table the pre-migration code kept locally, and `isBoon`, a `classification`-string sniff that
passed everything through because EI never actually set `classification` — conditions never reached
these tables by accident, not by the check working. (The similarly-named `BOON_IDS` in
`src/renderer/stats/topStatsCatalog.ts` and the `isBoon` sniffs left standing in
`computeCommanderStats.ts` and `computePlayerAggregation.ts` are separate, unmigrated call sites —
see the aggregators-unit note above.)

**Losing `icon` is parity, not a regression.** EI's `buffMap` carries zero populated icons on this
fixture already (§4.3); native's `catalogs.buffs` has no icon field either, so every boon-icon reader
was already on the text-label fallback before this unit touched anything.

**The per-source join moved from character name to entity id.** EI's `statesPerSource` was keyed by
character name, which is not unique across agent instances (§ "EI duplicate player entries" in
memory — same failure family). `getEntityBuffStatesPerSource` keys by the native source entity id,
resolved back to an account through the same `entity.id → account` map the rest of the file already
builds. The oracle pins 1462/1462 (entity, buff, source) triples resolving to a real entity, which a
name collision would silently have dropped.

**`blocks.boons` and `blocks.conditions` are disjoint by role, and there is no condition-on-squad
uptime natively yet.** Native splits buffs into two blocks by `catalogs.buffs[id].kind`; boons live
in `blocks.boons`, conditions in `blocks.conditions`. Nothing in this unit reads the condition block
— that is unit 5b's whole job, and its central trap is already known: EI and native disagree on
condition names (`Crippled` vs `Cripple`, `Immobile` vs `Immobilize`), so a name-keyed join that
worked for boons will silently miscount conditions. `computeStripSpikesData` stays on EI for now too,
for an unrelated reason: boon strips live in `blocks.support`, which is unit 6, not 5a or 5b.

**One behaviour changed, and it is not user-visible.** A pre-existing bug — identical on the EI
path, not introduced here — ran the per-source bucket-timeline attribution *inside* the per-category
loop in `computeBoonTimeline.ts`, so `addBucketWeightsFromStates` (which accumulates into a reused
array) fired once per generating category for a boon that generated in all three, scaling
`bucketWeights5s` by a data-dependent 1×/2×/3× multiplier. It now runs once per (entity, boonId).
The only field this touched was `bucketWeights5s`, the raw diagnostic array — the rendered
`buckets5s` is normalized by `scaleBucketsToTotal` and is ratio-invariant to a uniform scale, so no
number a user sees moved. Pinned by
`src/renderer/__tests__/computeBoonTimeline.test.ts` (restoring the old per-category placement fails
it at `[15000, 15000]` vs the correct `[5000, 5000]`).

**A fixture fact, recorded so it doesn't get mistaken for a bug later.** Boon table rows are per-boon,
not fixed at squad size — a player earns a row only when generation or wasted is non-zero. On
`wvw-small.anon.zevtc`, Might has 33 of 38 squad rows (5 members generate zero Might all log) and
Alacrity has 1 of 38. Identical on the EI and native paths; the oracle derives the expected
membership set independently per table and pins it exactly, not as a `>0` bound.

**A precision gotcha worth carrying into later units.** EI truncates its `generation`/`wasted`
fields to 3 decimal places (measured on the fixture: EI reports `4.298` self-Might generation where
native's raw `self_pct` is `4.297595617327787`). `computeGenerationMs` multiplies that percentage by
`durationMs` and a per-category recipient count, so a half-ULP rounding gap at the percentage level
is amplified by the same count — exact equality between native-derived and EI-derived generation
fails even when both are correct. The working tolerance is
`0.0006 * durationMs * recipientCount + 1` milliseconds
(`packages/bridge-metrics/src/__tests__/boonGeneration.native.test.ts`). This cost real debugging
time before the amplification was understood; later units comparing native to EI generation/wasted
figures should reach for this tolerance shape rather than re-deriving it.

### Other reconstructions

`applyEiCompatShims` fills `players[].name` (from `character_name`), `zone` (split out of
`fightName`), `encounterDuration` (from `durationMS`) and `timeStart`/`timeEnd` + `*Std` (from the
`.zevtc` mtime minus `durationMS`). All four are write-if-absent, so a future axilog release that
emits them natively wins.

### Unit 5b — conditions, migrated (2026-08-17)

`computeOutgoingConditions` (`packages/bridge-metrics/src/conditionsMetrics.ts`) now takes
`{ details }` and reads `blocks.conditions` and `blocks.damage.by_entity[].by_skill` through a new
module, `packages/bridge-metrics/src/nativeConditions.ts`. Its return type is unchanged, so no
consumer moved. `attachConditionMetrics` gates on `details.native`; its old precondition was
`details.targets.length`, which a native container does not have, so leaving it would have made the
whole function a silent no-op on every migrated log. Oracle:
`src/test/__tests__/conditionsNative.oracle.test.ts`, 6/6 green, two allowlisted differences.

**The state timeline is byte-identical.** `blocks.conditions.by_entity[target][buff].per_source
.by_source[source]` carries the same `[[timeMs, stacks]]` step function EI does — 1158 of 1158
source-state arrays that both sides hold match exactly. All three counting helpers
(`countAppliedFromStates`, `countActiveStateEntries`, `computeUptimeFromStates`) are unchanged and
still load-bearing.

**There is no condition uptime scalar in the container.** Unlike `blocks.boons`, a conditions entry
has exactly one field — `per_source` — across all 420 (entity, buff) pairs: no `uptime_pct`, no
`avg_stacks`. `uptimeMs` stays derived from the timeline. Native models conditions purely as
outgoing applications attributed to a source, which is what every consumer wants, but it also means
**a condition on a squad member does not exist anywhere in the container.** Nothing asks for one.

**The EI↔native entity join is `agent_addr` and `instid`, never `id`.** EI `targets[].id` equals
native `agent_addr`; EI `instanceID` equals native `instid`. EI's `players[]` has **no `id` field at
all**, so joining on it matches nothing and yields a clean zero-diff result over zero comparisons —
this unit's first probe did exactly that and looked like a pass.

**EI's `hits` is native's `outcomes.attempt_hits`, not native's `hits`.** Native splits the concept:
`hits` counts landed hits, `attempt_hits` counts attempts including invulned/blocked/evaded. On the
73 condition damage rows, `total`↔`total` and `connectedHits`↔`connected_hits` are 73/73 exact and
`hits`↔`attempt_hits` is 73/73 exact, while `hits`↔`hits` mismatches on 17. The only rows where the
distinction is observable are the 4 with `connected_hits === 0` — precisely the ones taking the
consumer's fallback path — so a reader using native `hits` passes inspection and is still wrong.
`getEntitySkillRows` in `nativeDamage.ts` returns native `hits`; unit 4 pinned its consumers against
that, so unit 5b added its own reader rather than reusing it.

**The condition-name trap the unit 5a plan predicted does not exist.** Native's catalog says
`Crippled` and `Immobile` where the canon is `Cripple` and `Immobilize`, but `CONDITION_NAME_MAP`
already carried both spellings. All 14 native condition names normalize correctly and are pinned as
a table in `nativeConditions.test.ts`. The map moved to a leaf module, `conditionNames.ts`, to break
the cycle the new import created; `conditionsMetrics.ts` re-exports `normalizeConditionLabel` so
`StatsView.tsx` and `computeCommanderStats.ts` did not move.

#### Allowlisted difference 1 — the npc ruling (native higher)

`blocks.conditions` covers 15 npc entities EI's `targets[]` does not. EI emits exactly 32 targets,
all `enemyPlayer: true`. Native additionally attributes **362 source-state arrays against npc
targets** — Blood Fiends, Function Gyros, Juvenile pets — and **every one of the 362 is sourced from
a `squad` entity**. Squad members do not condi-cleave their own pets, so these are enemy-side pets
and minions and the applications are real; EI drops them because its curation is
enemy-players-only.

**Ruling: include npc targets.** `applicationsFromBuffs`, `applicationsFromBuffsActive` and
`uptimeMs` all move **up** — e.g. squad-wide Vulnerability applications go 944 → 1362, uptime
1291460 ms → 1761597 ms. `applications` and `damage` do not move; they were never per-target. Cost
if wrong: condition-application leaderboards inflate for AoE condition builds relative to reports
published before this change. Reversible by dropping `'npc'` from `CONDITION_TARGET_ROLES` in
`nativeConditions.ts` — one line, deliberately named and documented for that purpose.

#### Allowlisted difference 2 — EI credited condition damage by skill name (native lower)

EI's damage half called `resolveConditionNameFromEntry(skillName, id, buffMap)`, which resolves an
entry to a condition when the **skill name** merely tokenizes to one. Three skills in the reference
fixture were booked as condition damage on that basis:

| skill | credited to | hits | damage |
|---|---|---|---|
| `Burning Speed` | Burning | 5 | **11669** |
| `Chilled to the Bone!` | Chill | 3 | 60 |
| `Bleeding Edge` | Bleeding | 3 | 0 |

`Burning Speed` is an Elementalist **strike** skill: 11669 points of strike damage were reported as
Burning condition damage, ~17 % of the squad's true Burning total (67087). Native restricts to ids
whose `catalogs.buffs[id].kind === 'condition'`, so it counts condition ticks only. Native is right
and condition-damage figures drop accordingly. The oracle pins each magnitude exactly, so a future
axilog build that reclassifies one of these ids fails the test rather than absorbing the change.

**This flaw is not confined to the migrated function.** `resolveConditionNameFromEntry` still backs
three call sites in `computePlayerAggregation.ts` (lines 1062, 1260, 1386) and one in
`computeCommanderStats.ts:87`, all reading EI-shaped skill payloads. They belong to the aggregators
unit, not this one, and are untouched here — but they carry the same name-matching behaviour and
should be re-sourced from `catalogs.buffs[id].kind` when that unit lands.

**A note on the oracle itself.** The EI baseline must be built the way production builds it —
`parseFileEi` **followed by `applyEiCompatShims`**. The shim fills `players[].name` from
`character_name`, and EI's buff-state half joins `statesPerSource` (keyed by character name) through
it. Against raw `parseFileEi` output the join matches nothing, EI reports 0 sources and 0 uptime,
and the oracle appears to prove that condition uptime was entirely dead. It was not; that was an
artefact of skipping the shim. The oracle now asserts `buffStateSourcesSeen === 1158` on the EI side
first, so the baseline cannot silently go hollow again.

### Unit 6 — defense, support, healing, migrated (2026-12-04)

Crowd control, incoming disruptions, down contribution, outgoing healing/barrier, incoming damage and
boon strips now come from axilog's native `blocks.cc`, `blocks.defenses`, `blocks.support`,
`blocks.contribution`, `blocks.healing` and `blocks.damage`. Two new readers own the block shapes:
`packages/bridge-metrics/src/nativeSupport.ts` (`cc.by_entity`, `defenses`, `support`, the strip half
of `contribution`) and `nativeHealing.ts` (`healing`); `nativeDamage.ts` gained
`getEntityDamageTakenTotal` and `getEntityIncomingSkillRows`. `combatMetrics.ts` gained entity-keyed
twins with unchanged return types (the EI `player` versions stay for units 8 and 10).
`computeHealEffectivenessData` and `computeStripSpikesData` were rewritten over
`squadEntities(details.native)` with their exported types unchanged, and `computeFightDiffMode` /
`computeFightBreakdown` moved their unit-6 reads onto the twins. Oracles:
`packages/bridge-metrics/src/__tests__/{nativeSupport,nativeHealing,combatMetrics.native}.test.ts`
and `src/test/__tests__/unit6DefenseSupport.oracle.test.ts`. No axilog or schema change was needed
(schema 1.0, axilog 1.24.0).

**Field map** (37 squad players on `wvw-small.anon.zevtc`, joined `instanceID` ↔ `instid`):

| EI field | Native source | Result |
|---|---|---|
| `statsAll[0].appliedCrowdControl` / `…Duration` | `cc.by_entity[id].applied_total` / `applied_duration_ms` | 37/37 exact (both ms) |
| `defenses[0].receivedCrowdControl` / `…Duration` | `defenses.by_entity[id].received_cc_count` / `received_cc_duration_ms` | 37/37 exact (both ms) |
| `defenses[0].boonStrips` / `boonStripsTime` | `defenses…boon_strips_taken` / `boon_strips_taken_duration_ms` | 37/37; EI time = native ms / 1000 |
| `support[0].boonStrips` / `boonStripsTime` | `support.by_entity[id].strips` / `strips_duration_ms` | 37/37; EI time = native ms / 1000 |
| `support[0].boonStripDownContribution` (+ `Time`) | `contribution…downs_contribution.strips` / `strips_duration_ms` | 37/37; EI time = native ms / 1000 |
| `computeDownContribution(player)` (3-step chain) | `contribution…downs_contribution.damage` | 37/37 exact |
| Σ `extHealingStats.outgoingHealingAllies` | Σ `healing…detail.by_ally[*].healing` | 37/37 exact |
| Σ `extBarrierStats.outgoingBarrierAllies` | Σ `healing…detail.by_ally[*].barrier` | 37/37 exact |
| Σ `extBarrierStats.outgoingBarrier` | `healing…barrier_out` | 37/37 exact |
| `defenses[0].damageBarrier` | `defenses…barrier_damage` | 37/37 exact |
| `defenses[0].damageTaken` | `damage…taken` | 37/37 exact |
| `extHealingStats.totalHealingDist[0][]` | `healing…detail.by_skill[id]` `{ total, hits }` | 197/197 rows exact |
| `totalDamageTaken[][]` | `damage…by_skill_taken[id]` `{ total, outcomes?.attempt_hits ?? hits }` | 1391/1391 rows exact |
| `skillMap`/`buffMap` names | `catalogs.skills[id]` (`catalogs.buffs` fallback) | 240/240 raw names; 2 gain a variant label; icons 0/240 → 235/240 |
| `stabGeneration` (`applySquadStabilityGeneration`) | `getEntityBoonGenerationMs` self + squad, id 1122 | 9/37 exact, max |Δ| 0.886 s (EI rounding) |

**`by_ally`, not the scalars.** EI's `outgoingHealingAllies`/`outgoingBarrierAllies` are positional
over every friendly player and include self-healing; native's equivalent is `detail.by_ally`. The
row scalars measure something else: `outgoing_total` matches EI's allies healing on 23/37,
`outgoing_allies` on 18/37, and `barrier_out` matches allies barrier on 36/37 (it fails exactly where
a player put barrier on a non-player — it is EI's `outgoingBarrier`, the every-target total, which
is what the fight-diff "Barrier Generated (All Allies)" row reads).

**Strip durations: EI seconds, native ms.** Both EI `boonStripsTime` fields are seconds (EI = native
/ 1000 exactly, 37/37 each). `computeIncomingDisruptions` passed `defenses[0].boonStripsTime` to
`resolveDisruptionValue` as `durationMs`, so under the `duration` method incoming strips read 1000×
too low and under `tiered` every strip landed in the short tier. The default method is `count`, so no
default display moves. The native twin feeds ms; the oracle allowlists the difference (native right).
`computeStripSpikesData` displays `stripTime` in seconds, so its reader divides by 1000 and the number
is unchanged. Entity 3's 2,151,338.49 s of stripped duration on a 49 s fight is real (the remaining
duration of long boons) and matches EI exactly.

**Incoming `hits` is the attempt count.** EI's `totalDamageTaken[].hits` is
`outcomes.attempt_hits`; native `hits` alone matches 819/1391 rows. 8 rows (all skill 23279
`Self Cast OnActivate`) carry no `outcomes`, and there native `hits` equals EI. The rule
`outcomes?.attempt_hits ?? hits` gives 1391/1391.

**Stability rounding.** EI rounds generation to 3 dp; stability is an intensity buff, so generation
is multiplied by `durationMs × count` without dividing by 100. 0.0005 × 49,285 ms × 36 ≈ 0.89 s, the
observed max |Δ| of 0.886 s. Native is right; the oracle bounds it at exactly that, not an open
tolerance. The fight-diff "Squad Stability" metric no longer depends on `applySquadStabilityGeneration`
having mutated `player.stabGeneration` first.

**`coverage.healing: "unsupported"`.** A log recorded without the arcdps healing addon has no
`blocks.healing`. The readers return `null` ("not measured"), and consumers map it to the 0 they
showed when EI omitted `extHealingStats`, because `HealEffectivenessFight` and the `number` returns
cannot carry the distinction (follow-up). Strip spikes go one step further: a fight whose
`blocks.support` is absent still counts toward fight ordinals but contributes no player values, so it
does not dilute `logs`, totals and peaks with fabricated zeros. `runs_extension` is `false` on 19/41
rows while all 41 carry `detail`; relayed numbers are real numbers and are not zeroed.

**Carry set.** Added `blocks.defenses` (20.0 KB on the fixture), `blocks.support` (10.6 KB),
`blocks.healing` (48.2 KB — whole, because heal effectiveness reads `detail.by_skill`; 30.4 KB
without it) and `blocks.cc.by_entity` (3.8 KB; `cc.squad` is still not carried). ≈ 82.6 KB total.
They landed before any app consumer switched, and the real-seam guard in
`src/main/__tests__/nativeCarrySet.test.ts` asserts every unit-6 reader gives the same answer on the
carry set as on a full `{ everything: true }` parse. Because these paths were added without an
axilog bump, the details cache key (`buildDetailsParseKey`) now includes the sorted carry set, so
details cached before this unit at the same axilog version are re-parsed instead of being served
without the new blocks (which every unit-6 reader would read as absent). Any future carry-set change
invalidates the same way.

**Allowlist — four reviewed entries, all "native is right":** incoming-strip `duration`/`tiered`
units; stability 3-dp rounding (bounded); heal-effectiveness icons (absent → present); 73014
`Harrier's Toss` and 72089 `Path to Victory` gain ` (Primal Burst)` via `variant_label`, consistent
with unit 4.

**Fixture vacuity.** `test-fixtures/native/*.json` (generated at axilog 1.10.2) carry no
`defenses`/`support`/`healing`, so strip/heal checks over them compare empty to empty. The strip
frame-parity and slice-total guards in `mergeStripSpikes.test.ts` now run over the anonymized fixture
instead; the JSON fixtures are untouched (follow-up 4 below).

### Unit 7 — rotation & skills, migrated (2026-12-04)

Skill usage, the rotation timeline and the three per-player inputs `computeSpecialTables` finalizes
(player skill breakdown, healing breakdown, special buffs) now come from axilog's native
`blocks.rotation`, `blocks.squad_buffs`, `blocks.healing`, `blocks.damage`, `blocks.contribution` and
`catalogs.skills`. Two new readers own the shapes: `packages/bridge-metrics/src/nativeSkills.ts`
(`blocks.rotation`, the per-skill catalog facts, signed ids, the canonical merge, `GENERIC_SKILL_ICON`)
and `nativeSkillBreakdown.ts` (the three per-entity folds). `computeSkillUsageData` and
`computeRotationTimeline` were rewritten over `squadEntities(details.native)` with every exported type
unchanged. **`computeSpecialTables.ts` reads no log data and is unchanged**: its three inputs are
produced in `computePlayerAggregation.ingestLogPlayerData`, and only those three slices moved (the
global `skillDamageMap`, res-utility casts, incoming conditions and the special-buff `statesPerSource`
output half stay on EI for unit 8). Oracles:
`packages/bridge-metrics/src/__tests__/{nativeSkills,nativeSkillBreakdown}.test.ts` and
`src/test/__tests__/unit7RotationSkills.oracle.test.ts`, the latter against the EI side run through
`applyEiCompatShims` (`src/test/shimmedOracle.ts`), which is what the app displayed. No axilog or schema
change was needed (schema 1.0, axilog 1.24.0).

**Field map** (37 squad players on `wvw-small.anon.zevtc`, joined `instanceID` ↔ `instid`):

| EI read | Native source | Result |
|---|---|---|
| `players[]` filtered `!notInSquad` | `squadEntities(native)` | 37/37 |
| `account` / `profession` / `name` / `group` | `entity.account` / `getEntityProfession` (`elite_spec`) / `character` / `subgroup` | 37/37 each |
| `activeTimes[0]` / `durationMS` | `replay.by_entity[id].active_ms` / `encounter.duration_ms` | 37/37 exact / 49285 |
| `rotation[].skills.length` per (player, skill) | count of `rotation.by_entity[id].casts[]` by signed `skill_id` | 849/849 squad rows, 1715/1715 casts |
| `rotation[].skills[].{castTime,duration,timeGained,quickness}` | `casts[].{cast_time_ms,duration_ms,time_gained_ms,quickness}` | exact; timeline decodes 37/37 players, 142 interrupted |
| `skillMap` name (shimmed, `"Name (Label)"`) | `withVariantLabel(catalogs.skills[unsigned].name, variant_label)` | 515/515 |
| `skillMap` icon (shimmed) | catalog icon, else lowest same-name member's, else `GENERIC_SKILL_ICON` | equal except merged rows (below) |
| `skillMap[].autoAttack` | `catalogs.skills[].auto_attack` | EI 0/515 → native 363/515 (69 true, 294 false) |
| `isTraitProc` / `isGearProc` / `isUnconditionalProc` | `is_*_proc === true` (omitted when false) | 515/515 |
| `canonicalSkillId(shimmed EI)` | `canonicalNativeSkillId` over labelled catalog names | 515/515 |
| `extHealingStats.totalHealingDist[0][]` | `healing…detail.by_skill` `{ total, hits, max }` | 197/197 incl. `max` |
| `extBarrierStats.totalBarrierDist[0][]` | `healing…detail.barrier_by_skill` | 26/26 incl. `max` |
| `usedExtensions["Healing Stats"]` (heal addon) | `healing…runs_extension` | 37/37 |
| `targetDamageDist` per-skill sums | `damage…per_target[t].by_skill`, **`t` an `enemy_player`** | 383/383; unfiltered 165/383 |
| `totalDamageDist[].downContribution` | `contribution…downs_contribution_by_skill` | exact (183/183 non-zero rows) |
| non-boon `buffUptimes[]` `{uptime, presence}` | `squad_buffs.by_entity[id][buff]` `avg_stacks` / `uptime_pct` | 899/899 cells |
| non-boon `buffUptimes[].statesPerSource` | **none** | no native source; empty on both sides (F3) |

Computed results: skill usage 37/37 players and 312/312 skill options equal (`total`, names, proc
flags; `resUtilitySkills` equal); player skill breakdown 948 entries and healing breakdown 216 entries
equal on every numeric field and name, in both `skillDamageSource` modes; special buffs 155 buffs
exact; everything else `computePlayerAggregation` produces untouched.

**Negative skill ids are u32 in native.** arcdps's synthetic ids (`-2` Weapon Swap, `-20`, `-22`, `-23`,
`-28`, `-32`) are written unsigned in both `casts[].skill_id` and the `catalogs.skills` keys
(`-2` → `4294967294`). 148 of 1,715 squad casts carry one (134 weapon swaps). Unconverted, skill keys
become `s4294967294` (orphaning persisted frames and published reports), `apmPseudoActions`' `-28`/
`-32` entries stop matching (8 non-press casts would enter APM), and catalog lookups by the signed id
miss. `nativeSkills` converts to signed on read and looks the catalog up by the unsigned key.

**Proc flags vs `auto_attack` absence.** The catalog omits all MPROC flags when false ("absence means
false"); EI emitted explicit `false`, so the reader materializes `false` and every `skillOptions` entry
keeps all three keys. `auto_attack` absent means *unknown* (152/515 ids): it stays `undefined`, so
`useApmStats` keeps its name heuristic for those ids rather than treating them as non-auto.

**Label before canonicalizing.** `canonicalSkillId` merges same-name ids. Without `variant_label`,
62813 `Deploy Jade Sphere (Fire)` and 62940 `(Air)` collapse into 62723 `(Water)` (513/515). The
native canonical index is built over labelled names, as the shim's `skillMap` is.

**`casts` presence is the cast gate.** `coverage.rotation` reads `present` even with the cast gate off
(`aftercast` is always on). An absent `casts` field means "never ran" and readers return `null`; `[]`
means "ran, cast nothing". Skill usage drops a `null` entity entirely (no `logs++`, no active seconds,
so it cannot dilute APM denominators); the rotation timeline skips it, so a fight with no cast data
stays unrecorded.

**`per_target` includes NPC targets.** 298 of 1,042 rows target `npc` entities. Restricted to
`enemy_player` the per-skill sums equal EI `targetDamageDist` 383/383; unrestricted, 165/383. The
breakdown takes Min/Max Hit from enemy-target rows only, so a crit on a guard or critter cannot set
them. `nativeSkillBreakdown` does not reuse `getEntitySkillRows` (no role filter; see follow-up below).

**Icons.** `GENERIC_SKILL_ICON` moved from `src/main/axilogParser.ts` into `bridge-metrics`
(`axilogParser` re-exports it), so renderer readers apply the same fallback the parse shim did. A
canonical-merged row took its icon from whichever member EI pushed first, so it depended on row order
(EI showed `s78312` `Radiant Resolve` with generic art for one player and real art for another in one
log). Native uses one rule: the canonical id's own art, else the lowest-id member with art, else
generic. That differs from EI on 1/312 skill options (`s78312`), its rotation-palette entry, 7/948
player-breakdown entries and 4/216 healing-breakdown entries — always on a merged row.

**F1 — APM's auto-attack exclusion starts working.** Native `auto_attack` marks 505 of 1,715 squad
casts (29.4 %) as auto-attacks; on EI none were (`skillMap` never carried the field, and the name
heuristic matched nothing on this fixture). APM "no auto" and "no procs" columns drop accordingly;
raw APM is unchanged. Proc-filtered casts stay 108/108.

**F2 — proc flags and icons were already present.** The spec expected both to arrive with this unit.
At 1.24.0 EI `skillMap` already carried the three proc booleans on 515/515 ids, and the shim already
backfilled every icon (§4.3 updated). Only the merged-row icon rule moves art.

**Carry set.** Added `blocks.rotation` (161.3 KB on the fixture — whole: `casts` ≈ 157 KB, `aftercast`
≈ 2.7 KB, which is unit 8's `saved`/`wasted`) and `blocks.squad_buffs` (39.4 KB). ≈ 200.7 KB total.
`blocks.self_effects` (47.9 KB) is not read. `blocks.healing`, `blocks.damage`, `blocks.contribution`,
`blocks.replay` and both catalogs were already carried. They landed before any app consumer switched;
the real-seam guard asserts `getEntityCasts`, `getEntitySpecialBuffRows` and
`getEntityHealingBreakdown` give the same answer on the carry set as on a full parse. EI `rotation`
(129.6 KB) keeps shipping until Step N.

**Allowlist — five reviewed entries:** `auto_attack` absent → present (native right); merged-row icon
rule in skill usage, the rotation palette and both breakdowns (native right: order-independent, never
generic when real art exists); output order of players and tied `skillOptions` (neither wrong;
compared keyed, `skillOptions` asserted total-descending); `computeSpecialTables`' order of cast-only
skills tied on damage and casts (neither wrong: Map insertion order was EI rotation-list order and is
first-cast order natively; compared with ties broken by id, sort keys asserted). Cast counts, cast
fields, names, every numeric breakdown field and the special buffs are exact — no tolerance anywhere.

**Measurement deviations from the plan.** All of the plan's measured counts reproduced
(849 rows, 1715 casts, 312 options, 505 auto casts, 142 interrupted, 948 / 216 entries, 899 cells,
155 buffs, 7 breakdown icon diffs). Three things differed from the plan's text: (1) the `casts` arrays
measure ≈ 157.4 KB and `aftercast` ≈ 2.7 KB (plan: 158.1 / 2.9 KB; the 161.3 KB block total
matches); (2) the stale "`catalogs.buffs` has no icon" comment the plan located in `nativeBoons.ts`
lives in `conditionsMetrics.ts` and `computePlayerAggregation.ts` (both corrected); (3) the
`computeSpecialTables` output comparison needed the tie-order allowlist entry above, which the plan
did not anticipate. The plan's NPC-only breakdown sentinel expected an empty map, but cast rows are
always injected; the test now strips `blocks.rotation` for that case. The plan's file list also missed
two renderer suites that assert the breakdowns on hand-built EI fixtures
(`computeStatsAggregation.skillDamage.test.ts`, `healingBreakdown.test.ts`, 12 cases); they now
restate their fixtures through `withBreakdownNative` (`src/test/nativeSkillStubs.ts`) with every
expected value kept. `axilogParser.ts` imports the
constant via the `@axiapps/bridge-metrics/nativeSkills` subpath, because the Electron typecheck's
Node10 resolver only sees root exports hand-declared in `src/main/bridgeMetricsRoot.d.ts`.

**Fixture vacuity.** `test-fixtures/native/*.json` (axilog 1.10.2) carry no `blocks.rotation`,
`squad_buffs` or `healing`, so the skill-usage, rotation and breakdown/special-buff slices compare
empty to empty over them. `mergeSkillUsage.test.ts`, `aggregatorFrames.test.ts` and
`mergePlayerAggregation.test.ts` gained frame-parity guards over the anonymized fixture; the JSON
fixtures are untouched (follow-up 11). `specialBuffOutputAgg` is empty on every axilog parse (F3), and
the oracle asserts that emptiness on both sides rather than pretending to cover it.

**Correction (found by the unit 11 full-corpus run).** The heal-addon flag missed the recorder.
`runs_extension` lists the players whose own addon reported an event, so a recorder who healed nobody
is missing from it. EI's `runningExtension` adds the recorder, because the addon's registration is in
the log only when the recorder's arcdps loaded it (axilog `docs/EI-PARITY.md`). The Healing sections
therefore marked the recorder's numbers "partial" in 79 of 184 fights. `getEntityHealingBreakdown` now
also flags the recorder, but only when the healing block carries the addon registration
(`blocks.healing.extension`). In 8 fights the block has no registration and no rows, and nobody is
flagged there, as in EI. `unit7.breakdown.healing` went from 19571/19650 (79 fights) to 19650/19650.
A sentinel covers each of those cases.


### Unit 8a — player aggregation, per-player totals migrated (2026-12-04)

Every per-player metric total `computePlayerAggregation` accumulates into `playerStats` now reads the
native entity joined to each EI player (`instanceID` ↔ `instid`): the dashboard scalars, `defenseTotals`
(with minion damage taken), `supportTotals`, `healingTotals`, `offenseTotals`/`offenseRateWeights`,
`damageModTotals`/`incomingDamageModTotals`, and the incoming non-damaging condition uptimes. One new
reader, `packages/bridge-metrics/src/nativePlayerTotals.ts`, projects `blocks.defenses`, `support`,
`cc.by_entity`, `contribution`, curated `damage.per_target[].detail`, `minions`, `damage_mods` and
`self_effects` onto the metric field names `statsMetrics.ts` is keyed on (those names are the
published metric ids, not EI shape); `nativeHealing.ts` gained `getEntityAllyRows`. A squad player
with no joined entity contributes no native-derived value, and an absent block writes nothing (no
zero keys standing in for "not measured"). Oracles:
`packages/bridge-metrics/src/__tests__/nativePlayerTotals.test.ts` (20 tests) and
`src/test/__tests__/unit8aPlayerAggregation.oracle.test.ts` (19 tests, against the frozen
`src/test/legacy/computePlayerAggregationEi.ts` over shimmed EI); corpus checks
`scripts/corpus-oracle/checks/unit8a.ts`. No axilog or schema change (schema 1.0, axilog 1.24.0).
Plan: `docs/superpowers/plans/2026-12-04-axilog-native-unit8a-player-aggregation.md`.

**Field map** (37 squad players on `wvw-small.anon.zevtc`):

| EI read | Native source | Result |
|---|---|---|
| `defenses[0]` (23 fields: blocked/evaded/dodge/missed/interrupted/invulned counts, barrier, condition/power/strike/life-leech/breakbar taken, downs, deaths, received CC, strips taken) | `blocks.defenses.by_entity[id]` | 37/37 each |
| `defenses[0].damageTaken` | `damage…taken` | 37/37 |
| `support[0]` (cleanses ×3, arcdps cleanses ×3, strips ×4, resurrects) | `blocks.support…` | 37/37 each |
| `support[0].boonStripsTime`, `boonStripDownContribution{,Time}` (s) | `strips_duration_ms / 1000`, `contribution…downs_contribution.strips{,_duration_ms / 1000}` | 37/37 |
| `stunBreak` / `removedStunDuration` (s) | `cc…stun_breaks` / `removed_stun_duration_ms / 1000` | 37/37 |
| `statsTargets[t][0]` summed (22 columns incl. kills, downs, interrupts) | `damage…per_target[t].detail` summed over curated `t` | 37/37 curated; 1-37/37 unfiltered |
| `dpsAll[0].damage` / `breakbarDamage` | `damage…total` / `breakbar_damage_dealt` | 37/37 |
| `dpsAll[0].dps` (integer) | `damage…dps` (unrounded) | 37/37 after rounding, max \|Δ\| 0.496 |
| `outgoingHealingAllies`/`outgoingBarrierAllies`, categorised via `players[allyIdx]` | `healing…detail.by_ally[allyId]`, category from the ally entity | 37/37 (12 category sums each) |
| `rotation` res-utility casts | `rotation…casts` by signed id, names via `getSkillInfo` | equal (`resUtility*` keys) |
| `minions[].totalDamageTakenDist` by name | `blocks.minions` via `catalogs.minions[minion_id].name` | 37/37; 35/35 rows |
| `damageModifiers` / `incomingDamageModifiers` phase 0 | `damage_mods…overall`, signed id (negative = incoming) | 728/728 rows |
| `stabGeneration` | `computeSquadStabilityGenerationNative` (unit 6) | 9/37 exact, max \|Δ\| 0.886 s |
| `activeTimes[0]` / `profession` / `durationMS` | `active_ms` / `elite_spec` / `encounter.duration_ms` | 37/37 |
| squad `buffUptimes` condition rows | `blocks.self_effects` | EI 0/1,343 rows → native 192 cells |

Corpus-check measurement on the fixture: `unit8a.scalars` 962/962, `dps` 37/37, `professions` 37/37,
`defenseTotals` 814/814, `defenseMinions` 15/15, `supportTotals` 814/814, `healingTotals` 186/186,
`offenseTotals` 851/851, `damageMods` 2912/2912; the excluded twins measure `stab` 9/37,
`criticalRate` 9/74 and `incomingUptime` 0/192, each the reviewed difference below.

**F1 — Critical Rate uses the per-target denominator.** EI's `statsTargets` carries no
`critableDirectDamageCount` (0/37), so the rate-denominator guard substituted `statsAll`'s whole-fight
pair — every hit including NPCs (224/226 on entity 17). Native `detail` reports `critable_direct_count`
per target, so Critical Rate is now the enemy-player rate like every other offense column (131/131 on
entity 17), and the substitution (with its three guards) is deleted. Native is right.

**F2 — strips under the `duration`/`tiered` methods (follow-up 8, resolved).** `getPlayerStrips`
passed EI's `boonStripsTime` (seconds) as ms. The native path feeds `strips_duration_ms`, as unit 6
did for incoming strips. `count` (the default) is unchanged; `duration` reads 1000× higher (correct)
in `strips`, `supportTotals.boonStrips` and `offenseTotals.boonStrips`, and `tiered` stops putting
every strip in the short tier.

**F3 — DPS is unrounded.** EI emits `dps` as an integer per log; native is `total / duration`. Summed
per player across logs, the difference is < 0.5 per log.

**F4 — incoming non-damaging conditions gain uptime (absent → present).** axilog's EI output never put
a condition in a squad player's `buffUptimes` (0 of 1,343 rows on the fixture), so the
`applicationsFromUptime` that EI-proper logs carried for incoming Weakness, Cripple, Chill,
Immobilize, Vulnerability, Blind, Fear, Slow and Taunt has been missing on every axilog parse.
`blocks.self_effects` carries them (192 player × condition cells here) and the aggregator applies the
EI formula (avg stacks for intensity effects, else uptime %, times active time). The Conditions
section prefers `applicationsFromUptime` when present, so incoming non-damaging conditions now show
seconds of uptime rather than hit counts or nothing — the EI-proper behaviour. The squad-wide total is
summed per log and folded once, so merged per-fight frames stay bit-exact with the direct aggregation
(float addition across players is not associative; the frame-parity test caught it).

**Stability** is unit 6's native generation (same bounded 3-dp rounding difference); `stabGeneration`
is no longer mutated onto EI players and `applySquadStabilityGeneration` is no longer called here.

**Traps.** Three support times are EI seconds and stay published as seconds (`boonStripsTime`,
`boonStripDownContributionTime`, `removedStunDuration`); `appliedCrowdControlDuration` is ms on both
sides. `per_target` must go through `curatedTargetPredicate` (unfiltered sums match as few as 1/37).
The by-ally category comes from the ALLY entity (`role`, `subgroup`), not a positional index. The
cleanse-scope availability counters test field PRESENCE, so the projection keeps an older axilog's
support row free of the arcdps keys it never carried. Res-utility keys use the raw signed cast id.

**Carry set.** Added `blocks.minions` (61.7 KB on the fixture), `catalogs.minions` (1.0 KB),
`blocks.damage_mods.by_entity` (61.9 KB — `damage_mods.personal` is not read) and
`blocks.self_effects` (47.9 KB). ≈ 172.5 KB total. The real-seam guard asserts every unit-8a reader
gives the same answer on the carry set as on a full parse. `blocks.hit_stats` is not needed (only the
deleted EI rate fallback read its counterpart).

**Allowlist — five reviewed entries, all "native is right":** stability rounding (bounded at 0.886 s);
DPS rounding (bounded at 0.5); strip duration units (exactly EI × 1000 under `duration`); Critical
Rate per-target denominator (asserted equal to the curated sums); incoming non-damaging condition
uptime (asserted exactly against the EI formula). Everything else in `playerStats`, and everything
the aggregator returns outside `playerStats`/`incomingCondiTotals`, is deep-equal to the frozen EI
aggregator.

**Tests restated.** Hand-built EI fixtures that assert these totals now pass through
`withPlayerStatsNative` (`src/test/nativePlayerStubs.ts`), which restates `defenses`, `support`,
`statsTargets`, `dpsAll`, ally healing, minions, damage modifiers and rotation as native rows with
every expected value kept (`computePlayerAggregation.test.ts`, `dpsDamageAggregation`,
`mvpProfiles`, `computeStatsAggregation.{attendance,minParticipation,topStatsLeaderboards,healing}`,
`StatsView.healing.integration`, `damageModifierAggregation`). Three tests that pinned EI-only
behaviour were restated against the native field: `stunBreakSource` (the v3.24 relocation is moot),
`offenseRateDenominator` (the fallback is deleted) and `battleStandardHits` (curated
`per_target.by_skill` hits). The damage-modifier regression in `damageModifierSummaries` runs over
the anonymized fixture, because the `test-fixtures/native` snapshots predate the carry (follow-up 11).

**What remains of unit 8a** (`computePlayerAggregation.ts` still reads EI here): fight-level
aggregates (wins/losses, squad/enemy downs and deaths, squad size, enemy count and professions —
`getFightDownsDeaths`/`getFightOutcome` are exported and shared); the global `skillDamageMap` and
`incomingSkillDamageMap`; mitigation (`precomputeGlobalEnemySkillStats`, `totalDamageTaken` outcomes,
minion rows); and the roster iteration itself (identity, commander tag, the distance fallback,
`characterNames`, fight timestamps, the revive-summary key). The special-buff `statesPerSource`
output half still has no native source (follow-up 12).

**Correction (found by the unit 10 full-corpus run).** `breakbar_damage_dealt` is arcdps's raw
TENTHS of a breakbar point, not EI's points: on every player of the 184-fight corpus EI's
`dpsAll[0].breakbarDamage` equals native / 10. The anonymized fixture deals no breakbar, so 8a's
37/37 above only proved field presence (as §1.2 warned). `getEntityOutgoingDamage` now divides by 10,
which fixes the Breakbar Damage board and the aggregator's `breakbar` sum; a unit test pins it.


### Unit 8b — fight-level results, commander stats, incremental aggregation (2026-12-04)

Fight-level results now have ONE implementation, on native, in
`packages/bridge-metrics/src/computePlayerAggregation.ts`: `getFightDownsDeaths` (squad from
`blocks.defenses`, enemy from curated `per_target.detail`), `getFightOutcome`, `getFightSquadCount`,
`getFightFriendlyCount`, `getFightEnemyCount`, `getFightEnemyClassLabels` and `hasNativeSquad`, over
a new `curatedTargetEntities` beside `curatedTargetPredicate` (`nativeDamage.ts`). The private EI
copies in `computeCommanderStats.ts` and `incrementalAggregation.resolveFightOutcomeForDisplay` are
deleted and call the shared helpers, as do `computePlayerAggregation`'s own wins/losses, squad size,
enemy count and enemy professions and the incremental timeline entry and enemy-class fallback.
`computeCommanderStats` reads the commander's fight entirely from native, and `incrementalAggregation`
moved its own EI reads slice by slice. Oracles: `src/test/__tests__/unit8bAggregators.oracle.test.ts`
(26 tests) against frozen copies `src/test/legacy/computeCommanderStatsEi.ts`,
`src/test/legacy/incrementalAggregationEi.ts` (the four slices, verbatim) and the existing
`computePlayerAggregationEi.ts`; corpus checks `scripts/corpus-oracle/checks/unit8b.ts`. No axilog
or schema change. Plan: `docs/superpowers/plans/2026-12-04-axilog-native-unit8b-aggregators.md`.

**Field map** (fixture: 37 squad, 4 friendly, 32 enemy players):

| EI read | Native source | Result |
|---|---|---|
| squad `defenses[0].{downCount,deadCount}` summed | `defenses…{downs_taken,deaths}` over squad entities | 13 / 0 both |
| `statsTargets[t][].{downed,killed}` summed | curated `per_target[t].detail.{downed,killed}` | 15 / 6 both |
| `partitionSquadPlayers(players)` squad / pug primaries | distinct account keys of active squad / `friendly_player` entities | 37 / 4 both |
| `targets.filter(!isFake)` count and `profession` | `curatedTargetEntities` (enemy players), `elite_spec` | 32, 15 classes equal |
| commander `hasCommanderTag` + `activeTimes[0]` | `entity.commander.segments` + `replay.by_entity[id].active_ms` | same entity |
| commander `defenses[0]` (downs, deaths, damage taken, barrier, strips, CC) | `getEntityDefenseTotals` (unit 8a) | equal |
| commander boon `buffUptimes` (`stacking ? presence : uptime`) and `statesPerSource` | `boons…uptime_pct` and `per_source.by_source` | equal, 5 s buckets included |
| commander `totalDamageTaken` + `skillMap`/`buffMap` names | `getEntityIncomingSkillRows` + `getSkillInfo` (buff-catalog condition fallback by id) | equal, names and icons |
| commander `powerDamageTaken1S` | `series…power_damage_taken` | 37/37 players equal |
| squad/target `combatReplayData.{down,dead}` | `replay.by_entity[id].{down,dead}` (squad) / `replay.tracks.by_entity[id].{down,dead}_intervals` (enemies) | 37/37 and 32/32 identical |
| `damageTaken1S` / `defenses[0].damageTaken` (incoming per second) | `series…damage_taken` / `damage…taken` | 37/37 equal |
| `damage1S[0]` (replay DPS samples, damage spikes) | `series…damage` | 37/37 equal |
| `players[]` group / profession / tag (squad composition) | `subgroup` / `elite_spec` / `commander` | equal |
| `damageModMap` / `personalDamageMods` | `catalogs.damage_mods` (incoming = negative id) / `damage_mods.personal` | 59/59 mods, every personal key |
| `details.durationMS` (replay payload, squad comp) | `encounter.duration_ms` | equal |

The whole frozen-EI `CommanderEntry` for the fixture's commander is deep-equal (fight row included).
Corpus-check measurement on the fixture: `unit8b.fight` 8/8, `enemyClasses` 15/15, `aggregatorFight`
4/4, `commander` 240/240, `incomingDamage` 14/14, `squadComp` 51/51, `replayDamage` 3/3,
`damageMods` 155/155, and the excluded `spikeOrder` twin 7/7.

**Allowlist — one reviewed entry.** Same-second damage spikes were listed in roster order, which is
EI `players[]` order on one side and native entity order on the other. Native now tie-breaks on the
member key, as target-focus samples already did. Neither side is wrong; compared ordered by
(time, key), and the time order is asserted.

**What users will see.**
- **EI-only logs are now timeline placeholders.** `logHasDetailedRoster` asks for a native squad
  roster. A log with EI `players` but no `details.native` (an old cache entry, or EI JSON hydrated
  from dps.report) used to count as a detailed fight and, since units 4-8a, contributed zero rows
  everywhere. It now shows in the timeline and fight breakdown as a summary-only fight, like any
  other upload without a roster, instead of diluting averages with fabricated zeros.
- **Phase sums.** EI's fight-level downs/kills summed every `statsTargets` phase; native has no
  phases. On axilog's single-phase EI output the numbers are identical.
- Otherwise no displayed number moves on the fixture.

**Traps.**
- `combat_participant` is always true for squad members, so squad size cannot use it to drop
  inactive members. A squad entity counts as inactive only when its damage, defenses, support, cc and
  healing rows are all zero and it generated no boon. Native already folds relogs into one entity.
- Enemy down/dead times live on the position tracks (`{ replay: true }`); squad ones on
  `replay.by_entity`, which is always computed. Absent tracks read as unknown (`null`), as absent
  `combatReplayData` did.
- The non-WvW enemy count (`curatedTargetEntities`' combat-participant NPC branch) is unmeasured:
  no PvE fixture exists.

**Carry set.** Added `catalogs.damage_mods` (18.3 KB on the fixture) and
`blocks.damage_mods.personal`. The boon-table frame projection stopped copying EI
`players[].{selfBuffs,groupBuffs,squadBuffs}` and `buffMap`, which `buildBoonTables` has not read
since unit 5a, so every persisted frame shrinks.

**Tests restated.** `withPlayerStatsNative` (`src/test/nativePlayerStubs.ts`) gained enemy targets
(`elite_spec`, fake targets as NPCs), `combatReplayData` down/dead (replay rows and tracks) and
`buffUptimes` (boons, with `buffMap` as `catalogs.buffs`). Hand-built EI fixtures that now need native
rows pass through it with every expected value kept; the commander test restates multi-phase
`statsTargets` as one phase-0 row with the same totals. `nativeLogFixture` writes
`encounter.duration_ms`.

**`attendance.ts` needs no change.** It reads only the published rollup payload
(`payload.stats.attendanceData`), never log details. That payload is built in
`incrementalAggregation` from `playerStats` (`professionTimeMs`, `squadActiveMs`, `totalFightMs` —
native since unit 8a — plus `characterNames` and the first/last-seen fight timestamps, which stay
with 8a's remaining identity slice).

**What remains.** In `incrementalAggregation`: `fightName` (the zone label, via the unit-2 shim) and
the `durationMS` fallback in the boon-table projection. The private fight-outcome copies in
`computeFightDiffMode.ts` and `computeTimelineAndMapData.ts` were outside this unit's scope and still
read EI. Unit 8a's remaining slices (skill damage maps, mitigation, roster iteration/identity) are
unchanged (follow-up 16).

**Correction (found by the unit 10 full-corpus run).** Two roster rules were wrong on real logs, and
the fixture could not show either. Fixed in `computePlayerAggregation.ts`, with a sentinel each:
- *Squad size.* `isEntityCombatInactive` counted self-only boon generation as activity. EI's
  `isCombatInactiveEntry` surface never included `selfBuffs`, only `squadBuffs`/`groupBuffs`, and it
  counted per-skill damage rows only for damage or a connected hit, per-target rows only on EI's
  curated targets. Native now uses the same surface.
- *Friendly count.* Non-squad allies without an account were keyed by character name, and in WvW
  those are rank titles that unrelated people share, so they collapsed into one. They are now one
  each, keyed by entity.

Before the fix, on the 184-fight corpus: `unit8b.fight` (squad and friendly counts),
`unit8b.aggregatorFight` (`totalSquadSizeAccum`), `unit8b.commander` (`squadCount`) and
`unit8c.timeline` (`squadCount`/`friendlyCount`) all mismatched. After it, all four are 100%.
`unit8b.replayDamage` also mismatched, but that was the check: with no arena projection for the map
(128 of 184 fights) neither side builds a replay payload, which the check now records as such instead
of comparing against null. `unit8b.excluded.spikeOrder` skips those fights too.


### Unit 8c — the aggregators' last EI reads (2026-12-04)

Closes follow-ups 16 and 17. `computePlayerAggregation.ingestLogPlayerData` now walks
`squadEntities(native)`: identity is the entity's (`account`, `character`, `elite_spec`), the commander
flag is `commander.segments`, the distance to tag is native `dist_to_com` (else `stack_dist`; unknown
reads 0, as the deleted EI combat-replay reconstruction's own fallback did), fight durations are
`encounter.duration_ms`, and the revive-summary key resolves each EI row the revive derivation walks
to its native entity, so both use one identity. The global `skillDamageMap` and
`incomingSkillDamageMap` read native per-skill rows, and mitigation reads `by_skill_taken.outcomes`,
`blocks.minions` and the curated enemies' `by_skill`; the precomputed `player_damage_mitigation`
input (never present on an axilog parse) is gone. New readers in `nativePlayerTotals.ts`:
`getEntityGlobalSkillRows`, `getEntityIncomingSkillDetail`, `listCuratedEnemySkillRows`,
`getEntityMinionTakenRows`; `nativeEncounter.ts` gained `getEncounterLabel`. `computeFightDiffMode`
and `computeTimelineAndMapData` lost their private fight-outcome copies and call the shared helpers;
fight diff also reads its roster, target focus, cleanses and aftercast saves natively. The replay
payload is labelled from `getEncounterLabel` (`encounter_name` for PvE, `encounter.map` for WvW)
instead of EI `fightName`, and `buildBoonTables` and its frame projection dropped the `durationMS`
fallback. Oracles: `src/test/__tests__/unit8cAggregatorLeftovers.oracle.test.ts` (18 tests) against
`src/test/legacy/computePlayerAggregationEi.ts`, `computeFightDiffModeEi.ts` and
`computeTimelineAndMapDataEi.ts`; corpus checks `scripts/corpus-oracle/checks/unit8c.ts`. No axilog or
schema change and no carry-set change.

**Field map** (fixture):

| EI read | Native source | Result |
|---|---|---|
| `targets[].totalDamageDist[0]` `{totalDamage, connectedHits, min}` | curated enemy `damage…by_skill` `{total, connected_hits, min}` | 323/323 rows; global enemy stats equal |
| `totalDamageTaken[0]` outcomes + `hits` | `by_skill_taken…outcomes` + `attempt_hits` | mitigation player rows and cumulative counts equal |
| `minions[].totalDamageTakenDist[0]` outcomes | `blocks.minions…taken` | minion rows and counts equal |
| `totalDamageTaken[]` + `skillMap`/`buffMap` (incoming map) | `by_skill_taken` + `getSkillInfo` / buff-catalog fallback | equal (names, icons, damage, hits, player split) |
| `totalDamageDist` / `targetDamageDist` (global map) | `by_skill` (`connected_hits`), curated `per_target…by_skill`, `downs_contribution_by_skill` | damage, down contribution, names equal; see allowlist |
| `players[]` loop, `name`, `hasCommanderTag`, `statsAll` distance / `combatReplayData` reconstruction | squad entities, `character`, `commander.segments`, `dist_to_com`/`stack_dist` | identity, commander, distance, stacked count, names, timestamps, revives equal |
| fight diff `statsTargets` focus, `statsAll[0].saved`, `getPlayerCleansesArcdps` | curated `per_target` `total` / `detail.connected_hits`, `aftercast.saved_count`, `computeEntityCleansesArcdps` | whole fight-diff entry equal |
| timeline `players`/`targets` counts and outcome | shared helpers | equal |
| `fightName` (replay label) | `encounter_name` / `encounter.map` | label and map key equal |

Corpus-check measurement on the fixture: `skillDamage.target` 684/684, `skillDamage.total` 912/912,
`incomingSkills` 895/895, `mitigation` 650/650, `identity` 370/370, `fightDiff` 51/51, `timeline`
4/4, `replayLabel` 1/1; excluded twins `targetHits` 228/228 one-sided (native ≤ EI), `icon` 0/1.

**Allowlist — three reviewed entries.**
- *Target-mode global skill hits (native right).* EI accumulated each skill's target hits from
  `connectedHits`, which `targetDamageDist` rows never carry, so the target sum read 0 and the
  total-damage supplement added the skill's FULL connected hits on top of the target hits already
  counted: 168 of the fixture's 228 skills double-counted. Native adds only the remainder. Both values
  are recomputed from the native blocks in the oracle and asserted exactly.
- *Merged-row icon in the global map (native right).* Rows are drawn by the canonical id (unit 7's
  rule); EI drew whichever member it pushed first. One row (`s31348`).
- *Special-buff table order (neither wrong).* The roster is entity order now, and
  `computeSpecialTables` does not sort tables or rows; compared keyed (unit 7 oracle).

**What users will see.** Top Skills / skill-damage "hits" in target mode drop to the true count for
supplemented skills (no more double counting). A canonical-merged skill can show different art. An EI
row with no native entity is no longer aggregated at all (the roster is the native squad).
Otherwise no displayed number moves on the fixture.

**Findings.**
- The fight-diff metric labelled "Allies Revived (Players)" counts members with `statsAll[0].saved`
  > 0 — EI's *aftercast-save* count, not revives. Kept as it was (native `aftercast.saved_count`);
  the metric's meaning needs an owner decision.
- **The special-buff output half stays on EI by necessity**: per-source special-buff states have no
  native source (`squad_buffs` carries uptime only; follow-up 12). It reads EI `players[]`,
  `buffUptimes` and `buffMap`, and is empty on every axilog parse.

**Remaining EI JSON reads** (`details.players` / `targets` / `buffMap` / `skillMap`, outside tests and
frozen legacy copies), by owner:

| Owner | Reads |
|---|---|
| Unit 9 (rollup & web report) | `src/web/share/buildShareReport.ts` (roster presence), `src/shared/shareSummary.ts` (squad/enemy counts), `src/renderer/stats/utils/buildReportMeta.ts` (`players`) |
| Unit 10 (Discord) | `src/main/discord.ts` (`players`, `targets`, `buffMap` via `applySquadStabilityGeneration`). (`src/main/embedMitigation.ts` now gates on the native squad, since the aggregator it runs is native.) |
| Step N (the EI shim, pruning and cache plumbing) | `src/main/axilogParser.ts` (`applyEiCompatShims`: `players`, `skillMap`, `buffMap`), `src/main/detailsProcessing.ts` (pruning and summaries: `players`, `targets`), `src/main/skillNameCache.ts` (`skillMap`, `buffMap`), `src/main/index.ts` (`playerCount`), `src/main/access.ts` (recorder lookup), `src/renderer/app/hooks/useDetailsHydration.ts` (cache check on `targets[].buffs`), `src/renderer/app/hooks/useUploadListeners.ts` (`playerCount`), `src/renderer/stats/hooks/useStatsAggregationWorker.ts` (worker pruning), `src/renderer/stats/frameCache/frameKey.ts` (roster gate) |
| Unit 8 leftovers outside the aggregators | `packages/bridge-metrics/src/computePlayerAggregation.ts` (special-buff output half — no native source, above); `src/shared/commanderMetrics/{index,survival,outcome,matchup,sustainAndEngage}.ts` (the Commander view's per-fight data, `players`/`targets`/`skillMap`; listed under unit 8 in the unit-7 plan, not migrated); `src/renderer/ExpandableLogCard.tsx` (`players`, `targets`, `buffMap`) |
| No owner in the spec's unit table | `packages/bridge-metrics/src/reviveDerivation.ts` + `src/renderer/stats/computeReviveDetail.ts` (revive derivation: `players`, `skillMap`); `src/renderer/stats/computeIncomingSkillsByPlayer.ts` (`players`, `skillMap`, `buffMap`); `src/renderer/stats/computeControlTimeline.ts` and `computeStabPerformance.ts` (`players`); `computeTagDistanceDeaths.ts` and `computeFightBreakdown.ts` (`players` roster gate, fight-breakdown `targets`); `src/renderer/stats/utils/computePrimaryCommander.ts` (`players`); `src/shared/movementData.ts` (replay cast marks, follow-up 14); `src/shared/squadGuilds.ts` (`players`); `packages/bridge-metrics/src/nativeBoons.ts` (`resolveBoonSourceSkill`'s `skillMap` fallback) and `skillCanonicalId.ts` (`canonicalSkillId` over `skillMap`, used by the EI callers above); `src/renderer/StatsView.tsx` (per-fight drill-downs: `players`, `targets`, `skillMap`, `buffMap`) |


### Unit 9 — rollup & web report (2026-12-05)

The producers of published artifacts that still read EI log data are on native, and nothing new is
published: the report meta and the public share card keep their exact key sets, and the oracle
asserts the published meta carries no filesystem path. Per spec decision 2 the published
`report.json` keeps its shape; its `stats` were already produced by the aggregators migrated in
units 4-8c.

**What reads log data.** As with `attendance.ts`, three of the files the spec lists for unit 9 read
only published payloads and need no change:
- `packages/bridge-metrics/src/rollup.ts` reads published `report.json` payloads
  (`stats.commanderStats`, `stats.attendanceData`, `meta`).
- `packages/bridge-metrics/src/reportMetrics.ts` reads the published `RunSummary` (its `players` is
  the summary's own roster).
- `src/web/reportApp.tsx` reads the published `ReportPayload` (`card.players` is a computed card).

What moved:
- `src/renderer/stats/utils/buildReportMeta.ts`: the commanders and title come from tagged native
  squad entities (`character`, else `account`). The window comes from native encounter times, with
  `uploadTime` as the only fallback; the shim's `timeStartStd`/`timeStart` fields only ever
  projected the same numbers.
- `src/renderer/stats/utils/computePrimaryCommander.ts`: the vote runs over native squad entities.
  The tag is `commander.segments`; the `native.squad` role fallback is unchanged.
  `computeDominantGuildId`'s EI shim (its "TODO(unit 8)") is deleted.
- `src/shared/shareSummary.ts` (the public share card): reads the native encounter and roster.
- `src/web/share/buildShareReport.ts`: recognises a native squad first. Share links are immutable,
  so an upload from before the native carry set is still recognised by its EI `players` array, and
  renders as a summary-only fight.

Oracles: `src/test/__tests__/unit9RollupWebReport.oracle.test.ts` (8 tests) against frozen
`src/test/legacy/{buildReportMeta,computePrimaryCommander,shareSummary}Ei.ts`. Corpus checks:
`scripts/corpus-oracle/checks/unit9.ts`; identity rows are redacted because every value is public.

**Field map** (fixture):

| Published field | EI | Native | Result |
|---|---|---|---|
| meta `commanders`, `title` | tagged squad `name ?? account` | tagged squad entities, `character ?? account` | equal |
| meta `primaryCommander{,Account}` | vote over EI `players[]` | vote over squad entities | equal |
| meta `dateStart`/`dateEnd`/`id` prefix/`guildId` | native times (shim fallback) | native times (`uploadTime` fallback) | equal |
| card `f` | `fightName` "Detailed WvW - Green Alpine Borderlands" | `Detailed WvW - ${map}` (WvW), `encounter_name` (PvE) | equal |
| card `m` | shim `zone` | `getEncounterLabel` | equal |
| card `d` | `durationMS` | `encounter.duration_ms` | equal |
| card `t` | shim `timeStart`, unix **seconds** | `encounter.started_at_unix` | equal |
| card `sq` | `players.length` (squad + allies, 41) | squad + `friendly_player` entities | 41 = 41 |
| card `en` | `targets.length` (32) | curated enemies | 32 = 32 |

Corpus-check measurement on the fixture: `unit9.meta` 10/10, `primaryCommander` 3/3,
`shareCard` 7/7. **No allowlist entries.**

**What users will see.** Nothing changes on the fixture. Two edge cases change:
- **A log with no native data:** no longer names a commander in the report header, and its window
  falls back to `uploadTime`.
- **An EI-only share link:** renders as a summary-only fight. Since unit 8b that was already all its
  data could produce.

**Findings.**
- The share card's `t` is documented as "epoch ms" but has always been unix seconds (the EI shim's
  `timeStart`). Kept in seconds so published cards and the Worker that renders them stay
  consistent.
- `sq` ("squad size") counts the squad *and* non-squad allies, as `players.length` did. Kept.

**Remaining EI JSON reads** (updated from §5, Unit 8c):

| Owner | Reads |
|---|---|
| Unit 9 | none left. `buildShareReport.ts` keeps one deliberate `players` shape check for immutable pre-carry-set share links. |
| Unit 10 (Discord) | `src/main/discord.ts` (`players`, `targets`, `buffMap` via `applySquadStabilityGeneration`) |
| Step N (the EI shim, pruning and cache plumbing) | `src/main/axilogParser.ts`, `src/main/detailsProcessing.ts`, `src/main/skillNameCache.ts`, `src/main/index.ts` (`playerCount`), `src/main/access.ts`, `src/renderer/app/hooks/useDetailsHydration.ts`, `src/renderer/app/hooks/useUploadListeners.ts`, `src/renderer/stats/hooks/useStatsAggregationWorker.ts`, `src/renderer/stats/frameCache/frameKey.ts` |
| Unit 8 leftovers outside the aggregators | `computePlayerAggregation.ts` (special-buff output half — no native source); `src/shared/commanderMetrics/{index,survival,outcome,matchup,sustainAndEngage}.ts`; `src/renderer/ExpandableLogCard.tsx` |
| No owner in the spec | `reviveDerivation.ts` + `computeReviveDetail.ts`; `computeIncomingSkillsByPlayer.ts`; `computeControlTimeline.ts`; `computeStabPerformance.ts`; `computeTagDistanceDeaths.ts` and `computeFightBreakdown.ts`; `src/shared/movementData.ts` (follow-up 14); `src/shared/squadGuilds.ts`; `nativeBoons.resolveBoonSourceSkill`'s `skillMap` fallback; `skillCanonicalId.canonicalSkillId`; `src/renderer/StatsView.tsx` drill-downs |

(`computePrimaryCommander.ts` left the no-owner row: it fed the published meta, so it moved here.)


### Unit 10 — Discord (2026-12-05)

`src/main/discord.ts` builds its rich embed from the native report. The roster is the native squad
(`getFightSquadMembers`, one active entity per person) plus the non-squad allies
(`getFightFriendlyMembers`); both are new exports beside `getFightSquadCount`. Every stat, the enemy
summary, the per-team split, the recorder, duration, title and colour read native through the unit
6-9 readers. `computeEnemyTeamBreakdown` now takes the native details. Entity team colours resolve to
team ids through `encounter.teams`, enemy damage is the enemy's own `damage.total`, and downs/kills
come from curated `per_target.detail`. A log without a native squad gets the simple "Log Uploaded"
embed. Oracle: `src/test/__tests__/unit10Discord.oracle.test.ts` (11 tests) against the frozen
`src/test/legacy/discordEi.ts`. It compares the exact JSON body posted to Discord, under a fake clock,
across `off`/`short`/`emoji` class display, webhook and bridge, and the per-team split. Corpus checks:
`scripts/corpus-oracle/checks/unit10.ts`; checks may now return a Promise, and field values are
redacted because they carry player names. No carry-set change.

**Field map:**

| EI read | Native source |
|---|---|
| `players[]`, `partitionSquadPlayers` squad / pug primaries | `getFightSquadMembers` / `getFightFriendlyMembers` |
| `dpsAll[0].{dps,damage,breakbarDamage}` | `getEntityOutgoingDamage`; `dps` rounded per player, as EI's integer |
| `defenses[0]` downs, deaths, damage taken, missed, blocked, evaded, invulned, dodges | `getEntityDefenseTotals` + `getEntityVindicatorDodgeCasts` |
| incoming CC / strips | `computeEntityIncomingDisruptions` |
| `statsTargets` downed/killed; `targets[]` count, classes and team split | curated `per_target.detail`; `curatedTargetEntities`, `elite_spec`, `team` → `encounter.teams` |
| down contribution, healing, barrier, cleanses, strips, CC | unit 6/8a entity twins |
| `stabGeneration` (`applySquadStabilityGeneration` over `buffMap`) | `computeSquadStabilityGenerationNative` |
| distance to tag | `buildNativeDistanceLookup` |
| `recordedBy` / `encounterDuration` / `durationMS` | `encounter.recorded_by` → entity account / `formatEncounterDuration(duration_ms)` |
| `timeStartStd` / `fightName` / `success` (title, colour) | `started_at_unix` / `Detailed WvW - <map>` or `encounter_name` / `encounter.success`, else true for WvW (axilog's EI marked every WvW fight successful) |

**Measured on the fixture.** The posted embed is byte-identical to the EI notifier in every
configuration except the Stability board. Corpus checks: `unit10.header` 4/4, `unit10.fields` 39/39,
`unit10.teamSplit` 39/39; the excluded `stability` twin is 1/2 (the board itself differs).

**Measured on the full corpus (184 fights).** The first run found gaps the fixture could not show.
Two were unit 8a/8b bugs, fixed in their own commits (see the corrections under those units): the
Breakbar Damage board was 10× too large, and squad/ally head counts were off. One was this unit's:
the top lists and totals iterated only the active members, while EI iterated every squad entity
(idle ones included), which moved the Distance to Tag board and its line count. They now iterate
every squad and non-squad entity; the head counts and class summaries keep the active primaries.
After the fixes:

| Check | Result |
|---|---|
| `unit10.header` | 736/736 |
| `unit10.fields` (strict, every field but Stability and Damage Mitigation; top lists compared as a tie-insensitive multiset) | 6992/6992 |
| `unit10.teamSplit` (strict) | 1423/1423 |
| `unit10.excluded.tieOrder` (exact top-list text) | 3019/3496, 139 fights |
| `unit10.excluded.stability` | 283/368, 85 fights |
| `unit10.excluded.mitigation` | 365/368, 3 fights |
| `unit10.excluded.unknownTeam` | 5714/5738, 12 fights |

Every strict check of units 8b, 8c and 10 is at 100% on the corpus.

**Allowlist — two reviewed entries.**
- *Stability board (native is right).* This is unit 6's 3-dp rounding: EI rounds boon generation to
  3 dp, and stability is an intensity buff, so the error scales with duration × squad size (≤ 0.886 s
  per player here). The board shows whole numbers: 3 of 10 values move by 1, and two players EI showed
  tied at 504 are now ordered by their real values. The oracle asserts the same players, each within
  1 of EI.
- *Top-list tie order (neither wrong).* EI listed equal values in `players[]` order (arcdps agent
  order), which native does not carry. Native breaks ties on the display name. The anonymized
  fixture's names were numbered in EI order, so the two coincide there and every other board is
  byte-identical. On real logs, equal-value rows (and a tied last row at the cut-off) can swap. On
  the corpus that is 139 fights. The strict check compares each list as a multiset of values plus
  the names above the cut-off value, and that is 100%.

**Corpus-only excluded checks.**
- *Damage Mitigation, 3 fights (native is right).* A squad member with neither an account nor a
  character name. The aggregator files them as "Unknown"; EI looked them up by an undefined name,
  dropped them, and showed the board without them. Native lists them.
- *Unknown enemy team, 12 fights (a native limitation).* Native gives each entity a team colour
  only. An enemy team id that the WvW team table cannot colour reads `unknown`, which is also how
  arcdps's team 0 (no team) reads, so native cannot tell an unresolved team from no team. The split
  then shows the combined Enemy Summary (the existing untagged-enemy rule). EI split those enemies
  into an "Unknown team" by raw id. Mapping `unknown` to a team would also capture real no-team
  enemies, and in these fights `encounter.teams` lists several `unknown` ids anyway. Fixing it needs
  axilog to put the team id on each entity (follow-up 21).

**What users will see.**
- Stability values can move by 1, and near-ties on that board can reorder.
- Ties on every top list are now alphabetical by name.
- The Breakbar Damage board shows points again, not tenths (a unit 8a regression, fixed here).
- A squad member with no account or character name now appears on the Damage Mitigation board as
  "Unknown".
- In a fight where an enemy team has no known colour, the split-by-team embed shows one combined
  Enemy Summary instead of an "Unknown team" field.
- A log whose details carry no native data (an old cache entry) posts the simple "Log Uploaded"
  embed instead of a rich embed of zeros.

**Findings.**
- *The Distance to Tag board has never excluded the commander.* Its filter tests `p.isCommander`, a
  field no roster row ever had (EI's flag is `hasCommanderTag`). Kept as is so the embed stays
  identical; the owner should decide.
- *"No rows" is not "inactive".* `isEntityCombatInactive` now counts an entity with no rows at all as
  active. EI's `isCombatInactiveEntry` did the same for a row with no combat surface, which is what
  left a stat-less test player counted in the squad. The unit 8b sentinel is updated: all-zero rows
  are inactive, no rows are not.

**Remaining EI reads in `discord.ts`.**
- `deriveReviveLogSummary(jsonDetails)` (Revives board) walks EI rows inside `reviveDerivation.ts`,
  which no unit owns yet. The embed keys its result natively.
- `teamMapFromLog(jsonDetails)` still falls back to EI `wvWMapData` when the native encounter has no
  teams (`src/shared/wvwTeams.ts`).

Nothing else in the file reads EI fields.

**Remaining EI JSON reads** (updated):

| Owner | Reads |
|---|---|
| Units 9 and 10 | none left in their files, except `discord.ts`'s two calls above into unowned helpers |
| Step N | `src/main/axilogParser.ts`, `src/main/detailsProcessing.ts`, `src/main/skillNameCache.ts`, `src/main/index.ts`, `src/main/access.ts`, `useDetailsHydration.ts`, `useUploadListeners.ts`, `useStatsAggregationWorker.ts`, `frameCache/frameKey.ts` |
| Unit 8 leftovers outside the aggregators | the special-buff output half (no native source); `src/shared/commanderMetrics/*`; `src/renderer/ExpandableLogCard.tsx` |
| No owner | `reviveDerivation.ts` + `computeReviveDetail.ts`; `computeIncomingSkillsByPlayer.ts`; `computeControlTimeline.ts`; `computeStabPerformance.ts`; `computeTagDistanceDeaths.ts`; `computeFightBreakdown.ts`; `movementData.ts`; `squadGuilds.ts`; `wvwTeams.teamMapFromLog`'s `wvWMapData` fallback; the `skillMap` fallbacks in `nativeBoons`/`skillCanonicalId`; `StatsView.tsx` drill-downs |


### Unit 11a — revives (2026-12-05)

Unit 11 migrates the readers no unit owned. Split: **11a** revives; **11b** the fight-level renderer
stats (`computeIncomingSkillsByPlayer`, `computeControlTimeline`, `computeStabPerformance`,
`computeTagDistanceDeaths`, `computeFightBreakdown`); **11c** the shared helpers
(`commanderMetrics/*`, `movementData`, `squadGuilds`, `teamMapFromLog`'s fallback, the `skillMap`
fallbacks); **11d** the `StatsView.tsx` drill-downs and `ExpandableLogCard.tsx`. Plan:
`docs/superpowers/plans/2026-12-05-axilog-native-unit11-unowned-readers.md`.

The revive derivation (`packages/bridge-metrics/src/reviveDerivation.ts`) and the Revives section
accumulator (`src/renderer/stats/computeReviveDetail.ts`) read the native report. The callers key
natively: player aggregation passes its entity identity as `playerKey`, and the Discord Revives
board uses `reviveeEntityKey`. Frozen EI copies: `src/test/legacy/reviveDerivationEi.ts` and
`computeReviveDetailEi.ts`; the legacy aggregation and Discord copies now call the frozen derivation.
Oracle: `src/test/__tests__/unit11aRevives.oracle.test.ts`. Corpus checks:
`scripts/corpus-oracle/checks/unit11a.ts`.

| EI read | Native source |
|---|---|
| roster: `players[]` minus `notInSquad` | `squadEntities(native)` |
| `combatReplayData.{down,dead}` | `blocks.replay.by_entity[id].{down,dead}` (the interval half, on every parse) |
| `rotation[].skills[].{castTime,duration}` | `blocks.rotation` casts (`getEntityCasts`), grouped by skill in first-cast order as EI's rotation was |
| `skillMap` names (name-matched utilities) and icons | `catalogs.skills` (`getSkillInfo`), for ids the catalog knows |
| `instanceID`/account join for axilog's `revives` channels | entity `instid`, then account |
| `activeTimes[0]`, else `durationMS` (rate denominator) | `getEntityActiveMs`, else `encounter.duration_ms` |
| key `account|profession` | `reviveeEntityKey`: account, else character, then the elite spec |

`ReviveLogSummary.iolRevives` gained `entityId`, the revived entity whose later downs the IoL
outcome reads. `playerIndex` now indexes the native squad, not EI `players[]`; nothing displays it.

**Measured.** The fixture: the summary, every per-player row and the finalized section equal EI,
in exact order (the anonymized names follow EI order). Full corpus, 184 fights:

| Check | Result |
|---|---|
| `unit11a.summary` | 1840/1840 |
| `unit11a.players` | 30020/30020 |
| `unit11a.utilities` | 0/0 |
| `unit11a.detail` (order-insensitive) | 47516/47516 |
| `unit11a.excluded.detailOrder` | 553/736, 183 fights (all `players.order`) |

The downstream readers stay at 100%: `unit8a.scalars` (which includes `revives`) and
`unit10.fields` (which includes the Revives board).

**Corpus coverage is thin, and that matters.** All 184 fights have revive data. But no rotation in
the corpus casts a resurrect skill: no hand-resurrect casts and no utility casts, on either side. No
fight has a usable axilog `revives` list. So every corpus recovery is "unattributed" on both sides.
The corpus therefore checks the roster, the downs, the recoveries, active time and the section's
bookkeeping, but not attribution. The fixture checks hand attribution, from axilog's `revives`
channels. Utility and self attribution are covered only by the restated unit tests.

**Tie order (neither wrong).** The section sorted players by total revives, utilities by revives and
casters by revives then casts. It left ties, and the top caster among equals, in roster order: EI's
arcdps agent order, which native does not carry. Native breaks those ties on the player key and the
skill id. On the corpus only player order differs (183 fights; most rows tie at 0 revives). The
values all match.

**What users will see.**
- In the Revives section, players with equal totals (often 0) are listed by name instead of agent
  order. Ties between utilities and casters are ordered the same way.
- Details with no native report (an old cache entry) show the Revives section as "no data" instead of
  EI-derived counts. That is already true for every other native stat.
- The Healing sections no longer mark the recorder "partial" when the recorder healed nobody (the
  unit 7 correction above).

**Remaining EI JSON reads** (updated):

| Owner | Reads |
|---|---|
| Units 9, 10 and 11a | none in their files, except `discord.ts`'s `teamMapFromLog` fallback (11c) |
| 11b | `computeIncomingSkillsByPlayer.ts`, `computeControlTimeline.ts`, `computeStabPerformance.ts`, `computeTagDistanceDeaths.ts`, `computeFightBreakdown.ts` |
| 11c | `src/shared/commanderMetrics/*`; `movementData.ts`; `squadGuilds.ts`; `wvwTeams.teamMapFromLog`'s `wvWMapData` fallback; the `skillMap` fallbacks in `nativeBoons`/`skillCanonicalId` |
| 11d | `StatsView.tsx` drill-downs; `ExpandableLogCard.tsx` (its Revives column already reads the native derivation, keyed from its EI rows) |
| Not migrated | the special-buff output half (no native source) |
| Step N | `src/main/axilogParser.ts`, `src/main/detailsProcessing.ts`, `src/main/skillNameCache.ts`, `src/main/index.ts`, `src/main/access.ts`, `useDetailsHydration.ts`, `useUploadListeners.ts`, `useStatsAggregationWorker.ts`, `frameCache/frameKey.ts` |

### Unit 11b — fight-level renderer stats (2026-12-05)

These five modules now read only the native report:
- `computeIncomingSkillsByPlayer` (Incoming Skills by Player)
- `computeControlTimeline` (CC/strip timeline)
- `computeStabPerformance` (Stab Performance)
- `computeTagDistanceDeaths` (deaths by distance from the tag)
- `computeFightBreakdown` (the fight table row)

The roster is the native squad, keyed by account (else character), with the subgroup and the elite
spec. Fight labels and durations come from `getEncounterLabel`/`getEncounterDurationMs`. The slice
frame label seed (`slice/frameLabels.ts`) now carries the native zone and duration, so a frame merged
at another ordinal relabels these three outputs from the same chain they were built with. New in
bridge-metrics: `countEntityBoonApplications` (`nativeBoons.ts`). It folds `blocks.boons` states into
the boons-present timeline exactly as axilog builds EI's `boonsStates` (presence per boon, summed at
every transition, a `[0, 0]` start), then sums the positive steps the way `countBoonApplications`
reduced EI's array. Field map: `docs/superpowers/plans/2026-12-05-axilog-native-unit11-unowned-readers.md`.
Frozen EI copies: `src/test/legacy/compute{IncomingSkillsByPlayer,ControlTimeline,StabPerformance,TagDistanceDeaths,FightBreakdown}Ei.ts`.
Oracle: `src/test/__tests__/unit11bFightStats.oracle.test.ts`. Both sides come from
`src/test/unit11bFightStats.ts`, which the corpus check
(`scripts/corpus-oracle/checks/unit11b.ts`) shares. The EI breakdown gets `boonsAppliedCount` the
way `pruneDetailsForStats` derived it. No allowlist entries: every output equals EI on the fixture.
The incoming-skills ingest lists players in roster order, which nothing reads (finalize sorts it), so
it is compared order-insensitively.

**Full corpus (184 fights):**

| Check | Result |
|---|---|
| `unit11b.incoming` | 538063/538063 |
| `unit11b.control` | 15056/15056 |
| `unit11b.stab` | 22259/22259 |
| `unit11b.tagDeaths` | 1456/1456 |
| `unit11b.breakdown` (team columns compared as displayed, summed by colour) | 4968/4968 |
| `unit11b.excluded.icon` | 0/63, 42 fights |
| `unit11b.excluded.anonymous` | 10/15, 5 fights (all `distances`) |
| `unit11b.excluded.teamRows` | 169/184, 15 fights |

**Excluded checks.**
- *Icons (native is right).* This is the unit 7 rule (`unit7.breakdown.excluded.icon`). A
  catalogued skill with no art of its own showed EI's generic placeholder; native shows a same-name
  member's art.
- *Anonymous member (native is right).* A squad member with neither an account nor a character is
  keyed "Unknown" (unit 10's mitigation finding). EI joined its rows to native entities by account,
  so that member got no entity and its distances fell back to 0. Native reads the member's own
  entity, so its real distances show.
- *Team rows (a native limitation, no visible change).* Native entities carry a team colour, not a
  team id. EI listed each enemy team id as its own row, including ids the WvW team table cannot
  colour and team 0. Native puts every uncoloured enemy in one `unknown` row with team id `0`. The
  Fight Breakdown table sums rows by colour, so the displayed columns are identical (strict, in
  `unit11b.breakdown`). This is the same root cause as `unit10.excluded.unknownTeam` (follow-up 21).

**Corpus coverage gaps.**
- *Aimed casts.* All 184 fights are cast-measurable, but no squad member has an aimed cast by skill,
  so the casts axis of Incoming Skills by Player is compared only as zeros. The fixture is not
  cast-measurable either. The unit tests cover casts.
- *Tag-distance deaths.* Only 6 fights carry replay positions, and 3 have death events.
- *Allies revived.* `alliesRevived` (aftercast saves, follow-up 18) is 0 in every corpus fight.
- *Covered well.* The CC/strip lanes (all 184 fights recorded, incoming CC too), the team columns
  (173 fights), squad incoming damage (167) and boon applications (164).

**What users will see.**
- *Incoming Skills by Player:* a skill with no art of its own shows a same-name variant's icon
  instead of the generic placeholder (63 skills, 42 fights).
- *Stab Performance:* an anonymous squad member's row shows their real distance to the tag instead
  of 0 (5 fights).
- *Fight Breakdown:* enemies of uncoloured teams form one `unknown` row. The team columns show the
  same numbers.
- *Details with no native report (an old cache entry):* these five sections show nothing for that
  fight, and the fight row's duration falls back to the log's own `encounterDuration`, never EI
  `durationMS`.
- *A log whose EI `fightName` is missing:* these labels now name the native map instead of
  `Fight N`.

**Remaining EI JSON reads** (updated):

| Owner | Reads |
|---|---|
| Units 9, 10, 11a and 11b | none in their files, except `discord.ts`'s and `computeFightBreakdown.ts`'s `teamMapFromLog` fallback (11c) |
| 11c | `src/shared/commanderMetrics/*`; `movementData.ts`; `squadGuilds.ts`; `wvwTeams.teamMapFromLog`'s `wvWMapData` fallback; the `skillMap` fallbacks in `nativeBoons`/`skillCanonicalId` |
| 11d | `StatsView.tsx` drill-downs; `ExpandableLogCard.tsx` |
| Not migrated | the special-buff output half (no native source) |
| Step N | as above, plus `detailsProcessing.ts`'s `boonsAppliedCount` (now unread) |

### Unit 11c — shared helpers (2026-12-05)

The Commander view (`src/shared/commanderMetrics/*`), the replay map's member data
(`movementData.buildMovementData`), squad guild detection (`squadGuilds.extractSquadGuilds`), the
boon-source skill names (`nativeBoons.resolveBoonSourceSkill`) and skill-id canonicalisation
(`skillCanonicalId`) read the native report. Field map:
`docs/superpowers/plans/2026-12-05-axilog-native-unit11-unowned-readers.md` (11c).

New readers:
- `getEntityHealingSeries` and `getEntityHealthPercents` (`nativeSeries`)
- `getEncounterEiFightName` (`nativeEncounter`)
- `canonicalSkillIdInMap` (`skillCanonicalId`). It replaces `canonicalSkillId(details)`, which read
  `details.skillMap`. Its only production caller was already `canonicalNativeSkillId`, through a
  synthetic holder. The EI version survives only as the legacy copies' baseline
  (`src/test/legacy/skillCanonicalIdEi.ts`).

Frozen EI copies: `src/test/legacy/commanderMetricsEi/`, `movementDataEi.ts`, `squadGuildsEi.ts`,
`boonSourceSkillEi.ts`. Oracle: `src/test/__tests__/unit11cSharedHelpers.oracle.test.ts`. Both sides
come from `src/test/unit11cSharedHelpers.ts`, which the corpus check
(`scripts/corpus-oracle/checks/unit11c.ts`) shares. The Commander invariant tests moved from an EI-only
JSON fixture to the anonymized fixture, because the metrics now need the native report.

**Allowlist — one reviewed entry.** *`commander.matchup.enemyComp` (native is right).* The Commander
view took each enemy's class from the first word of its EI target name ("Tempest pl-2421"). axilog's EI
output does not name enemies that way, so all 32 enemies on the fixture read "Unknown". Native reads
the entity's elite spec (`getEntityProfession`). The oracle asserts the same total and real classes,
and that nothing else in the Commander view differs.

**Kept on EI, and why.**
- *Commander `kills` (follow-up 22, resolved).* Kept on EI when 11c merged: native enemy tracks
  recorded a dead interval only when the enemy got back up, which undercounted kills in 58 of 184
  corpus fights. axilog 1.25.0 closes those intervals the GW2EI way, and `kills` now reads the native
  tracks only (see "Follow-up 22" below).
- *`teamMapFromLog`'s `wvWMapData` fallback (Step N).* Native `encounter.teams` already wins, and all
  184 corpus fights have it. The fallback is reached only by details with no native report: old cache
  entries, and `ExpandableLogCard` (11d) colouring EI team ids for them.
- *`extractSquadGuilds`'s EI path (Step N).* This is for details with no native report. The renderer
  backfill reads exactly those (logs cached before guild extraction existed).

**Full corpus (184 fights):**

| Check | Result |
|---|---|
| `unit11c.commander` (every field; enemy teams as colour sums; deaths as a set) | 15266/15266 |
| `unit11c.movement` | 54222/54222 |
| `unit11c.guilds` (top-3 counts, full per-guild counts) | 552/552 |
| `unit11c.boonSources` | 2815/2815 |
| `unit11c.excluded.enemyComp` | 11/184, 173 fights |
| `unit11c.excluded.accountlessAllies` | 271/2688, 54 fights |
| `unit11c.excluded.guildOrder` | 80/184, 104 fights |
| `unit11c.excluded.teamRows` | 165/184, 19 fights |
| `unit11c.excluded.deathOrder` | 540/552, 10 fights |
| `unit11c.excluded.boonSourceIcon` | 0/1, 1 fight |

**Excluded checks:**
- `enemyComp` is the allowlisted class scrape above.
- `accountlessAllies` (native is right). Non-squad allies without an account (WvW pugs) now get
  boons, casts, health and damage taken on the replay map. The EI path joined by account and gave
  them none.
- `guildOrder` (neither wrong). Guilds tied on member count were in roster order; native breaks the
  tie on the guild id. The counts match in every fight.
- `teamRows`. Enemies of uncoloured teams form one `unknown` row. The bar is drawn by colour and
  the colour sums match (follow-up 21).
- `deathOrder` (neither wrong). Deaths at the same second were listed in roster order. The deaths
  match as a set.
- `boonSourceIcon`. A catalogued skill with no art and outside EI's skillMap showed no icon; native
  shows the placeholder.

**Corpus coverage.** Every fight has native teams, health, damage-taken and boon states, and the
Commander and replay comparisons cover all of them. Positions exist in only 6 fights, so the cohesion,
tag-bubble and replay-track paths get the least coverage. They were already native and unchanged
here. Boon `sources` appear in 1408 skill rows.

**Legacy logs.** A plain `.zevtc` with no `.axlog` is parsed by axilog to both EI and native, so it
takes the native paths above exactly like an `.axlog`. Nothing in 11c depends on the `.axlog` file.
Only details with no native report behave differently: old cache entries written before the native
carry set. For those, the Commander view and the replay map now come out empty, as every other
migrated surface already does. Guild detection and team colours keep their EI fallbacks for them
until Step N.

**What users will see.**
- *Commander, enemy composition:* real classes instead of a single "Unknown" bar.
- *Commander, enemy team bar:* uncoloured enemy teams are one `unknown` segment, with the same
  totals.
- *Commander deaths:* deaths at the same second may list in a different order, and the "first
  death" among equal times may name a different player.
- *Replay map:* pugs without an account now show boons, casts, health and damage taken.
- *WvW match detection:* guilds tied on member count are chosen by guild id instead of roster order.
  This can change which guild is tried first when the top 3 tie.
- *Boon sources:* one corpus skill without art shows the generic placeholder instead of no icon.

**Remaining EI JSON reads** (updated):

| Owner | Reads |
|---|---|
| Units 9-11c | none in their files, except the two Step N fallbacks above (Commander `kills` moved in follow-up 22) |
| 11d | `StatsView.tsx` drill-downs; `ExpandableLogCard.tsx` |
| Not migrated | the special-buff output half (no native source) |
| Step N | as above, plus `teamMapFromLog`'s `wvWMapData` and `extractSquadGuilds`' `players[]` fallbacks (details with no native report) |

### Unit 11d — UI drill-downs (2026-12-05)

Both surfaces had their data shaping inline in a React component. Each is now a pure function, and
the component renders its result:
- The log card (`ExpandableLogCard.tsx`) uses `buildLogCardData`, in `src/renderer/logCardData.ts`.
- StatsView's Spike Damage and Incoming Strike drill-down fallbacks use
  `src/renderer/stats/statsViewDrilldowns.ts`.

The pre-migration inline code is lifted verbatim into `src/test/legacy/logCardDataEi.ts` and
`statsViewDrilldownsEi.ts`. Oracle: `src/test/__tests__/unit11dUiDrilldowns.oracle.test.ts`. Both
sides come from `src/test/unit11dDrilldowns.ts`, which the corpus check
(`scripts/corpus-oracle/checks/unit11d.ts`) shares. Field map: the unit 11 plan (11d).

- **The card** is the in-app twin of the Discord report and now reads the same unit 10 native
  readers: squad and non-squad entities, the shared head-count helpers, curated enemies, entity team
  colours, the native stability, distance and revive readers. Top-list ties break on the display
  name. On the fixture it equals EI everywhere except the two allowlisted entries.
- **The StatsView fallbacks** run only when a stored result predates a field (buckets, marker
  indices, skill rows). They were inline EI duplicates of the spike aggregator that had drifted from
  it. The native fallbacks *are* the aggregator modules (`computeSpikeDamageData`, a solo
  `ingestLogSpikeDamage`, `ingestLogIncomingStrikeDamage`) plus the entity's replay row. A fallback
  now shows exactly what the stored field it stands in for would hold.

**Allowlist — seven reviewed entries.**
- `card.topLists.Stability`: unit 6's 3-dp rounding (native is right).
- `card.zone`: EI's `fightName` vs the native label. The rendered title is asserted equal.
- `spike.downContribution`: the EI fallback read down contribution from `targetDamageDist` rows,
  which carry none in axilog's EI output, so it showed zero (34 of 37 fixture members). Native is
  right.
- `spike.peakSkillName`: a tied highest hit.
- `spike.skillRows`: EI added `totalDamageDist` rows (conditions, procs). The stored rows are strike
  rows, which the native fallback returns, asserted equal to the aggregator's.
- `spike.playerKey`: EI keyed `account|profession`; the stored result keys by account.
- `incoming.rowOrder`: equal-damage row order. The rows match as a set.

**Full corpus (184 fights):**

| Check | Result |
|---|---|
| `unit11d.card` (counts, duration, title, totals, classes, team split, revive flag; every top list's values in order and its rows as a set) | 12210/12210 |
| `unit11d.spike` (fight label and time, member count, per-member down/death markers and offset hints) | 4972/4972 |
| `unit11d.incoming` (rows per enemy class, as a set) | 2894/2894 |
| `unit11d.excluded.cardTieOrder` | 348/3312, 183 fights |
| `unit11d.excluded.cardUnknownTeam` | 278/302, 12 fights |
| `unit11d.excluded.cardStability` | 43/184, 141 fights |
| `unit11d.excluded.spikeScope` | 25312/26152, 64 fights |
| `unit11d.excluded.spikeDown` | 26775/29652, 131 fights |
| `unit11d.excluded.spikeRows` | 3355/4236, 111 fights |
| `unit11d.excluded.incomingOrder` | 2628/2894, 87 fights |

Three findings explain the spike exclusions:
- **`spikeScope` (native is right).** In 640 of 4236 member rows the EI fallback's highest hit came
  from `totalDamageDist`: every target, NPCs and structures included, because axilog's EI
  `targetDamageDist` has no per-target max. In 38 rows its series summed every EI target. The
  aggregator measures against curated enemy players.
- **`spikeDown`.** The EI fallback's down-contribution view was empty; the peak skill name follows
  the peak hit.
- **`cardTieOrder`.** The values match in every fight; only equal values reorder, and most of those
  are zero-value ties.

**Corpus coverage.**
- The StatsView fallbacks are rarely reached in the app, because a fresh aggregation stores every
  field they stand in for. The corpus exercises them by calling the functions directly on every
  fight.
- The card's per-team split has an unknown-colour enemy in 151 fights. In 139 of those both sides
  give the combined summary anyway, so the strict comparison covers the split proper in only 33
  fights.

**Legacy logs.** A plain `.zevtc` parses to native like an `.axlog`, so both surfaces behave the
same for it. Only details with no native report, meaning old cache entries, differ: the card then
shows only the log record's own player count and duration, and the drill-down fallbacks return
nothing. Every other migrated surface already behaves this way.

**What users will see.**
- *Log card, Stability list:* values move in the decimals (unit 6).
- *Log card, every top list:* equal values are ordered by name.
- *Log card, split-by-team:* an uncoloured enemy team gives the combined summary (12 fights, as in
  Discord).
- *Log card, old cache entries:* no stats, only the count and duration.
- *Log card title:* the date fallback no longer tries to parse `fightName`, which never holds a
  date.
- *StatsView fallbacks* (when shown at all), now matching the stored values:
  - The highest hit and bursts count against enemy players only, not NPCs or structures.
  - The down-contribution view has values instead of zeros.
  - Skill rows are strike rows.
  - The bucket and skill-row fallbacks now find the player under the stored account key. The EI
    fallback matched `account|profession` and returned nothing for a stored key.

**Final inventory of EI JSON reads after unit 11d.**

| Owner | Reads |
|---|---|
| Step N: parser, cache and plumbing | `src/main/axilogParser.ts` (the EI compat shim); `detailsProcessing.ts` (pruning, `boonsAppliedCount`, the dashboard summary from `players`/`targets`/`success`, timestamps); `skillNameCache.ts` (`skillMap`/`buffMap`); `index.ts` (`fightName` for the main-process fight label, `combatReplayMetaData` cache check, `fightName`/`encounterDuration` on import); `access.ts` (`recordedBy`, `players`); `dpsReportCache.ts`; `shareReplayStrip.ts` (prunes `combatReplayData` in a share payload); `useUploadListeners.ts` (`players.length`); `useStatsAggregationWorker.ts` (prunes `players`); `frameCache/frameKey.ts`; `slice/frameLabels.ts` seed (`fightName`, `durationMS`) |
| Step N: fallbacks for details with no native report | `teamMapFromLog`'s `wvWMapData`; `extractSquadGuilds`' `players[]`; `buildShareReport`'s `players` gate; `timestampUtils`' `timeStart*`/`timeEnd*` after the native start; `dashboardUtils`' `encounterDuration`/`durationMS`/`timeStart*` label fallbacks; `labelUtils.resolveMapName`'s `fightName` after the native zone; the `details.success` fallback after the native outcome in `getFightOutcome`, `computeFightBreakdown`, `computeTagDistanceDeaths`, `incrementalAggregation`, `computeTimelineAndMapData` |
| No native source | the special-buff output half in `computePlayerAggregation` (`players`, `buffMap`, `activeTimes`, `durationMS`) |
| ~~Leftover in migrated modules~~ | Moved to native by follow-up 23 (see "Follow-up 23"). |
| Dead after 11d | The EI player-row helper libraries in bridge-metrics (`dashboardMetrics`' `getPlayer*`/`getTargetStatTotal`/`createDistanceToTagResolver`, `combatMetrics`' EI `compute*` and `applySquadStabilityGeneration`) have no production caller left; `partitionSquadPlayers` only `detailsProcessing` (Step N). Delete at Step N. |

### Follow-up 22 — Commander kills from native (2026-12-05)

**axilog 1.25.0.** `build_intervals` closed a dead interval only on the next "up". A death followed by
a despawn, by the end of the log, or by another down or death was dropped. It now closes like GW2EI:
at the next down or death, at the despawn (the death is kept), or at the last event in the log. Open
downs and disconnects at the end are still dropped, as before. The fix is in the shared code, so it
also changes squad and ally players: across the corpus 118 player deaths in 54 fights are now kept
(they were missing from both the native report and axilog's EI output), and `active_ms` changes for
71 players because dead time is no longer counted as active.

**Corpus (184 fights), enemy kills.** Native tracks before: 719; after: 845; EI targets: 845. Fights
where native and EI differ: 58 before, 0 after.

**AxiBridge.** `commanderMetrics/outcome.ts` counts enemies with a native dead interval and no longer
reads EI `targets`. The legacy copy stays in `src/test/legacy/commanderMetricsEi/outcome.ts`; the 11c
oracle compares them on the full corpus: `unit11c.commander` is 15255/15255 at axilog 1.25.0, with
no new allowlist entry. AxiBridge requires `@axiapps/axilog` 1.25.0.

---

### Follow-up 23 — fight labels and durations from native (2026-12-05)

The twelve aggregator modules listed under unit 11d, and the frame-label seed, label fights with
`getEncounterEiFightName(details)` (EI's `fightName`, rebuilt from the native encounter) instead of
`details.fightName`, and read the duration with `getEncounterDurationMs(details)` instead of
`details.durationMS`. The spike, incoming-strike and all-damage bucket counts read the native
duration too. `log.fightName` and the `Fight N` fallback are unchanged.

**Corpus (184 fights).** `encounter.facts` now also compares the EI-spelled fight name:
`fightName` 184/184 and `durationMs` 184/184, so every label and bucket count is unchanged. No other
check moved.

**Left for Step N.** `labelUtils.resolveMapName`'s `fightName` and `dashboardUtils`' `durationMS`
fallbacks (reached only without a native report), and `frameKey.isFrameEligibleLog`, which also
checks EI `players[]`.

### Follow-up 24 — Step N plumbing from native (2026-12-05)

The main-process plumbing that lists, counts and gates a parsed log reads `details.native` first.
Each helper keeps its EI reading, which is now reached only by an imported EI JSON file (no native
report).

- `buildDashboardSummaryFromDetails`: counts, deaths and win/loss from the shared
  `getFightSquadCount`, `getFightEnemyCount`, `getFightDownsDeaths` and `getFightOutcome`, the same
  helpers the fight breakdown and commander stats use.
- `buildManifestEntry`: squad and non-squad counts from the same helpers.
- `getDetailsPlayerCount` (new): EI's `players.length` as native squad plus pug entities
  (`getFightPlayerRowCount`). `hasUsableFightDetails`, the three `playerCount`s in `index.ts`, and
  the manifest use it. The upload listener logs the `playerCount` main already sends.
- `access.recorderIdentities`: the recorder is looked up among the native squad and pug entities
  (`character`, `account`, `guild_id`).
- `frameKey.isFrameEligibleLog`: the roster and name gates read `hasNativeSquad` and
  `getEncounterEiFightName`.
- `index.ts`'s main-process fight label reads `getEncounterEiFightName`.
- The parser's header-fact projection is split out of `applyEiCompatShims` as
  `applyNativeHeaderFacts`. It now also fills `fightName`, `durationMS` and `success` from the native
  encounter when the EI copy did not supply them. `success` follows axilog's EI writer
  (`encounter.success.unwrap_or(true)`): only a PvE encounter has a flag, and a WvW fight counts as
  successful. It decides `isWin` in a fight with no downs or deaths. Without the default, 2 of the
  first 10 corpus fights flipped to a loss.

**Corpus (184 fights).** New checks `stepN.*` compare each helper on the EI side (the details
without `native`) against the native side (`native` alone plus `applyNativeHeaderFacts`, i.e. the
details once axilog stops emitting the EI copy): `stepN.dashboardSummary` 1288/1288,
`stepN.manifest` 1840/1840, `stepN.gates` 920/920 (usable gate, player count, frame eligibility,
recorder identity, squad guilds). No other check moved.

**Tests.** `src/main/__tests__/stepNPlumbing.test.ts` runs the same comparison on the anonymized
fixture, and covers the header-fact defaults and the native recorder lookup.

**Left for Step N.** `skillNameCache` still learns from `skillMap`/`buffMap` alongside the native
catalogs (harmless when absent); pruning, `shareReplayStrip` and the aggregation worker prune EI
`players`/`targets` when present. None of these needs a change for axilog to stop emitting the
copy.

### Follow-up 25 — AxiBridge requests native output only (2026-12-05)

`parseDetailsWithNative` asks axilog's `parse` for `outputs: ['native']` and returns the carry set
alone as the details (`{ native }`). The parser shim then projects the header facts
(`applyNativeHeaderFacts`, follow-up 24). axilog itself is unchanged: its EI writer stays, and
AxiBridge no longer calls it.

- **Fallbacks.** If `parse` throws or returns no native report, `parseFile` runs. A binding without
  `parse` uses `parseFile` alone. Only if the native parse fails both ways does `parseFileEi` run.
  That log is then read like an imported EI JSON file, through the EI fallbacks. A log neither can
  read fails, as before.
- **Staleness checks.** Main's cached-replay check (`combatReplayMetaData`) and the renderer's
  hydration check (`damageModMap`) both test EI fields that a native parse lacks, so they now apply
  only to details without `native`. Otherwise every native cache hit would look stale.
- **Legacy logs.** `.zevtc` (arcdps and axidps) and paired `.axlog` are read exactly as before.
  Cached details from earlier versions (EI plus native) still read the same: every reader prefers
  `native`. Imported EI JSON and dps.report details keep the EI fallbacks. A saved log with no
  native report is still healed by the coverage banner's Re-parse and the Settings history
  re-parse. An automatic re-parse on upgrade was not added: those two already cover it, and a
  forced whole-history parse at startup would cost every user CPU time for logs most of them never
  reopen.
- **Corpus oracle.** The app's parse no longer returns the EI document, so the oracle now runs
  axilog's EI writer on the same input and joins it to the app's native details. Every check
  compares what it did before. New `stepN.aggregate` runs the whole stats aggregation
  (`computeStatsSync`, after main's condition metrics and pruning) on today's combined details and
  on native alone, and compares every top-level section by digest. A control run against the
  EI-only details matched only 76 of 198 sections, so the check is sensitive.

**Corpus (184 fights), native-only parse.** Every check is unchanged. The only non-allowlisted
mismatches are still `conditions.outgoing.raw` and `conditions.incoming.raw`. `stepN.aggregate`
18216/18216, `stepN.dashboardSummary` 1288/1288, `stepN.manifest` 1840/1840, `stepN.gates` 920/920.
All 184 fights parsed. Parse time over the corpus went from 62.6 s to 37.2 s (median 81 ms to
43 ms per fight). That is two oracle runs on one machine, so it is indicative, not a benchmark.

**Tests.** `axilogDetailsParse.test.ts` pins the native-only request and the fallback order.
`axilogParser.test.ts`'s real-parse block now asserts native-only details with the header facts
projected. Its tests of the EI document's content (player rows, maps, the per-target split, icon
backfill) were removed: AxiBridge no longer reads that document, and axilog's tests cover its
writer. `stepNPlumbing.test.ts` takes its EI side from `parseFileEi` directly.

### Follow-up 20 — Discord "Distance to Tag" leaves the commander out (2026-12-05)

Owner decision: the commander is left out of the Distance to Tag board. Their distance to their own
tag is always about zero, so the row only pushed a real squad member off the list. The old filter
tested `isCommander`, which no roster row carries, so it never excluded anyone. The filter now
tests `hasEntityCommanderTag` on the player's native entity, the same commander test the rest of
the app uses.

The native board is therefore EI's rows minus the commanders, by design. The corpus check
`unit10.excluded.tagCommander` lists how often that differs from EI (5 of 368 boards, in 5 of 184
corpus fights; every strict unit 10 check still matches on all 184) and is allowlisted with this
note; `unit10Discord.oracle.test.ts` asserts the native board equals EI's rows with the commanders
removed.

### Follow-up 18 — "Allies Revived" counts real revives (2026-12-05)

Owner decision: "Allies Revived" counts revives, meaning downed squad members picked back up by another player,
by hand or with a revive skill. The Fight Breakdown column and the fight-diff metric now read
`countAllyRevives` (bridge-metrics `reviveDerivation.ts`): the hand plus revive-skill recoveries,
attributed exactly as the Revives page attributes them. EI's value was `statsAll[0].saved`, the
aftercast-save count, which is not a revive count and was 0 in every corpus fight.

The corpus check `fu18.alliesRevived` holds both readers strictly to the Revives page's own count
(368 of 368 values across all 184 corpus fights). `unit8c.excluded.alliesRevived` stays allowlisted
with this note, since the EI value is no longer the reference.

### Follow-up 21 — enemy teams by team id (2026-12-05)

axilog 1.26.0 adds `team_id` to each entity: the raw arcdps team id, present even when the WvW
team table cannot colour it. The Discord split-by-team embed and the log card now group enemies by
`team_id` first and fall back to the colour only for older `.axlog` files without it. Fights whose
enemy teams have no colour used to collapse into the combined summary; they now show one field per
team, as Elite Insights does. When several teams are uncoloured the Discord fields are numbered
("Unknown 1 team:", "Unknown 2 team:", ...) so they stay apart.

The corpus "EI" side is axilog's frozen EI writer, which derives `teamID` from the colour and so
puts every uncoloured enemy into one "Unknown team". Those 11 fights stay in
`unit10.excluded.unknownTeam` with a note that native's split is the correct one. Every other fight
matches strictly: `unit10.teamSplit` 1390 of 1390 values across all 184 corpus fights.

## 6. Test evidence

`src/main/__tests__/axilogParser.test.ts` — **36 tests**:

- **Backend selection** (3) — the shipped default is `'elite-insights'` (the assertion is the gate:
  flipping `DEFAULT_PARSER_BACKEND` has to be a deliberate, visible edit in the test too); an exact
  `'axilog'` is honoured; and everything else coerces to the default. The coercion case walks
  mis-cased and whitespace-padded spellings of *both* ids plus non-strings, so it keeps its
  discriminating power whichever way the default points.
- **Settings mapping** (4), **derived scalars** (10), **EI-shape shims** (5), **manager** (3) —
  unchanged from the first cutover.
- **Real-parse integration** (10, was 8) — parses the anonymized WvW fixture through
  `AxilogManager.parseLog` and asserts a `parseLog`-shaped payload satisfying
  `hasUsableFightDetails`; every flag-gated block present; finite, sane `distToCom`/`stackDist` for
  all 42 squad players; survival of `pruneDetailsForStats` in both retention modes; a dashboard
  summary with a non-null `isWin`. Three are new:
  - *the per-target split is taken, not the fallback* — pins §4.2, including that the split total is
    strictly below the `statsAll` total, so a regression to the high-biased path fails loudly;
  - *every MEIGAP/MEIGAP2 block is present* — one assertion per gap the original audit called
    blocking, so a silent upstream regression becomes a test failure rather than a blank panel;
  - *the documented residuals are still absent* — the inverse pin. It did exactly its job on the
    0.3.2 bump: `wasted`, `saved` and `targets[].profession` started landing, the test went red, and
    this report was updated rather than quietly going stale. Those three moved to a positive
    assertion (*the three residuals axilog 0.3.2 closed*, which checks populated values rather than
    field presence); the pin now covers `display_name`, skill icons, buff classification and the
    seven `statsTargets` fields of §4.1 — the last of these because faking them from a near-miss
    field (`connectedDirectDmg` for `directDmg`) is the tempting wrong fix.

  Two more are new with 0.3.2:
  - *the enemy roster is free of squad-side minions* — every `targets[]` entry is an `enemyPlayer`,
    pinning §1.6's fix so a regression to enumerating pets as enemies fails here rather than
    silently re-inflating enemy downs and polluting mitigation;
  - *the per-target arrays stay index-aligned* — `statsTargets.length` and `targetDamageDist.length`
    both equal `targets.length` for every player. These are positional indexes, so a roster change
    that moved one and not the others would misattribute every per-target read rather than blank it.

`src/renderer/__tests__/SettingsView.test.tsx` — **7 tests** for the Parse Engine card: it reflects
the persisted backend (which is deliberately *not* the shipped default in the base mock, so the card
is pinned to showing the store rather than the build), persists a switch over `setParserBackend` and
updates the selection, does not re-send IPC when the already-selected engine is clicked, disables
axilog with an explanation when the native binding is unavailable (and refuses to send), renders the
shipped default when the host exposes no parser API at all (the web build), and adopts a
`parser:backend-changed` broadcast. That last case doubles as the drift guard for
`SHIPPED_DEFAULT_BACKEND`: it asserts against the imported `DEFAULT_PARSER_BACKEND` rather than a
literal, so flipping the default without updating the renderer mirror fails there.

`src/renderer/__tests__/App.firstTimeExperience.test.tsx` — the walkthrough's step 4 copy is pinned
default-neutral: it sells local parsing, says the parse engine is set up automatically (true under
either default — EI is auto-installed, axilog ships with the app) and names both engines without
claiming either is the current one. An owner flip needs no copy change.

`src/main/__tests__/detailsProcessing.test.ts` — the 6 existing tests pinning both sides of the
enemy-downs fallback are unchanged and still green. They now guard a path axilog no longer takes,
which is exactly what they were written for.

**The fixture is committed, and the real-parse block now runs in CI.** `test-fixtures/axilog/
wvw-small.anon.zevtc` sits behind a narrow, owner-authorized negation of the blanket `*.zevtc` PII
guard (`!test-fixtures/axilog/*.anon.zevtc` — scoped to that directory and requiring `.anon.` in the
name, so a raw capture dropped there is still ignored). It was verified PII-free before commit: 42
players, every `character_name` an `Anon<N>` placeholder, every `account` and `recordedBy`
`:Anon<N>.<digits>`, all 32 `enemyPlayer` targets likewise, every `guildID` zeroed, the remaining
targets GW2 NPC/pet names, and a raw `strings` scan of the inner `.evtc` turning up no
account-shaped token other than `Anon<N>.<digits>`.

Resolution is unchanged — `$AXILOG_FIXTURE`, then `test-fixtures/axilog/`, then a sibling axilog
checkout — but candidate 2 now always hits. A separate always-on test asserts the committed path
exists, so a deleted or re-ignored fixture fails loudly instead of turning the integration block
into a green no-op. The `describe.runIf` guard stays for the *native binding*, which really can be
absent on a platform npm ships no prebuilt binary for.

Gates:

- `npm run typecheck` — clean.
- `npm run test:unit` — all green.
- No release, build or packaging configuration was touched.

---

## 7. Follow-ups

1. **~~Qualify per-skill "Down Contribution" in the UI.~~ RESOLVED — owner decision (2026-08-10): no qualifier.** The arcdps-methodology number is this product's own, intentional definition of down contribution (axilog's founding differentiator), not an EI reproduction, and it stays unlabelled by design. Original rationale kept below for the record. §2.1: the number is arcdps methodology under
   EI's field name, matching EI on ~114 of 344 shared skills. The All Damage, Player Breakdown, Spike
   Damage and Top Skills surfaces all display or rank by it unqualified. A tooltip naming the
   methodology costs nothing and stops the app making a claim it does not honour. This is the highest
   -value item on the list precisely because nothing looks broken.
2. **~~Close the `statsTargets` field-subset gap.~~ RESOLVED (axilog 0.3.4, §4.1).** axilog fills
   the per-target stat set for all 15 columns; the interim `statsAll[0]` fallback and its
   per-target-filter boundary caveat are both gone.
3. **~~Decide the fixture question.~~ RESOLVED — owner-authorized (2026-08-10): committed.**
   `test-fixtures/axilog/wvw-small.anon.zevtc` is in-tree behind
   `!test-fixtures/axilog/*.anon.zevtc`, verified PII-free first, and the real-parse block now runs
   in CI instead of skipping. See §6.
4. **~~Ask axilog to emit `distToCom`/`stackDist` directly~~ RESOLVED (unit 3, axilog 0.3.5).** axilog emits both in-core in world inches, from real commander segments; `deriveDistanceScalars` is deleted. Original text: **Ask axilog to emit `distToCom`/`stackDist` directly** — or a commander-segment timeline. §5's
   3.7 % / 4.3 % mean error is dominated by the single-track commander approximation. Emitting the
   scalars from the engine deletes `deriveDistanceScalars` outright.
5. **~~Ask axilog for `wasted` boon generation.~~ RESOLVED in 0.3.2** (§1.6). Still open from this
   item: a **log-start timestamp**, which would replace the `.zevtc`-mtime inference in
   `applyEiCompatShims`, wrong for a copied or restored file (small blast radius: only consulted
   after `uploadTime`).
6. **`minMitigation` roster-shape sensitivity** (§2.2). Either have axilog expose a true per-skill
   global minimum, or compute the column from a min-of-mins rather than a mean-of-mins in
   `resolveGlobalEnemyStats`. The second is a one-line change in axibridge and is probably the right
   answer; it needs a decision on what the column is meant to mean.
7. **~~Enemy profession~~ and skill/buff icons** (§4.3) — enemy profession **resolved in 0.3.2**
   (§1.6). Skill and buff icons still need a GW2 skill database axilog does not carry. Lowest
   priority: cosmetic, with working fallbacks.
8. **~~`dashboardMetrics.getPlayerStrips` feeds EI `support[0].boonStripsTime` (seconds) as ms~~ RESOLVED for the aggregator in unit 8a** (native `computeEntityStrips` feeds ms; the EI function is unchanged for its remaining callers) — the
   same bug unit 6 fixed for incoming strips (§5, Unit 6). Only the non-default `duration`/`tiered`
   methods are affected. Still open for the EI function's remaining callers, `computeFightDiffMode`
   (unit 4/6 surface) and `discord.ts` (unit 10).
9. **`computeSquadHealing`/`computeSquadBarrier` sum all allies, not the squad.** 9.6 % of the
   fixture's healing (80,366 of 838,003) goes to `friendly_player` rows. `computeFightBreakdown`'s
   old "squad-scoped" comment on `squadBarrierGenerated` was wrong (now corrected; numbers unchanged).
   Decide with unit 8 whether the metric should be squad-only.
10. **`HealEffectivenessFight` cannot distinguish "healing addon absent" from "healed zero".** Add a
    coverage flag when the report shape is next revised.
11. **Regenerate `test-fixtures/native/*.json`** (needs the raw `testdata/` logs, not in this
    worktree) so the frame tests carry `blocks.support`/`healing`/`defenses` and stop comparing empty
    to empty for those slices.
12. **Special-buff output tables have no source** (unit 7 F3): EI carries no `statesPerSource` for
    non-boon buffs on any axilog parse, and `blocks.squad_buffs` has no per-source states. Needs an
    axilog addition if the output view is wanted; until then `rowsOutput` is always empty.
13. **Unit 4 per-target NPC rows** (unit 7 F4): `getEntitySkillRows({ perTarget: true })` sums `npc`
    targets as well as `enemy_player` ones, while EI `targetDamageDist` covered enemy players only
    (383/383 filtered vs 165/383 unfiltered), so `computeAllDamageData`'s per-skill strike rows may
    include NPC-target damage. **Fixed in #90** (`curatedTargetPredicate`: enemy players only, every
    target when a log has none). Unit 7's breakdown reader keeps its own equivalent filter
    (`isEnemyPlayer` + `logHasEnemyTargetRows`); folding it onto the shared predicate is optional cleanup.
14. **`src/shared/movementData.ts` still reads EI `rotation`/`skillIcons`** for replay cast marks — not
    in the spec's unit table; migrate with the replay surfaces.
15. **Regenerate `test-fixtures/native/*.json`** (extends 11) so the frame tests also carry
    `blocks.rotation` and `blocks.squad_buffs`.
16. **~~Finish unit 8a~~ RESOLVED in unit 8c.** **Finish unit 8a** — the rest of `computePlayerAggregation.ts` (fight-level aggregates, the global
    skill damage maps, mitigation, the roster iteration and identity); see "What remains of unit 8a"
    under §5, Unit 8a. The `test-fixtures/native` regeneration (11/15) should also carry
    `blocks.minions`, `damage_mods.by_entity` and `self_effects`.
17. **~~Finish the fight-outcome consolidation~~ RESOLVED in unit 8c.** **Finish the fight-outcome consolidation** — `computeFightDiffMode.ts` and
    `computeTimelineAndMapData.ts` still keep private EI `getFightDownsDeaths`/`getFightOutcome`
    copies; point them at the shared native helpers (unit 8b).
18. ~~**Decide the fight-diff "Allies Revived (Players)" metric**~~ Done: it counts real revives
    (owner decision; see "Follow-up 18").
19. **Migrate the remaining EI readers** listed under §5, Unit 8c, owner by owner, before the EI JSON
    can be dropped.
20. ~~**Decide the Discord "Distance to Tag" commander filter**~~ Done: the commander is left out
    (owner decision; see "Follow-up 20").
21. ~~**Ask axilog for each entity's team id**~~ Done in axilog 1.26.0 (see "Follow-up 21").
22. ~~**Ask axilog to close enemy dead intervals at a despawn / the end of the log.**~~ Done in
    axilog 1.25.0; Commander `kills` reads native (see "Follow-up 22").
23. ~~**Move the zone/duration label chain to native** in the twelve aggregator modules listed under
    unit 11d (`details.fightName || log.fightName`, `details.durationMS`) together with the
    frame-label seed's `fullLabel` chain. Values are identical natively; it is the last EI read in
    the migrated modules.~~ Done (see "Follow-up 23").
