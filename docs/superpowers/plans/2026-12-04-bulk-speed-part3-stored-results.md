# Bulk speed Part 3: axidps stores parse results — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** axidps writes axilog's parse output into each fight's `.axlog` (`RSLT` section), axilog serves it instead of analyzing when the stamp matches, and axibridge parses an axidps fight through its paired `.axlog`, so the results are always identical to a fresh parse.

**Architecture:** axilog gets an `RSLT` section (axlog-format), one shared render function and the stored-results lookup (axilog-api), and the node binding's `parse`/`parseAsync` on a path try the lookup before analyzing. axidps renders `RSLT` from the `.axlog` bytes it just encoded, on its existing log-writer thread, before the `.zevtc` is renamed into place. axibridge swaps only the path handed to the parse; every key, hash and upload stays on the `.zevtc`.

**Tech Stack:** Rust (axilog workspace, axidps workspace, napi-rs), zstd, serde_json, TypeScript + vitest (axibridge, Electron).

**Spec:** `docs/superpowers/specs/2026-12-04-bulk-speed-design.md` in the axibridge repo, section "Part 3: axidps stores parse results". Parts 1 and 2 are planned separately.

## Global Constraints

- Release order: phase A (axilog) is released as v1.20.0 before phase B (axidps) bumps to it; phase C (axibridge) needs the v1.20.0 npm package. Mismatched versions must only ever cause a miss.
- "Numbers never change because of any of this: every fast path gives results identical to today's path, and falls back to today's path when it can't prove that."
- `RESULTS_VERSION` "changes when, and only when, any parse output for any input changes, **ignoring the axilog version string** the native document carries (`axilog.version`)".
- `RSLT` is "codec 1 (zstd level 3)" and "an ignorable section, so it's a minor version change".
- A corrupt `RSLT` (bad crc, bad JSON) "is a miss, not an error".
- axidps renders with axibridge's default options: replay, skillDamage, timeseries, rotation, modifiers on (missiles off, `everything` off); both outputs.
- axibridge: "only the parse reads the `.axlog`"; file hash, details and frame cache keys, dps.report uploads and the log list stay on the `.zevtc`.
- Tests use committed fixtures only (`fixtures/wvw-small.anon.zevtc`, `fixtures/pve/*.zevtc` in axilog; `test-fixtures/axilog/` in axibridge). Never read, list or use `fixtures/local/`.
- Cargo: one cargo command at a time, never chained (`&&`) or run in parallel with another cargo command. In axilog-node, `npm run build` and `npm test` both run cargo, so they count as the one cargo command. Prefer `cargo test -p <crate> -q`.
- vitest always runs with `--maxWorkers=2`.
- axilog worktrees live outside the repo (`../axilog-worktrees/<name>`). Grep big axilog files to a line number instead of reading them whole.
- Commit messages end with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Before any push, PR, tag or release text: grep the diff, commit messages and release/PR text for the owner's real name and for absolute home-folder paths and remove them. A hit blocks the push.
- Pushing a release tag and publishing are done only when the user says so.

## Rulings (decisions the spec left to the builder)

