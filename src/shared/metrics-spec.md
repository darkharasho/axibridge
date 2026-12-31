# Combat Metrics Spec

This document describes the project-defined combat metrics used in the UI,
Discord summaries, and aggregate stats. The intent is to define the metrics
independently from any third-party implementation while staying consistent
with EI JSON inputs. It also records the exact fields and aggregation rules
so the stats dashboard, Discord, and cards produce identical values.

Spec version: `v5` (see `packages/bridge-metrics/src/metrics-methods.json`).

## Input Contract (EI JSON)

All metrics are derived from the EI JSON payload produced by dps.report. The
minimum fields consumed are:

- `players[*].dpsAll[0].damage`, `players[*].dpsAll[0].dps`, `players[*].dpsAll[0].breakbarDamage`
- `players[*].defenses[0].damageTaken`, `deadCount`, `downCount`,
  `missedCount`, `blockedCount`, `evadedCount`, `dodgeCount`,
  `receivedCrowdControl`, `receivedCrowdControlDuration`,
  `boonStrips`, `boonStripsTime`
- `players[*].minions[*].totalDamageTakenDist[0][*].totalDamage` (fallback:
  `damageTaken`) for minion incoming damage totals
- `players[*].support[0].condiCleanse`, `condiCleanseSelf`, `boonStrips`,
  `boonStripsTime`, `resurrects`
- `players[*].statsAll[0].stackDist`, `players[*].statsAll[0].distToCom`
- `players[*].statsTargets[*][0].downContribution`, `killed`, `downed`,
  `againstDownedCount`
- `players[*].extHealingStats.outgoingHealingAllies`
- `players[*].extBarrierStats.outgoingBarrierAllies`
- `players[*].totalDamageDist`, `players[*].targetDamageDist`, `players[*].totalDamageTaken`
- `players[*].damage1S`, `players[*].targetDamage1S`,
  `players[*].powerDamageTaken1S`, `players[*].targetPowerDamage1S`
- `players[*].activeTimes`
- `players[*].rotation`
- `players[*].buffUptimes`
- `players[*].selfBuffs`, `players[*].groupBuffs`, `players[*].squadBuffs`
- `players[*].selfBuffsActive`, `players[*].groupBuffsActive`, `players[*].squadBuffsActive`
- `players[*].group`
- `buffMap`, `skillMap`, and `durationMS` for stability generation, boon output/uptime, and skill labeling
- `targets[*].buffs[*].statesPerSource` when available for condition application counts
- `details.fightName`, `details.uploadTime` (or `details.timeStartStd` / `details.timeStart` fallback),
  `details.zone`/`mapName`/`map`/`location`, `details.success`,
  `details.targets`, `details.durationMS`
- `targets[*].totalDamageDist`, `targets[*].powerDamage1S`, `targets[*].damage1S`,
  `targets[*].enemyPlayer`, `targets[*].isFake`, `targets[*].profession`

If any of these are missing, the metric falls back to `0` as defined below.

## Crowd Control & Strips Methodology

The app supports three user-selectable methodologies (default: `count`),
configured in `packages/bridge-metrics/src/metrics-methods.json`:

1. **Count Events** (`count`)  
   Uses EI summary counts for CC/strips. Best for stable, comparable totals.

2. **Duration (Seconds)** (`duration`)  
   Uses EI summary durations (converted to seconds). Best for impact-weighted
   totals, but units are time not event counts.

3. **Tiered Impact** (`tiered`)  
   Uses average duration per event to apply tiered weights. Best for balancing
   short vs long control with a simple, configurable heuristic.

These methodologies apply to:
- Outgoing CC totals
- Incoming CC totals
- Incoming strips totals

## Outgoing Crowd Control

For each player:
- `count`: `statsAll[0].appliedCrowdControl`
- `duration`: `statsAll[0].appliedCrowdControlDuration / 1000`
- `tiered`: `appliedCrowdControl * tierWeight(avgDurationMs)`

Implementation: `src/shared/combatMetrics.ts` (computeOutgoingCrowdControl).

## Incoming Strips and Crowd Control

For each player:
- Incoming CC uses `defenses[0].receivedCrowdControl` and
  `defenses[0].receivedCrowdControlDuration`.
- Incoming strips use `defenses[0].boonStrips` and `defenses[0].boonStripsTime`.

Method application is the same as outgoing CC (count/duration/tiered).

Implementation: `src/shared/combatMetrics.ts` (computeIncomingDisruptions).

## Cleanses

`cleanses = support[0].condiCleanse + support[0].condiCleanseSelf`.

Implementation: `src/shared/dashboardMetrics.ts` (getPlayerCleanses).

UI note: the Support table's cleanse-scope toggle picks one of three totals:

- **Squad** — `condiCleanse` only.
- **All** — `condiCleanse + condiCleanseSelf` (EI parity).
- **arcdps** — what the in-game meter shows. Not an adjustment on top of EI:
  axilog counts this with a transcription of the meter's own source, and the
  displayed total is the sum of all three of its buckets,
  `condiCleanseArcdps + condiCleanseArcdpsOnMinion + condiCleanseArcdpsByMinion`
  (base, "vs npcs", "from npcs"). Older logs answer it the legacy way, EI parity
  plus `condiCleanseMinions`, which gets the population right but not arcdps'
  exclusions and reads a few percent high.

  The `ByMinion` bucket is cleanses performed **by** the player's own pet or
  minion. Omitting it matches every profession except druid, whose pet cleanses
  in volume — a cleanse gap confined to one profession is a minion-population
  gap, not a methodology gap.

Discord and top summaries use **arcdps** (`getPlayerCleansesArcdps`).

## Strips

`strips` uses the configured methodology:
- `count`: `support[0].boonStrips`
- `duration`: `support[0].boonStripsTime / 1000`
- `tiered`: `boonStrips * tierWeight(avgDurationMs)`

Implementation: `src/shared/dashboardMetrics.ts` (getPlayerStrips).

## CC Applied (timeline)

Outgoing crowd control applied by a player, bucketed per second by axilog
and summed to 5s buckets for display. Folded from the same `is_cc`
predicate as the whole-fight CC scalar, including pet and minion CC
credited to the owning player, so a player's buckets sum exactly to that
player's whole-fight CC total.

Outgoing only. The incoming direction is a separate lane with different
counting rules — see "CC Taken (timeline)" below.

Requires **Include Timeline Arrays** enabled at parse time (Settings →
Analysis). Absent is not zero: an all-zero grid can mean the option was
off, the log was parsed before axilog 1.8.0, or a genuinely quiet fight —
only the last one is real data.

Implementation: `src/renderer/stats/computeControlTimeline.ts`
(ingestLogControlTimeline), reading `cc_applied` via
`@axiapps/bridge-metrics` `readEntitySeries`.

**Known upstream discrepancy:** the squad-level `cc_applied` lane (read via
`readSquadSeries`, used by the replay CC sub-lane) and the sum of the
per-entity `cc_applied` lanes (used by this section) can disagree by a
small amount on the same fight — e.g. fixture `20260117-180135` sums to 33
squad-side vs. 34 per-entity, with EI's `appliedCrowdControl` agreeing with
the per-entity total (34). This is an axilog-side nuance in how the two
lanes are aggregated upstream, not introduced by AxiBridge, and is not
expected to be fixed here — noted so the CC Timeline section and the replay
CC lane occasionally disagreeing by 1 on a total is not mistaken for a bug
in either surface.

## CC Taken (timeline)

Crowd control landed ON a player, bucketed per second by axilog and summed
to 5s buckets for display. The per-second decomposition of the
`received_cc_count` scalar (see "Incoming Strips and Crowd Control" above),
so a player's buckets sum exactly to that player's whole-fight incoming CC.

**Not the mirror of CC Applied.** Summing `cc_taken` across the squad does
NOT give the same number as summing `cc_applied` across the squad, and the
gap is upstream in GW2EI's own definitions, not an AxiBridge or axilog bug.
Two asymmetries, both reproduced deliberately:

- **No source filter.** Outgoing CC counts only what the squad applied;
  incoming CC counts every control effect landed on a squad member whatever
  applied it, including enemy players, NPCs and environmental sources.
- **No pet/minion fold.** Outgoing CC credits a pet's or minion's CC to the
  owning player; incoming CC does not fold minion-inflicted CC anywhere.

Consequently squad `cc_taken` exceeds squad `cc_applied` on any fight with
enemies in it, which is every fight. The two are separate measures that
happen to share a unit, not two views of one number.

Requires **Include Timeline Arrays** enabled at parse time (Settings →
Analysis). Absent is not zero: an all-zero grid can mean the option was
off, the log was parsed before **axilog 1.9.0** — one release later than
the other three lanes, so a log can carry every lane but this one — or a
genuinely quiet fight; only the last one is real data. This is why
`ControlFightData` carries `ccInRecorded` separately from `recorded`.

