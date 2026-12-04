# Bulk Speed Part 1: Parse Pool Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Parse up to N logs at once on N worker threads, so bulk import uses the machine's cores, without changing any parsed number or raising concurrent dps.report uploads.

**Architecture:** A new `parsePool.ts` owns N lazily spawned `axilogParseWorker` threads behind an injectable spawn function; `axilogParseHost.ts` becomes a thin wrapper that keeps `parseOffThread`'s signature. The serial `queueEiParse` gate in `src/main/index.ts` becomes a FIFO concurrency limiter of size N, and the bulk batch runs `max(BULK_PROCESS_CONCURRENCY, N)` logs at once. dps.report uploads stay capped by `Uploader.MAX_CONCURRENT_UPLOADS = 3`, which is already independent of the batch width; Discord posts and share links get their own limiter at today's width of 3.

**Tech Stack:** Electron 44 main process, TypeScript, Node `worker_threads`, `@axiapps/axilog` native binding, vitest 4.

**Spec:** `docs/superpowers/specs/2026-12-04-bulk-speed-design.md` (this plan covers only "Part 1: parse pool (axibridge)").

**Base branch:** `perf/single-parse` (PR #75, stacked on #74 `perf/cache-and-watcher`). Create `perf/parse-pool` from it. #74 and #75 land first.

## Global Constraints

- Default N = `min(os.availableParallelism() - 2, 6)`, floor of 1.
- `parseOffThread(logPath: string, options: AxilogParseOptions): Promise<NativeParseResult>` keeps its signature; `ParseWorkerUnavailable` keeps meaning "parse in-process instead".
- Spawning stays lazy: a worker is spawned only when a job needs one.
- dps.report uploads keep today's limit: at most 3 in flight (`Uploader.MAX_CONCURRENT_UPLOADS`). Do not change `src/main/uploader.ts`.
- Fallback unchanged in spirit: if workers can't be spawned or the binding can't load, parse in-process as today.
- Numbers never change: the worker body (`axilogParseWorker.ts`, `parseDetailsWithNative`) is not edited.
- Vitest runs with `--maxWorkers=2` (the repo's `vitest.config.ts` already sets it; pass it anyway on the command line).
- Every commit message ends with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- No person's real name and no absolute home-folder path in code, commits, or the PR text (the pre-push grep gate checks both).

## Rulings (decisions the spec left to the builder)

- **Crash policy:** any worker failure (spawn throws, `error` event, or an exit nobody asked for, whatever the exit code) disables the whole pool, as today's single worker does. The failed worker's job and every queued job reject with `ParseWorkerUnavailable` (so they parse in-process); jobs already running on healthy workers finish and deliver normally, then those workers are terminated. Reason: the spec allows disabling the pool, and letting healthy jobs finish avoids re-parsing them on the main thread.
- **Exit code 0 counts as a crash** when the pool didn't request it. Reason: today an unrequested clean exit leaves the active job's promise pending forever.
- **Idle reaping:** after a job finishes, a worker idle for `IDLE_WORKER_TTL_MS = 60_000` is terminated, except the last one, which stays alive like today's single worker. Reason: after a bulk import the extra workers would otherwise hold their heaps for the rest of the session on a machine that also runs games.
- **Shutdown is terminal** (as today, where the quit path's `terminate()` exit disables the worker): `shutdownParseWorker()` disables the pool, rejects queued and running jobs with `ParseWorkerUnavailable`, and terminates every worker.
- **Measurement override:** env `AXIBRIDGE_PARSE_WORKERS` (integer, clamped to 1..16; anything unparseable is ignored) replaces the default N. Reason: the spec asks for an in-Electron re-measure against 1 worker, which this makes a restart instead of a branch switch.
- **Discord and share links keep today's width:** `mintShareLink` calls and the Discord send (`mapSliceFor` + `discord?.sendLog`) in `src/main/index.ts` run through a limiter of `BULK_PROCESS_CONCURRENCY` (3). Reason: widening the batch to N would otherwise post up to N Discord embeds at once, and `DiscordNotifier` retries a 429 only once.
- **Log list order:** the renderer does not sort the list by fight time; rows keep the position they got when first inserted (the optimistic `queued` row for a batch, the first `upload-status` for a watcher log, sent before the parse is queued). Out-of-order parse completion therefore can't reorder rows; Task 5 pins that with a test.
- **N tuning:** keep the spec's formula and cap of 6; Task 6 re-measures and records, and only a measured regression reopens it.

## Review Focus

1. **A worker crashes mid-batch while others are busy** → the healthy workers' logs still complete from the worker, the crashed log and the queued ones parse in-process, and no log's promise hangs. (Task 2: `crash rejects only the crashed job and the queue; busy workers finish`.)
2. **Small machines** (`availableParallelism()` of 1, 2 or 3) → exactly one worker, same behaviour as today. (Task 1: `defaultParseConcurrency` table.)
3. **A corrupt `.zevtc` in the batch** (worker replies `ok: false`) → that log fails as a genuine parse error, the worker stays alive and the pool stays enabled. (Task 2: `a parse error rejects with a plain Error and keeps the pool`.)
4. **A watcher log detected during a 184-log import** → it queues behind the batch FIFO in the parse gate and still completes; nothing starves. (Task 4: `runs in FIFO order and every task completes`.)
5. **Main-thread jank at N=6** → prune, cache `JSON.stringify` + gzip, and shims run on the main thread per log, now up to 6x as often; the window must stay responsive. (Task 6: record the `[Diagnostics]` worst event-loop lateness for N=1 and default N; report it in the PR if the default run's worst lateness is more than double the N=1 run's.)

---

### Task 1: Parse concurrency setting

**Files:**
- Create: `src/main/parseConcurrency.ts`
- Test: `src/main/__tests__/parseConcurrency.test.ts`

**Interfaces:**
- Produces:
  - `export const PARSE_CONCURRENCY_MAX = 6;`
  - `export const PARSE_WORKERS_ENV = 'AXIBRIDGE_PARSE_WORKERS';`
  - `export function defaultParseConcurrency(availableParallelism: number): number` — `max(1, min(availableParallelism - 2, 6))`.
  - `export function resolveParseConcurrency(env: Record<string, string | undefined> = process.env, availableParallelism: number = os.availableParallelism()): number` — env override clamped to 1..16 when it parses as an integer, else the default.
  - `export function bulkProcessConcurrency(parseConcurrency: number): number` — `max(BULK_PROCESS_CONCURRENCY, parseConcurrency)` (import from `../shared/constants`).

- [ ] **Step 1: Write the failing tests** (file starts with `// @vitest-environment node`)

```ts
it.each([[1, 1], [2, 1], [3, 1], [4, 2], [8, 6], [24, 6], [0, 1], [NaN, 1]])(
    'defaultParseConcurrency(%s) = %s', (cores, n) => expect(defaultParseConcurrency(cores)).toBe(n));
it('env override wins and is clamped', () => {
    expect(resolveParseConcurrency({ AXIBRIDGE_PARSE_WORKERS: '1' }, 24)).toBe(1);
    expect(resolveParseConcurrency({ AXIBRIDGE_PARSE_WORKERS: '8' }, 24)).toBe(8);
    expect(resolveParseConcurrency({ AXIBRIDGE_PARSE_WORKERS: '100' }, 24)).toBe(16);
    expect(resolveParseConcurrency({ AXIBRIDGE_PARSE_WORKERS: '0' }, 24)).toBe(1);
});
it('ignores an unparseable override', () => {
    for (const v of ['', 'abc', '2.5x', undefined]) expect(resolveParseConcurrency({ AXIBRIDGE_PARSE_WORKERS: v }, 24)).toBe(6);
});
it('bulk width never drops below today', () => {
    expect(bulkProcessConcurrency(1)).toBe(3);
    expect(bulkProcessConcurrency(6)).toBe(6);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run src/main/__tests__/parseConcurrency.test.ts --maxWorkers=2`
Expected: FAIL, cannot resolve `../parseConcurrency`.

- [ ] **Step 3: Implement the four exports in `src/main/parseConcurrency.ts`** (non-finite input to `defaultParseConcurrency` → 1; `'2.5x'` is unparseable, use `/^\d+$/` after trim).

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run src/main/__tests__/parseConcurrency.test.ts --maxWorkers=2`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/parseConcurrency.ts src/main/__tests__/parseConcurrency.test.ts
git commit -m "perf(parse): size the parse pool from available cores

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Parse pool and host

**Files:**
- Create: `src/main/parsePool.ts`
- Modify: `src/main/axilogParseHost.ts` (whole file becomes a wrapper; update its header comment to describe N workers and the crash ruling)
- Test: `src/main/__tests__/parsePool.test.ts`

**Interfaces:**
- Consumes: `resolveParseConcurrency()` (Task 1); `AxilogParseRequest`, `AxilogParseResponse` from `./axilogParseWorker` (type-only import; unchanged).
- Produces, in `parsePool.ts`:
  - `export interface NativeParseResult` and `export class ParseWorkerUnavailable extends Error` — moved here verbatim from `axilogParseHost.ts`.
  - `export interface PoolWorker { postMessage(req: AxilogParseRequest): void; on(event: 'message', fn: (msg: AxilogParseResponse) => void): unknown; on(event: 'error', fn: (err: Error) => void): unknown; on(event: 'exit', fn: (code: number) => void): unknown; terminate(): Promise<number>; unref(): void; }`
  - `export const IDLE_WORKER_TTL_MS = 60_000;`
  - `export interface ParsePool { readonly size: number; parse(logPath: string, options: AxilogParseOptions): Promise<NativeParseResult>; shutdown(): Promise<void>; stats(): { spawned: number; busy: number; queued: number; disabled: boolean }; }`
  - `export function createParsePool(opts: { size: number; spawn: () => PoolWorker; onDisable?: (reason: string) => void }): ParsePool`
- Produces, in `axilogParseHost.ts`: `parseOffThread` (unchanged signature), `shutdownParseWorker(): Promise<void>` (unchanged name, calls `pool.shutdown()`), `parsePoolSize(): number`, and re-exports `NativeParseResult` and `ParseWorkerUnavailable` so `axilogParser.ts`'s imports don't change.

Pool rules (the algorithm the tests don't fully pin):
- One slot per spawned worker: `{ worker, job | null, retiring, idleTimer }`. Request ids stay globally unique (`nextId++`); a message is matched to its slot's current job by id and ignored otherwise.
- `pump()`: while the queue is non-empty, give the head job to an idle non-retiring slot (clearing its idle timer); if none and `slots < size`, spawn one (call `unref()` on it, as today); else stop. A throwing `spawn` disables the pool.
- After a job finishes on an enabled pool: if another idle slot exists or more than one slot is alive, start `IDLE_WORKER_TTL_MS` on this slot; on expiry, if still idle and not the last live slot, mark it retiring and terminate it. Then `pump()`.
- Retiring/shutdown exits are expected and never count as crashes. Disable rules: see Rulings. `onDisable` is called once, with the reason.
- Host passes `onDisable` that logs today's warning text unchanged (`[axilog] parse worker unavailable (...); falling back to in-process parsing. ...`).

- [ ] **Step 1: Write the failing tests** (`// @vitest-environment node`; a `FakeWorker` extends `EventEmitter`, records `posted: AxilogParseRequest[]`, has `reply(ok, extra)`, `crash(err)`, `exit(code)`, and `terminate` that emits `exit` with 1 and resolves 1)

Tests and their assertions:
- `spawns lazily, one worker per waiting job, up to size`: size 3; no spawn before `parse`; one `parse` → 1 spawn; 5 parses total → 3 spawns, `stats().busy === 3`, `queued === 2`.
- `hands the next queued job to the first worker that frees up`: size 2, 3 parses; reply on worker 0 → worker 0's second `posted` entry has the third job's `logPath`; spawn count stays 2.
- `resolves each job with its own result even out of order`: size 2, parses A and B; worker 1 replies first; A and B resolve with their own `details`.
- `a parse error rejects with a plain Error and keeps the pool`: reply `{ ok: false, error: 'bad log' }` → rejects with an `Error` that is not `instanceof ParseWorkerUnavailable`, message `bad log`; next `parse` reuses the same worker; `stats().disabled === false`.
- `crash rejects only the crashed job and the queue; busy workers finish`: size 2, 4 parses; worker 0 emits `error` → job 0 and the 2 queued jobs reject with `ParseWorkerUnavailable`; worker 1 then replies → job 1 resolves; worker 1 is terminated afterwards; a new `parse` rejects with `ParseWorkerUnavailable`; `onDisable` called once.
- `an unrequested exit with code 0 is a crash`: worker emits `exit` 0 while busy → its job rejects with `ParseWorkerUnavailable`.
- `spawn failure disables the pool`: `spawn` throws → the pending `parse` rejects with `ParseWorkerUnavailable`; `onDisable` called with a reason containing the thrown message.
- `reaps idle extra workers but keeps the last one`: fake timers; size 3, 3 parses, all reply; advance `IDLE_WORKER_TTL_MS` → 2 workers terminated, `stats().spawned === 1`, `disabled === false`; a later parse uses the surviving worker without spawning.
- `shutdown rejects pending work and terminates every worker`: size 2, 3 parses, `await pool.shutdown()` → all 3 reject with `ParseWorkerUnavailable`; both workers terminated; `onDisable` not treated as a crash twice (called at most once).
- `size 1 behaves like today's single worker`: 3 parses → 1 spawn, jobs posted strictly one at a time in call order.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run src/main/__tests__/parsePool.test.ts --maxWorkers=2`
Expected: FAIL, cannot resolve `../parsePool`.

- [ ] **Step 3: Implement `createParsePool` in `src/main/parsePool.ts` per the rules above**

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run src/main/__tests__/parsePool.test.ts --maxWorkers=2`
Expected: PASS.

- [ ] **Step 5: Rewrite `src/main/axilogParseHost.ts` as the wrapper**

`const pool = createParsePool({ size: resolveParseConcurrency(), spawn: () => new Worker(WORKER_PATH) as unknown as PoolWorker, onDisable })`; `WORKER_PATH` unchanged. `parsePoolSize()` returns `pool.size`.

- [ ] **Step 6: Verify nothing else broke**

Run: `npx vitest run src/main/__tests__/axilogParser.test.ts src/main/__tests__/axilogDetailsParse.test.ts src/main/__tests__/reparseHandlers.test.ts --maxWorkers=2 && npm run typecheck`
Expected: PASS, no type errors.

- [ ] **Step 7: Commit**

```bash
git add src/main/parsePool.ts src/main/axilogParseHost.ts src/main/__tests__/parsePool.test.ts
git commit -m "perf(parse): run axilog parses on a pool of worker threads

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Parse gate and outbound limiter

**Files:**
- Create: `src/main/concurrencyLimiter.ts`
- Modify: `src/main/index.ts` (the "Local Parse Queue" block, ~lines 434-462; `mintShareLink(` calls at ~926 and ~1122; Discord sends at ~983-984 and ~1164-1165)
- Test: `src/main/__tests__/concurrencyLimiter.test.ts`

**Interfaces:**
- Consumes: `parsePoolSize()` (Task 2).
- Produces: `export function createConcurrencyLimiter(limit: number): { run<T>(fn: () => Promise<T>): Promise<T>; active(): number; pending(): number }` — limit below 1 or non-finite is treated as 1.

- [ ] **Step 1: Write the failing tests** (`// @vitest-environment node`)

- `never runs more than limit at once`: limit 3, 10 tasks on deferred promises → `active()` peaks at 3, `pending()` is 7 at start.
- `runs in FIFO order and every task completes`: limit 2, 6 tasks recording their start order → start order is 0..5; all 6 resolve.
- `a rejected or throwing task frees its slot`: limit 1; first task rejects, second throws synchronously inside `fn`, third resolves → the first two calls reject with their errors, the third resolves, `active()` ends at 0.
- `limit below 1 acts as 1`: `createConcurrencyLimiter(0)` with 2 tasks → `active()` peaks at 1.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run src/main/__tests__/concurrencyLimiter.test.ts --maxWorkers=2`
Expected: FAIL, cannot resolve `../concurrencyLimiter`.

- [ ] **Step 3: Implement `createConcurrencyLimiter`**

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run src/main/__tests__/concurrencyLimiter.test.ts --maxWorkers=2`
Expected: PASS.

- [ ] **Step 5: Wire it into `src/main/index.ts`**

- Delete `eiParseQueue`, `eiParseActive` and `processEiQueue`. Add `const parseLimiter = createConcurrencyLimiter(parsePoolSize());` and keep `queueEiParse(logPath, logId)` with the same signature, now `parseLimiter.run(...)` around the existing body (`getActiveParser()`, throw `'No local parser is available'` if null, `parser.parseLog(logPath, logId)`). Update the block comment: up to N parses at once, N from `parseConcurrency.ts`.
- Log once at startup: `console.log(\`[Main] Parse concurrency: ${parsePoolSize()}\`)`.
- Add `const outboundLimiter = createConcurrencyLimiter(BULK_PROCESS_CONCURRENCY);` (import from `../shared/constants`). Wrap both `await mintShareLink(...)` calls as `await outboundLimiter.run(() => mintShareLink(...))`, and both `mapSliceFor` + `discord?.sendLog` pairs in one `outboundLimiter.run(async () => { ... })` each. Dedupe bookkeeping and `handleDiscordSendResults` stay outside the limiter.

- [ ] **Step 6: Verify the wiring**

Run: `grep -nE "eiParseQueue|eiParseActive|processEiQueue" src/main/index.ts; grep -cE "outboundLimiter.run" src/main/index.ts; npm run typecheck && npm run lint`
Expected: first grep prints nothing; count is `4`; typecheck and lint pass.

- [ ] **Step 7: Commit**

```bash
git add src/main/concurrencyLimiter.ts src/main/__tests__/concurrencyLimiter.test.ts src/main/index.ts
git commit -m "perf(parse): let up to N parses through the local parse gate

Discord posts and share links keep today's width of 3.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Bulk batch width, dps.report cap pinned

**Files:**
- Modify: `src/main/handlers/uploadHandlers.ts:20-37` (options), `:66-91` (`manual-upload-batch`)
- Modify: `src/main/index.ts` (`registerUploadHandlers({...})` call, ~line 2195)
- Test: `src/main/__tests__/uploadHandlers.batch.test.ts`, `src/main/__tests__/uploader.concurrency.test.ts`

**Interfaces:**
- Consumes: `bulkProcessConcurrency` (Task 1), `parsePoolSize()` (Task 2).
- Produces: `UploadHandlerOptions.bulkConcurrency?: number` (defaults to `BULK_PROCESS_CONCURRENCY`).

- [ ] **Step 1: Write the failing batch tests** (`uploadHandlers.batch.test.ts`; mock `electron` so `ipcMain.on` records handlers, as `uploadHandlers.getLogDetails.test.ts` does for `handle`; `processLogFile` is a fake that tracks in-flight count and resolves after a microtask)

- `runs the batch bulkConcurrency wide`: `bulkConcurrency: 6`, 10 paths → peak in-flight 6, every path processed exactly once, `setBulkUploadMode` called with `true` then `false`.
- `defaults to today's width`: no `bulkConcurrency`, 10 paths → peak in-flight 3.
- `logs the batch duration`: spy on `console.log` → a line matching `/^\[Main\] Batch of 10 logs processed in \d+ ms \(6 at a time\)\.$/`.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run src/main/__tests__/uploadHandlers.batch.test.ts --maxWorkers=2`
Expected: FAIL, peak in-flight is 3 in the first test and no batch line is logged.

- [ ] **Step 3: Implement** — `workerCount = Math.min(bulkConcurrency ?? BULK_PROCESS_CONCURRENCY, queue.length)`; time the batch with `Date.now()` and log the line above after `Promise.all`, before `setBulkUploadMode(false)`. In `index.ts` pass `bulkConcurrency: bulkProcessConcurrency(parsePoolSize())`. Update the "Bounded concurrency" comment: the batch is as wide as the parse pool; dps.report stays at 3 because `Uploader` queues its own uploads.

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run src/main/__tests__/uploadHandlers.batch.test.ts src/main/__tests__/uploadHandlers.getLogDetails.test.ts --maxWorkers=2`
Expected: PASS.

- [ ] **Step 5: Pin the dps.report cap** (`uploader.concurrency.test.ts`, `// @vitest-environment node`; `vi.mock('axios')` with `post` returning never-settling promises; a real temp file as the upload path)

- `never has more than 3 dps.report uploads in flight`: one `Uploader`, `upload()` called 6 times, flush microtasks → `axios.post` called exactly 3 times.

This is a characterization test of existing behaviour: it should pass on first run. If it fails, stop and report — the upload limit is not what this plan assumes.

Run: `npx vitest run src/main/__tests__/uploader.concurrency.test.ts --maxWorkers=2`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/main/handlers/uploadHandlers.ts src/main/index.ts src/main/__tests__/uploadHandlers.batch.test.ts src/main/__tests__/uploader.concurrency.test.ts
git commit -m "perf(import): widen bulk import to the parse pool; dps.report stays at 3

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Log list order survives out-of-order completion

**Files:**
- Test: `src/renderer/__tests__/useLogQueue.test.ts` (add to the `useLogQueue` describe; reuse its `renderQueue`)

**Interfaces:** none produced; this pins renderer behaviour the pool relies on.

- [ ] **Step 1: Write the test**

- `keeps first-insertion order when completions arrive out of order`: `renderQueue(true)`; queue `queued` updates for `a.zevtc`, `b.zevtc`, `c.zevtc` (one flush), then `upload-complete`-shaped updates (`status: 'calculating'`, `detailsStatus: 'available'`) in order c, a, b, flushing after each → `logs.map(l => l.filePath)` is the same array after the last flush as after the first, and every row has `detailsStatus: 'available'`.

- [ ] **Step 2: Run it**

Run: `npx vitest run src/renderer/__tests__/useLogQueue.test.ts --maxWorkers=2`
Expected: PASS (characterization). If it fails, stop and report: the list order depends on arrival and the pool would reorder it.

- [ ] **Step 3: Commit**

```bash
git add src/renderer/__tests__/useLogQueue.test.ts
git commit -m "test(logs): pin row order against out-of-order parse completion

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Measure and record

No code changes. Results go into the PR description (base `perf/single-parse`).

- [ ] **Step 1: Full checks**

Run: `npx vitest run --maxWorkers=2 && npm run validate`
Expected: all pass.

- [ ] **Step 2: Pool shape, measured locally with the bench**

In the local bench folder (the `axibench` folder under the machine's `/var/tmp` user directory), run `pool.cjs` against the 184-fight parity corpus (axidps's `parity-logs` folder) at N=1 and at this machine's default N (`node -e "console.log(Math.max(1, Math.min(require('os').availableParallelism() - 2, 6)))"`):

Run: `NODE_PATH=<axibridge checkout>/node_modules node pool.cjs <parity-logs folder> 1` then the same with the default N.
Expected: `errors=0` on both; numbers close to the spec's table (152 s / 2.2 GB at 1, 37 s / 4.5 GB at 6 on a 24-core machine). Note `pool.cjs` drives the bench's own copy of the worker, so it measures the pool shape, not this branch.

- [ ] **Step 3: In-app import, N=1 vs default**

Settings for both runs: dps.report upload off (`dpsReportEnabled: false`), no Discord destination, no share target, and clear the details cache (Settings → clear dps.report cache) before each run so every log parses. For each run: start with `AXIBRIDGE_PARSE_WORKERS=1 npm run dev` (then plain `npm run dev`), import all 184 fights through the file picker, and sample the Electron main process's RSS (the `electron` process without `--type=`; parse workers are threads inside it) every 0.5 s with `ps -o rss= -p <pid>` until the batch line appears.

Record from each run: `[Main] Parse concurrency: N`, `[Main] Batch of 184 logs processed in … ms (… at a time).`, peak main-process RSS, the worst event-loop lateness from the `[Diagnostics]` lines during the import, and the count of `parse worker unavailable` warnings.
Expected: zero `parse worker unavailable` warnings; the default run's batch time well under the N=1 run's; peak RSS no more than ~3 GB above the N=1 run (the spec's aim). If worst lateness at default N is more than double N=1's, say so in the PR (Review Focus 5).

- [ ] **Step 4: Numbers unchanged**

After each run, read the stats view's overview for all 184 fights: fight count, squad damage, downs and deaths must be identical between the N=1 and default runs.

- [ ] **Step 5: Write the PR text and check it**

Put the Step 2-4 table in the PR description. Before pushing or opening the PR, grep the commit messages (`git log perf/single-parse..HEAD --format=%B`) and the PR body for the owner's surname and for `/home/`; any hit blocks the push until removed.
