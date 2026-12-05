# axilog native unit 6 — Defense, support, healing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Re-source crowd control, incoming disruptions, down contribution, outgoing healing/barrier, incoming damage, and boon strips from axilog's native `blocks.cc`, `blocks.defenses`, `blocks.support`, `blocks.contribution`, `blocks.healing` and `blocks.damage` instead of Elite Insights' `statsAll` / `defenses` / `support` / `extHealingStats` / `extBarrierStats` / `totalDamageTaken` / `skillMap` shapes.

**Architecture:** Two new readers own the new block shapes: `nativeSupport.ts` (`cc`, `defenses`, `support`, the strip half of `contribution`) and `nativeHealing.ts` (`healing`). `nativeDamage.ts` gains two additive exports for the incoming side of `blocks.damage`. `combatMetrics.ts` gains entity-keyed twins of its six EI functions, with **unchanged return types**; the EI `player` versions stay for the callers that belong to units 8 and 10 and die at Step N. `computeHealEffectivenessData.ts` and `computeStripSpikesData.ts` are rewritten in place over `squadEntities(details.native)`, keeping their exported types byte-for-byte. Every block path a reader touches goes into `CARRIED_PATHS` in the same unit (Task 3), not afterwards.

**Tech Stack:** TypeScript, vitest, `@axiapps/axilog` 1.24.0 native container (schema 1.0), `@axiapps/bridge-metrics` workspace package.

**Spec:** `docs/superpowers/specs/2026-08-16-axilog-native-format-migration-design.md` (unit 6 in the migration-units table)

## Scope

Spec unit 6 lists three modules: `combatMetrics.ts`, `computeHealEffectivenessData.ts`, `computeStripSpikesData.ts`. All three are covered. One addition: `computeFightDiffMode.ts` carries an explicit unit-4 note that its `squadPlayers` reads survive "only for the defense, barrier and stability reads, which units 5 and 6 own", and `computeFightBreakdown.ts` reads the same strip/barrier fields. Both already iterate native entities for everything else, so Task 7 moves their unit-6 reads (and nothing else) onto the new twins. Their other EI reads (`getPlayerCleansesArcdps`, `statsAll[0].saved`, `boonsAppliedCount`) stay.

Callers that are **not** migrated here, because they belong to later units: `computePlayerAggregation.ts` and `dashboardMetrics.ts` (unit 8), `discord.ts` (unit 10), `ExpandableLogCard.tsx` (unit 8/10). They keep calling the EI `player` functions, which are left untouched.

## Global Constraints

- The native container is **schema 1.0, axilog 1.24.0**. This unit must not require a schema change; if it does, that is a finding to report, not a change to make silently. No change to axilog itself.
- Every task is pinned by the **equality oracle** (`src/test/axilogOracle.ts` in app tests; a direct `parseFile` + `parseFileEi` pair in `packages/bridge-metrics` tests, as `boonGeneration.native.test.ts` already does): parse `test-fixtures/axilog/wvw-small.anon.zevtc` both ways at the same axilog version and assert equality, or an allowlist entry whose `reason` names which side is right.
- Both oracle parses use `{ everything: true }`, never an enumerated option list.
- **Every task includes at least one sentinel test** — behaviour against an absent block, a `not_computed`/`unsupported` coverage state, or an absent `detail` — not only populated data (spec gate).
- Join EI players to native entities by `instanceID` ↔ `instid` (targets: `id` ↔ `agent_addr`), **never** by `id`; EI `players[]` has no `id`. EI `profession` is native `elite_spec` (`getEntityProfession`).
- Consumer return types do not change: `HealEffectivenessFight`, `HealEffectivenessSkillRow`, `StripFight`, `StripPlayer`, `StripSpikesData`, `StripSpikesFrame`, and the `number` / `{ strips, cc }` shapes of `combatMetrics`.
- vitest always runs with `--maxWorkers=2` (`npx vitest run <path> --maxWorkers=2`); this machine runs heavy apps alongside dev work.
- `npm run validate` (typecheck + lint at `--max-warnings 0`) must pass before each commit.
- `packages/bridge-metrics` is consumed via `dist/`: after touching it, rebuild with `(cd packages/bridge-metrics && npx tsup)` or you get phantom TS2305 errors. A new module needs an entry in `packages/bridge-metrics/tsup.config.ts`, an `exports` entry in `packages/bridge-metrics/package.json`, and an `export *` line in `packages/bridge-metrics/src/index.ts`. Its own tests do not run under `npm run test:unit`; run `npm --prefix packages/bridge-metrics test` as well.
- Renderer stats code changes ship in the published viewer: rebuild it with `npm run build:viewer` and commit `docs/view` (Task 8).
- Commits are **unsigned**: `git -c commit.gpgsign=false commit ...`, ending with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Only anonymized fixtures: `test-fixtures/axilog/*.anon.zevtc`. Never add a raw `.zevtc` or an un-obfuscated details JSON.

---

## Measured facts this plan rests on

Probed against `test-fixtures/axilog/wvw-small.anon.zevtc` at axilog 1.24.0 (`schema: "1.0"`), parsed both ways with `{ everything: true }`. Every mapping was confirmed per squad player on real data, joining EI `players[].instanceID` to native `entities[].instid`. EI has 41 players (37 squad + 4 `notInSquad`); native has 37 `squad` + 4 `friendly_player`. Encounter `duration_ms` = EI `durationMS` = 49285.

**Coverage.** `coverage.cc`, `contribution`, `damage`, `defenses`, `healing`, `support`, `boons` are all `present`. `blocks.cc`, `defenses`, `support`, `contribution` and `healing` each hold rows for **squad + friendly_player only**, and every one of the 37 squad entities has a row in each. `blocks.healing.extension` is `{ version: "2.16rc1", revision: 2 }`.

### Field map

| EI field (per squad player) | Native source | Result |
|---|---|---|
| `statsAll[0].appliedCrowdControl` | `blocks.cc.by_entity[id].applied_total` | **37/37 exact** |
| `statsAll[0].appliedCrowdControlDuration` | `blocks.cc.by_entity[id].applied_duration_ms` | **37/37 exact** (both ms) |
| `defenses[0].receivedCrowdControl` | `blocks.defenses.by_entity[id].received_cc_count` | **37/37 exact** |
| `defenses[0].receivedCrowdControlDuration` | `blocks.defenses.by_entity[id].received_cc_duration_ms` | **37/37 exact** (both ms) |
| `defenses[0].boonStrips` | `blocks.defenses.by_entity[id].boon_strips_taken` | **37/37 exact** |
| `defenses[0].boonStripsTime` | `blocks.defenses.by_entity[id].boon_strips_taken_duration_ms` | raw 2/37 (the two zeros); **`ms / 1000 === EI` 37/37 exact**. EI is **seconds**. |
| `statsAll[0].downContribution` | `blocks.contribution.by_entity[id].downs_contribution.damage` | **37/37 exact** |
| Σ `totalDamageDist[][].downContribution` | Σ `contribution.by_entity[id].downs_contribution_by_skill` | **37/37 exact** |
| Σ `statsTargets[i][0].downContribution` | Σ `damage.by_entity[id].per_target[*].detail.downs_contribution_damage` | **37/37 exact** |
| `computeDownContribution(player)` (whole 3-step fallback chain) | `downs_contribution.damage` (already read by `getEntityDownContribution`, unit 4) | **37/37 exact** — the fallback chain collapses to one scalar |
| Σ `extBarrierStats.outgoingBarrierAllies[][].barrier` | Σ `healing.by_entity[id].detail.by_ally[*].barrier` | **37/37 exact** |
| ″ | `healing.by_entity[id].barrier_out` | **36/37 — WRONG source** (see trap below) |
| Σ `extHealingStats.outgoingHealingAllies[][].healing` | Σ `healing.by_entity[id].detail.by_ally[*].healing` | **37/37 exact**; per-ally positional equality also holds |
| ″ | `healing.by_entity[id].outgoing_total` / `outgoing_allies` | **23/37 / 18/37 — WRONG sources** |
| `defenses[0].damageTaken` | `blocks.damage.by_entity[id].taken` | **37/37 exact** |
| `extHealingStats.totalHealingDist[0][].totalHealing` | `healing.by_entity[id].detail.by_skill[skillId].total` | **197/197 exact**; per-player skill count 37/37 |
| `extHealingStats.totalHealingDist[0][].hits` | `healing.by_entity[id].detail.by_skill[skillId].hits` | **197/197 exact** |
| `totalDamageTaken[phase][].totalDamage` | `damage.by_entity[id].by_skill_taken[skillId].total` | **1391/1391 exact**; per-player skill count 37/37 |
| `totalDamageTaken[phase][].hits` | `by_skill_taken[skillId].outcomes.attempt_hits ?? .hits` | **1391/1391** (1383 via `attempt_hits`, 8 via the `hits` fallback) |
| ″ | `by_skill_taken[skillId].hits` alone | **819/1391 — WRONG** |
| `skillMap["s<id>"].name` (with `buffMap["b<id>"]` fallback) | `catalogs.skills[id].name` (with `catalogs.buffs[id]` fallback) | **240/240 exact** on raw names; all 240 ids resolve in `catalogs.skills`, 1 is the honest placeholder `Skill <id>` on both sides |
| ″ via `resolveSkillMeta` (unit 4, applies `variant_label`) | `"<name> (<variant_label>)"` | 238/240; **73014** `Harrier's Toss` and **72089** `Path to Victory` gain ` (Primal Burst)` |
| `skillMap`/`buffMap` icons | `catalogs.skills[id].icon` | **EI 0/240, native 235/240** — absent → present |
| `support[0].boonStrips` | `blocks.support.by_entity[id].strips` | **37/37 exact** |
| `support[0].boonStripsTime` | `blocks.support.by_entity[id].strips_duration_ms` | raw 21/37 (the zeros); **`ms / 1000 === EI` 37/37 exact**. EI is **seconds**. |
| `support[0].boonStripDownContribution` | `blocks.contribution.by_entity[id].downs_contribution.strips` | **37/37 exact** |
| `support[0].boonStripDownContributionTime` (not read today) | `downs_contribution.strips_duration_ms` | **`ms / 1000 === EI` 37/37 exact** |
| `selfBuffs`/`squadBuffs` `[1122].buffData[0].generation` | `boons.by_entity[id]['1122'].generation.self_pct` / `squad_pct` | 37/37 within 0.011 (EI rounds to 3 dp) |
| `applySquadStabilityGeneration` → `player.stabGeneration` | `getEntityBoonGenerationMs` (unit 5a) self + squad | **9/37 exact, max |Δ| 0.886 s** — EI rounding only (see below) |
| `defenses[0].damageBarrier` (Task 7) | `blocks.defenses.by_entity[id].barrier_damage` | **37/37 exact** |
| Σ `extBarrierStats.outgoingBarrier[]` (Task 7) | `blocks.healing.by_entity[id].barrier_out` | **37/37 exact** |