Surfaced as the **Incoming CC** heatmap overlay behind the Boon Uptime and
Boon Timeline drilldown charts, alongside Incoming Damage and Incoming
Strips, and as the **CC taken lane** on the replay's synced timeline.

**The replay lanes are not equally available.** axilog carries no
squad-level incoming series: `blocks.series.squad` has exactly four lanes
(`damage`, `cc_applied`, `downs`, `strips`), and `cc_taken`/`strips_taken`
exist only under `by_entity`. The squad block is computed unconditionally
while `by_entity` is gated on `timeseries` (Include Timeline Arrays), so
the replay's outgoing lanes are present on any 1.8.0+ report while the
incoming pair — folded from the roster by `readSquadSumOfEntitySeries` —
goes absent whenever that option is off. A fight routinely draws a full CC
lane and a "CC taken not recorded" marker, which is why the four lanes are
gated on their own series rather than on a shared flag.

axilog's squad block is not a drop-in for the incoming pair even if it
gained one: its squad lanes cover every friendly player on the recorder's
team, while these are summed over squad members only (on the 184-fight
corpus the two rosters differ in 72 fights).

On the timeline each measure draws outgoing above and incoming below one
shared zero line, normalized independently. Independent scaling is
required, not cosmetic: the two asymmetries above make incoming CC read
much higher, and a shared axis would flatten the outgoing lane against it. Each measure is labelled on its own zero line (`CC ▲out ▼in`,
`Strips ▲out ▼in`), and the Layers panel carries the matching legend
plus the scaling caveat — without it a taller bar below the line reads as
"more happened", which it does not mean.

The same `by_entity` fold also feeds the replay canvas. `ccTakenEvents`
keeps the per-member attribution the squad sum discards, as a sparse
`{timeMs, memberKey, count}` list (non-zero buckets only — incoming CC is
bursty, and `replayFights` is already the largest part of a published
report). The **CC taken marks** layer rings the players who took CC in the
current second, weighted by count, drawn as a ring around the member's own
icon at the playhead so the two stay together while the squad moves. Off by
default: a squad bomb lands on most of the roster at once. When the layer is
on and the fight carries no lane at all (`ccTakenEvents` is `null`), the map
says so on a chip rather than drawing nothing — an empty map is otherwise
indistinguishable from a fight where no CC landed.

Implementation: `src/renderer/stats/computeControlTimeline.ts`
(ingestLogControlTimeline / resolveIncomingCc), reading `cc_taken` via
`@axiapps/bridge-metrics` `readEntitySeries`; the replay lanes come from
`incrementalAggregation.ts` (buildReplayFightPayload) and render in
`src/renderer/stats/map/SyncedTimeline.tsx`.

## Boon Strips (timeline)

Boon removals over time, in either direction:

- **Outgoing** — boons this player removed from enemies. Credited to the
  REMOVER, counted at the boon-removal event, one per boon removed. Sums to
  the outgoing `Strips` total (count methodology).
- **Incoming** — boons enemies removed from this player. Sums to the
  `Boon Strips Taken` total shown in the Stab Performance strips-taken
  overlay.

Both directions count removal events on the twelve boons only, never
conditions — condition removal is `Cleanses`, a separate metric (see
above).

Requires **Include Timeline Arrays** enabled at parse time (Settings →
Analysis). Absent is not zero: an all-zero grid can mean the option was
off, the log was parsed before axilog 1.8.0, or a genuinely quiet fight —
only the last one is real data.

Implementation: `src/renderer/stats/computeControlTimeline.ts`
(ingestLogControlTimeline), reading `strips` / `strips_taken` via
`@axiapps/bridge-metrics` `readEntitySeries`.

## Down Contribution

Down contribution is read from EI output; AxiBridge does not compute it.
Source order:

1. `statsAll[0].downContribution` — preferred, authoritative total.
   `statsTargets` only covers individually-tracked targets and under-reports
   when damage goes to aggregate/unnamed targets.
2. `totalDamageDist[*][*].downContribution` — fallback; covers all targets,
   including the aggregate "Enemy Players" target common in WvW.
3. `statsTargets[*][0].downContribution` summed across targets — last resort.

Implementation: `@axiapps/bridge-metrics` `combatMetrics.ts`
(computeDownContribution), re-exported via `src/shared/combatMetrics.ts`.

### Definitional gap vs the arcdps live meter

EI's definition is narrower than what the in-game arcdps meter tracks, so
AxiBridge/EI values read systematically lower than what players see in game.
This is definitional, not a bug — do not "fix" computeDownContribution to
chase arcdps numbers.

- Window: EI counts a hit only if the victim's last health update reads
  ≤ 90%, they are not already downed, and they down before the next health
  update above 90% (`IsDownedBeforeNext90` in EI). The live meter's window
  is wider.
- Burst edge: hits landing while the victim still reads > 90% contribute
  nothing in EI — a one-shot down from full HP scores 0 down contribution.
- Pets/minions: EI excludes minion damage entirely (actor-only gate in EI's
  `OffensiveStatistics.cs`); the in-game meter includes it.
- Downstate: EI never counts hits while the victim is downed.

Exact parity with the meter is not reconstructible from modern logs: arcdps
retired the `Last90BeforeDown` evtc event at build 20240529 (see EI's
`ArcDPSBuilds`), so EI derives the window from periodic health-update
events. EI also emits crowd-control and boon-strip down contribution fields
(`appliedCrowdControlDownContribution`, `boonStripDownContribution`) under
the same ≤ 90% rule; AxiBridge does not currently surface them.

## Squad Barrier and Squad Healing

Squad barrier and healing sum all phases of `extBarrierStats.outgoingBarrierAllies`
and `extHealingStats.outgoingHealingAllies` respectively.

Implementation: `src/shared/combatMetrics.ts` (computeSquadBarrier, computeSquadHealing).

## Healing Breakdown (Per-Skill)

Per-player, per-skill healing and barrier totals aggregated across all selected fights.

### Source Fields

- `players[*].extHealingStats.totalHealingDist[0]` — per-skill healing distribution (phase 0)
- `players[*].extBarrierStats.totalBarrierDist[0]` — per-skill barrier distribution (phase 0)

### Entry Fields

Each entry contains: `id` (skill ID), `totalHealing`/`totalBarrier`, `hits`, `max`. (`min` is available in the EI JSON but not tracked in aggregation.)

### Aggregation

For each player across all logs:
- **total**: summed across fights
- **hits**: summed across fights
- **max**: global maximum single hit across all fights
- **avg**: derived at render time as total / hits
- **pct**: derived at render time as skill total / player grand total

### Implementation

- Aggregation: `src/renderer/stats/computePlayerAggregation.ts`
- Finalization: `src/renderer/stats/computeSpecialTables.ts`
- Types: `src/renderer/stats/statsTypes.ts` (PlayerHealingSkillEntry, PlayerHealingBreakdown)
- UI: `src/renderer/stats/sections/HealingBreakdownSection.tsx`

## Stability Generation

Stability generation uses the EI buff data via `getPlayerBoonGenerationMs`
and writes `player.stabGeneration` in seconds.

Implementation: `src/shared/combatMetrics.ts` (applySquadStabilityGeneration).

## Damage and DPS

`damage = dpsAll[0].damage`  
`dps = dpsAll[0].dps`

Implementation: `src/shared/dashboardMetrics.ts` (getPlayerDamage, getPlayerDps).

## Breakbar Damage

`breakbarDamage = dpsAll[0].breakbarDamage`.

Implementation: `src/shared/dashboardMetrics.ts` (getPlayerBreakbarDamage).

## Incoming Damage (Taken)

`damageTaken = defenses[0].damageTaken`.

Implementation: `src/shared/dashboardMetrics.ts` (getPlayerDamageTaken).

Incoming damage per skill (incoming damage distribution) is derived from
`players[*].totalDamageTaken[*]` entries and summed across players for the
squad view. This total can be large for siege skills because it aggregates
all hits and all players (and across multiple logs when viewing aggregates).

## Damage Mitigation (Player + Minion)

Damage mitigation is an **estimate** of avoided damage based on enemy skill
damage averages and avoidance events (block/evade/miss/invuln/interrupted).
It is intended for relative comparisons between players/minions and logs, not
as a literal “damage prevented” total.

### Inputs Used

Per-log data sources:

- Enemy damage distribution: `targets[*].totalDamageDist[0]`
- Player avoided events: `players[*].totalDamageTaken[0]`
- Minion avoided events: `players[*].minions[*].totalDamageTakenDist[0]`
- Skill names: `skillMap` / `buffMap` (for UI labels only)

