# Bulk speed: parse pool, per-fight frames, results stored by axidps

Spans three repos: axibridge (parts 1 and 2), axilog and axidps (part 3). Each part ships
and helps on its own; this order is also the order of benefit per unit of work.

## Why

Bulk work in axibridge (importing a night's fights, reopening a session) is slow. On 184 real
WvW fights (248 MB of `.zevtc`, 6,282 player entries), measured with axibridge's own pipeline
code (a local bench folder, not committed):

| Step | Time |
|---|---|
| Parse, two calls (`parseFileEi` + `parseFile`) | 136 s (~90%) |
| Cache write / read (v8 serialize, as a stand-in for IndexedDB; 3.1 MB per fight) | 3.6 s / 4.3 s |
| Aggregate (`ingestLog` + `finalize`) | 4.3 s |
| Reopen without parsing (read 3.1 MB per fight + aggregate) | ~8.6 s |

Two facts drive the design:

- Every parse goes through one serial queue (`queueEiParse` in `src/main/index.ts`) and one
  worker thread (`src/main/axilogParseHost.ts`), on a 24-core machine. Bulk import already
  runs `processLogFile` three at a time (`BULK_PROCESS_CONCURRENCY = 3`); they all wait on
  that one queue.
- We own axidps, axilog and axibridge. axidps already embeds axilog-core, so it can do the
  parse for its own fights at fight end.

## Goals

- Importing many fights uses the machine's cores.
- Reopening a session doesn't reload 3 MB per fight.
- axibridge doesn't parse fights axidps already parsed.
- Numbers never change because of any of this: every fast path gives results identical to
  today's path, and falls back to today's path when it can't prove that.

## Non-goals

- Changing what any stat means or how it's computed.
- SQLite or a new storage engine. IndexedDB holds 184 frames fine (measured below); revisit
  only if a later measurement says so.
- Requiring axidps and axibridge to ship together (see part 3: mismatches just fall back).
- Shrinking frames. They're 1.2 MB each; worth doing later, not needed for the win.

## Anti-goals

- A fast path that can serve stale or different numbers. Every cache is keyed so a mismatch
  is a miss, never a wrong answer.
- Freezing the window or starving the game for CPU.

## Approaches considered

**Part 1, parallel parsing:**
- **A. A pool of N parse workers** (chosen). The existing worker, times N, behind the existing
  `parseOffThread` interface. Everything after the native call (JSON-to-object conversion,
  native carry set, posting to the main thread) also runs N wide.
- B. One worker calling axilog's `parseAsync` N at a time (Rust parallelism on libuv's pool).
  Rejected: the analysis runs in parallel, but converting each result to JS objects, building
  the carry set and posting it all stay on one JS thread, ~100 ms per big fight, which caps
  the speedup well below A.

**Part 2, fast reopen:**
- **A. Cache each fight's aggregation frame** (chosen). `IncrementalAggregator.exportFrame()`
  and `mergeFrame()` already exist and are proven equal to full ingestion for published-report
  slicing (`src/renderer/stats/slice/`, `sliceSidecar.test.ts`). Measured on the 184 fights:
  frames average 1.24 MB (vs 3.1 MB details); reopen = read 1.3 s + merge 1.8 s + finalize
  0.2 s = **3.3 s vs ~8.6 s**, and the finalized result was identical to full ingestion.
- B. New per-player stat rows (what the canvas first called "rows"). Rejected: the aggregator
  has ~40 accumulators, many of them event-level (spike damage, boon timelines, distance to
  tag); rows would mean rewriting ~11k lines of `compute*` code, for a format frames already
  give us.

**Part 3, skipping the parse for axidps's fights:**
- **A. axidps stores axilog's parse output in the `.axlog`, stamped; axilog serves it** (chosen).
  Measured: stored output averages 0.62 MB (zstd level 3 of 5.7 MB JSON); loading it takes
  38 ms vs 678 ms to parse (~18x).
- B. axidps stores axibridge frames. Rejected: frames come from axibridge's TypeScript; axidps
  is Rust and can't produce them without duplicating the aggregator.
- C. Require axidps and axibridge to always ship on the same axilog. Rejected by the user in
  favour of a stamp that makes mismatches harmless.

## Part 1: parse pool (axibridge)