**No field in scope lacks a native source.** axilog needs no change for this unit.

### Traps, each of which passes casual inspection

**1. `outgoing_total` / `outgoing_allies` / `barrier_out` are not EI's "allies" sums.** EI's `outgoingHealingAllies`/`outgoingBarrierAllies` are positional over all 41 players (squad + friendly) and include self-healing at the healer's own index. Native's equivalent is `detail.by_ally`, keyed by ally entity id with the healer at its own id. The scalars measure something else: entity 21 heals allies for 74,373 but `outgoing_total` is 88,169; its barrier to allies is 70,931 and so is `barrier_out`, which is why `barrier_out` matches 36/37 and fails only where a player put barrier on a non-player (one entity: allies 4,684 vs `barrier_out` 14,052). `barrier_out` **is** EI's `extBarrierStats.outgoingBarrier` (37/37), which Task 7 needs. Do not "simplify" `by_ally` sums to the scalars.

**2. EI's strip durations are seconds; native's are ms; the consumers treat EI's as ms.** `defenses[0].boonStripsTime` and `support[0].boonStripsTime` are seconds (EI = native / 1000 exactly, 37/37 each). `computeIncomingDisruptions` passes `defenses[0].boonStripsTime` to `resolveDisruptionValue` as `durationMs`, so under the `duration` method incoming strips read 1000× too low, and under `tiered` every strip lands in the short tier. The default method is `count`, so **no default display moves**. Native fixes this by construction; the oracle carries an allowlist entry for `duration`/`tiered` incoming strips (native right). `computeStripSpikesData` displays `stripTime` in seconds today, so its native reader must divide by 1000 to keep the number. (`dashboardMetrics.getPlayerStrips` has the same seconds-as-ms bug for outgoing strips; it belongs to unit 8 and is recorded as a follow-up, not fixed here.)

**3. Native `hits` on incoming rows is not EI `hits`.** As in unit 5b, EI's `hits` is the attempt count: `outcomes.attempt_hits`. 8 of 1391 `by_skill_taken` rows carry no `outcomes` at all — all skill 23279 `Self Cast OnActivate`, e.g. entity 14 `{ total: 2, hits: 2 }` against EI `{ totalDamage: 2, hits: 2 }` — and there native `hits` equals EI `hits`. The rule is `outcomes?.attempt_hits ?? hits`, which gives 1391/1391. Do not reuse `getEntitySkillRows` (outgoing, reads native `hits`, pinned by unit 4).

**4. `applySquadStabilityGeneration` still reads EI.** Unit 5a added `getEntityBoonGenerationMs` but never switched this function: `getPlayerBoonGenerationMs` reads `player.selfBuffs`/`squadBuffs`. Stability is an intensity buff, so `computeGenerationMs` multiplies the generation number by `durationMs × count` without dividing by 100. EI rounds generation to 3 dp; native does not. A 0.0005 rounding step × 49,285 ms × 36 squad members ≈ 0.89 s, which is exactly the observed max |Δ| of 0.886 s. Native is right; the oracle allowlists it with that bound rather than an open tolerance.

**5. Healing coverage has a real `unsupported` state.** A log recorded without the arcdps healing addon reports `coverage.healing: "unsupported"` and omits `blocks.healing`. EI omitted `extHealingStats` in the same case and every consumer read 0. Readers here return `null` ("not measured") when the block or a row's `detail` is absent; consumers map `null` to the same 0 they show today, because their return types cannot carry the distinction. That loss is recorded as a follow-up, not solved here. `runs_extension` is `false` on 19 of 41 rows on this fixture while all 41 carry `detail` — relayed numbers are real numbers; do not zero them.

**6. Strip duration magnitudes.** Entity 3 (`Anon107`): `strips` 75, `strips_duration_ms` 2,151,338,490 (EI 2,151,338.49 s, ≈597 h on a 49 s fight — the remaining duration of stripped long-lived boons). It matches EI exactly, so nothing moves; noted so nobody "fixes" it as a decode bug.

### Reference values for the tests

| Entity | Fact |
|---|---|
| 0 | `cc.applied_total` 4, `applied_duration_ms` 7960 (EI 4 / 7960) |
| 3 (`Anon107`) | `support.strips` 75; `downs_contribution` `{ strips: 9, strips_duration_ms: 238151, damage: 12094 }`; EI `boonStripDownContribution` 9, `boonStripDownContributionTime` 238.151 |
| 14 | `damage.taken` 51762 (EI 51762); `by_skill_taken['23279']` has no `outcomes`, `hits` 2 |
| 17 | `downs_contribution.damage` 27408 (EI 27408) — the squad's top |
| 21 | by-ally barrier 70931 = `barrier_out`; by-ally healing 74373 vs `outgoing_total` 88169; top heal skill 53183 `Illusionary Inspiration` `{ total: 16407, hits: 47 }` |
| 29 | `boon_strips_taken` 27, `boon_strips_taken_duration_ms` 867895 (EI 27 / 867.895); `received_cc_count` 3, `received_cc_duration_ms` 4000 |

Squad totals: healing to allies 838,003 (80,366 = 9.6% of it to `friendly_player` rows; barrier to friendlies 0 of 281,554); damage taken 1,056,781; strips 437 (16 players non-zero); strip down-contribution 40 (9 players); CC applied 34; down contribution 294,724; incoming strips 291; incoming CC 34.

### Carry-set cost (Task 3)

`blocks.defenses` 20.0 KB, `blocks.support` 10.6 KB, `blocks.healing` 48.2 KB (30.4 KB without `detail.by_skill`/`barrier_by_skill`, which `computeHealEffectivenessData` needs, so carry it whole), `blocks.cc.by_entity` 3.8 KB. `blocks.contribution` and `blocks.damage` are already carried. Total addition ≈ 82.6 KB.

### Fixture vacuity

`test-fixtures/native/*.json` are carry-set snapshots generated by `scripts/generate-native-fixtures.mjs` at axilog 1.10.2. Their `native.blocks` holds only `replay`, `damage`, `series`, `contribution`, `boons`, `conditions` and `cc` (with `taken_events` only, no `by_entity`), and no `defenses`/`support`/`healing`. After this unit, `mergeStripSpikes.test.ts` and the strip/heal slices of `aggregatorFrames.test.ts` would compare empty to empty and pass vacuously. The raw `testdata/` logs the script reads are not in this worktree, so the fixtures cannot be regenerated here. Task 6 adds a non-vacuity guard over the anonymized fixture instead; regenerating `test-fixtures/native/` is a follow-up.

---

## Deliberate non-goals

1. **No return-type change.** `combatMetrics` twins return the same `number` / `{ strips, cc }` shapes; the renderer modules keep every exported type.
2. **Do not delete or edit the EI `player` functions** in `combatMetrics.ts`. Units 8 and 10 still call them; Step N deletes them.
3. **Do not touch `getEntitySkillRows` or any existing `nativeDamage.ts` export.** Task 2 only adds.
4. **Do not fix `dashboardMetrics.getPlayerStrips`'s seconds-as-ms bug** or scope `computeSquadHealing` to squad-only allies. Both would move numbers outside this unit; record them as follow-ups.
5. **Do not hand-edit `test-fixtures/native/*.json`.**
6. **Do not migrate cleanses, resurrects (`statsAll[0].saved`) or `boonsAppliedCount`** in Task 7.
7. **No EI deletion.** `parseFileEi` stays wired.

---

## File structure

| File | Responsibility |
|---|---|
| `packages/bridge-metrics/src/nativeSupport.ts` (create) | The only file that knows `blocks.cc.by_entity`, `blocks.defenses`, `blocks.support` and the strip half of `blocks.contribution`. |
| `packages/bridge-metrics/src/nativeHealing.ts` (create) | The only file that knows `blocks.healing`. |
| `packages/bridge-metrics/src/nativeDamage.ts` (modify, additive) | `getEntityDamageTakenTotal`, `getEntityIncomingSkillRows`. |
| `packages/bridge-metrics/src/combatMetrics.ts` (modify, additive) | Entity-keyed twins + `computeSquadStabilityGenerationNative`. |
| `packages/bridge-metrics/{tsup.config.ts,package.json,src/index.ts}` (modify) | Register the two new modules. |
| `packages/bridge-metrics/src/__tests__/nativeSupport.test.ts`, `nativeHealing.test.ts`, `combatMetrics.native.test.ts` (create) | Reader + twin oracles and sentinels. |
| `src/main/nativeCarrySet.ts`, `src/main/__tests__/nativeCarrySet.test.ts` (modify) | Carry the four new paths; guard them through the real seam. |
| `src/renderer/stats/computeHealEffectivenessData.ts` (modify) | Native rewrite. |
| `src/renderer/stats/computeStripSpikesData.ts` (modify) | Native rewrite. |
| `src/test/legacy/computeHealEffectivenessDataEi.ts`, `computeStripSpikesDataEi.ts` (create) | Verbatim pre-migration copies, test-only, deleted at Step N. |
| `src/renderer/__tests__/computeHealEffectivenessData.test.ts`, `computeStripSpikesData.test.ts` (modify) | Hand-built EI details → hand-built native stubs. |
| `src/test/__tests__/unit6DefenseSupport.oracle.test.ts` (create) | The unit's app-level oracle. |
| `src/renderer/stats/computeFightDiffMode.ts`, `computeFightBreakdown.ts` (modify) | Unit-6 reads only. |
| `docs/axilog-cutover-report.md` (modify), `docs/view` (rebuild) | Record + ship. |

---

### Task 1: The native support reader

**Files:**
- Create: `packages/bridge-metrics/src/nativeSupport.ts`
- Create: `packages/bridge-metrics/src/__tests__/nativeSupport.test.ts`
- Modify: `packages/bridge-metrics/src/index.ts`, `packages/bridge-metrics/tsup.config.ts`, `packages/bridge-metrics/package.json`