### Enemy Skill Damage Averages

For each skill id across **all logs in the aggregation**:

1. Gather `totalDamage` and `connectedHits` from every target’s
   `totalDamageDist[0]` entry with the same `id`.
2. Compute:
   - `avgDamage = sum(totalDamage) / sum(connectedHits)`
   - `minDamage = average(entry.min over all occurrences)`

These averages are computed **once for the aggregation window** and used for
all player/minion mitigation calculations.

### Avoided Damage Per Skill (Formula)

For a given skill id `S` with enemy averages `avgDamage` and `minDamage`:

```
avoidCount = blocked + evaded + missed + invulned + interrupted
avoidDamage = (glanced * avgDamage / 2) + (avoidCount * avgDamage)
minAvoidDamage = (glanced * minDamage / 2) + (avoidCount * minDamage)
```

Notes:
- `glanced` is treated as half damage.
- If `connectedHits` for the enemy skill is `0`, the skill is excluded from
  mitigation totals (both avoid and min avoid).

### Player Mitigation Aggregation

For each player (account key):

1. Sum avoidance counts **per skill id** across all logs:
   - `hits`, `blocked`, `evaded`, `glanced`, `missed`, `invulned`, `interrupted`.
2. For each skill id, compute `avoidDamage` / `minAvoidDamage` using the global
   enemy averages (above).
3. **Include only skills with `avoidDamage > 0`** in totals.
4. Totals are the sum of:
   - `totalHits` (from `hits`)
   - `blocked`, `evaded`, `glanced`, `missed`, `invulned`, `interrupted`
   - `totalMitigation` (sum of avoidDamage)
   - `minMitigation` (sum of minAvoidDamage)

### Minion Mitigation Aggregation

For each minion (player account + minion name):

1. Sum avoidance counts **per skill id** across all logs using
   `minion.totalDamageTakenDist[0]`.
2. Use the **same enemy averages** (from targets).
3. Compute totals using the same formula and inclusion rules as player
   mitigation.

Minion names are normalized by:
- Removing `"Juvenile "` prefix.
- Converting names containing `"UNKNOWN"` to `"Unknown"`.

### Field Mapping in UI

The Damage Mitigation table uses the following totals:

- `Total Hits` → summed `hits` for included skills
- `Evaded`, `Blocked`, `Glanced`, `Missed`, `Invulned`, `Interrupted`
- `Damage Mitigation` → `totalMitigation`
- `Min Damage Mitigation` → `minMitigation`

### Why This Diverges From Some External Tools

Some tools compute mitigation differently (e.g., per-log accumulation with
running averages, name-based skill bucketing, or repeated adding across logs).
This spec intentionally computes **one consistent estimate** across all logs
using **global enemy averages** and **per-skill cumulative counts**, which
avoids log-count bias.

### Known Limitations

- If a skill’s `connectedHits` is zero in targets data, mitigation for that
  skill is excluded.
- Some skills share names across different ids; we bucket by **skill id** to
  avoid collisions.
- Enemy damage averages are computed from `targets[*].totalDamageDist[0]` and
  can be skewed by target mix, fake targets, or atypical fights.

### How-To: Validate Against Raw EI JSON

1. Choose a player or minion and a specific skill id from:
   - `players[*].totalDamageTaken[0]` or `minions[*].totalDamageTakenDist[0]`.
2. Compute counts: `blocked`, `evaded`, `glanced`, `missed`, `invulned`,
   `interrupted`, `hits`.
3. Compute enemy averages from all logs’ `targets[*].totalDamageDist[0]` for
   the same skill id.
4. Apply the formula above and verify the per-skill avoided damage.
5. Sum over skills with `avoidDamage > 0` to confirm table totals.

### How-To: Debug Mismatches

1. Confirm the same log set is being aggregated.
2. Verify skill ids match (name collisions can hide differences).
3. Check if the target data includes the skill id with non-zero
   `connectedHits`.
4. Validate that minion names are normalized (`Juvenile` prefix removed).
5. Compare against a single skill id first, then widen to all skills.

### Discord Embed Variant

The Discord fight embed's optional "Damage Mitigation" top list runs the
same pipeline with a window of **one log** (that fight's own enemy skill
averages), player scope only. Values therefore match what the dashboard
would show for a single-fight aggregation of that log, not the multi-log
session numbers.

## Conditions (Outgoing + Incoming)

Outgoing condition totals are derived from `players[*].totalDamageDist[*]`
entries whose resolved skill name maps to a condition label (see
`CONDITION_NAME_MAP`). For each matching entry:

- `applications` uses `connectedHits` when available, otherwise falls back to
  `hits` (needed for non-damaging conditions like blind/slow/fear).
- `damage` uses `totalDamage`.

Totals are aggregated per player and across the squad. The UI can filter to a
single condition or show the all-conditions rollup.

Incoming condition totals are derived from `players[*].totalDamageTaken[*]`
entries whose resolved skill/buff ID maps to a condition. For each matching
entry:

- `applications` uses `hits`.
- `damage` uses `totalDamage`.

### Current Condition Labels (Normalization)

Condition detection normalizes skill/buff names to the following labels. Only
these are counted as conditions:

- Bleeding
- Burning
- Confusion
- Poison
- Torment
- Vulnerability
- Weakness
- Blind
- Cripple
- Chill
- Immobilize
- Slow
- Fear
- Taunt

Notes:
- The matcher lowercases and trims names, then maps variants like `crippled`
  → `Cripple` and `chilled` → `Chill`.
- If a skill/buff name does not normalize to one of the labels above, it is
  excluded from condition totals.

### Limitation (Hosted JSON)

Accurate application counts for non-damaging conditions (e.g., vulnerability,
weakness, blind, slow) require target buff state timelines
(`targets[*].buffs[*].statesPerSource`). If hosted JSON lacks this data (common
in older logs or trimmed outputs), the app falls back to damage distribution
(`totalDamageDist`) hit counts, which can significantly under-count
applications for those conditions.

### Condition Application Counting (States Per Source)

When `targets[*].buffs[*].statesPerSource` is available, the app computes two
separate application counts per condition:

- **Stack Delta Applications (`applicationsFromBuffs`)**  
  Counts the **sum of positive stack increases** across the states timeline.
  Example timeline: `0 → 1 → 3 → 2 → 5` contributes `+1 +2 +3 = 6`.  
  This aligns with the technical definition of “applications” as **stacks
  actually added**.

- **Active State Entries (`applicationsFromBuffsActive`)**  
  Counts **each non-zero state entry** (each time the state updates while the
  condition is active). This tracks **how often the buff state changed while
  active**, which often matches external tooling that counts active segments,
  but can **over-count** true applications for stacking conditions.

**Tradeoffs:**
- *Stack delta* is closer to “how many stacks were applied” but can be lower
  than tools that count refreshes/active entries.
- *Active entries* better match some log combiner views but can overstate
  application counts when stacks are refreshed without adding stacks.

## Deaths / Downs (Taken)

`deaths = defenses[0].deadCount`  
`downsTaken = defenses[0].downCount`

Implementation: `src/shared/dashboardMetrics.ts` (getPlayerDeaths, getPlayerDownsTaken).

## Dodges / Misses / Blocks / Evades (Taken)

`dodges = defenses[0].dodgeCount + vindicatorDeathDropCasts`  
`missed = defenses[0].missedCount`  

Vindicator's dodge is the "Death Drop" skill (id 62730). Its endurance cost
varies by trait (100 for Forerunner of Death, 50 for Saint of zu Heltzer — the
latter common on WvW heal builds), but each cast is exactly one dodge either way.
Elite Insights does not tally Death Drop in `defenses[0].dodgeCount` (it stays 0
for Vindicators), so we recover the count 1:1 from the player's rotation.

`blocked = defenses[0].blockedCount`  
`evaded = defenses[0].evadedCount`

Implementation: `src/shared/dashboardMetrics.ts`
(getPlayerDodges, getPlayerMissed, getPlayerBlocked, getPlayerEvaded).

## Resurrects and Revives

Two different things, tracked separately.

**Resurrect Attempts** — id `resurrects`, `resurrects = support[0].resurrects`.

Despite the name of the source field, this is the count of hand-resurrect CHANNEL STARTS: it
tracks skill 1066 ("Resurrect") cast segments. It counts attempts, not completed revives — a
player who channels six times on one ally who then dies scores six — and it includes no
resurrect utilities at all. It is surfaced as "Resurrect Attempts" (Support Detailed column,
comparison views).

Implementation: `packages/bridge-metrics/src/dashboardMetrics.ts` (getPlayerResurrects).

**Revives** — id `revivesCompleted`, completed pickups, derived rather than read from a field.

