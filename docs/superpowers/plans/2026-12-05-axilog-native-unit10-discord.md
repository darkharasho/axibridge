# axilog native unit 10 — Discord

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `src/main/discord.ts` builds its rich embed from the native report: roster, every stat, the enemy summary and per-team split, the description, title and colour. The embed's text and fields stay byte-identical for the fixture except where a reviewed allowlist entry says why.

**Spec:** `docs/superpowers/specs/2026-08-16-axilog-native-format-migration-design.md`, unit 10 ("Discord — `discord.ts`"; the embed *designs* are out of scope, only their data source moves).

## EI reads in `discord.ts` and their native sources

| EI read | Native source |
|---|---|
| `jsonDetails.players` roster, `partitionSquadPlayers` squad/pug primaries | `getFightSquadMembers` / `getFightFriendlyMembers` (new exports beside `getFightSquadCount`) |
| `dpsAll[0].{dps,damage,breakbarDamage}` | `getEntityOutgoingDamage` (`dps` rounded per player, as EI's integer) |
| `defenses[0]` downs, deaths, damage taken, missed, blocked, evaded, invulned, dodges (+ Vindicator) | `getEntityDefenseTotals`, `getEntityVindicatorDodgeCasts` |
| `computeIncomingDisruptions` | `computeEntityIncomingDisruptions` (unit 6) |
| `statsTargets` downed/killed (enemy summary, Kills/Downs boards) | `getEntityTargetStats` (curated `per_target.detail`) |
| `targets[]` count, class labels, per-team split (`teamID`, `dpsAll`, profession) | `curatedTargetEntities`, `elite_spec`, entity `team` colour through `encounter.teams`, enemy `damage.total` |
| down contribution, healing, barrier, cleanses, strips, CC | unit 6/8a entity twins |
| `applySquadStabilityGeneration` (`buffMap`) | `computeSquadStabilityGenerationNative` |
| distance to tag (`statsAll` / resolver) | `buildNativeDistanceLookup` |
| revive key (EI row) | `reviveePlayerKey` over the entity's account / character / elite spec |
| `recordedBy`, `duration`/`encounterDuration`, `durationMS` | `encounter.recorded_by` → entity account; `formatEncounterDuration(encounter.duration_ms)` |
| `timeStartStd`/`timeStart`, `fightName`, `success` (title and colour) | `encounter.started_at_unix`; `Detailed WvW - <map>` / `encounter_name`; `encounter.success`, else true for WvW |

## Tasks

1. Freeze `src/test/legacy/discordEi.ts`; oracle `src/test/__tests__/unit10Discord.oracle.test.ts` comparing the exact posted JSON (fake clock) across class displays, webhook/bridge and the team split; sentinels (no native → simple embed; no `blocks.defenses`); profession trap (class tokens are elite specs).
2. Rewrite the embed body, `computeEnemyTeamBreakdown` (native signature) and the title/colour helpers; restate EI-shaped discord tests through `withPlayerStatsNative`.
3. Corpus check `unit10.ts`, cutover report, viewer rebuild (bridge-metrics changed).

---

## Execution notes (2026-12-05)

- All three tasks shipped. Allowlist: the Stability board (unit 6 rounding) and top-list tie order
  (EI agent order vs name). Everything else in the posted embed is byte-identical on the fixture.
- `isEntityCombatInactive` was aligned with EI's "no surface counts as active" rule; the unit 8b
  sentinel was updated with it.
- The corpus runner now awaits a check's `run`, so the embed capture can await the notifier.