**Interfaces (produced):**
- `interface NativeCountDuration { count: number; durationMs: number }`
- `getEntityCcApplied(details, entityId): NativeCountDuration | null` — `blocks.cc.by_entity`
- `getEntityCcReceived(details, entityId): NativeCountDuration | null` — `defenses.received_cc_count/_duration_ms`
- `getEntityStripsTaken(details, entityId): NativeCountDuration | null` — `defenses.boon_strips_taken/_duration_ms`
- `getEntityStrips(details, entityId): NativeCountDuration | null` — `support.strips/strips_duration_ms`
- `getEntityStripDownContribution(details, entityId): NativeCountDuration | null` — `contribution.by_entity[id].downs_contribution.strips/strips_duration_ms`
- `getEntityBarrierAbsorbed(details, entityId): number` — `defenses.barrier_damage` (Task 7)

Rule for every reader: **`null` when the block's `by_entity` is absent** (not computed / not carried), **`{ count: 0, durationMs: 0 }` when the block is present but the entity has no row**. Durations are always ms.

- [ ] **Step 1: Write the failing test**

```ts
/**
 * Oracle + sentinels for nativeSupport. The load-bearing rule: EI reports
 * strip durations in SECONDS, native in ms, and EI's value is exactly
 * native / 1000 on 37/37 players for both directions.
 */
import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { parseFile, parseFileEi } from '@axiapps/axilog';
import { squadEntities } from '../nativeRoster';
import {
    getEntityCcApplied, getEntityCcReceived, getEntityStripsTaken,
    getEntityStrips, getEntityStripDownContribution, getEntityBarrierAbsorbed,
} from '../nativeSupport';

const FIXTURE = path.resolve(__dirname, '../../../../test-fixtures/axilog/wvw-small.anon.zevtc');
const native: any = parseFile(FIXTURE, { everything: true } as any);
const ei: any = parseFileEi(FIXTURE, { everything: true } as any);
const details = { native };
const pairs = ei.players
    .filter((p: any) => !p.notInSquad)
    .map((p: any) => [p, native.entities.find((e: any) => e.instid === p.instanceID)] as const);

describe('nativeSupport oracle', () => {
    it('joins every squad player by instid', () => {
        expect(pairs).toHaveLength(37);
        expect(pairs.every(([, e]: any) => e?.role === 'squad')).toBe(true);
        expect(squadEntities(native)).toHaveLength(37);
    });

    it('matches EI on CC applied/received, strips taken, strips out and strip down-contribution', () => {
        for (const [p, e] of pairs as any) {
            const s = p.statsAll[0]; const d = p.defenses[0]; const sup = p.support[0];
            expect(getEntityCcApplied(details, e.id)).toEqual({ count: s.appliedCrowdControl, durationMs: s.appliedCrowdControlDuration });
            expect(getEntityCcReceived(details, e.id)).toEqual({ count: d.receivedCrowdControl, durationMs: d.receivedCrowdControlDuration });
            const taken = getEntityStripsTaken(details, e.id)!;
            expect([taken.count, taken.durationMs / 1000]).toEqual([d.boonStrips, d.boonStripsTime]);
            const out = getEntityStrips(details, e.id)!;
            expect([out.count, out.durationMs / 1000]).toEqual([sup.boonStrips, sup.boonStripsTime]);
            const down = getEntityStripDownContribution(details, e.id)!;
            expect([down.count, down.durationMs / 1000]).toEqual([sup.boonStripDownContribution, sup.boonStripDownContributionTime]);
            expect(getEntityBarrierAbsorbed(details, e.id)).toBe(d.damageBarrier);
        }
    });

    it('pins the reference rows', () => {
        expect(getEntityStrips(details, 3)).toEqual({ count: 75, durationMs: 2151338490 });
        expect(getEntityStripDownContribution(details, 3)).toEqual({ count: 9, durationMs: 238151 });
        expect(getEntityStripsTaken(details, 29)).toEqual({ count: 27, durationMs: 867895 });
        expect(getEntityCcReceived(details, 29)).toEqual({ count: 3, durationMs: 4000 });
        expect(getEntityCcApplied(details, 0)).toEqual({ count: 4, durationMs: 7960 });
    });
});

describe('nativeSupport sentinels', () => {
    it('returns null — not zero — when the block was never computed or carried', () => {
        const bare = { native: { ...native, blocks: {}, coverage: { ...native.coverage, support: 'not_computed' } } };
        expect(getEntityStrips(bare, 3)).toBeNull();
        expect(getEntityStripsTaken(bare, 29)).toBeNull();
        expect(getEntityCcApplied(bare, 0)).toBeNull();
        expect(getEntityStripDownContribution(bare, 3)).toBeNull();
        expect(getEntityStrips({}, 3)).toBeNull();
    });

    it('returns a zero row when the block is present and the entity simply has none', () => {
        expect(getEntityStrips(details, 999_999)).toEqual({ count: 0, durationMs: 0 });
    });

    it('reads cc.by_entity even when only taken_events rode along beside it', () => {
        const narrow = { native: { blocks: { cc: { taken_events: {} } } } };
        expect(getEntityCcApplied(narrow, 0)).toBeNull();
    });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npm --prefix packages/bridge-metrics test -- nativeSupport`
Expected: FAIL — `Cannot find module '../nativeSupport'`.

- [ ] **Step 3: Write the reader**

```ts
/**
 * The only reader that knows `blocks.cc.by_entity`, `blocks.defenses`,
 * `blocks.support` and the strip half of `blocks.contribution`.
 *
 * Durations are ms everywhere here. Elite Insights reports both
 * `boonStripsTime` fields in SECONDS (EI === native / 1000 exactly on the
 * reference fixture), and the EI-era consumers fed them to code expecting ms.
 *
 * `null` means "this block is not here" (not computed, or not carried);
 * a zero row means "the block is here and this entity did nothing".
 */
export interface NativeCountDuration { count: number; durationMs: number }

const ZERO: NativeCountDuration = { count: 0, durationMs: 0 };
const nativeOf = (details: any): any => details?.native ?? null;

const rowOf = (details: any, block: string, entityId: number): any | null | undefined => {
    const byEntity = nativeOf(details)?.blocks?.[block]?.by_entity;
    if (!byEntity || typeof byEntity !== 'object') return undefined;
    return byEntity[String(entityId)] ?? null;
};

const pair = (row: any | null | undefined, count: (r: any) => unknown, ms: (r: any) => unknown): NativeCountDuration | null => {
    if (row === undefined) return null;
    if (row === null) return { ...ZERO };
    return { count: Number(count(row) ?? 0), durationMs: Number(ms(row) ?? 0) };
};

export const getEntityCcApplied = (details: any, entityId: number) =>
    pair(rowOf(details, 'cc', entityId), (r) => r.applied_total, (r) => r.applied_duration_ms);

export const getEntityCcReceived = (details: any, entityId: number) =>
    pair(rowOf(details, 'defenses', entityId), (r) => r.received_cc_count, (r) => r.received_cc_duration_ms);

export const getEntityStripsTaken = (details: any, entityId: number) =>
    pair(rowOf(details, 'defenses', entityId), (r) => r.boon_strips_taken, (r) => r.boon_strips_taken_duration_ms);

export const getEntityStrips = (details: any, entityId: number) =>
    pair(rowOf(details, 'support', entityId), (r) => r.strips, (r) => r.strips_duration_ms);

export const getEntityStripDownContribution = (details: any, entityId: number) =>
    pair(
        rowOf(details, 'contribution', entityId),
        (r) => r.downs_contribution?.strips,
        (r) => r.downs_contribution?.strips_duration_ms,
    );

export const getEntityBarrierAbsorbed = (details: any, entityId: number): number =>
    Number(rowOf(details, 'defenses', entityId)?.barrier_damage ?? 0);
```

- [ ] **Step 4: Register the module and rebuild**

Add `nativeSupport: 'src/nativeSupport.ts'` to `tsup.config.ts` `entry`, an `"./nativeSupport"` entry to `package.json` `exports` (same shape as `./nativeConditions`), and `export * from './nativeSupport';` to `src/index.ts` after `./nativeConditions`.

Run: `(cd packages/bridge-metrics && npx tsup)`

- [ ] **Step 5: Run the test to verify it passes**

Run: `npm --prefix packages/bridge-metrics test -- nativeSupport`
Expected: PASS, 6 cases.

- [ ] **Step 6: Commit**

```bash
git add packages/bridge-metrics/src/nativeSupport.ts packages/bridge-metrics/src/__tests__/nativeSupport.test.ts \
        packages/bridge-metrics/src/index.ts packages/bridge-metrics/tsup.config.ts packages/bridge-metrics/package.json
git -c commit.gpgsign=false commit -m "feat(support): read cc, defenses, support and strip contribution from native

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: The native healing reader and incoming skill rows

**Files:**
- Create: `packages/bridge-metrics/src/nativeHealing.ts`
- Create: `packages/bridge-metrics/src/__tests__/nativeHealing.test.ts`
- Modify: `packages/bridge-metrics/src/nativeDamage.ts` (additive only)
- Modify: `packages/bridge-metrics/src/index.ts`, `tsup.config.ts`, `package.json`

**Interfaces (produced):**
- `interface NativeAllyOutput { healing: number; barrier: number }`
- `interface NativeAmountRow { skillId: number; total: number; hits: number }`
- `getEntityAllyOutput(details, entityId): NativeAllyOutput | null` — Σ `detail.by_ally[*].healing` / `.barrier`; `null` when `blocks.healing` or the row's `detail` is absent
- `getEntityBarrierOut(details, entityId): number` — `healing.by_entity[id].barrier_out` (EI `extBarrierStats.outgoingBarrier`, Task 7)
- `getEntityHealingSkillRows(details, entityId): NativeAmountRow[]` — `detail.by_skill`; `[]` when not measured
- `hasHealingBlock(details): boolean`
- in `nativeDamage.ts`: `getEntityDamageTakenTotal(details, entityId): number` (`taken`) and `getEntityIncomingSkillRows(details, entityId): NativeAmountRow[]` (`by_skill_taken`, `hits = outcomes?.attempt_hits ?? hits ?? 0`)

- [ ] **Step 1: Write the failing test**

```ts
/**
 * Two traps: (1) `outgoing_total`/`outgoing_allies`/`barrier_out` are not
 * EI's allies sums — `detail.by_ally` is (37/37); (2) incoming `hits` is
 * `outcomes.attempt_hits`, falling back to `hits` on the 8 rows with no
 * `outcomes` (skill 23279), for 1391/1391.
 */