A *recovery* is a `combatReplayData.down` interval that ended without a matching
`combatReplayData.dead` interval starting at its end (within 250ms, `DEATH_MATCH_TOLERANCE_MS`).
Recoveries are ground truth and require no heuristic.

Each recovery is attributed through a four-tier ladder: hand resurrect (skill 1066, active at
the moment of stand-up) → active resurrect utility within its effect window → self-resurrect
(Bandage, skill 1175) → **unattributed**, which is reported in the UI rather than hidden.
Catalogued resurrect utilities are Spirit of Nature (12569 / 69300), Battle Standard (14419 /
14569), Glyph of the Stars (31677 / 55024 / 55046), Illusion of Life (10244 / 25541), "Search
and Rescue!" (30123 / 34309), Signet of Mercy (9163 / 24414), Signet of Undeath (10611 / 24544)
and elementalist Glyph of Renewal (5760–5763, plus the duplicate ids 24407 / 24409 / 24410 /
24411); others are recognized by full-phrase name match. Skill 12502 ("Signet of Renewal") is a
condition cleanse and is deliberately excluded from the resurrect catalog.

Utilities that revive at the instant of the cast — both signets and all four Glyph of Renewal
attunement variants — use `INSTANT_UTILITY_WINDOW_MS` (2s, covering the cast animation, since
the only timestamp the log gives us is the cast *start*). Ground-placed utilities keep their
field lifetime as the window. Glyph of Renewal is catalogued by id because it never casts under
its own name: it casts as "Renewal of Air/Earth/Fire/Water", so no name match could reach it.
These ids match the set arcdps's own instant-res counter special-cases; arcdps credits the res
*effect* within a single event tick, which we cannot see from EI-shaped JSON, so the short
window stands in for it.

A player's `totalRevives` is hand + utility attributions. Self-revives are excluded from a
player's total — crediting someone for reviving themselves would distort the leaderboard — and
appear in the squad split only.

`revivesCompleted` is **null, not zero**, for any log lacking the `replay` or `rotation` data
the derivation needs (`hasReviveData`). The MVP scorer falls back to Resurrect Attempts when
`revivesCompleted` is unavailable (`mvpWeightProfiles.ts`). The Discord notifier derives revives
per-log directly from `deriveReviveLogSummary` rather than reading the aggregated field, and
gates the whole "Revives" row on the `showResurrects` setting — when disabled, the derivation is
skipped entirely rather than run and discarded. A zero would read as "revived nobody," which is
false; the truth is "unknown."

Resurrect utility casts are also counted as the healing metric `resUtility` (and per-skill
`resUtility_s<id>`) in the Healing Breakdown section. That metric is a CAST count, not a revive
count — a utility that is cast but never covers a stand-up still increments it.

Known upstream gap: axilog returns `resurrectTime = 0` for every player, a field Elite Insights
populates. Resurrect Time (id `resurrectTime`) is therefore derived from channel durations
instead.

Empirically validated against 324 real WvW logs (2026-09-09): of 3149 recovered downs, 35.41%
were attributed to hand resurrects, 59.61% to utilities, 0.22% to self, and 4.76% were
unattributed. Re-validated after the catalog expansion (2026-09-17) over 339 logs and 3225
recoveries: 36.34% hand, 59.29% utility, 0.16% self, 4.22% unattributed. Full methodology and
per-log distribution are in `docs/superpowers/specs/2026-09-09-detailed-resurrects-design.md`
("Empirical validation", "Catalog expansion"). Re-run it with
`node scripts/revive-validate.mjs extract` then `... report --gaps`.

The Revives section (Defense category, section id `revive-detail`) surfaces squad totals, a
per-player attempts-vs-completed table, a per-utility effectiveness table, and post–Illusion of
Life survival.

Implementation: `packages/bridge-metrics/src/reviveDerivation.ts`,
`packages/bridge-metrics/src/resurrectCatalog.ts`,
`packages/bridge-metrics/src/computePlayerAggregation.ts` (revivesCompleted aggregation),
`src/renderer/stats/computeReviveDetail.ts`,
`src/renderer/stats/sections/ReviveDetailSection.tsx`.

## Distance to Tag

`distanceToTag = statsAll[0].distToCom` if present; otherwise use
`statsAll[0].stackDist`. A native (axilog) parse populates neither: its scalars
live on `native.blocks.replay.by_entity[<entityId>].dist_to_com` /
`.stack_dist` (world inches, with `-1` meaning "no commander"), matched to the
player by account, or by character name when the row carries no account. If all
of those are missing but combat replay positions are available, compute the
average distance to the commander tag over the available timeline. Otherwise
`0`.

Implementation: `createDistanceToTagResolver` in
`packages/bridge-metrics/src/dashboardMetrics.ts` — use it wherever the fight
`details` are in hand (Discord embeds, per-log card, stats aggregation).
`getPlayerDistanceToTag` reads `statsAll` only and returns `0` on native logs.

## Kills / Downs / Against Downed (Target Stats)

For each player, aggregate from `statsTargets[*][0]`:

- `killed`
- `downed`
- `againstDownedCount`

Implementation: `src/shared/dashboardMetrics.ts` (getTargetStatTotal).

## Skill Usage Tracker (Rotation Casts)

Skill usage is derived from each player's `rotation` entries in EI JSON. For
each rotation skill entry:
- `castCount = rotationSkill.skills.length`
- `skillId = s{rotationSkill.id}`
- Counts are aggregated per player per log and summed across logs for totals.

The Skill Usage Tracker supports two display modes:
- **Total**: raw cast counts per player (per log in the timeline).
- **Per Second**: cast rate using active time, where
  `activeSeconds = players[*].activeTimes[0] / 1000` when available, otherwise
  `durationMS / 1000` from the log details.

Implementation: `src/renderer/stats/computeSkillUsageData.ts`.

## APM Breakdown

APM is derived from the Skill Usage Tracker data (rotation casts). For each
player:
- `totalCasts = sum(rotationSkill.skills.length)`, excluding pseudo-actions:
  legend swaps, shroud/forge/avatar/unleash enter and exit, engineer kits and
  firebrand tomes, and entries that are not a press at all (pet spawned,
  relic/rune triggers, "Berserk (End)"). Weapon swap and elementalist
  attunement swaps (including Weaver dual attunements) do count. The id list is in
  `src/renderer/stats/utils/apmPseudoActions.ts`. Skill Usage still counts
  everything.
- `apm = totalCasts / (activeSeconds / 60)`
- `aps = totalCasts / activeSeconds`
- Auto-attack counts are excluded for the "No Auto" variants.
- Auto-attack, trait proc (`isTraitProc`), gear proc (`isGearProc`), and
  unconditional proc (`isUnconditionalProc`) counts are excluded for the
  "No Procs" variants. A skill matching multiple categories is excluded once
  (union, not sum).

The APM Breakdown groups players by profession and aggregates per-skill cast
counts across the group.

Implementation: `src/renderer/stats/hooks/useApmStats.ts`.

## Rotation: casts/min

Per-player cast rate within one fight, shown in the Rotation section.

`casts / (activeMs / 60000)`, where `casts` is the number of entries in that
player's rotation for the fight and `activeMs` is `activeTimes[0]`.

Active time, not fight duration: a player who joined halfway would otherwise
read as half as busy as they were. Shown as `—` when `activeMs` is 0.

Not comparable to the APM Breakdown section, which measures across the whole
session and splits autos and procs out. This one counts every cast in one
fight.

Implementation: `src/renderer/stats/computeRotationTimeline.ts`,
`src/renderer/stats/sections/RotationSection.tsx`.

## Player Skill Breakdown (Damage / Down Contribution / DPS)

Per-player skill damage breakdown is built from the same damage distribution
inputs as Top Skills (see below):
- Outgoing skill damage uses `targetDamageDist` (default) or `totalDamageDist`
  based on settings.
- Each entry contributes `totalDamage` and `downContribution`.

For each player and skill:
- `totalDamage = sum(entry.totalDamage)`
- `downContribution = sum(entry.downContribution)`
- `dps = totalDamage / (totalFightSeconds)`

Implementation: `src/renderer/stats/computeSpecialTables.ts`.

## Top Skills (Outgoing / Incoming)

Top Outgoing Skills are derived from the squad-wide aggregation of
`targetDamageDist` (default) or `totalDamageDist` entries:
- `damage = sum(entry.totalDamage)`
- `hits = sum(entry.connectedHits)`
- `downContribution = sum(entry.downContribution)`

When using target-based outgoing aggregation, total-distribution supplementation
is mode-sensitive:
- non-detailed logs (`detailedWvW !== true`): missing/under-reported target
  skill ids may be supplemented from `totalDamageDist` deltas
