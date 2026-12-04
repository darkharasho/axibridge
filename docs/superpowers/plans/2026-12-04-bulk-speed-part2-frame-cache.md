# Bulk Speed Part 2: Per-Fight Frame Cache Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reopening a session aggregates each fight from a cached 1.2 MB aggregation frame instead of its 3.1 MB details, with stats identical to full ingestion, and builds combat replay from details only when something needs it.

**Architecture:** The main process stamps every details object it hands the renderer with the #74 parse key. The renderer's details cache records that key (and whether the details carry axilog data) in its manifest. The stats worker builds a fight's frame the first time it ingests the fight (one solo `IncrementalAggregator`, then `mergeFrameState` into the session aggregator, so no second ingest) and writes it to IndexedDB under a key made of the details key, parse key, file path, slice settings hash, app version, `FRAME_VERSION` and the details-cache schema version. On the next stream the main thread checks one key listing plus the details manifest, sends `frame` messages for hits (the worker reads and merges the frame itself) and today's `log` messages for misses. Log-level fields are patched from the current log record at merge time. When any frame was merged, the result carries `replayFightsLazy` instead of `replayFights`, and the replay view, desktop slicing and web publish ask the worker to build replay from details on demand.

**Tech Stack:** Electron renderer + module Web Worker, TypeScript, React 19 hooks, zustand, `idb-keyval`, vitest 4 (jsdom).

**Spec:** `docs/superpowers/specs/2026-12-04-bulk-speed-design.md` (this plan covers only "Part 2: per-fight frame cache (axibridge)").