import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { parseFile, parseFileEi } from '@axiapps/axilog';
import { getEntityAllyOutput, getEntityBarrierOut, getEntityHealingSkillRows, hasHealingBlock } from '../nativeHealing';
import { getEntityDamageTakenTotal, getEntityIncomingSkillRows } from '../nativeDamage';

const FIXTURE = path.resolve(__dirname, '../../../../test-fixtures/axilog/wvw-small.anon.zevtc');
const native: any = parseFile(FIXTURE, { everything: true } as any);
const ei: any = parseFileEi(FIXTURE, { everything: true } as any);
const details = { native };
const pairs = ei.players
    .filter((p: any) => !p.notInSquad)
    .map((p: any) => [p, native.entities.find((e: any) => e.instid === p.instanceID)] as const);
const sumPhases = (arr: any[] | undefined, f: string) =>
    (arr ?? []).reduce((s, ph) => s + (ph ?? []).reduce((t: number, x: any) => t + Number(x?.[f] ?? 0), 0), 0);

describe('nativeHealing oracle', () => {
    it('matches EI outgoing healing and barrier to allies for every squad player', () => {
        for (const [p, e] of pairs as any) {
            expect(getEntityAllyOutput(details, e.id)).toEqual({
                healing: sumPhases(p.extHealingStats?.outgoingHealingAllies, 'healing'),
                barrier: sumPhases(p.extBarrierStats?.outgoingBarrierAllies, 'barrier'),
            });
        }
    });

    it('matches EI per-skill healing (197 rows)', () => {
        let rows = 0;
        for (const [p, e] of pairs as any) {
            const native = new Map(getEntityHealingSkillRows(details, e.id).map((r) => [r.skillId, r]));
            const eiRows = p.extHealingStats?.totalHealingDist?.[0] ?? [];
            expect(native.size).toBe(eiRows.length);
            for (const r of eiRows) {
                rows += 1;
                expect(native.get(r.id)).toEqual({ skillId: r.id, total: r.totalHealing, hits: r.hits });
            }
        }
        expect(rows).toBe(197);
    });

    it('matches EI damage taken and per-skill incoming damage (1391 rows)', () => {
        let rows = 0;
        for (const [p, e] of pairs as any) {
            expect(getEntityDamageTakenTotal(details, e.id)).toBe(p.defenses[0].damageTaken);
            const native = new Map(getEntityIncomingSkillRows(details, e.id).map((r) => [r.skillId, r]));
            for (const phase of p.totalDamageTaken ?? []) for (const r of phase ?? []) {
                rows += 1;
                expect(native.get(r.id)).toEqual({ skillId: r.id, total: r.totalDamage, hits: r.hits });
            }
        }
        expect(rows).toBe(1391);
    });

    it('does not use the scalars that look like the answer', () => {
        const h = native.blocks.healing.by_entity['21'];
        expect(getEntityAllyOutput(details, 21)).toEqual({ healing: 74373, barrier: 70931 });
        expect(h.outgoing_total).toBe(88169);
        expect(getEntityBarrierOut(details, 21)).toBe(70931);
    });
});