- detailed WvW logs (`detailedWvW === true`): supplementation from
  `totalDamageDist` is disabled to avoid known outlier max/damage artifacts
  observed in some EI exports

Top Incoming Skills are derived from `totalDamageTaken`:
- `damage = sum(entry.totalDamage)`
- `hits = sum(entry.hits)`

Implementation: `src/renderer/stats/computePlayerAggregation.ts` (skill damage map aggregation);
`src/renderer/stats/incrementalAggregation.ts` (sorting and top-N selection).

## Boon Output

Boon output tables are computed from player boon generation data:
- `selfBuffs`, `groupBuffs`, `squadBuffs` (and their `Active` variants)
- `buffMap` for name/icon/stacking metadata
- `durationMS`, `activeTimes`, and `group` for normalization

Implementation: `src/shared/boonGeneration.ts`.

### Generation Milliseconds (Raw Accumulation)

For each player, boon, fight, and category (`selfBuffs`/`groupBuffs`/`squadBuffs`):

1. Read `generation = buffData[0].generation` from the EI buff entry.
2. Determine `recipientCount`:
   - `selfBuffs`: `1`
   - `groupBuffs`: `max(groupCount - 1, 0)` (party members excluding self)
   - `squadBuffs`: `max(squadCount - 1, 0)` (squad members excluding self)
3. Compute:
   - stacking boons: `generationMs = generation * durationMs * recipientCount`
   - non-stacking boons: `generationMs = (generation / 100) * durationMs * recipientCount`

The same formula applies to `wasted` → `wastedMs` (overwritten/overstack generation).

These per-fight values are summed across all fights for each player–boon pair.

### Display Metrics

The Boon Output table supports three display metrics, computed per player per boon:

#### Total (`total`)

`total = generationMs / 1000`

Units are **boon-seconds** — the total generation time across all recipients and
fights. For stacking boons or squad-scope categories, this can be large.

#### Average (`average`)

`average = generationMs / activeTimeMs`

Units are **generation rate** (dimensionless ratio). For non-stacking boons this
represents the fraction of active time covered; for stacking boons it represents
average stacks generated per unit time.

#### Uptime (`uptime`)

Uptime normalizes generation by both active time and recipient count to produce
a per-recipient rate:

- **Self** category:
  - non-stacking: `uptimeRaw = (generationMs / activeTimeMs) * 100` → displayed as `%`
  - stacking: `uptimeRaw = generationMs / activeTimeMs` → displayed as average stacks

- **Group / Squad** categories:
  - `denom = (totalRecipients - numFights) / numFights`
    - where `totalRecipients` is the cumulative group or squad count across fights
    - subtracting `numFights` removes self from each fight's count
    - dividing by `numFights` gives the average recipient count per fight
  - non-stacking: `uptimeRaw = (generationMs / activeTimeMs / denom) * 100` → displayed as `%`
  - stacking: `uptimeRaw = generationMs / activeTimeMs / denom` → displayed as average stacks

- **All (totalBuffs)** category:
  - `generationMs = selfBuffs.generationMs + squadBuffs.generationMs`
  - `denom = totalSquadSupported` (cumulative squad count across fights)
  - non-stacking: `uptimeRaw = (generationMs / activeTimeMs / denom) * 100`
  - stacking: `uptimeRaw = generationMs / activeTimeMs / denom`

Interpretation:
- For non-stacking boons, uptime% approximates "what fraction of active time did
  each recipient have this boon up, on average, from this player's generation."
- For stacking boons, uptime approximates "how many stacks did each recipient
  have on average from this player's generation."
- Values can exceed 100% for non-stacking boons when generation overlaps or
  refreshes exceed active time.

### Boon Eligibility

Only buffs with `classification === "Boon"` (or empty/missing classification) in
`buffMap` are included in boon output tables. Non-boon buffs are routed to
Special Buffs instead.

### Player Identity

Players are keyed by `account` (falling back to `name` or `character_name`).
When a player uses multiple professions across fights, the profession with the
most cumulative active time is shown as the primary profession.

### Boon Timeline (Defense)

The Boon Timeline section uses the same generation foundation as Boon Output
with **Total** semantics:

- Per-player per-boon totals use:
  - `selfBuffs + squadBuffs`
  - `groupBuffs` is intentionally excluded to avoid double counting
    (group is a subset of squad in this model)
- Scope toggle:
  - `Self` = `selfBuffs`
  - `Squad` = `squadBuffs` (default)
  - `Group` = `groupBuffs`
  - `All` = `selfBuffs + squadBuffs` (`totalBuffs`)

For each fight and boon:

1. Compute player total generation milliseconds:
   - stacking boons:
     - `generationMs = generation * durationMs * recipientCount`
   - non-stacking boons:
     - `generationMs = (generation / 100) * durationMs * recipientCount`
   - where:
     - `recipientCount = 1` for self
     - `recipientCount = squadCount - 1` for squad

2. Build 5-second bucket shape from `buffUptimes[*].statesPerSource`:
   - integrate source state value over time (time-weighted area) into each 5s bucket
   - this yields relative bucket weights (not final totals)

3. Scale bucket weights to the player fight total from step 1:
   - `bucketValue = bucketWeight * (fightTotal / sum(bucketWeights))`
   - fallback when timeline weights are unavailable: uniform distribution across buckets

Units shown in the UI are **boon-seconds** (`generationMs / 1000`), aggregated
across recipients. Because this is recipient-aggregated generation, 5s bucket
values can exceed `5` and may be large for stacking boons or `All`-player view.

Timeline player identity is account-level (`account`) to match Boon Output row
grouping across profession swaps.

Implementation: `src/renderer/stats/computeBoonTimeline.ts` (aggregation);
`src/renderer/StatsView.tsx` (runtime selection and rendering).

### Boon Uptime (Defense)

The Boon Uptime section is derived from `players[*].buffUptimes[*].statesPerSource`
for boon-classified buffs and reports **stack state over time on the selected
player**, not outgoing generation.

Source/eligibility:
- include only `players[*].buffUptimes[*]` entries where `buffMap[b{id}]` (or fallback)
  has `classification === "Boon"` (or empty classification treated as boon-compatible)
- use `buffMap` metadata for `name`, `icon`, and `stacking`

Per-fight timeline buckets:
- sample every 5 seconds (`t = 0, 5, 10, ...`) and read current state value from
  each source timeline in `statesPerSource`
- sum active source values for that sample into the player bucket

Stack semantics (enforced):
- non-stacking boons: binary only
  - `bucket = 1` when sampled value is `> 0`
  - `bucket = 0` otherwise
  - no fractional values are permitted
- stacking boons: integer stack counts only
  - sampled values are rounded to whole stacks
  - stacks are clamped to a max cap

Uptime percentage semantics:
- uptime% is **presence-based** for all boons:
  - a 5s bucket counts as uptime when sampled bucket value is `> 0`
  - otherwise that bucket counts as no uptime
- this rule applies to both non-stacking and stacking boons (stack amount does
  not scale uptime%)
- denominator includes all 5s buckets across all fights for that player/boon
  (including fights where that player has no states for the boon)

Stack caps:
- `Might`: `25`
- `Stability`: `25`
- current implementation applies cap `25` for stacking boons

UI behavior:
- main chart:
  - stacking boons: per-fight **average stacks**
  - non-stacking boons: per-fight **uptime percentage** (active 5s buckets / total 5s buckets)
- drilldown chart: selected fight 5-second stack buckets
- for stacking boons, UI may render a reference line at stack cap (`25`)
- player list and summary card use the same shared uptime% source, so selected
  player row uptime% equals displayed overall uptime%

Aggregation notes:
- uptime view is account-keyed per player and does not use an aggregated `__all__`
  synthetic row for timeline values

Implementation: `src/renderer/stats/computeBoonUptimeTimeline.ts` (aggregation);
`src/renderer/StatsView.tsx` (runtime selection);
`src/renderer/stats/sections/BoonUptimeSection.tsx` (rendering).

## Special Buffs

Special (non-boon) buff tables are computed from `buffUptimes` using
`buffMap` classification and icon metadata. Durations are normalized by
`activeTimes` and `durationMS`.

Implementation: `src/renderer/stats/computeSpecialTables.ts`.

### Sigil/Relic Uptime (Other Metrics)

The `Sigil/Relic Uptime` section is derived from `specialTables` and filtered
to entries whose buff name matches `sigil` or `relic` (case-insensitive).

#### Data source and eligibility

For each squad player and each non-boon buff in `players[*].buffUptimes`:

- Buff metadata source:
  - `details.buffMap[b{id}]` (fallback `details.buffMap[id]`)
