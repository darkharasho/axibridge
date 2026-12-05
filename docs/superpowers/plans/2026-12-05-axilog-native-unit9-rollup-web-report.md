# axilog native unit 9 — rollup & web report

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the published-report producers that still read EI log data onto native, without changing the published shape (spec decision 2: `report.json` keeps its current shape during the migration) and without publishing anything new.

**Spec:** `docs/superpowers/specs/2026-08-16-axilog-native-format-migration-design.md`, unit 9 ("Rollup & web report — `rollup.ts`, `reportMetrics.ts`, `src/web/reportApp.tsx`; decision 2's projection lands here"), plus the unit 9 rows of the unit 8c EI-read inventory.

## What reads log data

| File | Reads | Verdict |
|---|---|---|
| `packages/bridge-metrics/src/rollup.ts` | published `report.json` payloads (`stats.commanderStats`, `stats.attendanceData`, `meta`) | payload only — no change |
| `packages/bridge-metrics/src/reportMetrics.ts` | published `RunSummary` (`run.players` is the summary's own roster) | payload only — no change |
| `src/web/reportApp.tsx` | the published `ReportPayload` (`card.players` is a computed card) | payload only — no change |
| `src/renderer/stats/utils/buildReportMeta.ts` | EI `players[].{notInSquad,hasCommanderTag,name,account}` (commanders, title); shim `timeStartStd`/`timeStart` fallbacks | **moves** |
| `src/renderer/stats/utils/computePrimaryCommander.ts` | EI `players[]` (primary commander for the published meta) | **moves**, and the EI shim in `computeDominantGuildId.ts` goes with it |
| `src/shared/shareSummary.ts` | EI `fightName`, `zone`, `durationMS`, `timeStart`, `players.length`, `targets.length` (the public share card) | **moves** |
| `src/web/share/buildShareReport.ts` | EI `players` as the "is this a single log's details" shape check | native-first; the legacy check stays for share links uploaded before the carry set (immutable) |

## Measured facts (fixture, EI shimmed)

| Published field | EI | Native | Result |
|---|---|---|---|
| card `f` | `fightName` "Detailed WvW - Green Alpine Borderlands" | `Detailed WvW - ${encounter.map}` for `kind === 'wvw'`, else `encounter_name` | equal |
| card `m` | shim `zone` | `getEncounterLabel` (`encounter_name` ?? `map`) | equal |
| card `d` | `durationMS` 49285 | `encounter.duration_ms` | equal |
| card `t` | `timeStart` 1768702180 (unix **seconds**, though the field comment says ms) | `encounter.started_at_unix` | equal (kept in seconds) |
| card `sq` | `players.length` 41 (squad AND pugs) | squad + `friendly_player` entities | 41 = 41 |
| card `en` | `targets.length` 32 | curated enemies | 32 = 32 |
| meta commanders / title | tagged squad `name ?? account` | tagged squad entities, `character ?? account` | equal |
| meta primary commander | `computePrimaryCommanderIdentity(players)` | same vote over squad entities | equal |

## Tasks

1. `computePrimaryCommanderIdentity` over native squad entities (tag = `commander.segments`, role fallback from `native.squad` unchanged); delete the `computeDominantGuildId` shim. Oracle vs a frozen copy; sentinel: no native → no commander.
2. `buildReportMeta` commanders/title from native; timestamps native, `uploadTime` the only fallback. Oracle: every meta key equal except the random id suffix and `generatedAt`; key set unchanged.
3. `buildShareSummary` from native. Oracle: card equal; key set unchanged; budget respected; sentinel: no native → fallbacks.
4. `buildShareReport`: accept a native squad first, keep recognising legacy EI uploads; oracle that a share of the fixture's details renders the same payload; nothing new published (key sets of `meta` and `stats` unchanged, no path strings).
5. Corpus check `unit9.ts`, cutover report, viewer, inventory.

---

## Execution notes (2026-12-05)

- All five tasks shipped; no allowlist entries were needed.
- `rollup.ts`, `reportMetrics.ts` and `reportApp.tsx` confirmed payload-only (no change).
- The corpus check hands the legacy copies the same app-held details as the native side (the
  pre-unit-9 code already read native times and guild), as the oracle test does.