describe('nativeHealing sentinels', () => {
    it('reports not-measured, not zero, when the healing addon did not run (coverage unsupported)', () => {
        const { healing: _omitted, ...blocks } = native.blocks;
        const unsupported = { native: { ...native, blocks, coverage: { ...native.coverage, healing: 'unsupported' } } };
        expect(hasHealingBlock(unsupported)).toBe(false);
        expect(getEntityAllyOutput(unsupported, 21)).toBeNull();
        expect(getEntityHealingSkillRows(unsupported, 21)).toEqual([]);
        // Incoming damage lives on blocks.damage and must survive it.
        expect(getEntityDamageTakenTotal(unsupported, 14)).toBe(51762);
    });

    it('treats a row without `detail` as not measured instead of substituting outgoing_total', () => {
        const row = { ...native.blocks.healing.by_entity['21'] };
        delete row.detail;
        const noDetail = { native: { blocks: { healing: { by_entity: { 21: row } } } } };
        expect(getEntityAllyOutput(noDetail, 21)).toBeNull();
    });

    it('falls back to `hits` on an incoming row that carries no outcomes', () => {
        const row = getEntityIncomingSkillRows(details, 14).find((r) => r.skillId === 23279);
        expect(native.blocks.damage.by_entity['14'].by_skill_taken['23279'].outcomes).toBeUndefined();
        expect(row).toEqual({ skillId: 23279, total: 2, hits: 2 });
    });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npm --prefix packages/bridge-metrics test -- nativeHealing`
Expected: FAIL — `Cannot find module '../nativeHealing'`.

- [ ] **Step 3: Write the reader and the two `nativeDamage` additions**

`packages/bridge-metrics/src/nativeHealing.ts`:

```ts
/**
 * The only reader that knows `blocks.healing`.
 *
 * EI's `outgoingHealingAllies`/`outgoingBarrierAllies` are positional over
 * every friendly player and include self-healing; native's equivalent is
 * `detail.by_ally`, keyed by ally id with the healer at its own id. The
 * row-level scalars (`outgoing_total`, `outgoing_allies`, `barrier_out`)
 * measure something else and match EI's allies sums on 23/37, 18/37 and
 * 36/37 players respectively — do not swap them in.
 *
 * `null` = not measured: `coverage.healing` is `unsupported` on a log
 * recorded without the arcdps healing addon, and the block is omitted.
 */
export interface NativeAllyOutput { healing: number; barrier: number }
export interface NativeAmountRow { skillId: number; total: number; hits: number }

const healingOf = (details: any): any => details?.native?.blocks?.healing ?? null;
const rowOf = (details: any, entityId: number): any => healingOf(details)?.by_entity?.[String(entityId)] ?? null;

export const hasHealingBlock = (details: any): boolean => Boolean(healingOf(details)?.by_entity);

export const getEntityAllyOutput = (details: any, entityId: number): NativeAllyOutput | null => {
    if (!hasHealingBlock(details)) return null;
    const row = rowOf(details, entityId);
    if (!row) return { healing: 0, barrier: 0 };
    const byAlly = row.detail?.by_ally;
    if (!byAlly) return null;
    let healing = 0;
    let barrier = 0;
    for (const v of Object.values<any>(byAlly)) {
        healing += Number(v?.healing ?? 0);
        barrier += Number(v?.barrier ?? 0);
    }
    return { healing, barrier };
};

export const getEntityBarrierOut = (details: any, entityId: number): number =>
    Number(rowOf(details, entityId)?.barrier_out ?? 0);

export const getEntityHealingSkillRows = (details: any, entityId: number): NativeAmountRow[] =>
    Object.entries<any>(rowOf(details, entityId)?.detail?.by_skill ?? {}).map(([id, v]) => ({
        skillId: Number(id),
        total: Number(v?.total ?? 0),
        hits: Number(v?.hits ?? 0),
    }));
```

Append to `packages/bridge-metrics/src/nativeDamage.ts` (no existing export changes):

```ts
export const getEntityDamageTakenTotal = (details: any, entityId: number): number =>
    Number(damageOf(details, entityId)?.taken ?? 0);

/**
 * Incoming per-skill damage. `hits` is EI's `hits` — the ATTEMPT count,
 * `outcomes.attempt_hits` — not native `hits` (819/1391 on the fixture).
 * Rows with no `outcomes` (8/1391, all skill 23279) fall back to `hits`,
 * which equals EI there.
 */
export const getEntityIncomingSkillRows = (
    details: any, entityId: number,
): Array<{ skillId: number; total: number; hits: number }> =>
    Object.entries<any>(damageOf(details, entityId)?.by_skill_taken ?? {}).map(([id, v]) => ({
        skillId: Number(id),
        total: Number(v?.total ?? 0),
        hits: Number(v?.outcomes?.attempt_hits ?? v?.hits ?? 0),
    }));
```

- [ ] **Step 4: Register the module and rebuild**

As Task 1 Step 4, for `nativeHealing`. Run: `(cd packages/bridge-metrics && npx tsup)`

- [ ] **Step 5: Run the tests**

Run: `npm --prefix packages/bridge-metrics test -- nativeHealing nativeDamage`
Expected: PASS; the existing `nativeDamage` tests are unchanged and still pass.

- [ ] **Step 6: Commit**

```bash
git add packages/bridge-metrics/src/nativeHealing.ts packages/bridge-metrics/src/__tests__/nativeHealing.test.ts \
        packages/bridge-metrics/src/nativeDamage.ts packages/bridge-metrics/src/index.ts \
        packages/bridge-metrics/tsup.config.ts packages/bridge-metrics/package.json
git -c commit.gpgsign=false commit -m "feat(healing): read ally healing, barrier and incoming skill rows from native

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Carry the new paths — before anything reads them in the app

Units 4, 5a and 5b each shipped a reader whose block was not in `CARRIED_PATHS`; the app read an absent container while the oracle (full report) passed. This task lands before any consumer switches.

**Files:**
- Modify: `src/main/nativeCarrySet.ts`
- Modify: `src/main/__tests__/nativeCarrySet.test.ts`

- [ ] **Step 1: Write the failing tests**

In the `blocks.cc.taken_events` describe, replace `'leaves the rest of blocks.cc behind'` with:

```ts
it('carries cc.by_entity (unit 6) and still leaves cc.squad behind', () => {
    const out = buildNativeCarrySet(ccReport) as any;
    expect(Object.keys(out.blocks.cc).sort()).toEqual(['by_entity', 'taken_events']);
    expect(out.blocks.cc.squad).toBeUndefined();
});
```

Add a describe:

```ts
describe('carry-set — unit 6 (defense, support, healing)', () => {
    const base = { axilog: { schema: '1.0' }, entities: [], coverage: {} };

    it('declares the four unit-6 paths', () => {
        for (const p of ['blocks.defenses', 'blocks.support', 'blocks.healing', 'blocks.cc.by_entity']) {
            expect(CARRIED_PATHS).toContain(p);
        }
    });

    it('omits blocks.healing when axilog omitted it (coverage unsupported), rather than inventing one', () => {
        const out = buildNativeCarrySet({
            ...base,
            coverage: { healing: 'unsupported' },
            blocks: { support: { by_entity: {} } },
        }) as any;
        expect(out.blocks.healing).toBeUndefined();
        expect(out.blocks.support).toEqual({ by_entity: {} });
    });
});
```

In the regression-guard `it(...)` (real `AxilogManager.parseLog` seam), after the unit 5c block, add an equality check between the carried set and a full parse:

```ts
// Unit 6 — blocks.defenses / support / healing / cc.by_entity. Equality, not
// just non-emptiness: every reader must give the same answer on the carry
// set as on the full report the oracle uses.
const full: any = { native: require('@axiapps/axilog').parseFile(COMMITTED_FIXTURE, { everything: true }) };
for (const e of squad) {
    expect(getEntityCcApplied(details, e.id)).toEqual(getEntityCcApplied(full, e.id));
    expect(getEntityStripsTaken(details, e.id)).toEqual(getEntityStripsTaken(full, e.id));
    expect(getEntityStrips(details, e.id)).toEqual(getEntityStrips(full, e.id));
    expect(getEntityStripDownContribution(details, e.id)).toEqual(getEntityStripDownContribution(full, e.id));
    expect(getEntityAllyOutput(details, e.id)).toEqual(getEntityAllyOutput(full, e.id));
    expect(getEntityHealingSkillRows(details, e.id)).toEqual(getEntityHealingSkillRows(full, e.id));
    expect(getEntityIncomingSkillRows(details, e.id)).toEqual(getEntityIncomingSkillRows(full, e.id));
}
expect(squad.some((e: any) => (getEntityStrips(details, e.id)?.count ?? 0) > 0)).toBe(true);
expect(squad.some((e: any) => (getEntityAllyOutput(details, e.id)?.barrier ?? 0) > 0)).toBe(true);
```

with imports from `@axiapps/bridge-metrics/nativeSupport`, `@axiapps/bridge-metrics/nativeHealing` and `getEntityIncomingSkillRows` from `@axiapps/bridge-metrics/nativeDamage`.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run src/main/__tests__/nativeCarrySet.test.ts --maxWorkers=2`
Expected: FAIL — paths not declared; `getEntityAllyOutput(details, …)` is `null` on the carry set.

- [ ] **Step 3: Add the paths**

Append to `CARRIED_PATHS` (after `'blocks.cc.taken_events'`): `'blocks.cc.by_entity'`, `'blocks.defenses'`, `'blocks.support'`, `'blocks.healing'`. Add a paragraph to the doc comment: "Unit 6 (defense, support, healing) adds `blocks.defenses` (20.0 KB on `wvw-small.anon.zevtc`), `blocks.support` (10.6 KB), `blocks.healing` (48.2 KB — whole, because heal effectiveness reads `detail.by_skill`; 30.4 KB without it) and `blocks.cc.by_entity` (3.8 KB, narrowly — `cc.squad` is still not read). `blocks.contribution` and `blocks.damage` (`taken`, `by_skill_taken`) were already carried." Also correct the `blocks.cc.taken_events` paragraph's claim that `by_entity` "restates what `blocks.series` already carries" — the series has no per-entity applied count/duration.

Check `parse({ blocks })` projection: `CARRIED_BLOCK_PATHS` derives from `CARRIED_PATHS` automatically; confirm `blocks.cc.by_entity` is accepted by the projection the same way `blocks.cc.taken_events` is (`src/main/axilogParser.ts`).

- [ ] **Step 4: Run to verify pass**

Run: `npx vitest run src/main/__tests__/nativeCarrySet.test.ts --maxWorkers=2`
Expected: PASS, including the real-seam guard.

- [ ] **Step 5: Commit**

```bash
git add src/main/nativeCarrySet.ts src/main/__tests__/nativeCarrySet.test.ts
git -c commit.gpgsign=false commit -m "fix(carry-set): carry defenses, support, healing and cc rows for unit 6

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Entity-keyed twins in `combatMetrics.ts`

**Files:**
- Modify: `packages/bridge-metrics/src/combatMetrics.ts` (additive)
- Create: `packages/bridge-metrics/src/__tests__/combatMetrics.native.test.ts`

**Interfaces (produced):**
- `computeEntityOutgoingCrowdControl(details, entityId, method = DEFAULT_DISRUPTION_METHOD): number`
- `computeEntityIncomingDisruptions(details, entityId, method = DEFAULT_DISRUPTION_METHOD): { strips: {total, missed, blocked}; cc: {total, missed, blocked} }`
- `computeEntityDownContribution(details, entityId): number` — `getEntityDownContribution` (unit 4)
- `computeEntitySquadBarrier(details, entityId): number`, `computeEntitySquadHealing(details, entityId): number` — `getEntityAllyOutput(...) ?? 0`
- `computeSquadStabilityGenerationNative(details): Map<number, number>` — entity id → seconds, the native twin of `applySquadStabilityGeneration`'s `player.stabGeneration`

- [ ] **Step 1: Write the failing test**

```ts
/**
 * The EI `player` functions stay (units 8/10 still call them); these are
 * their native twins, pinned against them player by player.
 */
import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { parseFile, parseFileEi } from '@axiapps/axilog';
import {
    computeOutgoingCrowdControl, computeIncomingDisruptions, computeDownContribution,
    computeSquadBarrier, computeSquadHealing, applySquadStabilityGeneration,
    computeEntityOutgoingCrowdControl, computeEntityIncomingDisruptions, computeEntityDownContribution,
    computeEntitySquadBarrier, computeEntitySquadHealing, computeSquadStabilityGenerationNative,
} from '../combatMetrics';

const FIXTURE = path.resolve(__dirname, '../../../../test-fixtures/axilog/wvw-small.anon.zevtc');
const native: any = parseFile(FIXTURE, { everything: true } as any);
const ei: any = parseFileEi(FIXTURE, { everything: true } as any);
const details = { native };
const squad = ei.players.filter((p: any) => !p.notInSquad).map((p: any) => ({ ...p }));
const entityOf = (p: any) => native.entities.find((e: any) => e.instid === p.instanceID);

const ALLOWLIST = {
    incomingStripsDurationMethods: {
        reason: 'Native is right. EI defenses[0].boonStripsTime is in SECONDS (EI === native/1000, 37/37) '
            + 'but computeIncomingDisruptions fed it to resolveDisruptionValue as ms, so `duration` read '
            + '1000x low and `tiered` put every strip in the short tier. Default method `count` is unaffected.',
    },
    stabGeneration: {
        reason: 'Native is right. Stability is an intensity buff, so generation is multiplied by '
            + 'duration x count without /100; EI rounds generation to 3 dp. Bound: 0.0005 x 49285 ms x 36 / 1000.',
    },
};

describe('combatMetrics native twins — oracle', () => {
    it.each(['count', 'duration', 'tiered'] as const)('outgoing CC matches EI under %s', (method) => {
        for (const p of squad) {
            expect(computeEntityOutgoingCrowdControl(details, entityOf(p).id, method)).toBe(computeOutgoingCrowdControl(p, method));
        }
    });

    it('incoming disruptions match EI exactly under the count method', () => {
        for (const p of squad) {
            expect(computeEntityIncomingDisruptions(details, entityOf(p).id, 'count')).toEqual(computeIncomingDisruptions(p, 'count'));
        }
    });

    it('incoming CC matches EI under every method; incoming strips differ only by the allowlisted unit fix', () => {
        expect(ALLOWLIST.incomingStripsDurationMethods.reason.length).toBeGreaterThan(0);
        for (const p of squad) {
            const n = computeEntityIncomingDisruptions(details, entityOf(p).id, 'duration');
            const e = computeIncomingDisruptions(p, 'duration');
            expect(n.cc).toEqual(e.cc);
            // EI fed seconds as ms; native feeds ms. Same quantity, 1000x apart.
            expect(n.strips.total).toBeCloseTo(e.strips.total * 1000, 6);
        }
    });

    it('down contribution, squad barrier and squad healing match EI', () => {
        for (const p of squad) {
            const id = entityOf(p).id;
            expect(computeEntityDownContribution(details, id)).toBe(computeDownContribution(p));
            expect(computeEntitySquadBarrier(details, id)).toBe(computeSquadBarrier(p));
            expect(computeEntitySquadHealing(details, id)).toBe(computeSquadHealing(p));
        }
    });

    it('stability generation matches EI within its own rounding (allowlisted)', () => {
        expect(ALLOWLIST.stabGeneration.reason.length).toBeGreaterThan(0);
        applySquadStabilityGeneration(squad, { durationMS: ei.durationMS, buffMap: ei.buffMap });
        const nativeStab = computeSquadStabilityGenerationNative(details);
        const bound = (0.0005 * 49285 * 36) / 1000;
        let exact = 0;
        for (const p of squad) {
            const v = nativeStab.get(entityOf(p).id) ?? 0;
            expect(Math.abs(v - p.stabGeneration)).toBeLessThanOrEqual(bound);
            if (v === p.stabGeneration) exact += 1;
        }
        expect(nativeStab.size).toBe(37);
        expect(exact).toBeGreaterThan(0);
    });
});

describe('combatMetrics native twins — sentinels', () => {
    it('reads zero, not a throw, when no native container is attached (pre-migration history)', () => {
        expect(computeEntityOutgoingCrowdControl({}, 0)).toBe(0);
        expect(computeEntityIncomingDisruptions({}, 0).strips.total).toBe(0);
        expect(computeEntitySquadHealing({}, 21)).toBe(0);
        expect(computeSquadStabilityGenerationNative({}).size).toBe(0);
    });

    it('reads zero healing/barrier when coverage.healing is unsupported, without touching CC', () => {
        const { healing: _omitted, ...blocks } = native.blocks;
        const unsupported = { native: { ...native, blocks, coverage: { ...native.coverage, healing: 'unsupported' } } };
        expect(computeEntitySquadHealing(unsupported, 21)).toBe(0);
        expect(computeEntitySquadBarrier(unsupported, 21)).toBe(0);
        expect(computeEntityOutgoingCrowdControl(unsupported, 0)).toBe(4);
    });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npm --prefix packages/bridge-metrics test -- combatMetrics.native`
Expected: FAIL — twins not exported.

- [ ] **Step 3: Add the twins**

Append to `combatMetrics.ts` (EI functions above stay untouched):

```ts
import { getEntityCcApplied, getEntityCcReceived, getEntityStripsTaken } from './nativeSupport';
import { getEntityAllyOutput } from './nativeHealing';
import { getEntityDownContribution } from './nativeDamage';
import { getEntityBoonGenerationMs } from './boonGeneration';
import { squadEntities } from './nativeRoster';
import { getEncounterDurationMs } from './nativeEncounter';

// ── Native twins (unit 6). Same return shapes as the EI functions above;
// durations are ms because native reports ms everywhere. ──

export function computeEntityOutgoingCrowdControl(details: any, entityId: number, method: DisruptionMethod = DEFAULT_DISRUPTION_METHOD): number {
    const cc = getEntityCcApplied(details, entityId);
    return resolveDisruptionValue(cc?.count ?? 0, cc?.durationMs ?? 0, method);
}

export function computeEntityIncomingDisruptions(details: any, entityId: number, method: DisruptionMethod = DEFAULT_DISRUPTION_METHOD) {
    const strips = getEntityStripsTaken(details, entityId);
    const cc = getEntityCcReceived(details, entityId);
    return {
        strips: { total: resolveDisruptionValue(strips?.count ?? 0, strips?.durationMs ?? 0, method), missed: 0, blocked: 0 },
        cc: { total: resolveDisruptionValue(cc?.count ?? 0, cc?.durationMs ?? 0, method), missed: 0, blocked: 0 },
    };
}

/** One native scalar replaces EI's statsAll → totalDamageDist → statsTargets chain (37/37 equal). */
export const computeEntityDownContribution = (details: any, entityId: number): number =>
    getEntityDownContribution(details, entityId);

export const computeEntitySquadBarrier = (details: any, entityId: number): number =>
    getEntityAllyOutput(details, entityId)?.barrier ?? 0;

export const computeEntitySquadHealing = (details: any, entityId: number): number =>
    getEntityAllyOutput(details, entityId)?.healing ?? 0;

/** Entity id → stability generated (self + squad), seconds. Native twin of `applySquadStabilityGeneration`. */
export function computeSquadStabilityGenerationNative(details: any): Map<number, number> {
    const out = new Map<number, number>();
    const squad = squadEntities(details?.native ?? {});
    const durationMs = getEncounterDurationMs(details) ?? 0;
    if (!squad.length || !durationMs) return out;
    const groupCounts = new Map<number, number>();
    for (const e of squad) groupCounts.set(e.subgroup ?? 0, (groupCounts.get(e.subgroup ?? 0) ?? 0) + 1);
    for (const e of squad) {
        const groupCount = groupCounts.get(e.subgroup ?? 0) ?? 1;
        const self = getEntityBoonGenerationMs(details, e.id, 'selfBuffs', STABILITY_BOON_ID, durationMs, groupCount, squad.length);
        const sq = getEntityBoonGenerationMs(details, e.id, 'squadBuffs', STABILITY_BOON_ID, durationMs, groupCount, squad.length);
        out.set(e.id, (self.generationMs + sq.generationMs) / 1000);
    }
    return out;
}
```

`combatMetrics.ts` already imports `boonGeneration`; merge the import lines. Check `nativeSupport`/`nativeHealing` import nothing from `combatMetrics` (no cycle). Do **not** re-point `applySquadStabilityGeneration` at native: its callers pass EI players.

- [ ] **Step 4: Rebuild and run**

Run: `(cd packages/bridge-metrics && npx tsup) && npm --prefix packages/bridge-metrics test -- combatMetrics`
Expected: PASS (new file + existing `extractors.test.ts`).

- [ ] **Step 5: Commit**

```bash
git add packages/bridge-metrics/src/combatMetrics.ts packages/bridge-metrics/src/__tests__/combatMetrics.native.test.ts
git -c commit.gpgsign=false commit -m "feat(combat-metrics): native entity twins for cc, disruptions, downs, healing, barrier, stability

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: `computeHealEffectivenessData` reads native

**Files:**
- Create: `src/test/legacy/computeHealEffectivenessDataEi.ts` (verbatim copy, made **before** editing)
- Modify: `src/renderer/stats/computeHealEffectivenessData.ts`
- Modify: `src/renderer/__tests__/computeHealEffectivenessData.test.ts`
- Create: `src/test/__tests__/unit6DefenseSupport.oracle.test.ts`

- [ ] **Step 1: Freeze the EI implementation for the oracle**

```bash
mkdir -p src/test/legacy
git show HEAD:src/renderer/stats/computeHealEffectivenessData.ts \
  | sed "s#from './utils/#from '../../renderer/stats/utils/#g" \
  | sed 's/export function ingestLogHealEffectiveness/export function ingestLogHealEffectivenessEi/; s/export const computeHealEffectivenessData /export const computeHealEffectivenessDataEi /; s/ingestLogHealEffectiveness(log, index)/ingestLogHealEffectivenessEi(log, index)/' \
  > src/test/legacy/computeHealEffectivenessDataEi.ts
```

Add a header comment: test-only, pre-unit-6 EI implementation, deleted at Step N. Remove the exported interfaces from the copy and import them from the renderer module instead, so the oracle compares the same type.

- [ ] **Step 2: Write the failing oracle + sentinel**

Create `src/test/__tests__/unit6DefenseSupport.oracle.test.ts`:

```ts
/**
 * Unit 6 oracle. Old compute over EI (frozen copy) vs new compute over
 * native, on the committed fixture parsed both ways at one axilog version.
 */
import { describe, expect, it } from 'vitest';
import { oracleFixture, expectEqualOrAllowlisted, type DivergenceAllowlist } from '../axilogOracle';
import { ingestLogHealEffectiveness } from '../../renderer/stats/computeHealEffectivenessData';
import { ingestLogHealEffectivenessEi } from '../legacy/computeHealEffectivenessDataEi';

const VARIANT_LABELLED = new Set(['Harrier\'s Toss', 'Path to Victory']);

const ALLOWLIST: DivergenceAllowlist = {
    'healEffectiveness.icons': {
        reason: 'Native is right. EI skillMap carries no icons (0/240 ids); catalogs.skills carries 235/240. Absent -> present.',
    },
    'healEffectiveness.variantNames': {
        reason: 'Native is right, and consistent with unit 4. resolveSkillMeta appends catalogs.skills[id].variant_label; '
            + '73014 Harrier\'s Toss and 72089 Path to Victory gain " (Primal Burst)". EI cannot distinguish the variants.',
    },
};

const strip = (rows: any[]) => rows.map(({ icon: _i, ...r }) => ({
    ...r,
    skillName: r.skillName.replace(/ \(Primal Burst\)$/, ''),
}));

describe('unit 6 oracle — heal effectiveness', () => {
    const { ei, native } = oracleFixture();
    const log = { filePath: 'fixture', details: { ...ei, native } };
    const eiOnly = { filePath: 'fixture', details: ei };
    const next = ingestLogHealEffectiveness(log, 0)!;
    const prev = ingestLogHealEffectivenessEi(eiOnly, 0)!;

    it('matches EI on the fight totals', () => {
        expectEqualOrAllowlisted('incomingDamage', prev.incomingDamage, next.incomingDamage, ALLOWLIST);
        expectEqualOrAllowlisted('healing', prev.healing, next.healing, ALLOWLIST);
        expectEqualOrAllowlisted('barrier', prev.barrier, next.barrier, ALLOWLIST);
        expect(next.incomingDamage).toBe(1056781);
        expect(next.healing).toBe(838003);
        expect(next.barrier).toBe(281554);
    });

    it('matches EI skill tables row for row, modulo the two allowlisted presentation fields', () => {
        expect(strip(next.healingSkills)).toEqual(strip(prev.healingSkills));
        expect(strip(next.incomingDamageSkills)).toEqual(strip(prev.incomingDamageSkills));
        const renamed = [...next.healingSkills, ...next.incomingDamageSkills].filter((r) => r.skillName.endsWith(' (Primal Burst)'));
        expect(renamed.every((r) => VARIANT_LABELLED.has(r.skillName.replace(/ \(Primal Burst\)$/, '')))).toBe(true);
        expect(ALLOWLIST['healEffectiveness.variantNames']).toBeDefined();
    });

    it('fills icons EI never had (allowlisted)', () => {
        expect(prev.healingSkills.every((r) => !r.icon)).toBe(true);
        expect(next.healingSkills.some((r) => r.icon)).toBe(true);
        expect(ALLOWLIST['healEffectiveness.icons']).toBeDefined();
    });
});

describe('unit 6 sentinels — heal effectiveness', () => {
    const { native } = oracleFixture();

    it('keeps incoming damage but reports no healing when coverage.healing is unsupported', () => {
        const { healing: _omitted, ...blocks } = native.blocks;
        const n = { ...native, blocks, coverage: { ...native.coverage, healing: 'unsupported' as const } };
        const fight = ingestLogHealEffectiveness({ filePath: 'x', details: { native: n } }, 0)!;
        expect(fight.healing).toBe(0);
        expect(fight.barrier).toBe(0);
        expect(fight.healingSkills).toEqual([]);
        expect(fight.incomingDamage).toBe(1056781);
        expect(fight.incomingDamageSkills.length).toBeGreaterThan(0);
    });

    it('reads nothing from EI fields when the native container is absent', () => {
        const fight = ingestLogHealEffectiveness({
            filePath: 'x',
            details: { players: [{ account: 'a.1234', defenses: [{ damageTaken: 300 }] }] },
        }, 0)!;
        expect(fight.incomingDamage).toBe(0);
        expect(fight.healingSkills).toEqual([]);
    });
});
```

- [ ] **Step 3: Run to verify failure**

Run: `npx vitest run src/test/__tests__/unit6DefenseSupport.oracle.test.ts --maxWorkers=2`
Expected: FAIL — the renderer still reads EI, so the "absent container" sentinel sees 300 and the icons case sees none.

- [ ] **Step 4: Rewrite the module body**

Keep both exported interfaces, `computeHealEffectivenessData`, the label/timestamp code and the sort/slice exactly. Replace the EI helpers (`sumPhaseValue`, `computeOutgoingHealing`, `computeOutgoingBarrier`, the local `resolveSkillMeta`, `aggregateRows`, `extractPhaseEntries`) with:

```ts
import {
    squadEntities, resolveSkillMeta, getEntityDamageTakenTotal, getEntityIncomingSkillRows,
    getEntityAllyOutput, getEntityHealingSkillRows, getBuffMeta,
} from '@axiapps/bridge-metrics';

/**
 * Name/icon for one skill id. `catalogs.skills` resolves every id a block
 * references (240/240 on the fixture); the `catalogs.buffs` fallback mirrors
 * the old `buffMap` fallback for the placeholder `Skill <id>` names.
 */
const skillMetaOf = (details: any, skillId: number) => {
    const meta = resolveSkillMeta(details, skillId);
    if (/^Skill \d+$/.test(meta.name)) {
        const buff = getBuffMeta(details, skillId);
        if (buff?.name && !/^Buff \d+$/.test(buff.name)) return { name: buff.name, icon: meta.icon };
    }
    return meta;
};

const foldRows = (
    map: Map<number, HealEffectivenessSkillRow>,
    rows: Array<{ skillId: number; total: number; hits: number }>,
    details: any,
) => {
    for (const row of rows) {
        if (!Number.isFinite(row.skillId) || !(row.total > 0)) continue;
        const meta = skillMetaOf(details, row.skillId);
        const current = map.get(row.skillId) || { skillName: meta.name, icon: meta.icon, amount: 0, hits: 0 };
        current.amount += row.total;
        current.hits += Number.isFinite(row.hits) ? row.hits : 0;
        map.set(row.skillId, current);
    }
};
```

and in `ingestLogHealEffectiveness`:

```ts
const members = squadEntities(details?.native ?? {});
const incomingDamage = members.reduce((s, e) => s + getEntityDamageTakenTotal(details, e.id), 0);
// null (not measured: healing addon absent) reads as 0, as EI's missing extHealingStats did.
const healing = members.reduce((s, e) => s + (getEntityAllyOutput(details, e.id)?.healing ?? 0), 0);
const barrier = members.reduce((s, e) => s + (getEntityAllyOutput(details, e.id)?.barrier ?? 0), 0);
members.forEach((e) => {
    foldRows(healingSkillMap, getEntityHealingSkillRows(details, e.id), details);
    foldRows(incomingSkillMap, getEntityIncomingSkillRows(details, e.id), details);
});
```

`resolveSkillMeta` from `nativeDamage` returns the variant-labelled name (unit 4 convention); `getBuffMeta` is from `nativeBoons`. Check both are reachable from the `@axiapps/bridge-metrics` root export; if `getBuffMeta`'s placeholder spelling differs from `Buff <id>`, match it.

- [ ] **Step 5: Port the hand-built unit test**

Rewrite `src/renderer/__tests__/computeHealEffectivenessData.test.ts`'s fixtures as native stubs: `details.native = { entities: [{ id: 1, role: 'squad', account: 'alpha.1234' }, …], catalogs: { skills: { 1001: { name: 'Big Heal', icon: 'heal.png' }, 2001: { name: 'Enemy Spike', icon: 'spike.png' } } }, blocks: { damage: { by_entity: { 1: { taken: 300, by_skill_taken: { 2001: { total: 300, hits: 3, outcomes: { attempt_hits: 3 } } } } } }, healing: { by_entity: { 1: { detail: { by_ally: { 1: { healing: 200, barrier: 50, downed_healing: 0 } }, by_skill: { 1001: { total: 200, hits: 2 } }, barrier_by_skill: {} } } } } } }`. Keep every existing assertion's expected values.

- [ ] **Step 6: Run**

```bash
npx vitest run src/test/__tests__/unit6DefenseSupport.oracle.test.ts src/renderer/__tests__/computeHealEffectivenessData.test.ts --maxWorkers=2
```
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/renderer/stats/computeHealEffectivenessData.ts src/renderer/__tests__/computeHealEffectivenessData.test.ts \
        src/test/legacy/computeHealEffectivenessDataEi.ts src/test/__tests__/unit6DefenseSupport.oracle.test.ts
git -c commit.gpgsign=false commit -m "refactor(heal-effectiveness): compute from the native container

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: `computeStripSpikesData` reads native

**Files:**
- Create: `src/test/legacy/computeStripSpikesDataEi.ts` (verbatim copy, made **before** editing)
- Modify: `src/renderer/stats/computeStripSpikesData.ts` (only the `players.forEach` block of `ingestLogStripSpikes`)
- Modify: `src/renderer/__tests__/computeStripSpikesData.test.ts`
- Modify: `src/renderer/stats/slice/__tests__/mergeStripSpikes.test.ts`
- Modify: `src/test/__tests__/unit6DefenseSupport.oracle.test.ts`

**Decisions:**
- `stripTime` stays in **seconds** (the displayed unit): `strips_duration_ms / 1000`, equal to EI 37/37 exactly.
- Player identity comes from the entity: `account` = `entity.account || entity.character`, `characterName` = `entity.character`, `profession` = `getEntityProfession(entity)` (EI `profession` ↔ native `elite_spec`, 37/37).
- **Sentinel rule:** when `blocks.support` is absent, the fight is still pushed (so fight ordinals and labels do not shift) but carries **no player values** — a fight whose strips were never measured must not dilute `logs`, totals and peaks with fabricated zeros. When only `blocks.contribution` is absent, `stripDownContrib` reads 0.

- [ ] **Step 1: Freeze the EI implementation**

```bash
git show HEAD:src/renderer/stats/computeStripSpikesData.ts \
  | sed "s#from './utils/#from '../../renderer/stats/utils/#g; s#from './slice/#from '../../renderer/stats/slice/#g" \
  > src/test/legacy/computeStripSpikesDataEi.ts
```

Rename the copy's `computeStripSpikesData` export to `computeStripSpikesDataEi` and import its types from the renderer module. Header comment as in Task 5.

- [ ] **Step 2: Write the failing oracle + sentinels**

Append to `src/test/__tests__/unit6DefenseSupport.oracle.test.ts`:

```ts
import { computeStripSpikesData } from '../../renderer/stats/computeStripSpikesData';
import { computeStripSpikesDataEi } from '../legacy/computeStripSpikesDataEi';

describe('unit 6 oracle — strip spikes', () => {
    const { ei, native } = oracleFixture();

    it.each([false, true])('matches EI exactly (splitPlayersByClass=%s)', (split) => {
        const next = computeStripSpikesData([{ filePath: 'f', details: { ...ei, native } }], split);
        const prev = computeStripSpikesDataEi([{ filePath: 'f', details: ei }], split);
        expect(next).toEqual(prev);
        expect(next.players).toHaveLength(37);
    });

    it('pins the top strip-downer', () => {
        const next = computeStripSpikesData([{ filePath: 'f', details: { ...ei, native } }]);
        const e3 = native.entities.find((e: any) => e.id === 3)!;
        expect(next.fights[0].values[e3.account]).toEqual({ strips: 75, stripTime: 2151338.49, stripDownContrib: 9 });
        expect(next.players.reduce((s, p) => s + p.totalStrips, 0)).toBe(437);
        expect(next.players.reduce((s, p) => s + p.totalStripDownContrib, 0)).toBe(40);
    });
});

describe('unit 6 sentinels — strip spikes', () => {
    const { native } = oracleFixture();

    it('emits no player values for a fight whose support block was never computed', () => {
        const { support: _omitted, ...blocks } = native.blocks;
        const n = { ...native, blocks, coverage: { ...native.coverage, support: 'not_computed' as const } };
        const out = computeStripSpikesData([{ filePath: 'f', details: { native: n } }]);
        expect(out.fights).toHaveLength(1);
        expect(out.fights[0].values).toEqual({});
        expect(out.players).toEqual([]);
    });

    it('reads strip down-contribution as 0 when only contribution is absent', () => {
        const { contribution: _omitted, ...blocks } = native.blocks;
        const out = computeStripSpikesData([{ filePath: 'f', details: { native: { ...native, blocks } } }]);
        expect(out.players.reduce((s, p) => s + p.totalStrips, 0)).toBe(437);
        expect(out.players.every((p) => p.totalStripDownContrib === 0)).toBe(true);
    });
});
```

Keys are `entity.account`, equal to EI's `player.account` on 37/37 squad players.

- [ ] **Step 3: Run to verify failure**

Run: `npx vitest run src/test/__tests__/unit6DefenseSupport.oracle.test.ts --maxWorkers=2`
Expected: FAIL on both sentinels (EI path still reads `players[]`).

- [ ] **Step 4: Rewrite the ingest loop**

Replace the `const players = …; players.forEach(…)` block in `ingestLogStripSpikes` with:

```ts
// Strips come from blocks.support (ms), the down-contribution share from
// blocks.contribution. EI reported both durations in seconds; stripTime keeps
// displaying seconds. An absent support block is "not measured": the fight
// still counts toward ordinals but contributes no player values.
const support = details?.native?.blocks?.support;
if (support?.by_entity) {
    squadEntities(details.native).forEach((entity) => {
        const account = String(entity?.account || entity?.character || 'Unknown');
        const characterName = String(entity?.character || '');
        const profession = String(getEntityProfession(entity) || 'Unknown');
        const key = splitPlayersByClass && profession !== 'Unknown' ? `${account}::${profession}` : account;

        const out = getEntityStrips(details, entity.id);
        const down = getEntityStripDownContribution(details, entity.id);
        const strips = out?.count ?? 0;
        const stripTime = (out?.durationMs ?? 0) / 1000;
        const stripDownContrib = down?.count ?? 0;

        values[key] = { strips, stripTime, stripDownContrib };
        seeds[key] = { account, characterName, profession };
        if (strips > maxStrips) maxStrips = strips;
        if (stripTime > maxStripTime) maxStripTime = stripTime;
        if (stripDownContrib > maxStripDownContrib) maxStripDownContrib = stripDownContrib;
    });
}
```

importing `squadEntities`, `getEntityProfession`, `getEntityStrips`, `getEntityStripDownContribution` from `@axiapps/bridge-metrics`. Nothing else in the file changes.

- [ ] **Step 5: Port the unit test and de-vacuate the frame test**

`computeStripSpikesData.test.ts`: change `makeLog`/`makePlayer` to emit `details.native` with `entities` (`role: 'squad'` or `'friendly_player'` for the old `notInSquad` case, `elite_spec` for profession) and `blocks.support.by_entity[id] = { strips, strips_duration_ms: stripTime * 1000 }`, `blocks.contribution.by_entity[id].downs_contribution = { strips: stripDownContrib, strips_duration_ms: 0 }`. Keep every expected value. Rename `'skips notInSquad players'` to `'skips non-squad entities'`.

`mergeStripSpikes.test.ts`: its `test-fixtures/native/*.json` logs carry no `blocks.support` (generated at axilog 1.10.2 with an older carry set), so after this task every value is empty and the frame-parity assertions pass vacuously. Add:

```ts
it('is not vacuous: frame parity holds over logs that actually carry strips', () => {
    const native = require('@axiapps/axilog').parseFile(
        resolve(process.cwd(), 'test-fixtures/axilog/wvw-small.anon.zevtc'), { everything: true });
    const logs = [0, 1, 2].map((i) => ({ id: `anon-${i}`, filePath: `anon-${i}.zevtc`, details: { native } }));
    const direct = directFinalize(logs);
    expect(direct.players.reduce((s, p) => s + p.totalStrips, 0)).toBe(437 * 3);
    expect(framedFinalize(logs)).toEqual(direct);
    expect(framedFinalize(logs, true)).toEqual(direct);
});
```

and a one-line comment on `LOGS` that those fixtures predate the unit-6 carry set and need regenerating (follow-up). Do not hand-edit them.

- [ ] **Step 6: Run**

```bash
npx vitest run src/test/__tests__/unit6DefenseSupport.oracle.test.ts src/renderer/__tests__/computeStripSpikesData.test.ts \
  src/renderer/stats/slice/__tests__/mergeStripSpikes.test.ts src/renderer/stats/slice/__tests__/aggregatorFrames.test.ts --maxWorkers=2
```
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/renderer/stats/computeStripSpikesData.ts src/renderer/__tests__/computeStripSpikesData.test.ts \
        src/renderer/stats/slice/__tests__/mergeStripSpikes.test.ts src/test/legacy/computeStripSpikesDataEi.ts \
        src/test/__tests__/unit6DefenseSupport.oracle.test.ts
git -c commit.gpgsign=false commit -m "refactor(strip-spikes): compute from the native container

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: The two already-native callers take their unit-6 reads from native

**Files:**
- Modify: `src/renderer/stats/computeFightDiffMode.ts` (lines ~180-206: `totalIncomingDamage`, `incomingBarrierAbsorbed`, `outgoingBarrierAbsorbed`, `squadStrips`, `squadStability`, `squadHealing`, `squadBarrierOutput`, `squadCC`, `squadDownContribution`)
- Modify: `src/renderer/stats/computeFightBreakdown.ts` (`totalOutgoingStrips`, `totalIncomingStrips`, `incomingBarrierAbsorbed`, `squadBarrierGenerated`, `outgoingBarrierAbsorbed`)
- Modify: `src/test/__tests__/unit6DefenseSupport.oracle.test.ts`

Replace each listed `squadPlayers.reduce(…)` with a `members.reduce(…)` over `squadEntities(details.native)` using: `getEntityDamageTakenTotal`, `getEntityBarrierAbsorbed`, `getEntityBarrierOut`, `getEntityStrips(...)?.count` (count method; `getPlayerStrips` defaults to `count`, so pass the same method through `resolveDisruptionValue` with ms), `computeSquadStabilityGenerationNative(details).get(id)`, `computeEntitySquadHealing`, `computeEntitySquadBarrier`, `computeEntityOutgoingCrowdControl`, `computeEntityDownContribution`, `getEntityStripsTaken(...)?.count`. Leave `squadCleanses`, `squadRevivedPlayers` and `totalBoonsApplied` on EI, and update the unit-4 comment ("`squadPlayers` survives only for cleanses, `saved` and `boonsAppliedCount`, which unit 8 owns"). `squadStability` previously depended on `computePlayerAggregation` having mutated `player.stabGeneration` first; the native read removes that ordering dependency.

- [ ] **Step 1: Write the failing oracle + sentinel**

```ts
import { ingestLogFightDiffMode } from '../../renderer/stats/computeFightDiffMode';
import { computeSquadHealing, computeSquadBarrier, computeOutgoingCrowdControl, computeDownContribution, applySquadStabilityGeneration } from '@axiapps/bridge-metrics';

describe('unit 6 oracle — fight diff squad metrics', () => {
    const { ei, native } = oracleFixture();
    const metricOf = (r: any, id: string) => r.squadMetrics.find((m: any) => m.metricId === id)?.value;

    it('matches EI on every unit-6 metric, stability within its allowlisted rounding', () => {
        const players = ei.players.filter((p: any) => !p.notInSquad).map((p: any) => ({ ...p }));
        applySquadStabilityGeneration(players, { durationMS: ei.durationMS, buffMap: ei.buffMap });
        const r = ingestLogFightDiffMode({ filePath: 'f', details: { ...ei, players, native } }, 0)!;
        const sum = (f: (p: any) => number) => players.reduce((s: number, p: any) => s + f(p), 0);
        expect(metricOf(r, 'healing')).toBe(sum(computeSquadHealing));
        expect(metricOf(r, 'barrierOut')).toBe(sum(computeSquadBarrier));
        expect(metricOf(r, 'cc')).toBe(sum((p) => computeOutgoingCrowdControl(p)));
        expect(metricOf(r, 'downContrib')).toBe(sum(computeDownContribution));
        expect(metricOf(r, 'incomingDamage')).toBe(1056781);
        expect(metricOf(r, 'strips')).toBe(437);
        expect(Math.abs(metricOf(r, 'stability') - sum((p) => p.stabGeneration))).toBeLessThanOrEqual(37 * (0.0005 * 49285 * 36) / 1000);
    });

    it('sentinel: healing/barrier read 0 on a log without the healing addon, CC unaffected', () => {
        const { healing: _omitted, ...blocks } = native.blocks;
        const n = { ...native, blocks, coverage: { ...native.coverage, healing: 'unsupported' as const } };
        const r = ingestLogFightDiffMode({ filePath: 'f', details: { ...ei, native: n } }, 0)!;
        expect(metricOf(r, 'healing')).toBe(0);
        expect(metricOf(r, 'cc')).toBe(34);
    });
});
```

The metric ids are the ones `computeFightDiffMode.ts` emits today (`healing`, `barrierOut`, `cc`, `downContrib`, `incomingDamage`, `strips`, `stability`). If `incomingDamage` is a per-second or derived value rather than the raw total, assert it against the EI-side reduction of `defenses[0].damageTaken` instead of the literal. Add the matching `computeFightBreakdown` assertions to `src/renderer/__tests__/computeFightBreakdown.native.test.ts`: `totalOutgoingStrips` 437, `totalIncomingStrips` 291, `squadBarrierGenerated` 281554, plus a sentinel that `squadBarrierGenerated` is 0 with `blocks.healing` removed.

- [ ] **Step 2: Run to verify failure, implement, run to verify pass**

```bash
npx vitest run src/test/__tests__/unit6DefenseSupport.oracle.test.ts src/renderer/__tests__/computeFightBreakdown.native.test.ts src/renderer/__tests__/computeFightBreakdown.test.ts --maxWorkers=2
```
Expected after implementation: PASS. If `computeFightBreakdown.test.ts`'s hand-built EI fixtures assert the moved fields, port those fixtures to native stubs the same way as Task 6 Step 5.

- [ ] **Step 3: Commit**

```bash
git add src/renderer/stats/computeFightDiffMode.ts src/renderer/stats/computeFightBreakdown.ts \
        src/test/__tests__/unit6DefenseSupport.oracle.test.ts src/renderer/__tests__/computeFightBreakdown*.test.ts
git -c commit.gpgsign=false commit -m "refactor(fight-diff): take healing, barrier, cc, strips and stability from native

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Full verification, viewer rebuild, findings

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

Append `### Unit 6 — defense, support, healing, migrated` to section 5 of `docs/axilog-cutover-report.md` with: the field-map table above; the `by_ally` vs `outgoing_total`/`barrier_out` trap; the seconds-vs-ms strip durations and the `computeIncomingDisruptions` duration/tiered fix (allowlisted); the `attempt_hits ?? hits` rule and its 8 no-`outcomes` rows; the stability rounding bound; the `coverage.healing: unsupported` behaviour and that the renderer types cannot yet surface it; the carry-set additions and sizes. Add to section 7 (Follow-ups):

1. `dashboardMetrics.getPlayerStrips` feeds EI `support[0].boonStripsTime` (seconds) as ms — the same bug fixed here for incoming strips; fix when unit 8 migrates it.
2. `computeSquadHealing`/`computeSquadBarrier` sum all allies, not the squad — 9.6% of fixture healing goes to `friendly_player` rows; `computeFightBreakdown`'s "squad-scoped" comment is wrong. Decide with unit 8.
3. `HealEffectivenessFight` cannot distinguish "healing addon absent" from "healed zero"; add a coverage flag when the report shape is next revised.
4. Regenerate `test-fixtures/native/*.json` (needs the raw `testdata/` logs) so the frame tests carry `blocks.support`/`healing`/`defenses`.

```bash
git add docs/axilog-cutover-report.md
git -c commit.gpgsign=false commit -m "docs(axilog): record unit 6 measured findings

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Self-review

**Spec coverage.** Spec unit 6's three modules: `combatMetrics.ts` (Task 4, readers in Tasks 1-2), `computeHealEffectivenessData.ts` (Task 5), `computeStripSpikesData.ts` (Task 6). The unit-4 hand-off in `computeFightDiffMode.ts` is closed by Task 7. Carry set in Task 3, before any app consumer switches.

**Gate.** Every task has an oracle (EI vs native on the anonymized fixture) and a sentinel (absent block, `unsupported`/`not_computed` coverage, absent `detail`, or absent container).

**Allowlist.** Four reviewed entries, all "native is right": incoming-strip `duration`/`tiered` units; stability 3-dp rounding (bounded); heal-effectiveness icons (absent → present); two variant-labelled skill names.

**Type consistency.** Readers return ms; only `computeStripSpikesData` converts to seconds, for display parity. `NativeCountDuration | null` and `NativeAllyOutput | null` carry "not measured" up to the consumer boundary, where it becomes the same 0 the EI path showed.