- Include only:
  - non-boons (`classification !== "Boon"`)
  - rows with valid positive uptime signal:
    - `buffData[0].uptime > 0` or `buffData[0].presence > 0`

#### Two parallel measures stored for each row

1. **Stack/Intensity measure** (`total`, `perSecond`)
   - used by the generic Special Buffs table
   - formula:
     - if stacking buff: `uptimeFactor = uptimeRaw`
     - else: `uptimeFactor = uptimeRaw / 100`
     - `totalMs += uptimeFactor * activeMs`
   - output:
     - `total = totalMs / 1000`
     - `perSecond = totalMs / durationMs`

2. **True uptime percentage measure** (`uptimePerSecond`)
   - used by `Sigil/Relic Uptime`
   - formula:
     - non-stacking buff:
       - `uptimePctRaw = uptimeRaw`
     - stacking buff:
       - `uptimePctRaw = presenceRaw`
     - clamp to percentage domain:
       - `uptimePct = clamp(uptimePctRaw, 0, 100) / 100`
     - accumulate:
       - `uptimeMs += uptimePct * activeMs`
   - final denominator:
     - `fullPlayerDurationMs = player.supportActiveMs`
     - `uptimePerSecond = uptimeMs / fullPlayerDurationMs`
   - rendered as:
     - `Uptime% = uptimePerSecond * 100`

#### Why this is the accuracy model

This method intentionally uses the **same activity window in numerator and
denominator** (player active time):

- Numerator:
  - uptime milliseconds accumulated from each fight over player active time
- Denominator:
  - total player active time across selected fights

That produces a direct interpretation:

- "Percent of the time this player was active that this sigil/relic effect was
  present."

For stacking gear buffs, `presence` is used for percent uptime because
`uptime` on stacking buffs represents average stack intensity, not time-up
percentage. This avoids under/over-reporting caused by treating stack-average
as uptime%.

### Fight Comparison (Other Metrics)

`Fight Comparison` compares two selected fights using two focused views:

1. `Target Focus Comparison`
- Aggregates squad outgoing damage into enemy profession buckets using
  `players[*].statsTargets[targetIndex][0].damage`.
- Target labels are resolved from `targets[targetIndex]` with profession-first
  fallback (`profession -> name -> id`).
- Per fight, each target bucket includes:
  - `damage`
  - `hits`
  - `share = damage / totalTargetDamage`
- Comparison table uses the union of target buckets and highlights
  `shareDelta = fightB.share - fightA.share`.

2. `Squad Metric Comparison`
- Compares squad-level fight aggregates instead of individual player leaders.
- Includes broad outcome/pressure/support metrics, including:
  - win flag, squad size, enemy count, squad KDR
  - enemy deaths/downs, squad deaths/downs
  - outgoing/incoming damage and damage delta
  - cleanses, strips, stability, healing, barrier out
  - incoming barrier absorption, enemy barrier absorption
  - squad CC, down contribution, revived players
- Delta shown is `fightB.value - fightA.value`; color semantics account for
  metric direction (`higherIsBetter`).

Implementation:
- aggregation: `src/renderer/stats/computeFightDiffMode.ts`
- section rendering: `src/renderer/stats/sections/FightDiffModeSection.tsx`

## Offense / Defense / Support / Healing Tables

Detailed tables aggregate the per-player totals defined in:
- `src/renderer/stats/statsMetrics.ts` (metric definitions)
- `src/shared/dashboardMetrics.ts` (per-player metric extraction)
- `src/renderer/stats/incrementalAggregation.ts` (aggregation)

Defense Detailed includes a derived metric:
- `Minion Damage Taken`:
  sum `players[*].minions[*].totalDamageTakenDist[0][*].totalDamage`, with
  fallback to `damageTaken` when `totalDamage` is absent.

## Above 90% Health

Per squad member: hits and damage dealt while the player's OWN health was above
90%, and the share of the fight spent there. It reports how often a "while above
90% health" effect's condition was met, not whether the player had one equipped
or what it added.

- Hits / damage: `blocks.hit_stats.by_entity[id]`, power plus condition
  (`above90_power_*` + `above90_condition_*`) over `connected_count` /
  `connected_damage`. The flag is arcdps's per-hit `is_ninety` (source health).
  Pet and minion hits are in neither half, and hits on NPCs are in both, so the
  totals differ from Offense Detailed.
- Uptime: `blocks.series.by_entity[id].health_percents`, a step function, over
  the player's presence (`blocks.replay.by_entity[id].start_ms`..`end_ms`) minus
  `down`, `dead` and `dc` intervals.
- Percentages pool across fights (sum over sum); they are never averaged.
- A fight without `blocks.hit_stats` is excluded and counted as unmeasured. A
  player without a health series keeps their hits and shows no uptime.

Implementation: `src/renderer/stats/computeAbove90.ts`.

## Spike Damage

Spike Damage has four modes:
- `hit`: highest single skill hit in a fight
- `1s`: highest rolling 1-second damage burst in a fight
- `5s`: highest rolling 5-second damage burst in a fight
- `30s`: highest rolling 30-second damage burst in a fight

### Player Identity

There are two spike-damage compute paths and they use different per-fight
key formats:

Runtime / on-demand path (`StatsView.tsx`):
- `key = "${account}|${profession}"`
- `account = player.account || player.name || "Unknown"`
- `profession = player.profession || "Unknown"`
- This key joins the player list, per-fight values, and the selected-player
  chart/drilldown for runtime-recomputed spike data.

Precomputed ingest path (`ingestLogSpikeDamage` in `computeSpikeDamageData.ts`):
- accepts `splitPlayersByClass` (default `false`).
- when `false`: `key = account`. Per-account aggregates collapse across
  profession swaps.
- when `true` and `profession !== "Unknown"`: `key = "${account}::${profession}"`,
  so the same account on different professions becomes separate rows.
- when `true` and `profession === "Unknown"`: falls back to `key = account`.

### Highest Single Hit (`hit`)

For each squad player (`!notInSquad`), the highest single-hit value is scanned
from damage distributions (skill maps used for names).

Value:
- candidate fields per entry:
  - `entry.max`
  - `entry.maxDamage`
  - `entry.maxHit`
- no inferred single-hit estimate is used (for example,
  `totalDamage / connectedHits` is intentionally excluded)

Source priority:
- primary: `targetDamageDist`
- fallback: `totalDamageDist` only when no target entries are present (or no
  positive peak was found from target entries)

Detailed WvW safeguard:
- for logs with `detailedWvW === true`, target-side data is treated as the
  authoritative source for spike-hit computations whenever present, because
  some logs can contain total-distribution outlier maxima that are inconsistent
  with target-distribution entries.

Skill label:
- `skillName` from `skillMap`/`buffMap` by id fallback (`Unknown Skill` if missing)

### Rolling Burst (`1s` / `5s`)

Burst uses per-second **delta** damage:
1. Build cumulative damage for phase 0:
   - prefer aggregated target phase 0 from `targetDamage1S` when available
   - fallback to `damage1S[0]`
2. Convert cumulative -> per-second deltas:
   - `delta[i] = max(0, cumulative[i] - cumulative[i-1])` (`i=0` uses prev `0`)
3. Compute rolling windows:
- `burst1s = max(sum(delta[i..i]))`
- `burst5s = max(sum(delta[i..i+4]))`
- `burst30s = max(sum(delta[i..i+29]))`

Implementation includes support for EI shape variants:
- Shape A: `[phase][target][time]`
- Shape B: `[target][phase][time]`

### Down Contribution Variants

Spike Damage tracks a parallel set of values keyed off down contribution
rather than raw damage. These power the chart's "down contribution" view and
expose how much of a player's spike was applied pressure that pushed enemies
toward downstate.

Per-fight per-player values (alongside `hit` / `burst1s` / `burst5s` / `burst30s`):
- `hitDown`: highest `entry.downContribution` observed during the same scan
  that produces `hit`. Sourced directly from damage distribution entries
  (target-side preferred, total-side fallback) — not a ratio derivation.
- `burst1sDown`, `burst5sDown`, `burst30sDown`: rolling 1s/5s/30s maxima of
  a per-second down-contribution series.

Per-second down-contribution series:
1. Compute the player's total damage and total down contribution from
   `targetDamageDist` (with `totalDamageDist` fallback): `damageTotal`,
   `downContributionTotal`.
2. `downRatio = clamp(downContributionTotal / damageTotal, 0, 1)` (`0` when
   `damageTotal <= 0`).
3. `perSecondDown[i] = perSecond[i] * downRatio`.
4. Apply rolling-window maxima identical to the damage-side `burstNs`
   computation.

This means burst down-contribution variants are derived by uniform scaling
of the per-second damage series, while `hitDown` is read directly per-skill
and is not derived from `hit` by ratio.