**Base branch:** `perf/single-parse` (PR #75, stacked on #74 `perf/cache-and-watcher`, whose `buildDetailsParseKey` this reuses). Create `perf/frame-cache` from it. Part 1 (parse pool) may land before or after; it touches no renderer stats code.

## Global Constraints

- Numbers never change: every frame path must give results identical to `ingestLog` + `finalize()`. A mismatch in any key part is a miss, never a wrong answer.
- Equality checks compare the finalized result minus `replayFights`, and compare replay separately against today's path.
- Frames are stored with IndexedDB's structured clone (Maps and Sets survive), never through `stateCodec`'s `encodeState`. The published slice sidecar keeps `encodeState`.
- Frame building runs in the stats worker, never on the UI thread.
- Eviction follows the details cache: a frame whose details entry is swept or purged goes too. The details cache stays.
- The published slice sidecar tests (`src/renderer/stats/slice/__tests__/*.test.ts`, `src/renderer/stats/slice/__tests__/workerMergeFrames.test.ts`) must pass unchanged.
- Frames apply only on the worker path (more than 8 logs, worker alive, no `precomputedStats`, a details cache with `durableEntries`, and an app version from `window.electronAPI.getAppVersion`). The main-thread fallback and the web viewer are unchanged.
- Vitest runs with `--maxWorkers=2` (the repo config sets it; pass it on the command line anyway).
- Every commit message ends with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- No person's real name and no absolute home-folder path in code, commits, or the PR text (the pre-push grep gate checks both). Refer to the benchmark as "the local bench folder".

## Rulings (decisions the spec left open, or that the code forced)

- **Frame-shape test vs `FRAME_VERSION` discipline: no shape test; the app version goes into the frame key instead.** Reason: a shape fingerprint can't see a changed `compute*` formula that keeps the shape, but an app-version part makes every release a miss, so `FRAME_VERSION` only has to cover unreleased builds. `FRAME_VERSION` starts at 1 and is bumped whenever any accumulator, `exportFrameState` or `mergeFrameState` changes.
- **Where the parse key travels: stamped on the details object** (`details.axibridgeParseKey`), not on the log record. Reason: `readCachedDetailsFile` serves on-disk details without checking currency, and IndexedDB entries outlive parse-setting changes, so only a stamp on the details says which parse those exact details came from. The renderer's details manifest copies it so a lookup never reads a details blob.
- **Details-cache `SCHEMA_VERSION` 2 → 3.** Reason: v2 entries carry no parse key, so they could never get a frame until their 7-day TTL ran out; the bump costs one re-hydration from the main process's disk cache.
- **One frame per fight.** The IndexedDB key is `frame:<digest of key material>:<details key>`; writing a frame deletes any other `frame:*:<details key>`. Reason: a settings change would otherwise add 1.2 MB per fight per combination, and eviction needs nothing but the details key.
- **The details key is `log.id || log.filePath`**, the exact expression the aggregation stream uses for `detailsCache.peek/getLocal`. Reason: the frame stands in for precisely the details the stream would have read.
- **Frame eligibility removes three of the spec's patched fields from frames entirely.** A fight gets a frame only when its details have players, a parse-key stamp, a non-empty `fightName`, a timestamp (`resolveFightTimestamp(details, null) > 0`) and a duration (`getEncounterDurationMs(details) !== null || details.durationMS > 0`), and the log has a non-empty `filePath`. Reason: with those present, `log.uploadTime`, `log.encounterDuration` and `log.fightName` are never read by any aggregation code, so they can't go stale; the patch test still changes them to prove it.
- **`filePath` is in the key material; `id` is in the details key.** Reason: `skillUsage` and `logMetas` bake `filePath || id` with no label restatement, so a moved log must be a miss. The merge also throws if the record's `filePath` differs from the frame's, and the worker treats that throw as a miss.
- **Patched at merge time:** permalink and share identity (fight breakdown `permalink` and `dpsReportUrl`, recomputed from the details' link fields and the current record), `encounterName` (breakdown `label`), and the label seed's `logId` / `logFightName` / `encounterName`.
- **No second ingest to build a frame.** First-time ingestion of an eligible fight runs the solo aggregator and merges its state into the session aggregator (`ingestLogViaFrame`). This is not literally "`ingestLog` as today", but it gives the same result (the mixed-equality test proves it) and costs about 20 ms per fight instead of 70 ms. Deferring builds until after the flush would lose most payloads to the worker's retention budget on exactly the large sessions this is for.
- **Lazy replay is all-or-nothing per result.** If no frame was merged, the result carries `replayFights` exactly as today. If at least one was, it carries `replayFightsLazy: true` and no replay. Replay is built for every fight through `replayStart`/`replayLog`/`replayEnd` worker messages, and the hook re-injects it into later results with the same replay key.
- **Does the stats view need replay on first render?** No. `activeCategory` starts at `'overview'` and isn't persisted. Replay is read only by the Replay category, `isReplayUnsliceable`, the unpublished-replay notice inside the Replay category, and web publish (`buildReportStats`). Each of these asks for it on demand.
- **`SLICE_SIDECAR_VERSION` stays 5.** The new `linkSeed` frame section is additive. Older viewers ignore it, and `mergeFrame` without a log record skips patching.

## Review Focus

1. **A frame vanishes between the lookup and the read** (swept, a failed write, a corrupt entry, or a digest collision caught by the key-material check) → that fight still counts, from its details, with no hole and no duplicate. (Task 7: `frame miss posts frameMiss and does not count the log`; Task 8: `a frameMiss re-streams with that key excluded`.)
2. **The user changes MVP weights, stats view settings or disruption method after frames exist** → every fight misses and the numbers follow the new settings. (Task 3: `key material changes with each part`; Task 8: `a different settings hash sends no frame messages`.)
3. **The log folder moves (same dps.report id, new file path)** → a miss, not stale fight ids. (Task 3: `key material includes filePath`; Task 5: `rejects a frame whose filePath differs from the log record`.)
4. **Publishing a web report from a session reopened from frames** → `replay.json` has every fight, the same as a fresh session. (Task 9: `web upload awaits lazy replay and publishes it`.)
5. **IndexedDB refuses a frame write (quota or a closed DB)** → aggregation still settles with correct stats; only the cache is missing. (Task 7: `a rejected frame write still posts the result`.)

---

### Task 1: Stamp the parse key on details leaving the main process

**Files:**
- Create: `src/shared/detailsParseKey.ts`
- Modify: `src/main/dpsReportCache.ts` (`readCachedDetailsFile`, ~line 547)
- Modify: `src/main/index.ts` (fresh-parse prune ~line 877; cache-hit prune ~line 1068; `reparseOptions` passed to `reparseLogDetails`/`registerReparseHandlers`)
- Modify: `src/main/handlers/reparseHandlers.ts` (`ReparseHandlerOptions`, `reparseLogDetails`)
- Test: `src/shared/__tests__/detailsParseKey.test.ts`, `src/main/__tests__/dpsReportCacheParseKey.test.ts` (extend), `src/main/handlers/__tests__/reparseHandlers.parseKey.test.ts`

**Interfaces:**
- Produces: `DETAILS_PARSE_KEY_FIELD = 'axibridgeParseKey'`; `stampDetailsParseKey<T>(details: T, parseKey: string | null | undefined): T` (sets the field when `details` is an object and `parseKey` is a non-empty string, otherwise leaves `details` untouched; returns `details`); `readDetailsParseKey(details: unknown): string | null`. `ReparseHandlerOptions.getParseKey?: () => string`.

- [ ] **Step 1: Create the branch.** `git checkout perf/single-parse && git checkout -b perf/frame-cache`

- [ ] **Step 2: Write the failing tests**

```ts
// detailsParseKey.test.ts
it('stamps and reads back a parse key', () => {
    const d: any = { players: [] };
    expect(stampDetailsParseKey(d, 'axilog=1.2.3;schema=2')).toBe(d);
    expect(readDetailsParseKey(d)).toBe('axilog=1.2.3;schema=2');
});
it('leaves details unstamped for a missing key', () => {
    const d: any = {};
    stampDetailsParseKey(d, null);
    stampDetailsParseKey(d, '');
    expect(DETAILS_PARSE_KEY_FIELD in d).toBe(false);
    expect(readDetailsParseKey(d)).toBeNull();
});
// dpsReportCacheParseKey.test.ts (extend)
it('readCachedDetailsFile stamps details with the index entry parse key', async () => {
    // index[hash] = { detailsPath, parseKey: 'K1' }, file holds details without a stamp
    expect(readDetailsParseKey(await readCachedDetailsFile(store, hash))).toBe('K1');
});
it('readCachedDetailsFile leaves an unkeyed entry unstamped', async () => { /* parseKey: null -> null */ });
// reparseHandlers.parseKey.test.ts
it('stamps re-parsed details with getParseKey()', async () => {
    const result = await reparseLogDetails({ ...opts, getParseKey: () => 'K2' }, filePath);
    expect(readDetailsParseKey(result.details)).toBe('K2');
});
```

- [ ] **Step 3: Run them and confirm they fail.** Run: `npx vitest run --maxWorkers=2 src/shared/__tests__/detailsParseKey.test.ts src/main/__tests__/dpsReportCacheParseKey.test.ts src/main/handlers/__tests__/reparseHandlers.parseKey.test.ts`. Expected: FAIL (module not found / missing stamp).

- [ ] **Step 4: Implement.** Stamp `index[hash]?.parseKey` in `readCachedDetailsFile` after the shims. In `index.ts`, stamp `activeDetailsParseKey()` on the fresh-parse `prunedDetails` before it is saved or sent (so the gzipped file carries it too), and stamp `cached?.entry?.parseKey` on the cache-hit `prunedDetails`. Leave the local EI-JSON import path (~line 737) unstamped: it is not a parse, so it never gets a frame. Add `getParseKey: activeDetailsParseKey` to `reparseOptions`, and in `reparseLogDetails` stamp `pruned` before `setBulkLogDetails`.

- [ ] **Step 5: Run the tests again, plus the main-process suites they touch.** Run: the Step 3 command plus `npx vitest run --maxWorkers=2 src/main/__tests__/uploadHandlers.getLogDetails.test.ts`. Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/shared/detailsParseKey.ts src/shared/__tests__/detailsParseKey.test.ts src/main/dpsReportCache.ts src/main/index.ts src/main/handlers/reparseHandlers.ts src/main/__tests__/dpsReportCacheParseKey.test.ts src/main/handlers/__tests__/reparseHandlers.parseKey.test.ts
git commit -m "perf(cache): stamp details with the parse key they came from

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Details manifest records parse key and axilog coverage

**Files:**
- Create: `src/renderer/cache/detailsCacheSchema.ts`
- Modify: `src/renderer/cache/DetailsCache.ts`
- Test: `src/renderer/cache/__tests__/DetailsCache.test.ts` (extend)

**Interfaces:**
- Consumes: `readDetailsParseKey` (Task 1); `detailsHaveAxilogData` from `src/renderer/stats/utils/axilogCoverage.ts`.
- Produces: `DETAILS_CACHE_SCHEMA_VERSION = 3` (exported from `detailsCacheSchema.ts`; `DetailsCache.ts` uses it in place of its private `SCHEMA_VERSION = 2`); `interface DurableDetailsEntry { parseKey: string | null; hasAxilog: boolean }`; `DetailsCache.durableEntries(): Promise<Map<string, DurableDetailsEntry>>`, which uses the same filters as `durableIds()` (current schema, not in `failedWrites`) and reads only the manifest.

- [ ] **Step 1: Write the failing tests.** Replace the `idb-keyval` mock in this file with an in-memory `Map` (`get`, `set`, `del` and `keys` backed by it, with values `structuredClone`d on `set`), so manifest contents can be asserted.

```ts
it('records parse key and axilog coverage in the manifest on a durable write', async () => {
    await cache.putDurable('log-1', undefined, { players: [{}], axibridgeParseKey: 'K', native: { axilog: {} } });
    expect((await cache.durableEntries()).get('log-1')).toEqual({ parseKey: 'K', hasAxilog: true });
});
it('reports an unstamped entry with parseKey null', async () => { /* put without stamp -> { parseKey: null, hasAxilog: false } */ });
it('omits entries whose last durable write failed', async () => { /* set rejects -> no entry */ });
it('treats schema-2 manifest entries as absent', async () => { /* seed manifest { a: { schemaVersion: 2, storedAt } } -> durableEntries().has('a') false */ });
```

- [ ] **Step 2: Run them and confirm they fail.** Run: `npx vitest run --maxWorkers=2 src/renderer/cache/__tests__/DetailsCache.test.ts`. Expected: FAIL (`durableEntries` is not a function).

- [ ] **Step 3: Implement.** `ManifestEntry` gains `parseKey?: string | null` and `hasAxilog?: boolean`, both written by `idbPut` from the details being stored. Add `durableEntries()`. Bump the schema through the new constant. Old v2 entries then fail `durableIds`, get re-hydrated, and are deleted by `sweep`.

- [ ] **Step 4: Run the tests again.** Run: the Step 2 command plus `npx vitest run --maxWorkers=2 src/renderer/__tests__/useDetailsHydration.test.ts src/renderer/cache`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/cache/detailsCacheSchema.ts src/renderer/cache/DetailsCache.ts src/renderer/cache/__tests__/DetailsCache.test.ts
git commit -m "perf(cache): record parse key and axilog coverage in the details manifest

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Frame key and frame store, evicted with details

**Files:**
- Create: `src/renderer/stats/frameCache/frameKey.ts`
- Create: `src/renderer/cache/FrameStore.ts`
- Modify: `src/renderer/stats/slice/sliceSettingsHash.ts` (extract `digestString`)
- Modify: `src/renderer/stats/slice/sliceTypes.ts` (add `FrameState`)
- Modify: `src/renderer/cache/DetailsCache.ts` (`sweep`, `purge`)
- Test: `src/renderer/stats/frameCache/__tests__/frameKey.test.ts`, `src/renderer/cache/__tests__/FrameStore.test.ts`, `src/renderer/cache/__tests__/DetailsCache.test.ts` (extend)

**Interfaces:**
- Consumes: `DETAILS_CACHE_SCHEMA_VERSION` (Task 2); `readDetailsParseKey` (Task 1); `resolveFightTimestamp` (`src/renderer/stats/utils/timestampUtils.ts`); `getEncounterDurationMs` (`@axiapps/bridge-metrics`).
- Produces:
  - `sliceSettingsHash.ts`: `digestString(input: string): string` (today's fnv1a/djb2 pair, formatted `${high.toString(36)}-${low.toString(36)}`). `hashSliceSettings` becomes `digestString(canonicalKey)`, and its output is unchanged.
  - `sliceTypes.ts`: `type FrameState = Record<string, unknown>`, the decoded (Map/Set-bearing), structured-clone-safe frame.
  - `frameKey.ts`: `FRAME_VERSION = 1`; `interface FrameKeyInput { parseKey: string; filePath: string; settingsHash: string; appVersion: string }`; `buildFrameKeyMaterial(input: FrameKeyInput): string` = `` `frame=${FRAME_VERSION};details-schema=${DETAILS_CACHE_SCHEMA_VERSION};app=${appVersion};parse=${parseKey};file=${filePath};settings=${settingsHash}` ``; `frameDetailsKey(log: any): string | null` = `String(log?.id || log?.filePath || '') || null`; `isFrameEligibleLog(log: any): boolean` (the eligibility ruling above, read from `log` and `log.details`); `getFrameAppVersion(): Promise<string | null>` (memoised `window.electronAPI?.getAppVersion?.()`; null when absent or on rejection).
  - `FrameStore.ts`: `FRAME_IDB_PREFIX = 'frame:'`; `frameIdbKey(detailsKey: string, keyMaterial: string): string` = `` `frame:${digestString(keyMaterial)}:${detailsKey}` ``; `detailsKeyOfFrameIdbKey(idbKey: string): string | null` (text after the second `:`); `listFrameIdbKeys(): Promise<Set<string>>`; `readFrame(idbKey: string, keyMaterial: string): Promise<FrameState | null>` (null on a missing entry, a stored `keyMaterial` that isn't equal, or any throw); `writeFrame(detailsKey: string, keyMaterial: string, state: FrameState): Promise<boolean>` (deletes other keys for the same details key, then stores `{ keyMaterial, state, storedAt }`; never rejects); `deleteFramesFor(detailsKey: string): Promise<number>`; `sweepFrames(liveDetailsKeys: ReadonlySet<string>): Promise<number>`.

- [ ] **Step 1: Write the failing tests**

```ts
// frameKey.test.ts
const base = { parseKey: 'P', filePath: '/a.zevtc', settingsHash: 'S', appVersion: '3.25.3' };
it('key material changes with each part', () => {
    const m = buildFrameKeyMaterial(base);
    for (const k of Object.keys(base)) expect(buildFrameKeyMaterial({ ...base, [k]: 'x' })).not.toBe(m);
    expect(m).toContain(`frame=${FRAME_VERSION}`);
    expect(m).toContain(`details-schema=${DETAILS_CACHE_SCHEMA_VERSION}`);
});
it('key material includes filePath', () => { expect(buildFrameKeyMaterial(base)).toContain('file=/a.zevtc'); });
it('the native fixtures are frame-eligible', () => { /* 7 fixtures from test-fixtures/native, stamped 'P', filePath set -> true */ });
it('ineligible without stamp, players, fightName, timestamp, duration or filePath', () => { /* one case per missing part -> false */ });
// FrameStore.test.ts (idb-keyval mocked with an in-memory Map that structuredClones on set/get)
it('round-trips a Map/Set-bearing state by structured clone', async () => {
    await writeFrame('log-1', 'M', { m: new Map([['a', 1]]), s: new Set(['x']) });
    const got: any = await readFrame(frameIdbKey('log-1', 'M'), 'M');
    expect(got.m).toBeInstanceOf(Map); expect(got.s).toBeInstanceOf(Set);
});
it('returns null when the stored key material differs', async () => { /* same idbKey, different material -> null */ });
it('keeps one frame per details key', async () => { /* write M1 then M2 for log-1 -> listFrameIdbKeys has only M2's key */ });
it('sweepFrames deletes frames whose details key is not live', async () => { /* live {'a'}; frames for a,b -> b gone, returns 1 */ });
it('writeFrame resolves false when the store rejects', async () => { /* set rejects -> false */ });
// DetailsCache.test.ts (extend)
it('sweep also deletes frames of swept details', async () => { /* expired 'old' + frame for 'old' -> frame gone; live 'new' frame kept */ });
it('purge also deletes that log frames', async () => { /* purge('log-1') -> no frame:*:log-1 */ });
```

- [ ] **Step 2: Run them and confirm they fail.** Run: `npx vitest run --maxWorkers=2 src/renderer/stats/frameCache src/renderer/cache`. Expected: FAIL (modules not found).

- [ ] **Step 3: Implement.** In `DetailsCache.sweep`, after the details deletes, call `sweepFrames` with the manifest keys still at the current schema. In `purge`, call `deleteFramesFor(logId)`. Frame errors are swallowed the same way details errors are.

- [ ] **Step 4: Run the tests again, including the slice hash suite.** Run: the Step 2 command plus `npx vitest run --maxWorkers=2 src/renderer/stats/slice/__tests__/sliceSettingsHash.test.ts`. Expected: PASS (the hash output is unchanged).

- [ ] **Step 5: Commit**

```bash
git add src/renderer/stats/frameCache src/renderer/cache src/renderer/stats/slice/sliceSettingsHash.ts src/renderer/stats/slice/sliceTypes.ts
git commit -m "perf(stats): frame key and IndexedDB frame store, swept with details

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Unencoded frame state on the aggregator

**Files:**
- Modify: `src/renderer/stats/incrementalAggregation.ts` (`exportFrame` ~line 1052, `mergeFrame` ~line 1114)
- Test: `src/renderer/stats/slice/__tests__/frameState.test.ts`

**Interfaces:**
- Consumes: `FrameState` (Task 3).
- Produces: `IncrementalAggregator.exportFrameState(): FrameState` (today's `exportFrame` body without `encodeState`, with the same preconditions); `exportFrame(): SliceFrame` = `encodeState(this.exportFrameState())`; `mergeFrameState(state: FrameState, opts?: { log?: any }): void` (today's `mergeFrame` body after `decodeState`; `opts` is used from Task 5 on); `mergeFrame(rawFrame: SliceFrame, opts?: { log?: any }): void` = `this.mergeFrameState(decodeState(rawFrame), opts)`. `mergeFrameState` mutates `state`; callers pass a fresh copy.

- [ ] **Step 1: Write the failing tests.** Use the seven `test-fixtures/native` logs read at runtime, warmed once with `computeStatsSync`, as in `aggregatorFrames.test.ts`. Each log is `{ id, filePath, details }`, with details stamped `axibridgeParseKey: 'P'`. Use `comparable = drop replayFights`.

```ts
const stateFor = (log: any) => { const s = new IncrementalAggregator(); s.ingestLog(log); return structuredClone(s.exportFrameState()); };
it('frames only: merging structured-cloned states equals ingest', () => {
    const agg = new IncrementalAggregator();
    LOGS.forEach((log) => agg.mergeFrameState(stateFor(log)));
    expect(comparable(agg.finalize().stats)).toEqual(comparable(computeStatsSync({ logs: LOGS }).stats));
});
it('mixed frames and ingest equals ingest', () => {
    const agg = new IncrementalAggregator();
    LOGS.forEach((log, i) => (i % 2 === 0 ? agg.mergeFrameState(stateFor(log)) : agg.ingestLog(log)));
    expect(comparable(agg.finalize().stats)).toEqual(comparable(computeStatsSync({ logs: LOGS }).stats));
});
it('mixed with ingest first and frames after equals ingest', () => { /* i < 3 ingest, rest frames */ });
it('exportFrame is encodeState of exportFrameState', () => { /* JSON of both equal after encodeState */ });
```

- [ ] **Step 2: Run them and confirm they fail.** Run: `npx vitest run --maxWorkers=2 src/renderer/stats/slice/__tests__/frameState.test.ts`. Expected: FAIL (`exportFrameState` is not a function).

- [ ] **Step 3: Implement** the split described in Interfaces. Keep the `personalDamageModKeys` Set guard in `mergeFrameState`.

- [ ] **Step 4: Run the tests again, plus the slice suites.** Run: `npx vitest run --maxWorkers=2 src/renderer/stats/slice`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/stats/incrementalAggregation.ts src/renderer/stats/slice/__tests__/frameState.test.ts
git commit -m "perf(stats): export and merge unencoded frame state

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Patch log-level fields at merge time

**Files:**
- Create: `src/renderer/stats/slice/frameLogFields.ts`
- Modify: `src/renderer/stats/computeFightBreakdown.ts` (export the link resolution)
- Modify: `src/renderer/stats/incrementalAggregation.ts` (capture `frameLinkSeed` in `ingestLog` next to `frameLabelSeed`; add `linkSeed` to `exportFrameState`; apply the patch in `mergeFrameState` before `resolveFrameFightLabels`)
- Test: `src/renderer/stats/slice/__tests__/frameLogFields.test.ts`

**Interfaces:**
- Consumes: `mergeFrameState(state, opts?: { log?: any })` (Task 4).
- Produces: `computeFightBreakdown.ts`: `resolveFightLinks(details: any, log: any): { permalink: string; dpsReportUrl: string }`. This is today's `resolvePermalink` plus `resolveDpsReportUrl`; `ingestLogFightBreakdown` calls it. `frameLogFields.ts`: `interface FrameLinkSeed { shareUrl: string; permalink: string; uploadLinks: unknown[] }`; `pickFrameLinkSeed(details: any): FrameLinkSeed`; `patchFrameLogFields(state: any, log: any): void`. It throws `Error('frame was built for a different filePath')` when `String(log.filePath || '') !== state.labelSeed.filePath`. It sets `labelSeed.logId`, `logFightName` and `encounterName` from `log`; sets every `fightBreakdowns[].result.permalink`/`dpsReportUrl` from `resolveFightLinks(state.linkSeed, log)`; and sets `result.label = log.encounterName` when that is non-empty. `mergeFrameState` calls it only when `opts.log` is given.

- [ ] **Step 1: Write the failing tests.** Use the fixtures as in Task 4. Build frames from `built` records and merge with `current` records that share the same `details` objects.

```ts
const built = LOGS.map((l, i) => ({ ...l, id: `tmp-${i}`, permalink: '', shareUrl: undefined, uploadTime: 1,
    fightName: 'old', encounterDuration: '0m 1s 0ms', encounterName: '' }));
const current = LOGS.map((l, i) => ({ ...l, id: `real-${i}`, permalink: `https://dps.report/p${i}`,
    shareUrl: `https://share.example/s${i}`, uploadTime: 1_800_000_000 + i, fightName: `new-${i}`,
    encounterDuration: '9m 0s 0ms', encounterName: `Enc ${i}` }));
it('patches log-level fields from the current log record at merge time', () => {
    const agg = new IncrementalAggregator();
    built.forEach((b, i) => agg.mergeFrameState(stateFor(b), { log: current[i] }));
    const merged = agg.finalize().stats;
    expect(comparable(merged)).toEqual(comparable(computeStatsSync({ logs: current }).stats));
    expect(merged.fightBreakdown.map((f: any) => f.permalink)).toEqual(current.map((c) => c.shareUrl));
    expect(merged.fightBreakdown.map((f: any) => f.dpsReportUrl)).toEqual(current.map((c) => c.permalink));
});
it('mixed patched frames and ingest of current records equals ingest', () => { /* even i frame(built)+log(current), odd ingest(current) */ });
it('without a log record mergeFrame keeps the built-in fields (published sidecar path)', () => {
    const agg = new IncrementalAggregator();
    built.forEach((b) => agg.mergeFrame(JSON.parse(JSON.stringify(soloFrame(b)))));
    expect(comparable(agg.finalize().stats)).toEqual(comparable(computeStatsSync({ logs: built }).stats));
});
it('rejects a frame whose filePath differs from the log record', () => {
    expect(() => new IncrementalAggregator().mergeFrameState(stateFor(built[0]), { log: { ...current[0], filePath: 'moved.zevtc' } }))
        .toThrow(/different filePath/);
});
```

- [ ] **Step 2: Run them and confirm they fail.** Run: `npx vitest run --maxWorkers=2 src/renderer/stats/slice/__tests__/frameLogFields.test.ts`. Expected: FAIL (the first test differs on `permalink`/`label`; the module is not found).

- [ ] **Step 3: Implement** as described in Interfaces.

- [ ] **Step 4: Run the tests again, plus every slice and breakdown suite.** Run: `npx vitest run --maxWorkers=2 src/renderer/stats/slice src/renderer/stats/__tests__ src/web/__tests__/useSliceRecompute.test.ts src/web/share/__tests__/buildShareReport.test.ts`. Expected: PASS. `sliceSidecar.test.ts` and `workerMergeFrames.test.ts` must pass unchanged.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/stats/slice/frameLogFields.ts src/renderer/stats/slice/__tests__/frameLogFields.test.ts src/renderer/stats/computeFightBreakdown.ts src/renderer/stats/incrementalAggregation.ts
git commit -m "perf(stats): patch log-level fields into frames at merge time

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Build a frame while ingesting, and build replay on its own

**Files:**
- Modify: `src/renderer/stats/incrementalAggregation.ts`
- Test: `src/renderer/stats/slice/__tests__/ingestViaFrame.test.ts`

**Interfaces:**
- Consumes: `exportFrameState`, `mergeFrameState` (Tasks 4–5).
- Produces:
  - `IncrementalAggregatorOptions.omitReplay?: boolean`. When it is true, `ingestLog` skips `buildReplayFightPayload`.
  - `IncrementalAggregator.ingestLogViaFrame(log: any): FrameState`. It runs a solo aggregator built with this aggregator's options plus `omitReplay: true`, calls `ingestLog(log)`, then `snapshot = structuredClone(solo.exportFrameState())`. It then calls `this.mergeFrameState(solo.exportFrameState(), { log })`, and, unless `this.options.omitReplay` is set, appends `buildReplayFightPayloadAt(log, ordinal, { precisePositions: this.options.preciseReplay })`, where `ordinal` is `this.logCount` before the merge. It returns `snapshot`. The clone is taken before the merge because the merge mutates and aliases the state, and `idb-keyval` clones it only later.
  - `export function buildReplayFightPayloadAt(log: any, fightIndex: number, opts?: { precisePositions?: boolean }): ReplayFightPayload | null`: null unless the log has a detailed roster. `ingestLog` uses it.
  - `export function buildReplayFights(entries: Array<{ log: any; index: number }>, opts?: { precisePositions?: boolean }): ReplayFightPayload[]`.

- [ ] **Step 1: Write the failing tests** (same fixtures, warmed)

```ts
it('ingestLogViaFrame equals ingestLog, replay included', () => {
    const agg = new IncrementalAggregator({ preciseReplay: true });
    LOGS.forEach((log) => agg.ingestLogViaFrame(log));
    const direct = computeStatsSync({ logs: LOGS, preciseReplay: true } as any).stats;
    const viaFrame = agg.finalize().stats;
    expect(comparable(viaFrame)).toEqual(comparable(direct));
    expect(viaFrame.replayFights).toEqual(direct.replayFights);
});
it('the returned snapshot merges to the same result later', () => { /* collect snapshots, mergeFrameState(structuredClone(s), { log }) into a fresh aggregator -> equals ingest */ });
it('buildReplayFights equals the ingest path replay', () => {
    for (const precisePositions of [false, true]) {
        expect(buildReplayFights(LOGS.map((log, index) => ({ log, index })), { precisePositions }))
            .toEqual(new IncrementalAggregator({ preciseReplay: precisePositions }).ingestAll(LOGS).finalize().stats.replayFights);
    }
});
it('omitReplay leaves replayFights empty and changes nothing else', () => { /* comparable equal, replayFights [] */ });
```

(`ingestAll` stands for a local test helper that ingests each log and returns the aggregator. If `computeStatsSync` doesn't pass `preciseReplay` through, build the direct side with `new IncrementalAggregator({ preciseReplay })` the same way.)

- [ ] **Step 2: Run them and confirm they fail.** Run: `npx vitest run --maxWorkers=2 src/renderer/stats/slice/__tests__/ingestViaFrame.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** as described in Interfaces.

- [ ] **Step 4: Run the tests again, plus the aggregation suites.** Run: `npx vitest run --maxWorkers=2 src/renderer/stats`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/stats/incrementalAggregation.ts src/renderer/stats/slice/__tests__/ingestViaFrame.test.ts
git commit -m "perf(stats): build a fight's frame during ingest; build replay separately

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Stats worker protocol for frames and lazy replay

**Files:**
- Modify: `src/renderer/workers/statsWorker.ts`
- Test: `src/renderer/workers/__tests__/statsWorker.frames.test.ts`

**Interfaces:**
- Consumes: `readFrame`, `writeFrame`, `frameIdbKey` (Task 3); `buildFrameKeyMaterial`, `isFrameEligibleLog` (Task 3); `readDetailsParseKey` (Task 1); `ingestLogViaFrame`, `mergeFrameState`, `buildReplayFightPayloadAt` (Tasks 4–6); `buildReplayKey` (`replayTransfer.ts`).
- Produces (messages; Task 8 sends them):
  - In: `{ type: 'frame', token, key, idbKey, keyMaterial, log }`. `key` is `statsLogKey`; `log` is the log record without `details`.
  - In: `'log'` gains an optional `frameBuild: { detailsKey: string; settingsHash: string; appVersion: string }`.
  - Out: `{ type: 'frameMiss', token, idbKey }`.
  - Out: a `'result'` gains `replayKey: string`. When `framesMerged > 0`, `result.stats.replayFights` is deleted and `result.stats.replayFightsLazy = true` (no elision, no `replayFightsElided`). Diagnostics gain `framesMerged` and `framesWritten`.
  - In: `{ type: 'replayStart', token, requestId, preciseReplay }`, `{ type: 'replayLog', token, requestId, index, ref?: string, payload?: any }` (a `payload` is used once and never stored), `{ type: 'replayEnd', token, requestId }`.
  - Out: `{ type: 'replay', token, requestId, replayKey, replayFights }`.
- Ordering rule: messages are handled synchronously exactly as today until a `frame` message arrives. A `frame` message starts `readFrame` immediately. That message and every later token-bearing message wait in a FIFO until the read settles, then drain in order. Later `frame` messages start their reads on receipt, so reads overlap. `forget` and the `payloadStore` write for keyed `log` payloads stay immediate. The existing protocol tests, which are synchronous, must keep passing.
- Frame handling: a stale token is ignored. A null read, or a `mergeFrameState` throw, posts `frameMiss` without counting the log. Otherwise `mergeFrameState(state, { log })`, and the log counts like an ingested one: `ingestedLogIds` gets `log.filePath || log.id`, and the owned-ids list gets it too when `log.sectorOwners` is set.
- Build handling: a `log` with `frameBuild` whose payload passes `isFrameEligibleLog` goes through `ingestLogViaFrame`. The worker writes the snapshot with `writeFrame(detailsKey, buildFrameKeyMaterial({ parseKey: readDetailsParseKey(payload.details)!, filePath: payload.filePath, settingsHash, appVersion }), snapshot)`, at most once per IndexedDB key per worker lifetime. The written-keys set survives resets, and a key leaves it if its write resolves false. Any other `log` goes through `ingestLog` as today.

- [ ] **Step 1: Write the failing tests.** Drive `self.onmessage` the way `statsWorker.protocol.test.ts` does. `vi.mock('../../cache/FrameStore')` with an in-memory store, and use native fixture logs stamped with `axibridgeParseKey`.

```ts
it('a frame-built session then a frames-only session give the ingest result', async () => {
    // session 1: reset/settings/log×3 with frameBuild/flush -> 3 frames written, result equals computeStatsSync, replayFights present
    // session 2: reset/settings/frame×3 (idbKey/keyMaterial of the written frames, log records without details)/flush
    await vi.waitFor(() => expect(lastResult().token).toBe(2));
    expect(comparable(lastResult().result.stats)).toEqual(comparable(computeStatsSync({ logs: LOGS3 }).stats));
    expect(lastResult().result.stats.replayFightsLazy).toBe(true);
    expect(lastResult().result.stats.replayFights).toBeUndefined();
    expect(lastResult().diagnostics.framesMerged).toBe(3);
});
it('mixed frame and log messages keep stream order and equal ingest', async () => { /* frame, log, frame -> equals ingest of the 3 in order */ });
it('frame miss posts frameMiss and does not count the log', async () => { /* readFrame -> null: frameMiss with idbKey, result.logCount 0 */ });
it('a rejected frame write still posts the result', async () => { /* writeFrame -> false: result posted, stats equal ingest, framesWritten 0 */ });
it('messages after a pending frame read wait for it', async () => { /* frame then flush sent synchronously; result includes the frame */ });
it('lazy replay request returns the ingest replay', async () => {
    // replayStart/replayLog(index i, payload)/replayEnd -> posted 'replay' whose replayFights equal computeStatsSync replayFights
});
it('no frames merged leaves replayFights in the result as today', async () => { /* plain log messages -> replayFights array, no replayFightsLazy */ });
```

- [ ] **Step 2: Run them and confirm they fail.** Run: `npx vitest run --maxWorkers=2 src/renderer/workers/__tests__/statsWorker.frames.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** as described in Interfaces. Use the incoming `log` record's `sectorOwners` for the replay key of frame-merged logs, so the hook's re-injection key matches `buildReplayKey` over the same ids.

- [ ] **Step 4: Run all worker and slice-worker suites.** Run: `npx vitest run --maxWorkers=2 src/renderer/workers src/renderer/stats/slice/__tests__/workerMergeFrames.test.ts`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/workers/statsWorker.ts src/renderer/workers/__tests__/statsWorker.frames.test.ts
git commit -m "perf(stats): worker merges cached frames, writes new ones, builds replay on request

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Aggregation hook looks up frames and serves lazy replay

**Files:**
- Create: `src/renderer/stats/frameCache/frameLookup.ts`
- Modify: `src/renderer/stats/hooks/useStatsAggregationWorker.ts`
- Test: `src/renderer/stats/frameCache/__tests__/frameLookup.test.ts`, `src/renderer/stats/hooks/__tests__/useStatsAggregationWorker.frames.test.tsx`

**Interfaces:**
- Consumes: `DetailsCache.durableEntries` (Task 2); `listFrameIdbKeys`, `frameIdbKey` (Task 3); `buildFrameKeyMaterial`, `frameDetailsKey`, `getFrameAppVersion` (Task 3); `hashSliceSettings`; the worker messages from Task 7.
- Produces:
  - `frameLookup.ts`: `interface FrameLookup { entries: Map<string, DurableDetailsEntry>; frameKeys: Set<string>; settingsHash: string; appVersion: string }`; `loadFrameLookup(detailsCache: DetailsCache | null | undefined, settingsHash: string): Promise<FrameLookup | null>`. It returns null when the cache has no `durableEntries`, when the app version is null, or when either read throws. `interface FrameHit { idbKey: string; keyMaterial: string; hasAxilog: boolean }`; `resolveFrameHit(log: any, lookup: FrameLookup, rejected: ReadonlySet<string>): FrameHit | null`. A hit needs a manifest entry with a parse key, a non-empty `log.filePath`, a key present in `frameKeys`, and that key not in `rejected`.
  - The hook's return gains `requestReplay: () => Promise<any[] | null>`. It is stable across renders, and it dedupes while a request is in flight. Diagnostics gain `framesMerged`.
- Stream changes: the settings hash is `hashSliceSettings(mvpWeights, aggregationStatsViewSettings, disruptionMethod)`. Frames are on only when `!precomputedStats` and the worker path is active. `reset` and `settings` are still posted synchronously. The first `prefetchAndStep` awaits `loadFrameLookup`, memoised per stream. Prefetch skips frame hits. `step()` handles each log as follows:
  - Hit: post `frame` (log record without `details`), push coverage `{ log, hasAxilog: hit.hasAxilog }`, and never `peek`/`getLocal` it.
  - Miss: today's path, plus `frameBuild: { detailsKey, settingsHash, appVersion }` when the lookup exists and the log isn't `isLogPendingIngestion`.
- `frameMiss` handling: add the key to `rejectedFrameKeysRef` (a Set kept for the hook's lifetime) and bump a `frameRetryTick` state that is in the stream effect's deps, so the stream restarts with that fight read from details.
- Lazy replay: when a result has `replayFightsLazy` and `lazyReplayRef.current?.key === event.data.replayKey`, re-inject the cached fights and drop the marker before `setResult`. `requestReplay()` handles three cases:
  - The current result has a `replayFights` array: resolve it.
  - Otherwise: post `replayStart`, then one `replayLog` per log in `logs` order, then `replayEnd`. Each `replayLog` uses `ref` when the payload cache entry is `sent`, otherwise `payload` from `peek` → `getLocal` (a log with no details is skipped), without marking the entry sent. On `replay`, cache `{ key: replayKey, fights }`. If the token still matches, set the result with those fights and no marker, then resolve the fights. Otherwise resolve null.

- [ ] **Step 1: Write the failing tests**

```ts
// frameLookup.test.ts
it('resolves a hit only when the manifest parse key, filePath and stored key line up', () => { /* hit; null for parseKey null, missing filePath, absent key, rejected key */ });
it('loadFrameLookup returns null without durableEntries or app version', async () => { /* two cases */ });
// useStatsAggregationWorker.frames.test.tsx (StubWorker as in the retention test; vi.mock FrameStore.listFrameIdbKeys and frameKey.getFrameAppVersion)
it('frame hits are sent as frame messages and their details are never read', async () => {
    // 12 logs, manifest stamps all, frame keys exist for logs 0..5
    await waitFor(() => expect(posted.filter((m) => m.type === 'frame' || m.type === 'log')).toHaveLength(12));
    expect(posted.filter((m) => m.type === 'frame').map((m) => m.key)).toEqual(logs.slice(0, 6).map((l) => l.filePath));
    for (const l of logs.slice(0, 6)) { expect(peek).not.toHaveBeenCalledWith(l.id); expect(getLocal).not.toHaveBeenCalledWith(l.id); }
    expect(posted.filter((m) => m.type === 'log').every((m) => m.frameBuild?.detailsKey)).toBe(true);
});
it('a different settings hash sends no frame messages', async () => { /* frame keys built for other settings -> 0 frame messages */ });
it('a frameMiss re-streams with that key excluded', async () => { /* emit frameMiss for log-0 -> next stream sends log-0 as 'log' */ });
it('requestReplay streams every log and reinjects replay into the result', async () => { /* respond with 'replay' -> result.stats.replayFights equals sent fights, no replayFightsLazy */ });
it('pending logs are not given frameBuild', async () => { /* detailsStatus 'loading' -> no frameBuild */ });
```

- [ ] **Step 2: Run them and confirm they fail.** Run: `npx vitest run --maxWorkers=2 src/renderer/stats/frameCache src/renderer/stats/hooks/__tests__/useStatsAggregationWorker.frames.test.tsx`. Expected: FAIL.

- [ ] **Step 3: Implement** as described in Interfaces.

- [ ] **Step 4: Run the hook suites, including the existing retention test (its stub cache has no `durableEntries`, so frames stay off).** Run: `npx vitest run --maxWorkers=2 src/renderer/stats/hooks src/renderer/stats/frameCache`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/stats/frameCache src/renderer/stats/hooks/useStatsAggregationWorker.ts src/renderer/stats/hooks/__tests__/useStatsAggregationWorker.frames.test.tsx
git commit -m "perf(stats): aggregate cached fights from frames; replay on request

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: Replay consumers ask for lazy replay

**Files:**
- Create: `src/renderer/stats/hooks/useLazyReplayTrigger.ts`
- Modify: `src/renderer/stats/statsStore.ts`, `src/renderer/App.tsx` (~line 461), `src/renderer/StatsView.tsx` (`replayUnsliceable` ~line 453; Replay category ~line 4578 and the `renderGroup('replay', …)` ~line 5635), `src/renderer/stats/slice/replaySlicing.ts`, `src/renderer/stats/hooks/useStatsUploads.ts` (`runWebUpload`, `handleDevMockUpload`, `buildReportStats`)
- Test: `src/renderer/stats/hooks/__tests__/useLazyReplayTrigger.test.tsx`, `src/renderer/stats/slice/__tests__/replaySlicing.test.ts` (extend), `src/renderer/stats/hooks/__tests__/useStatsUploads.lazyReplay.test.ts`

**Interfaces:**
- Consumes: `requestReplay` (Task 8); `stats.replayFightsLazy` (Task 7).
- Produces:
  - `statsStore`: `replayRequester: (() => Promise<any[] | null>) | null`, initially `null`; `setReplayRequester(fn: (() => Promise<any[] | null>) | null): void`. App.tsx sets it from the hook's `requestReplay` in an effect.
  - `useLazyReplayTrigger({ embedded, stats, activeCategory, requester }: { embedded: boolean; stats: any; activeCategory: string; requester: (() => Promise<any[] | null>) | null }): { replayLoading: boolean }`. It calls `requester()` once per lazy result while `!embedded && stats?.replayFightsLazy && activeCategory === 'replay'`.
  - `isReplayUnsliceable({ replayFights, excludedFightCount, replayLazy }: { replayFights: unknown; excludedFightCount: number; replayLazy?: boolean }): boolean`. It returns false when `replayLazy` is set.
  - `buildReportStats(replayFights?: any[])`. When given, it sets `stats.replayFights` and removes `replayFightsLazy`. It never publishes `replayFightsLazy`.
- StatsView: pass `replayLazy: Boolean(stats?.replayFightsLazy)` to `isReplayUnsliceable`. Show "Loading replay data..." (the existing R2 loading markup) while `replayLoading` is set.
- `runWebUpload` / `handleDevMockUpload`: when `stats?.replayFightsLazy`, `await replayRequester?.()` first. A null result aborts the upload with a `console.warn`, the same way the `isReplayElided` guard does. Otherwise the fights go to `buildReportStats(fights)`.

- [ ] **Step 1: Write the failing tests**

```ts
// useLazyReplayTrigger.test.tsx
it('requests replay when the Replay category opens on a lazy result', () => { /* requester called once; not called for 'overview', embedded, or non-lazy */ });
// replaySlicing.test.ts
it('a lazy desktop result is not unsliceable', () => {
    expect(isReplayUnsliceable({ replayFights: undefined, excludedFightCount: 2, replayLazy: true })).toBe(false);
});
// useStatsUploads.lazyReplay.test.ts (pattern of useStatsUploads.publishGuard.test.ts)
it('web upload awaits lazy replay and publishes it', async () => {
    // stats { ..., replayFightsLazy: true }, store replayRequester resolves [{ fightId: 'a' }]
    await act(() => result.current.handleWebUpload());
    expect(onWebUpload.mock.calls[0][0].stats.replayFights).toEqual([{ fightId: 'a' }]);
    expect('replayFightsLazy' in onWebUpload.mock.calls[0][0].stats).toBe(false);
});
it('web upload is abandoned when lazy replay cannot be built', async () => { /* requester resolves null -> onWebUpload not called */ });
```

- [ ] **Step 2: Run them and confirm they fail.** Run: `npx vitest run --maxWorkers=2 src/renderer/stats/hooks/__tests__/useLazyReplayTrigger.test.tsx src/renderer/stats/slice/__tests__/replaySlicing.test.ts src/renderer/stats/hooks/__tests__/useStatsUploads.lazyReplay.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** as described in Interfaces.

- [ ] **Step 4: Run the consumer suites and the StatsView integration test.** Run: `npx vitest run --maxWorkers=2 src/renderer/stats/hooks src/renderer/stats/slice src/renderer/__tests__/StatsView.integration.test.tsx`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/stats/hooks/useLazyReplayTrigger.ts src/renderer/stats/statsStore.ts src/renderer/App.tsx src/renderer/StatsView.tsx src/renderer/stats/slice/replaySlicing.ts src/renderer/stats/hooks/useStatsUploads.ts src/renderer/stats/hooks/__tests__/useLazyReplayTrigger.test.tsx src/renderer/stats/slice/__tests__/replaySlicing.test.ts src/renderer/stats/hooks/__tests__/useStatsUploads.lazyReplay.test.ts
git commit -m "perf(stats): replay view, slicing and publish build replay on demand

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 10: Verify and measure ("Done means")

**Files:**
- Modify: nothing in the repo. Benchmark edits stay in the local bench folder, uncommitted.

- [ ] **Step 1: Run the full checks.** Run: `npx vitest run --maxWorkers=2`, then `npm run typecheck` and `npm run lint`. Expected: all PASS, with 0 lint warnings.

- [ ] **Step 2: Corpus equality and timing.** In the local bench folder's `bench.ts`, point its source root and imports at this worktree. Then change the frame section:
  - build each frame with `exportFrameState()` + `v8.serialize` (v8 serialize is the structured-clone algorithm);
  - reopen with `v8.deserialize` + `mergeFrameState(state, { log })`;
  - add a mixed pass (even fights from frames, odd from `ingestLog`);
  - compare the stats minus `replayFights` with `JSON.stringify` equality against full ingest;
  - compare `buildReplayFights` against the ingest replay;
  - stamp each details with a parse key before building, so the fixtures are frame-eligible.

  Run it over the 184-fight parity corpus the bench already uses, with `npx tsx bench.ts <corpus dir>`. Expected: `frames result equals full ingest: true` for frames-only and for mixed, replay equal, and reopen (deserialize + merge + finalize) close to the spec's 3.3 s against about 8.6 s for read + ingest.

- [ ] **Step 3: In-app check.** Start the app with `npm run dev`. Import the 184-fight corpus folder and wait for stats to settle. Quit, relaunch, and import the same folder again. Confirm all of the following:
  - the second aggregation's diagnostics (`aggregationDiagnostics`, via the stats store) show `framesMerged` equal to the fight count, and record its `totalMs`;
  - every stats section matches a screenshot taken from the first run;
  - opening the Replay category loads the replay (a short "Loading replay data...", then fights);
  - changing the MVP weights re-aggregates with `framesMerged: 0`, and the next restart merges frames again.

- [ ] **Step 4: Write the PR body.** Record the bench numbers (frame build total and average size; reopen read + merge + finalize; both equality lines) and the in-app `totalMs` for the first run and the reopen. Grep the PR text and every commit message for a real name and for home-folder paths, and remove any you find, before pushing. Close the PR body with the line `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.