- `axilogParseHost.ts` owns N workers instead of one; `parseOffThread` keeps its signature and
  queues jobs to the first free worker. Spawning stays lazy (a worker is spawned when a job
  needs one).
- The serial `queueEiParse` gate in `src/main/index.ts` lets up to N axilog parses through.
  Bulk import's `BULK_PROCESS_CONCURRENCY` must be at least N or the pool never fills; raise
  it for the parse step without raising concurrent dps.report uploads (the uploads must keep
  today's limit).
- N: default `min(os.availableParallelism() - 2, 6)`. Measured with axibridge's real
  `axilogParseWorker` bundled, N copies fed from one queue, 184 fights, 24-core machine
  (`pool.cjs` in the bench folder):

  | Workers | Parse all 184 | Per fight | Peak memory |
  |---|---|---|---|
  | 1 (today) | 152 s | 826 ms | 2.2 GB |
  | 2 | 81 s | 442 ms | 2.8 GB |
  | 3 | 59 s | 320 ms | 3.9 GB |
  | 4 | 50 s | 269 ms | 4.0 GB |
  | **6** | **37 s** | **200 ms** | **4.5 GB** |
  | 8 | 34 s | 184 ms | 5.0 GB |

  6 is where the gain flattens (8 buys 8% more for 0.5 GB) and stays within the aim of the
  pool adding under ~3 GB over today. On machines with fewer cores the formula gives fewer
  workers. The builder re-measures inside Electron and records it in the PR.
- Fallback: unchanged in spirit. If workers can't be spawned or the binding can't load, parse
  in-process as today. Builder's call whether one worker crashing disables the whole pool (as
  today's single worker does) or just that worker; disabling the pool is acceptable.
- Order: results may finish out of order. Callers already await each log's own promise, so
  nothing should depend on order; the builder checks that the renderer's log list still
  sorts by fight time, not arrival.
- Builds on #74 and #75 (stacked). Land those first.

## Part 2: per-fight frame cache (axibridge)

- When a fight's details are ingested for the first time (or re-parsed), also build its frame
  with a one-fight `IncrementalAggregator` and `exportFrame()` (~70 ms per fight, in the stats
  worker, not the UI thread), and store it in IndexedDB beside the details cache.
- Key: the fight's details cache key + the details' parse key (#74's `buildDetailsParseKey`:
  axilog version, parse options, prune options; carried through to the renderer with the
  details) + `hashSliceSettings(mvpWeights, statsViewSettings, disruptionMethod)` +
  `preciseReplay` if replay ever goes into frames + a `FRAME_VERSION` constant + the details
  cache's `SCHEMA_VERSION`. Any part changing is a miss. *(My call: so part 2 depends on #74
  as well as #75.)*
  `FRAME_VERSION` is bumped whenever any accumulator, `exportFrame` or `mergeFrame` changes;
  a test that fails when the frame shape changes without a bump is the builder's call.
- Aggregating a set of fights: for each fight, use its frame if one matches, else load
  details and `ingestLog` as today (and write the frame for next time). Mixing frames and
  `ingestLog` in one aggregator must equal pure ingestion; add a test for the mix, not only
  all-frames.
- Log-level fields that aren't part of the details (`permalink`, share identity,
  `uploadTime`, `fightName`, `encounterDuration`, `id`, `filePath`) change after a frame is
  built, e.g. when the dps.report upload finishes. They are **patched in from the current log
  record at merge time**, not baked into the frame, so a frame doesn't go stale on upload.
  This changes `exportFrame`/`mergeFrame` (bump `FRAME_VERSION`) and the published slice
  sidecar must keep working (its tests are the check). *(My call.)*
- Replay: `exportFrame` leaves out replay payloads, but the desktop `finalize()` returns
  `replayFights`. On reopen, stats come from frames and **replay is built from details only
  when a replay view is opened**, so reopening doesn't pay the 3 MB-per-fight read for it.
  If the stats view needs replay data on first render, the builder reports that instead of
  silently reading all details. *(My call.)*
- The equality checks compare the finalized result minus replay, plus replay separately
  against today's path.
- Frames are written with the same structured clone IndexedDB uses for details (Maps and Sets
  survive), not the JSON `stateCodec` the published sidecar needs.
- Eviction follows the details cache: a frame whose details entry is swept goes too.
- The details cache stays. Fight-level views and frame rebuilds need it.