- **RSLT layout:** a one-row column table (the format's existing `ColumnWriter`/`ColumnReader`) in a codec-1 section. Columns: `results_version` u32, `options` u8, `generated_from` blob (UTF-8), and optional blobs `native` and `ei` (a missing blob = output not held). *Reason: reuses the reader's validation and stays extensible (unknown columns are ignored).*
- **`options` byte:** the resolved flags (`everything` folded in) as bits: 0 replay, 1 skill_damage, 2 timeseries, 3 missiles, 4 rotation, 5 modifiers; bits 6-7 zero. A stamp matches when the byte equals the call's. *Reason: output depends only on the resolved flags, so `{everything}` and the six flags set individually render the same thing.*
- **`generated_from` is part of the stamp** and must equal the parsed path's file name. *Reason: the stored native document carries it; a renamed `.axlog` would otherwise serve a stale name.*
- **RSLT is rendered from the encoded `.axlog` bytes**, not the EVTC bytes. *Reason: that is exactly the input a later `parse` reads, so `input_format: "axlog"` and everything else match by construction.*
- **`blocks` on a hit: project from the stored native JSON**, via a new `project_value` that shares the existing grouping code and is tested equal to `project`. *Reason: axibridge always passes `blocks` (`CARRIED_BLOCK_PATHS`), so treating it as a miss would make Part 3 never hit.* A path with more than one segment into an always-kept envelope key (e.g. `axilog.version`) is a miss, so the fresh path keeps its full validation.
- **Exact floats:** axilog-api enables serde_json's `float_roundtrip`. *Reason: default parsing is best-effort and can be 1 ULP off, which would change projected or non-raw output.*
- **Bad JSON check:** every served blob is parsed once (to `Value`, or `IgnoredAny` when served raw) before anything is returned; any failure makes the whole call a miss.
- **`parseFromBuffer`/`parseBufferAsync` never hit** (no file name, so `generated_from` cannot match). `parseFile`/`parseFileEi` are unchanged.
- **axidps thread:** the existing `log-writer` thread. *Reason: it is already off the game's read loop and already catches panics per job, and the `.axlog`-before-`.zevtc` order needs no new synchronization.* The render is also wrapped in its own `catch_unwind` so a panic only drops `RSLT`.
- **axidps reporting:** a fight saved without `RSLT` prints one stderr line (`<axlog path>: saved without stored results: <reason>`); `write_fight`'s signature does not change.
- **Hash guard platform:** the hash test runs on Linux x86_64 only (`#[cfg_attr(not(all(target_os = "linux", target_arch = "x86_64")), ignore)]`). *Reason: transcendental float results may differ by platform libm; one reference platform is enough to catch a forgotten bump.*
- **Format rule added:** a writer that changes `HEAD`, `AGNT`, `SKIL` or `EVNT` must drop `RSLT`. *Reason: stored results describe those exact events.*
- **axibridge fallback:** if parsing the `.axlog` fails outright, parse the `.zevtc` as today.

## Review Focus

1. **A renamed or copied `.axlog`** (`generated_from` differs): miss, fresh parse carrying the new name. Tests: Task A4 `miss_when_generated_from_differs`, Task A6 node test "renamed copy".
2. **The user turned off timelines or damage modifiers in axibridge** (options differ from the stored ones): miss, and details equal a fresh parse. Tests: Task A4 `miss_when_options_differ`, Task C2 option set "timelines and modifiers off".
3. **A huge fight whose `RSLT` would break the file's inflation budget, or a render that errors or panics:** axidps writes the `.axlog` without `RSLT` and the `.zevtc` still appears. Tests: Task A1 `add_section_refuses_output_that_would_not_read_back`, Task B2 `render_error_keeps_the_axlog_without_results`, `render_panic_keeps_the_axlog_without_results`.
4. **An `.axlog` with `RSLT` read by event decoding or an older (minor 0) reader:** still decodes to identical events. Test: Task A1 `rslt_is_ignored_by_event_decoding`.
5. **A paired `.axlog` that axilog cannot parse at all:** axibridge falls back to the `.zevtc` rather than failing the log. Test: Task C1 `falls back to the zevtc when the axlog parse throws`.

---

## Phase A — axilog (repo: axilog)

Work in a worktree at `../axilog-worktrees/stored-results` on branch `feat/stored-results`, from `main`.

### Task A1: `RSLT` section codec, `add_section`, format 1.1 (repo: axilog)

**Files:**
- Create: `crates/axlog-format/src/results.rs`
- Modify: `crates/axlog-format/src/lib.rs` (module + re-exports)
- Modify: `crates/axlog-format/src/container.rs:17` (`VERSION` to `(1, 1)`), its unit test at ~line 360 that asserts `(1, 0)`, and add `add_section`
- Modify: `crates/axlog-format/src/file.rs` (doc comment "writes version 1.0" -> 1.1)
- Modify: `docs/AXLOG-FORMAT.md`
- Test: `crates/axlog-format/tests/results.rs`

**Interfaces:**
- Produces:
  - `pub const RSLT_ID: SectionId = *b"RSLT";`
  - `pub struct StoredResults { pub results_version: u32, pub options: u8, pub generated_from: String, pub native: Option<Vec<u8>>, pub ei: Option<Vec<u8>> }` (derive `Debug, Clone, PartialEq, Eq`)
  - `pub fn encode_results(r: &StoredResults) -> Result<Vec<u8>, FormatError>` (section data, uncompressed; caller stores it with `Codec::Zstd`)
  - `pub fn decode_results(b: &[u8]) -> Result<StoredResults, FormatError>`
  - `pub fn add_section(axlog: &[u8], s: &Section) -> Result<Vec<u8>, FormatError>`: copies every existing section's stored bytes unchanged (no recompression), appends `s` (compressed per its codec), writes version 1.1; `FormatError::Write` on a duplicate or reserved id, or when the result would fail the reader's size rules (same `fits` check `write_axlog` uses).
  - All re-exported from the crate root.

- [ ] **Step 1: Write the failing tests** in `crates/axlog-format/tests/results.rs`, building a base file with `from_evtc_bytes` + `write_axlog` from the inflated `fixtures/wvw-small.anon.zevtc` (inflate with a small local helper or `flate2`, as `tests/file.rs` does):
  - `results_round_trip`: `decode_results(&encode_results(&r)?)? == r` for `r` with both blobs, with only `ei`, and with neither.
  - `missing_required_column_is_corrupt`: a table without `results_version` (built with `ColumnWriter`) gives `Err(FormatError::Corrupt(_))`.
  - `add_section_keeps_existing_sections_byte_for_byte`: after `add_section(base, rslt)`, `read_container` lists the old ids plus `RSLT`, each old section's decoded bytes equal the base file's, and `section(RSLT_ID)` decodes back to the `StoredResults`; `version == (1, 1)`.
  - `add_section_refuses_a_duplicate_or_reserved_id`: adding `RSLT` twice, or a section with id `EVNT`, is `Err(FormatError::Write(_))`.
  - `add_section_refuses_output_that_would_not_read_back`: a codec-0 section larger than the file's inflation budget allows is `Err(FormatError::Write(_))`.
  - `rslt_is_ignored_by_event_decoding`: `read_axlog_tables` of the file with `RSLT` gives the same header, agents, skills and events as the base; `read_axlog` keeps `RSLT` in `extra` with `Codec::Zstd`.
  - `bad_rslt_crc_is_a_section_error_only`: flip one stored byte of `RSLT`; `section(RSLT_ID)` is `Err(FormatError::Checksum { section })` with `section == "RSLT"`, while `read_axlog_tables` still succeeds.

- [ ] **Step 2: Run to verify they fail**

Run: `cargo test -p axlog-format -q --test results`
Expected: FAIL to compile (`RSLT_ID`, `encode_results`, `add_section` not found).

- [ ] **Step 3: Implement** `results.rs` with `ColumnWriter::new(1)` (`scalars("results_version", [..])`, `scalars("options", [..])`, `blob("generated_from", ..)`, `blob("native", ..)`/`blob("ei", ..)` only when `Some`) and `ColumnReader::parse` for decode (rows must be 1; `generated_from` must be UTF-8; a missing `native`/`ei` column is `None`). Implement `add_section` in `container.rs` by sharing the directory-writing loop of `write_container` through a private writer that takes already-stored bytes per entry (id, codec, raw_len, stored); bump `VERSION` to `(1, 1)` and update the `(1, 0)` assertion.

- [ ] **Step 4: Update `docs/AXLOG-FORMAT.md`:** title and header text to 1.1 ("Writers of this version MUST write major 1 and minor 1"); add `RSLT` to the Sections table (not required, column table, "Parse results stored by the writer"); add a `### RSLT` subsection with the column list and the `options` bit table from the Rulings, the rules "Readers that use `RSLT` MUST treat any error in it (checksum, codec, table, JSON) as absent results, never as an error for the file", "A writer that changes `HEAD`, `AGNT`, `SKIL` or `EVNT` MUST drop `RSLT`", and that `results_version` and the JSON shapes are axilog's (`axilog_api::results::RESULTS_VERSION`), so other readers may ignore the section; under Versioning note "1.1 added `RSLT`"; under Writer behaviour document `add_section`.

- [ ] **Step 5: Run the crate's tests**

Run: `cargo test -p axlog-format -q`
Expected: PASS (new and existing tests, including `higher_minor_reads`).

- [ ] **Step 6: Commit**

```bash
git add crates/axlog-format docs/AXLOG-FORMAT.md
git commit -m "feat(axlog-format): RSLT section and add_section; format 1.1

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task A2: One shared render function (repo: axilog)

Pure refactor: the node binding's `run_parse` pipeline (analyze, render ei, `strip_ei_only`, render native) and its `WidenF32` JSON writer move into axilog-api, so axidps and the binding render through the same code.

**Files:**
- Modify: `crates/axilog-api/Cargo.toml` (move `axilog-ei` and `axlog-format` from `[dev-dependencies]` to `[dependencies]`; `serde_json = { workspace = true, features = ["float_roundtrip"] }`; add dev-dependency `sha2 = "0.10.9"` for Task A5)
- Modify: `crates/axilog-api/src/lib.rs`
- Modify: `crates/axilog-node/src/lib.rs` (`run_parse`, `to_json_bytes`, `WidenF32` removed in favour of the api's)
- Test: `crates/axilog-api/tests/one_call.rs`

**Interfaces:**
- Produces (in `axilog_api`):
  - `#[derive(Debug, Clone, Copy, PartialEq, Eq)] pub struct Outputs { pub native: bool, pub ei: bool }`
  - `pub struct Rendered { pub native: Option<v1::ReportV1>, pub ei: Option<serde_json::Value> }`
  - `pub fn render(bytes: &[u8], opts: &ParseOpts, outputs: Outputs, generated_from: Option<&str>) -> Result<Rendered, EvtcError>`: analysis `for_ei = outputs.ei`; ei rendered first with `axilog_ei::to_ei_json`; then `strip_ei_only`; `native` is `Some` only when asked.
  - `pub fn json_bytes<T: serde::Serialize + ?Sized>(value: &T) -> Result<Vec<u8>, serde_json::Error>`: compact JSON with `f32` written as its widened `f64` (the moved `WidenF32`).

- [ ] **Step 1: Write the failing test** in `one_call.rs`: `render_matches_parse_report_v1_and_ei` — for `wvw-small.anon.zevtc` and `pve/golem-kitty-kill.anon.zevtc` and every `opt_sets()` entry: `render(.., Outputs{native:true, ei:true}, Some("x.zevtc"))` gives `native` whose `serde_json::to_string` equals `parse_report_v1`'s, and `ei` equal to `to_ei_json` of an `analyze_bytes(.., true)` report; `Outputs{native:false, ei:true}` has `native: None`; `json_bytes(&native)` parsed as `Value` equals `serde_json::to_value(&native)`.

- [ ] **Step 2: Run to verify it fails**

Run: `cargo test -p axilog-api -q --test one_call`
Expected: FAIL to compile (`render`, `Outputs` not found).

- [ ] **Step 3: Implement** `render` and `json_bytes` in `crates/axilog-api/src/lib.rs`; rewrite node's `run_parse` as `render(...)` followed by the existing Payload/projection choices, using `axilog_api::json_bytes` (map its error with `napi_err`).

- [ ] **Step 4: Run the api tests**

Run: `cargo test -p axilog-api -q`
Expected: PASS.

- [ ] **Step 5: Rebuild the addon** (the one cargo command for this step)

Run (in `crates/axilog-node`): `npm run build`
Expected: build succeeds; `git diff --stat crates/axilog-node/index.d.ts` shows no change.

- [ ] **Step 6: Run the node tests** (they run `cargo run` for the `.axlog` fixture; nothing else cargo-related may run meanwhile)

Run (in `crates/axilog-node`): `npm test`
Expected: PASS, including `ei-byte-identity.test.mjs` and `one-call.test.mjs`.

- [ ] **Step 7: Commit**

```bash
git add crates/axilog-api crates/axilog-node/src/lib.rs Cargo.lock
git commit -m "refactor(api): one render function shared by the node binding

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task A3: Projection over a JSON document (repo: axilog)

**Files:**
- Modify: `crates/axilog-api/src/project.rs`
- Test: `crates/axilog-api/tests/one_call.rs`

**Interfaces:**
- Consumes: `json_bytes` (Task A2).
- Produces: `pub fn project_value(doc: &serde_json::Value, paths: &[String]) -> Result<serde_json::Value, ProjectionError>` — paths validated with the static tree (`check_paths` rules, normalized like `walk_all`); output is the always-kept keys present in `doc` (`warnings` only when present) plus `blocks` picked exactly as `project` picks them (a block absent or `null` in `doc` is left out). The block-grouping, `take_path` and `insert_path` logic is shared by `project` and `project_value` through one private helper taking a `FnMut(&str) -> Result<Option<Value>, _>` block lookup.

- [ ] **Step 1: Write the failing test** `project_value_equals_project`: for both committed fixture files above, opts `ParseOpts::default()`, `ParseOpts::everything()` and `{replay, skill_damage, timeseries, rotation, modifiers}`, and path sets `[]`, `["blocks"]`, axibridge's set `["blocks.replay","blocks.damage","blocks.series","blocks.contribution","blocks.boons","blocks.conditions","blocks.cc.taken_events","blocks.focus"]`, `["blocks.missiles"]`, `["blocks.cc.taken_events","blocks.cc"]`:
  `let doc: Value = serde_json::from_slice(&json_bytes(&report)?)?;`
  `assert_eq!(project_value(&doc, &p)?, project(&report, &p)?);`
  and `assert_eq!(json_bytes(&project_value(..)?)?, json_bytes(&project(..)?)?);`.
  Plus `project_value_rejects_unknown_block_paths`: `["blocks.nope"]` is `Err` naming the path.

- [ ] **Step 2: Run to verify it fails**

Run: `cargo test -p axilog-api -q --test one_call`
Expected: FAIL to compile (`project_value` not found).

- [ ] **Step 3: Implement** `project_value` and the shared helper in `project.rs`.

- [ ] **Step 4: Run the api tests**

Run: `cargo test -p axilog-api -q`
Expected: PASS (existing projection tests unchanged).

- [ ] **Step 5: Commit**

```bash
git add crates/axilog-api/src/project.rs crates/axilog-api/tests/one_call.rs
git commit -m "feat(api): project a native JSON document, equal to project()

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task A4: Stored results: write and look up (repo: axilog)

**Files:**
- Create: `crates/axilog-api/src/results.rs` (`pub mod results;` in `lib.rs`)
- Modify: `crates/axilog-api/examples/to_axlog.rs` (optional third argument `--results`)
- Test: `crates/axilog-api/tests/stored_results.rs`

**Interfaces:**
- Consumes: `render`, `Outputs`, `json_bytes` (A2), `project_value` (A3), `RSLT_ID`, `StoredResults`, `encode_results`, `decode_results`, `add_section` (A1).
- Produces (in `axilog_api::results`):
  - `pub const RESULTS_VERSION: u32 = 1;` with a doc comment stating the rule from Global Constraints and pointing at `tests/results_version.rs`.
  - `pub const STORED_DEFAULT_OPTS: ParseOpts` = replay, skill_damage, timeseries, rotation, modifiers true; missiles, everything false. Doc: "axibridge's default parse options (`mapParserSettingsToAxilogOptions({})`); what axidps stores."
  - `pub fn options_byte(opts: &ParseOpts) -> u8` (resolved bits from the Rulings; make `ParseOpts::want_*` `pub(crate)`).
  - `pub fn results_section(axlog: &[u8], opts: &ParseOpts, generated_from: &str) -> Result<Vec<u8>, ResultsError>`: refuses non-`.axlog` input (`ResultsError::NotAxlog`); renders both outputs with `render`, `json_bytes` each, returns `encode_results` data.
  - `pub enum ResultsError { NotAxlog, Parse(EvtcError), Json(serde_json::Error), Format(axlog_format::FormatError) }` with `Display` and `std::error::Error`.
  - `pub struct ServeRequest<'a> { pub opts: ParseOpts, pub outputs: Outputs, pub blocks: Option<&'a [String]>, pub raw: bool }`
  - `pub enum Stored { Raw(Vec<u8>), Value(serde_json::Value) }`
  - `pub struct StoredHit { pub native: Option<Stored>, pub ei: Option<Stored> }`
  - `pub fn stored_hit(bytes: &[u8], req: &ServeRequest<'_>, generated_from: Option<&str>) -> Option<StoredHit>`: `None` (miss) unless all hold: `bytes` is `.axlog`; the container reads; `RSLT` decodes (crc, codec, table); `results_version == RESULTS_VERSION`; `options == options_byte(&req.opts)`; `generated_from` is `Some` and equal; every requested output is held; every blob it serves parses as JSON; any `blocks` path passes `check_paths` and none goes deeper than one segment into an always-kept key. Served form: `raw` and no projection -> `Stored::Raw(blob)`; otherwise `Stored::Value` (native projected with `project_value` when `blocks` is set). Only requested outputs are `Some`.

- [ ] **Step 1: Write the failing tests** in `stored_results.rs`. Helper: `axlog_with_results(name, opts) -> Vec<u8>` = convert `fixtures/wvw-small.anon.zevtc` to `.axlog` (as `axlog_equivalence.rs::to_axlog` does) then `add_section` with `results_section(&axlog, opts, name)`. Fresh reference = `render(&axlog_without_rslt, ..)` through `json_bytes`.
  - `hit_serves_exactly_what_a_fresh_parse_returns`: with `STORED_DEFAULT_OPTS`, both outputs, `raw: true`, no blocks: `Stored::Raw` bytes equal the fresh `json_bytes` of each output, byte for byte; native's `axilog.input_format == "axlog"` and `generated_from == name`.
  - `hit_with_blocks_equals_fresh_projection`: axibridge's block set from A3, `raw: true`: `json_bytes` of the served `Value` equals `json_bytes(project(&fresh_native, ..))`.
  - `hit_non_raw_equals_fresh_value`: `raw: false`: served `Value`s equal `serde_json::to_value` of the fresh outputs.
  - `hit_serves_only_requested_outputs`: `Outputs{native:false, ei:true}` gives `native: None`, `ei: Some`.
  - `everything_matches_the_same_resolved_options`: results made with `{replay, skill_damage, timeseries, missiles, rotation, modifiers}` hit a request with `ParseOpts::everything()`.
  - `served_from_storage_not_reparsed`: build an `RSLT` by hand with the right stamp and `ei = br#"{"sentinel":1}"#`; `stored_hit` returns exactly that ei.
  - Misses, each asserting `stored_hit(..).is_none()`: `miss_when_results_version_differs` (`RESULTS_VERSION + 1` in a hand-built `RSLT`), `miss_when_options_differ` (`timeseries: false, modifiers: false`), `miss_when_generated_from_differs` (`Some("other.axlog")` and `None`), `miss_when_an_output_is_not_held` (`RSLT` with only `ei`, request native), `miss_on_bad_crc` (flip a stored byte of `RSLT`), `miss_on_bad_json` (hand-built `RSLT` whose `native` is `b"{"`), `miss_on_zevtc_input`, `miss_without_rslt`, `miss_on_envelope_subpath` (`blocks: ["axilog.version"]`).
  - `results_section_refuses_zevtc`: `Err(ResultsError::NotAxlog)`.

- [ ] **Step 2: Run to verify they fail**

Run: `cargo test -p axilog-api -q --test stored_results`
Expected: FAIL to compile (`axilog_api::results` not found).

- [ ] **Step 3: Implement** `results.rs` per the Interfaces block. Validate a raw-served blob with `serde_json::from_slice::<serde::de::IgnoredAny>`.

- [ ] **Step 4: Extend the example:** `to_axlog <in.zevtc> <out.axlog> [--results]` — with `--results`, call `results_section(&axlog, &STORED_DEFAULT_OPTS, <out file name>)` and `add_section` before writing. Update its doc comment.

- [ ] **Step 5: Run the api tests**

Run: `cargo test -p axilog-api -q`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add crates/axilog-api
git commit -m "feat(api): store parse results in RSLT and serve them on a matching stamp

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task A5: `RESULTS_VERSION` hash guard (repo: axilog)

**Files:**
- Create: `crates/axilog-api/tests/results_version.rs`

**Interfaces:**
- Consumes: `render`, `Outputs`, `json_bytes` (A2), `RESULTS_VERSION`, `STORED_DEFAULT_OPTS` (A4).

- [ ] **Step 1: Write the test** `parse_output_changes_bump_results_version`, marked `#[cfg_attr(not(all(target_os = "linux", target_arch = "x86_64")), ignore)]`:
  - `const HASHED_AT: u32 = 1;` and `const EXPECTED: &[(&str, &str, &str)] = &[/* (fixture, native sha256 hex, ei sha256 hex) */];`
  - Fixtures: `fixtures/wvw-small.anon.zevtc` and every `fixtures/pve/*.zevtc`, sorted (list the directory like `axlog_equivalence.rs::fixtures`; never touch `fixtures/local/`).
  - Per fixture: `render(bytes, &STORED_DEFAULT_OPTS, Outputs{native:true, ei:true}, Some(<file name>))`; native -> `serde_json::to_value`, set `["axilog"]["version"] = ""`, then `json_bytes`; ei -> `json_bytes`; sha256 each.
  - First `assert_eq!(HASHED_AT, RESULTS_VERSION, "RESULTS_VERSION changed: paste the table below into EXPECTED and set HASHED_AT")`, then compare every row; on any difference panic with: "parse output changed: bump RESULTS_VERSION in crates/axilog-api/src/results.rs, set HASHED_AT to it and paste this table into EXPECTED:" followed by the full new table as Rust source.

- [ ] **Step 2: Run it to get the table** (EXPECTED is empty, so it fails and prints the rows)

Run: `cargo test -p axilog-api -q --test results_version`
Expected: FAIL, printing one row per fixture (14 rows).

- [ ] **Step 3: Paste the table into `EXPECTED`; run twice to prove it is deterministic**

Run: `cargo test -p axilog-api -q --test results_version`
Expected: PASS. Run the same command once more: PASS.

- [ ] **Step 4: Prove the guard bites:** temporarily change `RESULTS_VERSION` to 2, run the same command, expect FAIL naming `HASHED_AT`; revert.

- [ ] **Step 5: Commit**

```bash
git add crates/axilog-api/tests/results_version.rs
git commit -m "test(api): fail when parse output changes without a RESULTS_VERSION bump

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task A6: `parse`/`parseAsync` serve stored results (repo: axilog)

**Files:**
- Modify: `crates/axilog-node/src/lib.rs` (`parse`, `ParseTask::compute`'s `Source::Path` arm, `ParseCallOptions` doc comment)
- Modify: `crates/axilog-node/README.md` (one paragraph under `parse`)
- Test: `crates/axilog-node/__test__/stored-results.test.mjs`

**Interfaces:**
- Consumes: `stored_hit`, `ServeRequest`, `Stored`, `StoredHit` (A4).
- Produces: private `fn run_parse_path(path: &str, req: &Request) -> Result<ParseOutput>`: read the file once; `stored_hit(&bytes, &ServeRequest{..}, file_name(path).as_deref())`; on `Some`, map `Stored::Raw` to `Payload::Raw` and `Stored::Value(v)` to `Payload::from_value(v, req.raw)`; on `None`, `run_parse(&bytes, file_name, req)` as today. `parse` and the async path arm both call it; buffer entry points are unchanged.

- [ ] **Step 1: Write the failing node test** `stored-results.test.mjs`. `before`: in two temp dirs, run `cargo run -q -p axilog-api --example to_axlog -- <zevtc> <dirA>/wvw-small.anon.axlog --results` and the same without `--results` into `<dirB>/wvw-small.anon.axlog`; copy dirA's file to `<dirA>/renamed.axlog`. `OPTS = { replay: true, skillDamage: true, timeseries: true, rotation: true, modifiers: true }`; `BLOCKS` = axibridge's block set from A3. Tests:
  - "raw + blocks + both outputs equals a fresh parse": `parse(A, {...OPTS, outputs:['ei','native'], blocks: BLOCKS, raw:true})` — `ei` and `native` Buffers `equals` dirB's.
  - "object output equals a fresh parse": no `raw`, no `blocks`: `deepStrictEqual` with dirB's.
  - "parseAsync equals parse" on dirA.
  - "other options parse fresh": `timeseries:false` on dirA deep-equals dirB with the same options.
  - "renamed copy": `parse(renamed.axlog, ...)` has `native.axilog.generated_from === 'renamed.axlog'` and otherwise deep-equals dirB's.

- [ ] **Step 2: Run it before the change** (one cargo-backed command per step)

Run (in `crates/axilog-node`): `node --test __test__/stored-results.test.mjs`
Expected: PASS. This test cannot fail first: a hit and a miss return equal output by design. It is the guard that serving keeps that equality; that a hit really skips the analysis is proven in Rust by A4's `served_from_storage_not_reparsed`.

- [ ] **Step 3: Implement** `run_parse_path` and wire `parse` and the `Source::Path` arm to it; document in `ParseCallOptions` and the README: "On an `.axlog` path whose `RSLT` matches this build's `RESULTS_VERSION`, the call's options and the file's name, the stored output is returned instead of analyzing; it equals a fresh parse except that `axilog.version` names the axilog that stored it."

- [ ] **Step 4: Rebuild**

Run (in `crates/axilog-node`): `npm run build`
Expected: success, no `index.d.ts` change.

- [ ] **Step 5: Run all node tests**

Run (in `crates/axilog-node`): `npm test`
Expected: PASS.

- [ ] **Step 6: Run the whole workspace once**

Run: `cargo test --workspace -q`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add crates/axilog-node
git commit -m "feat(node): parse and parseAsync serve stored results from an .axlog

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task A7: Release axilog v1.20.0 (repo: axilog)

**Files:**
- Modify: `docs/CHANGELOG.md`, version sites listed in `RELEASING.md` step 1 (`Cargo.toml`, `crates/axilog-node/package.json`, `crates/axilog-node/npm/*/package.json`, `crates/axilog-py/pyproject.toml`, `crates/axilog-node/index.js` literals)

- [ ] **Step 1:** Turn `## Unreleased` into `## v1.20.0 — <date>` with entries: `RSLT` section and format 1.1; `add_section`; `axilog_api::render`/`json_bytes`/`project_value`/`results`; `parse`/`parseAsync` serve stored results; `RESULTS_VERSION` guard.
- [ ] **Step 2:** Bump every version site to 1.20.0 per `RELEASING.md` step 1; regenerate `index.js` with `npm run build` in `crates/axilog-node` (the one cargo command).
- [ ] **Step 3:** Run `scripts/check-versions.sh`. Expected: exits 0.
- [ ] **Step 4:** Merge `feat/stored-results` into `main`, commit the bump (`chore: bump version to 1.20.0` + the attribution line), run the name/home-path grep from Global Constraints over `git log -p origin/main..main` and `docs/CHANGELOG.md`.
- [ ] **Step 5:** With the user's go-ahead only: push `main`, tag `v1.20.0`, push the tag, watch the Release workflow, then `git pull` for the lockfile-refresh commit. Record `git rev-parse v1.20.0^{commit}` for Phase B.

---

## Phase B — axidps (repo: axidps)

Branch `feat/stored-results` from `main`.

### Task B1: Depend on axilog v1.20.0 and axilog-api (repo: axidps)

**Files:**
- Modify: `crates/axidps-core/Cargo.toml` (lines 11-12: `rev` to the v1.20.0 commit for `axilog-core` and `axlog-format`; add `axilog-api` at the same rev)
- Modify: `Cargo.lock`

- [ ] **Step 1:** Edit `Cargo.toml` as above (all three at one identical `rev`).
- [ ] **Step 2: Build**

Run: `cargo build -p axidps-core`
Expected: success; `Cargo.lock` now lists `axilog-api`, `axilog-ei`, `axilog-schema` from the v1.20.0 rev.

- [ ] **Step 3: Run the crate's tests**

Run: `cargo test -p axidps-core -q`
Expected: PASS (`axlog_mirrors_the_zevtc` still passes on format 1.1).

- [ ] **Step 4: Commit**

```bash
git add crates/axidps-core/Cargo.toml Cargo.lock
git commit -m "build: axilog v1.20.0 and axilog-api

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task B2: Write `RSLT` at fight end (repo: axidps)

**Files:**
- Modify: `crates/axidps-core/src/axlog_out.rs` (`write_axlog_file`, new `add_results`)
- Modify: `crates/axidps-core/src/output.rs` (`write_fight`'s closure prints the stderr line; doc comment mentions `RSLT`)
- Test: `crates/axidps-core/src/axlog_out.rs` `mod tests`, `crates/axidps-core/src/output.rs` `mod tests`

**Interfaces:**
- Consumes: `axilog_api::results::{results_section, STORED_DEFAULT_OPTS}` (and, in tests, `stored_hit`, `ServeRequest`, `axilog_api::{render, Outputs, json_bytes}`), `axlog_format::{add_section, Section, Codec, RSLT_ID}`.
- Produces:
  - `pub fn add_results(axlog: Vec<u8>, file_name: &str, render: impl FnOnce(&[u8], &str) -> Result<Vec<u8>, String>) -> (Vec<u8>, Option<String>)`: runs `render` under `std::panic::catch_unwind(AssertUnwindSafe(..))`, then `add_section` with `Codec::Zstd`; returns the new bytes and `None`, or the original bytes and `Some(reason)` on error or panic.
  - `pub fn write_axlog_file(path: &Path, evtc: &[u8], meta: Meta, view: Option<&LogView>) -> io::Result<Option<String>>`: after `write_axlog`, calls `add_results(out, <path's file name>, |b, n| results_section(b, &STORED_DEFAULT_OPTS, n).map_err(|e| e.to_string()))`; returns the reason when saved without `RSLT`. Existing callers that `.unwrap()` keep compiling.
  - `write_fight` unchanged in signature; on `Ok(Some(reason))` it writes `<axlog path>: saved without stored results: <reason>` to stderr and still pairs the `.axlog`.

- [ ] **Step 1: Write the failing tests** in `axlog_out.rs`:
  - `the_axlog_carries_results_equal_to_a_fresh_parse`: write a fight with `write_axlog_file` to `<tmp>/x.axlog` (use `crate::assemble::tests::fight` with a strike, as `mixed_log` does), read the file; `axilog_api::results::stored_hit(&bytes, &ServeRequest{opts: STORED_DEFAULT_OPTS, outputs: both, blocks: None, raw: true}, Some("x.axlog"))` is `Some`, and each blob equals `json_bytes` of `axilog_api::render(&bytes, ..)` run on the same file.
  - `render_error_keeps_the_axlog_without_results`: `add_results(base.clone(), "x.axlog", |_, _| Err("boom".into()))` returns `(base, Some(r))` with `r` containing `boom`.
  - `render_panic_keeps_the_axlog_without_results`: a closure that `panic!`s returns the original bytes and `Some(_)`.
  - In `output.rs`: extend `the_axlog_is_saved_before_its_log_appears` to assert the `.axlog` has an `RSLT` section (`read_container(..).ids()` contains `RSLT_ID`) whose `generated_from` is `20261118-200601.axlog`.

- [ ] **Step 2: Run to verify they fail**

Run: `cargo test -p axidps-core -q axlog_out`
Expected: FAIL to compile (`add_results` not found).

- [ ] **Step 3: Implement** per the Interfaces block.

- [ ] **Step 4: Run the crate's tests**

Run: `cargo test -p axidps-core -q`
Expected: PASS (existing order, pairing, PII and mirror tests unchanged).

- [ ] **Step 5: Measure** the extra delay at fight end on one large real fight (debug print of the render time while testing locally, not committed) and note it for the PR; the spec expects ~0.7 s on average.

- [ ] **Step 6: Commit**

```bash
git add crates/axidps-core/src/axlog_out.rs crates/axidps-core/src/output.rs
git commit -m "feat(core): store axilog's parse results in each fight's .axlog

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

- [ ] **Step 7:** Run the name/home-path grep from Global Constraints; open the PR and cut axidps's release the usual way only with the user's go-ahead.

---

## Phase C — axibridge (repo: axibridge)

Branch `perf/stored-results` from `perf/single-parse` (PR #75). Needs `@axiapps/axilog@1.20.0` on npm.

### Task C1: Parse an axidps fight through its `.axlog` (repo: axibridge)

**Files:**
- Create: `src/main/axlogPair.ts`
- Modify: `src/main/axilogParser.ts` (`parseLog`, ~lines 449-477)
- Modify: `package.json` (`"@axiapps/axilog": "1.20.0"`), `package-lock.json`
- Test: `src/main/__tests__/axlogPair.test.ts`, `src/main/__tests__/axilogParser.test.ts`

**Interfaces:**
- Produces:
  - `export const pairedAxlogPath = (zevtcPath: string, exists: (p: string) => boolean = fs.existsSync): string | null` — axidps's naming rule: only a `.zevtc` whose stem ends in `_axidps` (pairs with the stem minus `_axidps`) or `_axidps_<n>` (pairs with the same stem); returns the `.axlog` path in the same folder when `exists` says it is there, else `null`.
  - `parseLog(logPath, logId)` unchanged in signature: it parses `pairedAxlogPath(logPath) ?? logPath` (worker or in-process, as today); if that throws and an `.axlog` was used, it reports `[axilog] .axlog parse failed for <logId>, parsed the .zevtc instead: <err>` through the progress callback and parses `logPath`. `applyEiCompatShims(details, logPath)` keeps the `.zevtc` path.

- [ ] **Step 1: Write the failing tests.**
  `axlogPair.test.ts` (with a fake `exists`):
  - `20261118-200601_axidps.zevtc` -> `20261118-200601.axlog`
  - `20261118-200601_axidps_2.zevtc` -> `20261118-200601_axidps_2.axlog`
  - `20261118-200601.zevtc` (arcdps) -> `null`; `x_axidps.evtc` -> `null`
  - pair missing on disk -> `null`
  `axilogParser.test.ts` (injected binding, so the in-process path runs; real temp files for `existsSync`):
  - `parses the paired axlog`: binding `parse` records its path; with both files present it is the `.axlog`.
  - `parses the zevtc when there is no axlog`.
  - `falls back to the zevtc when the axlog parse throws`: `parse` and `parseFileEi` throw for the `.axlog` path and succeed for the `.zevtc`; `parseLog` resolves with the `.zevtc` details and the progress callback saw the fallback line.
  - `stores the options axidps stores`: `expect(mapParserSettingsToAxilogOptions(DEFAULT_PARSER_SETTINGS)).toEqual({ replay: true, skillDamage: true, timeseries: true, rotation: true, modifiers: true })` (must match axilog's `STORED_DEFAULT_OPTS`, or every stored result misses).

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run src/main/__tests__/axlogPair.test.ts src/main/__tests__/axilogParser.test.ts --maxWorkers=2`
Expected: FAIL (`axlogPair` module not found; parse called with the `.zevtc`).

- [ ] **Step 3: Implement** `axlogPair.ts` and the `parseLog` change (wrap today's worker/in-process block in a local `parseAt(path)` and call it once or twice).

- [ ] **Step 4: Bump the binding:** set `"@axiapps/axilog": "1.20.0"` and run `npm install`. Expected: lockfile resolves 1.20.0 platform packages.

- [ ] **Step 5: Run the tests again plus the parse suites**

Run: `npx vitest run src/main/__tests__/axlogPair.test.ts src/main/__tests__/axilogParser.test.ts src/main/__tests__/axilogDetailsParse.test.ts src/main/__tests__/axilogDetailsParse.equivalence.test.ts src/main/__tests__/reparseHandlers.test.ts src/test/__tests__/axilogOracle.test.ts --maxWorkers=2`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/main/axlogPair.ts src/main/axilogParser.ts src/main/__tests__/axlogPair.test.ts src/main/__tests__/axilogParser.test.ts package.json package-lock.json
git commit -m "perf(parse): read an axidps fight's stored results from its .axlog

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task C2: Stored-results equality on a real `.axlog`, identity audit, benchmark (repo: axibridge)

**Files:**
- Create: `test-fixtures/axilog/wvw-small.anon.axlog` (made by axilog's example at v1.20.0 from the committed anonymized fixture)
- Modify: `test-fixtures/axilog/README.md` (how the `.axlog` was made; it carries only what the anonymized `.zevtc` does)
- Test: `src/main/__tests__/axlogStoredResults.equivalence.test.ts`

**Interfaces:**
- Consumes: `pairedAxlogPath`, `parseLog` (C1).

- [ ] **Step 1: Make the fixture** in an axilog checkout at tag v1.20.0:

Run: `cargo run -q -p axilog-api --example to_axlog -- fixtures/wvw-small.anon.zevtc <axibridge>/test-fixtures/axilog/wvw-small.anon.axlog --results`
Expected: file written (~2 MB). Check it is not gitignored: `git check-ignore test-fixtures/axilog/wvw-small.anon.axlog` prints nothing.

- [ ] **Step 2: Write the test** `axlogStoredResults.equivalence.test.ts` (skip when the installed binding is older than 1.20.0 or has no `parse`): copy the committed `.zevtc` into temp dir A as `wvw-small.anon_axidps.zevtc` beside a copy of the fixture `.axlog` (same name), and into temp dir B alone. For option sets `defaults` and "timelines and modifiers off" (as in `axilogDetailsParse.equivalence.test.ts`), `new AxilogManager(binding)` with those settings; `parseLog` on A and B; delete `details.native.axilog.generated_from` and `.input_format` from both; `expect(a).toEqual(b)` (report the first differing paths like the existing equivalence test's `diffPaths`).

- [ ] **Step 3: Run it**

Run: `npx vitest run src/main/__tests__/axlogStoredResults.equivalence.test.ts --maxWorkers=2`
Expected: PASS for both option sets.

- [ ] **Step 4: Identity audit:** `grep -rn "generated_from\|input_format\|\.axlog" src --include=*.ts --include=*.tsx` — expected hits only in `axlogPair.ts`, `axilogParser.ts` and tests (and the oracle type in `src/test/axilogOracle.ts`); `grep -rn "native\.axilog\|native?\.axilog" src` shows presence checks only. Record the result in the PR body.

- [ ] **Step 5: Benchmark** with the 184-fight corpus bench (not committed): make `.axlog`s with `RSLT` for the corpus with the axilog example (`--results`), name them in axidps's pairing scheme, and record import time with and without the `.axlog`s in the PR, next to Part 1's numbers.

- [ ] **Step 6: Run the full unit suite once**

Run: `npx vitest run --maxWorkers=2`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add test-fixtures/axilog/wvw-small.anon.axlog test-fixtures/axilog/README.md src/main/__tests__/axlogStoredResults.equivalence.test.ts
git commit -m "test(parse): stored results give the same details as a fresh parse

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

- [ ] **Step 8:** Run the name/home-path grep from Global Constraints over the branch diff and the PR text, then open the PR stacked on #75 only when the user asks.