Player aggregates (`SpikeDamagePlayer`):
- `peakHitDown`, `peak1sDown`, `peak5sDown`, `peak30sDown` — running maxima
  across fights, mirroring `peakHit` / `peak1s` / `peak5s` / `peak30s`.

### Per-Fight Max Reference Line

For each fight:
- `maxHit = max(values[*].hit)`
- `max1s = max(values[*].burst1s)`
- `max5s = max(values[*].burst5s)`
- `max30s = max(values[*].burst30s)`
- `maxHitDown = max(values[*].hitDown)`
- `max1sDown = max(values[*].burst1sDown)`
- `max5sDown = max(values[*].burst5sDown)`
- `max30sDown = max(values[*].burst30sDown)`

The selected mode uses the corresponding max series as the dashed reference line.

### Drilldown (5s Buckets)

Selected fight drilldown is always rendered as 5-second buckets.

Bucket source:
- preferred: precomputed `buckets5s`
- fallback: recompute from selected player per-second delta series

Bucket value:
- `bucket[k] = sum(delta[k*5 .. k*5+4])`

Down-contribution drilldown buckets are produced in parallel as
`buckets5sDown[k] = sum(deltaDown[k*5 .. k*5+4])`, where `deltaDown` is the
per-second damage series scaled by the fight's `downRatio` (see
*Down Contribution Variants*). The drilldown chart uses `buckets5s` or
`buckets5sDown` depending on the selected display mode.

Bucket count:
- extended to full fight duration (`ceil(durationMS / 5000)`) so trailing
  down/death events are representable even if damage is zero late-fight.

### Down / Death Markers

Marker events are read from `combatReplayData`:
- supports both replay object and segmented replay-array forms
- uses `down` and `dead` arrays

Timestamp normalization:
- handles mixed encodings (ms/seconds/large scales) and offset baselines
  using replay starts/global starts/log offsets
- selects the shift/scale that maximizes in-range alignment with fight buckets

Marker placement:
- convert normalized time to bucket index:
  - `index = floor(timeMs / 5000)`
- constrain to visible drilldown bucket range
- render:
  - down marker: yellow
  - death marker: red

Web report parity:
- precomputed spike payload stores marker indices as:
  - `downIndices5s`
  - `deathIndices5s`
- embedded/web mode can render markers without raw `logs` by consuming these fields.

Implementation:
- Aggregation/precompute: `src/renderer/stats/computeSpikeDamageData.ts`
- Runtime selection/drilldown + fallbacks: `src/renderer/StatsView.tsx`
- Chart rendering/interaction: `src/renderer/stats/sections/SpikeDamageSection.tsx`

## Incoming Strike Damage

Incoming Strike Damage mirrors Spike Damage interactions (same chart modes,
selection, drilldown, animations, and fight navigation) but changes the data
source and grouping:

- grouped by **enemy class** (`targets[*].profession`) instead of squad player
- uses **incoming strike timelines** and target damage distributions
- selected-fight expansion includes a **skill-level incoming strike table**

### Identity and Grouping

Per-fight keys are enemy profession labels:

- `key = resolveProfessionLabel(target.profession || target.name || target.id)`
- fallback key: `"Unknown"`

All enemy targets in a fight that resolve to the same profession are merged
into one class bucket for that fight.

### Damage Modes (`hit`, `1s`, `5s`, `30s`)

Modes are defined the same way as Spike Damage:

- `hit`: highest single incoming strike hit seen in the class bucket
- `1s`: highest rolling 1-second incoming strike burst
- `5s`: highest rolling 5-second incoming strike burst
- `30s`: highest rolling 30-second incoming strike burst

`hit` source:

- scan target strike distributions (`totalDamageDist`) and keep max of:
  - `entry.max`
  - `entry.maxDamage`
  - `entry.maxHit`
- ignore `indirectDamage` entries

### Incoming Timeline Construction

For each enemy target, incoming strike series is built with the following
priority:

1. Squad-attributed incoming-vs-target cumulative strike:
   - sum `players[*].targetPowerDamage1S[targetIndex]` across all squad players
2. Fallback target timeline:
   - `targets[targetIndex].powerDamage1S`
3. Final fallback:
   - `targets[targetIndex].damage1S`

Each chosen cumulative series is converted to per-second deltas:

- `delta[i] = max(0, cumulative[i] - cumulative[i-1])`
- `delta[0] = max(0, cumulative[0])`

Class series is then:

- sum of target delta series for all targets in that class

Burst windows are computed from class per-second deltas with the same rolling
window logic used by Spike Damage.

### Timeline Fallback When Target Timelines Are Missing

If enemy target timelines are empty/unusable for a fight:

1. Build squad incoming strike series from `players[*].powerDamageTaken1S`
   (cumulative -> per-second deltas).
2. Compute enemy class counts from `targets[*]` (enemy player targets only).
3. Distribute squad incoming per-second totals across classes proportionally by
   class count in that fight.

This preserves non-zero burst/drilldown behavior for logs lacking complete
target timeline detail.

### Per-Fight Max Reference Line

For each fight:

- `maxHit = max(values[*].hit)`
- `max1s = max(values[*].burst1s)`
- `max5s = max(values[*].burst5s)`
- `max30s = max(values[*].burst30s)`

The selected mode uses its corresponding fight max as the dashed reference
series in the chart.

### Fight Drilldown (5s Buckets)

Selected-fight drilldown is 5-second buckets from class per-second deltas:

- `bucket[k] = sum(delta[k*5 .. k*5+4])`

Bucket count extends to at least `ceil(durationMS / 5000)` so late-fight
marker events can still be shown even when trailing bucket damage is zero.

Down/death markers use replay event times from squad players and are converted
to indices with the same normalization/indexing logic as Spike Damage
(ms/sec scaling, offset hints, then `floor(timeMs / 5000)` clamp).

### Selected Fight Skill Table (Incoming Skill Damage)

The expanded table for the selected fight/class is generated from enemy target
strike distributions:

1. For each target in the selected class:
   - read `target.totalDamageDist` entries
   - ignore `indirectDamage`
2. Resolve each skill id via:
   - `skillMap[s{id}]`, then `skillMap[id]`
   - fallback `buffMap[b{id}]`, then `buffMap[id]`
3. Aggregate per skill name:
   - `damage += entry.totalDamage`
   - `hits += entry.connectedHits || entry.hits`
   - preserve first available icon URL
4. Sort desc by damage and keep top rows for rendering.

### Why Some Skill Names Can Look Off-Class

Skill names in incoming strike tables are tied to damage event ids in EI
damage distributions, not to profession skill catalogs. Because of that,
off-class-looking names can appear in a class bucket (for example via
reflected/returned projectiles, transformed skills, or attribution context).
This is expected under the current event-id attribution model.

### Implementation

- Aggregation/precompute:
  - `src/renderer/stats/computeIncomingStrikeDamageData.ts`
- Runtime selection/drilldown/table rows:
  - `src/renderer/StatsView.tsx`
- UI rendering (card, chart, drilldown, skill table):
  - `src/renderer/stats/sections/SpikeDamageSection.tsx`

## Timeline / Map Distribution / Fight Breakdown

These sections use log-level metadata:
- `details.uploadTime`, `details.durationMS`, `details.success`
- `details.targets` (enemy counts, fake target filtering)
- `details.zone`/`mapName`/`map`/`location`/`fightName` for map labels

Implementation: `src/renderer/stats/computeTimelineAndMapData.ts` (timeline, map data, fight sorting, boon tables);
`src/renderer/stats/computeFightBreakdown.ts` (fight breakdown rows).

## Squad Composition

Squad composition is derived from each player's resolved profession name
and aggregated across logs.

Implementation: `src/renderer/stats/incrementalAggregation.ts`.

## Attendance Ledger

Attendance is computed from squad-player participation across all valid logs.

### Inputs Used

- `details.players[*]` (squad membership, account/name/profession/group)
- `players[*].activeTimes[0]`
- `details.durationMS` (fallback when active time is missing)

### Player Inclusion

- Include only squad players: `!player.notInSquad`.
- Player key for aggregation is:
  - `player.account` when present and not `"Unknown"`
  - otherwise `player.name`

### Time Aggregation

Per squad player entry:

- `activeMs = players[*].activeTimes[0]` when numeric, else `details.durationMS || 0`
- `combatTimeMs[player] += activeMs`
- if profession is known:
  - `professionTimeMs[player][profession] += activeMs`

Also track appearance window per player:

- `firstSeenFightTs`: earliest fight timestamp where player appears in squad
- `lastSeenFightTs`: latest fight timestamp where player appears in squad
- `lastSeenFightDurationMs`: duration of that latest fight

Final elapsed squad time:

- `squadTimeMs = max(0, (lastSeenFightTs + lastSeenFightDurationMs) - firstSeenFightTs)`
- fallback to `combatTimeMs` when timestamps are unavailable

Character names shown in attendance are the unique set of `player.name` values
seen for that player key.

### Row Shape / Sorting

For each aggregated player:

- `account`: aggregation key
- `characterNames`: unique character names, sorted ascending
- `classTimes`: entries from `professionTimeMs`, filtered to
  - `profession !== "Unknown"`
  - `timeMs > 0`
- `combatTimeMs`: total active combat time
- `squadTimeMs`: elapsed time between first seen fight start and last seen fight end

Rows are sorted by:
1. `squadTimeMs` descending
2. `account` ascending

Rows with `account` missing/`"Unknown"` are excluded from final output.

Implementation: `src/renderer/stats/incrementalAggregation.ts` (`attendanceData`).

## Squad Comp By Fight

This section provides per-fight party-line roster composition.

### Inputs Used

- `details.players[*]` (squad membership, group, account/name/profession)
- `details.durationMS`
- fight metadata/time fields used by `resolveFightTimestamp` and `resolveMapName`

### Fight Ordering

Fights are sorted by resolved fight timestamp ascending:

- `uploadTime`
- fallback: `timeStartStd`, `timeStart`, `timeEndStd`, `timeEnd`

### Party Assignment

For each squad player (`!player.notInSquad`) in a fight:

- `party = Number(player.group)` when finite and `> 0`, else `0` (`Unassigned`)
- profession label is normalized via `resolveProfessionLabel(...)`

Per party:

- append player row `{ account, characterName, profession }`
- increment `classCounts[profession] += 1`

### Party / Player Sorting

Within each party:

- players are sorted by `profession`, then `account` ascending

Party rows are sorted by:
1. party number ascending for `1..n`
2. party `0` (`Unassigned`) last

### Output Shape

Per fight:

- `id`: file/log id fallback chain
- `label`: `F{index+1}` in timestamp-sorted order
- `timestamp`: resolved fight timestamp
- `mapName`: resolved map name
- `duration`: `formatDurationMs(details.durationMS)`
- `parties`: sorted party rows with class counts and account list

Implementation: `src/renderer/stats/incrementalAggregation.ts` (`squadCompByFight`).

## Top Stats / MVP

Top stats are computed by ranking the leaderboards for key metrics (down
contribution, barrier, healing, cleanses, strips, stability, CC, etc).
MVP scoring uses weighted ratios against these leaderboards and is configured
via `statsViewSettings` + `mvpWeights`.

Participation is computed as `logsJoined` (number of logs where the player
appears in the squad).

Implementation: `src/renderer/stats/incrementalAggregation.ts`.

## Damage Modifiers (Outgoing + Incoming)

Damage modifiers represent the impact of buffs, traits, relics, sigils, and food
on a player's outgoing or incoming damage. The data comes from EI's damage
modifier system and quantifies how much extra damage was gained (or reduced) due
to each effect.

### Input Contract

- `damageModMap?: Record<string, DamageModifierInfo>` — lookup table mapping
  modifier IDs (keyed as `"d{id}"`) to metadata:
  - `name`, `icon`, `description`
  - `incoming: boolean` — `true` for incoming (defense), `false` for outgoing
    (offense)
  - `nonMultiplier`, `skillBased`, `approximate` — EI classification flags
- `personalDamageMods?: Record<string, number[]>` — mapping of profession names
  to arrays of modifier IDs that are personal (player-specific) rather than
  shared (squad-wide)
- `players[*].damageModifiers?: DamageModifierData[]` — per-player outgoing
  modifier stats
- `players[*].incomingDamageModifiers?: DamageModifierData[]` — per-player
  incoming modifier stats

Each `DamageModifierData` entry contains:

```
{
    id: number;                  // modifier ID (maps to "d{id}" in damageModMap)
    damageModifiers: Array<{     // per-phase stats (phase 0 = full fight)
        hitCount: number;        // hits affected by this modifier
        totalHitCount: number;   // total hits during modifier duration
        damageGain: number;      // net damage change from modifier
        totalDamage: number;     // total damage dealt during modifier duration
    }>;
}
```

### Aggregation

Per player per modifier, across all fights:

- Key: `"d${entry.id}"`
- Sum `damageGain`, `hitCount`, `totalHitCount`, `totalDamage` from
  `entry.damageModifiers[0]` (phase 0 / full-fight stats)
- Outgoing modifiers stored in `damageModTotals`
- Incoming modifiers stored in `incomingDamageModTotals`

The `damageModMap` is merged across all logs to produce a unified modifier
lookup (different logs may contain different modifier sets).

### Personal vs Shared (Hypothetical) Modifiers

Modifiers are classified as **personal** or **shared**:

- **Personal modifiers** are specific to a player's build — traits, relic
  procs, food effects, and other buffs that only the player themselves can
  provide. These represent the player's actual build choices.
- **Shared (hypothetical) modifiers** are squad-wide buffs that could come from
  any player in the squad — e.g., banners, spirits, empower allies. These are
  labeled "hypothetical" because the damage gain is attributed to every player
  who benefited, not to the player who provided the buff.

Classification source: `personalDamageMods` from EI JSON maps profession names
to arrays of personal modifier IDs. During aggregation, these are collected into
a `personalDamageModKeys` set (format `"d{id}"`).

UI behavior:
- By default, only personal modifiers are shown
- The "Hypothetical" toggle reveals shared modifiers
- Shared modifiers render at 50% opacity to visually distinguish them

### Damage Gain Interpretation

- **Positive `damageGain`**: the modifier increased damage dealt (offense) or
  damage taken (defense)
- **Negative `damageGain`**: the modifier reduced damage (relevant for incoming
  modifiers representing damage reduction effects like protection, armor, etc.)

### Hit Coverage

`hitCoverage = hitCount / totalHitCount` — the fraction of hits that occurred
while the modifier was active.

### UI Sections

Two instances of the same component, parameterized by direction:

| Property | Outgoing | Incoming |
|----------|----------|----------|
| Section ID | `damage-modifiers` | `incoming-damage-modifiers` |
| Placement | After `offense-detailed` | After `defense-detailed` |
| Accent color | Rose/red | Blue |
| Data source | `damageModTotals` | `incomingDamageModTotals` |
| Bar direction | All positive (right) | Bidirectional: negative = teal/left (damage reduced), positive = red/right (damage increased) |

Collapsed view: sidebar modifier list + bar chart + sortable detail table.
Expanded view: dense table with modifiers as columns and players as rows.

### Implementation

- Types: `src/shared/dpsReportTypes.ts` (`DamageModifierInfo`, `DamageModifierData`)
- Pruning: `src/main/detailsProcessing.ts` (`pruneDetailsForStats`)
- Player aggregation: `src/renderer/stats/computePlayerAggregation.ts`
- Stats aggregation: `src/renderer/stats/incrementalAggregation.ts`
- UI component: `src/renderer/stats/sections/DamageModifiersSection.tsx`

## Known Caveats

- EI JSON versions can add/remove fields; missing fields always fall back to `0`.
- `distToCom` and `stackDist` are not guaranteed to exist in every log; `distanceToTag` may be `0`.
- Incoming CC/strips come from axilog's per-player `cc_taken`/`strips_taken` lanes (and `received_cc_count`/`boon_strips_taken` totals), not from EI skill mappings. The squad-wide replay lanes are summed over squad members only and go absent when Include Timeline Arrays is off.
- Stability generation depends on buff metadata presence (`buffMap`) and correct `durationMS`.
- Damage uses `dpsAll[0].damage` (player total) rather than summing per-target totals, which may differ when targets are filtered or merged.
- Skill usage totals are raw cast counts unless the per-second view is selected; missing `activeTimes` falls back to log duration for rate calculations.
- Some detailed WvW EI exports may contain outlier values in `totalDamageDist`
  (notably `max` on specific skill rows). Spike-hit and target-mode outgoing
  aggregations prefer/anchor to `targetDamageDist` to reduce false outliers.

## Manifest & Field Usage

The dev dataset manifest is generated by the app when exporting logs. It is
stored as `dev/datasets/<dataset>/manifest.json` and contains:

- `id`: log id or generated id
- `filePath`: relative path to the log JSON
- `fightName`
- `encounterDuration`
- `uploadTime`
- `timeStart`
- `timeStartStd`
- `durationMS`
- `success`
- `playerCount`
- `squadCount`
- `nonSquadCount`

Stats calculations **do not** use the manifest fields directly; the manifest
is used for listing logs and metadata only. All computations are derived from
the EI JSON log payload fields listed in the **Input Contract** and the
sections above.