## Part 3: axidps stores parse results (axilog, axidps, axibridge)

### axilog

- New `.axlog` section **`RSLT`**, codec 1 (zstd level 3), holding:
  - a stamp: `results_version` (u32), the parse options it was made with, and the outputs it
    holds (`ei`, `native`);
  - the outputs as the exact JSON bytes axilog's `parse` returns for those options, with
    `generated_from` equal to the `.axlog` file's name.
- New constant **`RESULTS_VERSION`** in axilog. It changes when, and only when, any parse output
  for any input changes, **ignoring the axilog version string** the native document carries
  (`axilog.version`), which changes every release. Otherwise every release would be a miss,
  the same as requiring same-release shipping. Guard against forgetting: a test in axilog
  hashes `parse` output (both outputs, axibridge's options, version string blanked) over the
  committed fixtures and fails when the hashes change while `RESULTS_VERSION` didn't. The
  expected hashes are updated together with a bump. (Committed fixtures only; never
  `fixtures/local/`.)
- A stored hit is served as stored, so `axilog.version` says which axilog made it. axibridge
  stamps its own installed axilog version on cache entries separately, so nothing that checks
  versions changes. *(My call.)*
- A function in `axilog-api` that renders the stored results from bytes + options, used by both
  axidps (to write `RSLT`) and the node binding (to parse), so the two can't drift.
- `parse` / `parseAsync` on an `.axlog` path: if it has an `RSLT` whose `results_version`
  equals this build's, whose options equal the call's, and which holds every requested
  output, return the stored output instead of analyzing. Otherwise parse as today. A corrupt
  `RSLT` (bad crc, bad JSON) is a miss, not an error. With `blocks` (projection) the builder
  decides whether to project from the stored native output or treat it as a miss.
- `.axlog` format doc: add `RSLT`; it's an ignorable section, so it's a minor version change
  per the format's versioning rules.

### axidps

- At fight end, after building the EVTC bytes and before writing the `.axlog`, render results
  with the shared `axilog-api` function using axibridge's default options
  (`mapParserSettingsToAxilogOptions({})`: replay, skillDamage, timeseries, rotation,
  modifiers all on; both outputs) and include `RSLT` in the `.axlog`.
- This keeps today's guarantee that the `.axlog` is complete before the `.zevtc` appears, so
  axibridge's watcher gets the stored results even for the fight that just ended. It delays
  the files appearing by the parse time (~0.7 s average; seconds for the largest fights).
  Builder's call: run it on the existing writer thread or a low-priority one; if the parse
  fails or panics, write the `.axlog` without `RSLT`.
- Requires bumping axidps's axilog git rev to the release with `RSLT` support, and adding
  `axilog-api` (and through it `axilog-ei`) as dependencies; today axidps uses only
  `axilog-core` and `axlog-format`.

### axibridge

- axibridge has no `.axlog` handling today. When a `.zevtc` has a paired `.axlog`
  (`X_axidps.zevtc` -> `X.axlog`), **only the parse reads the `.axlog`**; the fight's identity
  stays the `.zevtc` everywhere else: file hash, details and frame cache keys, dps.report
  uploads, the log list. *(My call: keeps every existing key and cache valid.)*
- Parsing the `.axlog` changes `generated_from` and sets `input_format: "axlog"` in the native
  document. The builder checks nothing in axibridge reads either as identity.
- Pass the same options as today. axilog serves the stored results itself.
- Other people's `.zevtc` files have no `.axlog` and use the pool from part 1.

## What's left to the builder

- Pool size and the crash policy (part 1).
- Whether to add the frame-shape test or rely on `FRAME_VERSION` discipline (part 2).
- `RSLT`'s exact binary layout (header + JSON blobs, or a column table with blob columns), and
  projection behaviour (part 3).
- axidps's thread choice for the extra parse.

## Done means

- Benchmark on the 184-fight corpus, recorded in each PR: import time with the pool; reopen
  time with frames; import time for axidps `.axlog`s with `RSLT`.
- Equality: finalized stats identical with and without each fast path (frames, mixed
  frames/ingest, stored results vs fresh parse).
- Each fast path falls back cleanly: settings change (frames), axilog version change
  (`RSLT`), corrupt section, worker spawn failure.
