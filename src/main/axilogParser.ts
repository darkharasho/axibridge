/**
 * axilog-backed parser backend.
 *
 * Produces the "EI JSON" object shape the stats pipeline consumes, by calling
 * the native `@axiapps/axilog` Rust bindings in-process. No download, no dotnet
 * runtime, no temp files, ~0.3s instead of ~10s-10min per log.
 *
 * This is now the **only** parser: the Elite Insights .NET CLI backend was
 * removed ahead of the native-format migration, so there is no engine to pick
 * and no fallback to fall back to. The EI *shape* this emits is a separate
 * thing and outlives the binary — it dies at the migration's Step N. See
 * `docs/axilog-cutover-report.md` for the read-surface audit that decided which
 * `ParseOptions` flags have to be on, which EI fields axilog still does not
 * emit (and which of those are reconstructed here), and the two methodology
 * caveats behind numbers that are present but not EI-identical.
 */

import type { ParserSettings } from './parserSettings';
import { parseDetailsWithNative, type AxilogDetailsBinding } from './axilogDetailsParse';
import { pairedAxlogPath } from './axlogPair';
import { parseOffThread, ParsePoolShutDown, ParseWorkerUnavailable, shutdownParseWorker } from './axilogParseHost';
import { normalizeAccountName } from '@axiapps/bridge-metrics/playerIdentity';
import { withVariantLabel } from '@axiapps/bridge-metrics';
// Subpath import: the Electron typecheck's Node10 resolver cannot see root
// exports beyond the hand-written bridgeMetricsRoot.d.ts (see there).
import { GENERIC_SKILL_ICON } from '@axiapps/bridge-metrics/nativeSkills';
import { getEncounterEiFightName } from '@axiapps/bridge-metrics/nativeEncounter';
import { applyLearnedSkillNames, getSkillNameCache, learnSkillNames } from './skillNameCache';

// ─── Settings mapping ─────────────────────────────────────────────────────────

/**
 * `@axiapps/axilog`'s `ParseOptions` (see its `index.d.ts`). Every one of these
 * gates a block of the emitted `ei-json`; unset means the field is *omitted*
 * (not emitted empty), so anything the stats pipeline reads must be enabled.
 */
export interface AxilogParseOptions {
    replay: boolean;
    skillDamage: boolean;
    timeseries: boolean;
    rotation: boolean;
    modifiers: boolean;
}

/**
 * Map the existing user-facing {@link ParserSettings} onto axilog's flags.
 *
 * - `replay` is **unconditionally true**, exactly as `generateEiConf` hardcodes
 *   `ParseCombatReplay=True`: it is what produces `players[].combatReplayData
 *   .positions` + the top-level `combatReplayMetaData` that the legacy EI
 *   readers use, and — since unit 3 — it also gates native's
 *   `blocks.replay.tracks` (the self-timestamped world-inch samples) and the
 *   in-core `dist_to_com`/`stack_dist` pass that replaced axibridge's own
 *   reconstruction of those scalars. The interval half of `blocks.replay` is
 *   computed on every parse, so `coverage.replay === "present"` does NOT imply
 *   positions exist; only this flag does. The user's `parseCombatReplay`
 *   setting means "RETAIN the position arrays post-parse" and is applied later,
 *   by `pruneDetailsForStats` — unchanged by this backend.
 * - `computeDamageModifiers` -> `modifiers`, which gates both the per-player
 *   `damageModifiers`/`incomingDamageModifiers` arrays and the top-level
 *   `damageModMap` (the latter doubles as `get-log-details`' cache-freshness
 *   marker, so turning it off makes cached details look stale).
 * - `rawTimelineArrays` -> `timeseries` (`damage1S`/`damageTaken1S`/
 *   `targetDamage1S`/`dpsTargets`), matching EI's own `RawTimelineArrays` conf.
 * - `skillDamage` and `rotation` have no `ParserSettings` counterpart because
 *   real EI always emits `totalDamageDist`/`targetDamageDist`/
 *   `totalDamageTaken`/`rotation`; axilog makes them opt-in for payload-size
 *   reasons, so they are forced on here to keep the read surface identical.
 *
 * `detailledWvW`, `parsePhases`, `skipFailedTries`, `anonymous`,
 * `customTooShort`, `saveOutHTML`, `lightTheme`, `singleThreaded` and
 * `memoryLimit` have no axilog counterpart (axilog is WvW-first, single-fight,
 * never writes HTML, and is not phase-aware) and are ignored.
 */
export const mapParserSettingsToAxilogOptions = (
    settings: Partial<ParserSettings> | null | undefined,
): AxilogParseOptions => ({
    replay: true,
    skillDamage: true,
    timeseries: settings?.rawTimelineArrays !== false,
    rotation: true,
    modifiers: settings?.computeDamageModifiers !== false,
});

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

// ─── EI-shape compatibility shims ─────────────────────────────────────────────

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** EI's `encounterDuration` spelling, e.g. `"1m 23s 456ms"`. */
export const formatEncounterDuration = (durationMs: number): string => {
    const total = Math.max(0, Math.floor(durationMs));
    const ms = total % 1000;
    const totalSeconds = Math.floor(total / 1000);
    const seconds = totalSeconds % 60;
    const minutes = Math.floor(totalSeconds / 60) % 60;
    const hours = Math.floor(totalSeconds / 3600);
    const head = hours > 0 ? `${hours}h ${minutes}m ` : `${minutes}m `;
    return `${head}${seconds}s ${ms}ms`;
};

const toStdTimestamp = (epochMs: number): string => {
    const d = new Date(epochMs);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} `
        + `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} +00`;
};

/**
 * Project native encounter facts onto the legacy EI field names.
 *
 * Unit 2 moved the *display* readers of these facts onto `details.native`
 * directly, but several consumers still read the EI spellings and belong to
 * later units — `main/index.ts` persists `encounterDuration` into `ILogData`,
 * `discord.ts` formats embeds from `timeStartStd`, and `ExpandableLogCard` /
 * `dashboardUtils` read both. This function keeps those working by filling the
 * old names from the new source, and dies with their readers in units 8 and 10.
 *
 * - `players[].name` — axilog spells the character name `character_name`;
 *   `playerIdentity.getPlayerAccountKey` and several displays fall back to
 *   `name`. Owned by unit 8.
 * - `zone` — `encounter.encounter_name` for a PvE log (the boss/encounter
 *   name), `encounter.map` for WvW, with the `fightName` prefix-strip left
 *   as the fallback for a log whose native parse failed.
 * - `encounterDuration` — formatted from `encounter.duration_ms`, falling back
 *   to `durationMS`, which ei-json emits with the same value.
 * - `timeStart`/`timeEnd` (+ `*Std`) — from `encounter.started_at_unix`, the
 *   real fight start.
 * - `fightName`, `durationMS`, `success` (Step N) — from the native encounter
 *   when the EI copy did not supply them, so log lists, cache keys and the
 *   manifest keep their header facts once axilog stops emitting that copy.
 *
 * **The `.zevtc`-mtime inference this function used to perform is gone.** It
 * read the file's mtime as the fight end, which holds only for a log still
 * sitting where arcdps wrote it: on the committed fixture — checked out by git
 * — it was wrong by 204 days, and it was wrong by the same magnitude for any
 * user log that had been copied, restored from backup or re-synced. When no
 * native start is available the timestamps are now left undefined, so callers
 * fall back to `uploadTime` instead of to a fabricated date.
 */
// `GENERIC_SKILL_ICON` (EI's `SkillImages.MonsterSkill`) lives in
// `@axiapps/bridge-metrics` now so renderer readers can use it; re-exported
// here for existing importers.
export { GENERIC_SKILL_ICON };

export const applyEiCompatShims = (details: any, _logPath: string): any => {
    if (!details || typeof details !== 'object') return details;

    const players: any[] = Array.isArray(details.players) ? details.players : [];
    for (const player of players) {
        if (player && typeof player === 'object' && player.name === undefined) {
            player.name = player.character_name;
        }
    }

    // arcdps writes accounts into the agent name buffer as `:Name.1234`, and
    // axilog carried that colon through until 0.3.7 — so accounts rendered as
    // `:Name.1234` everywhere (reported from a Windows install). Stripping it
    // here, on the details object itself, fixes every one of the ~30 sites that
    // read `account` straight off an entity or player for display, rather than
    // needing each of them to normalize.
    //
    // This only reaches logs parsed from now on. `normalizeAccountName` is also
    // applied at the identity helpers in `@axiapps/bridge-metrics`, so a log
    // already persisted with the colon still keys and labels onto the same
    // person; re-parsing history rewrites the stored spelling as well.
    for (const player of players) {
        if (typeof player?.account === 'string') {
            player.account = normalizeAccountName(player.account);
        }
    }
    const nativeEntities: any[] = Array.isArray(details.native?.entities) ? details.native.entities : [];
    for (const entity of nativeEntities) {
        if (typeof entity?.account === 'string') {
            entity.account = normalizeAccountName(entity.account);
        }
    }

    // Icons: `skillMap`/`buffMap` carry NONE from axilog's EI-shaped output --
    // 0 of 508 skills and 0 of 26 buffs -- so every surface that reads an icon
    // off them rendered blank once the native engine became the parser: the
    // Top Outgoing/Incoming Skills cards, the boon selector, skill-usage,
    // heal-effectiveness, commander stats, the player breakdown.
    //
    // Backfilling the two EI maps here rather than re-pointing each of those
    // ~20 readers is the whole point of this function: it projects native facts
    // onto the legacy EI field names. `catalogs.skills` has had icons all
    // along; `catalogs.buffs` gained them in axilog 0.3.8.
    //
    // Only ever FILLS a missing icon -- an entry that already has one keeps it,
    // so a real Elite Insights parse (which supplies its own) is untouched.
    // Reaches new parses only; re-parse history to backfill stored logs.
    // The catalogs do not cover every id: `/v2/skills` 404s for a tail of ids
    // an arcdps log carries (~17 of 508 on the WvW fixture, 87 across 40 real
    // logs), and axilog honestly emits no icon for them rather than inventing
    // one. Elite Insights had the identical gap and never rendered a blank
    // cell -- `SkillItem` falls back to `SkillImages.MonsterSkill` -- so
    // removing the EI backend turned "generic placeholder" into "empty
    // square" for every one of those ids, including named skills like Rend.
    // Substituting EI's own URL keeps a report parsed by either backend
    // rendering the same image. Applied only after the catalog lookup, so
    // real art always wins.
    const backfillIcons = (map: any, prefix: string, catalog: any) => {
        if (!map || typeof map !== 'object') return;
        for (const [key, entry] of Object.entries<any>(map)) {
            if (!entry || typeof entry !== 'object' || entry.icon) continue;
            const id = String(key).replace(new RegExp(`^${prefix}`), '');
            const icon = catalog?.[id]?.icon;
            entry.icon = typeof icon === 'string' && icon ? icon : GENERIC_SKILL_ICON;
        }
    };
    backfillIcons(details.skillMap, 's', details.native?.catalogs?.skills);
    backfillIcons(details.buffMap, 'b', details.native?.catalogs?.buffs);

    // Names: a `.zevtc` carries every skill's id but only the names the
    // capturing client had loaded, so the same id reads "Rend" in one log and
    // "Skill 80224" in the next -- same build, same parser. axilog cannot close
    // that from inside one file; AxiBridge holds the whole log history and can.
    // Learn first, then substitute, so a log that names an id teaches the cache
    // before it is asked about it. See `skillNameCache.ts` for why this is safe
    // (placeholder-only substitution, ids immutable in GW2) and for the corpus
    // measurement behind it. Because this shim also runs on details re-read
    // from the dps.report cache, names learned today reach logs parsed months
    // ago on their next read -- no re-parse, no schema bump.
    const nameCache = getSkillNameCache();
    learnSkillNames(details, nameCache);
    applyLearnedSkillNames(details, nameCache);

    // Variant labels: axilog (>= 1.14.0) tags same-name ids it can tell apart
    // -- warrior burst adrenaline tiers, primal bursts, attunement variants --
    // with a curated `variant_label`. Bake it into the EI-shaped name so every
    // per-skill table renders "Harrier's Toss (Adrenaline 2)" as its own row,
    // while unlabelled same-name ids (a cast id plus its hit id) merge through
    // `canonicalSkillId`. After the name cache on purpose: the cache must keep
    // learning base names, not labelled ones.
    const skillCatalog = details.native?.catalogs?.skills;
    if (details.skillMap && skillCatalog && typeof skillCatalog === 'object') {
        for (const [key, entry] of Object.entries<any>(details.skillMap)) {
            if (!entry || typeof entry.name !== 'string') continue;
            const label = skillCatalog[String(key).replace(/^s/, '')]?.variant_label;
            entry.name = withVariantLabel(entry.name, label);
        }
    }

    // Boon-strip down contribution: axilog's EI-shaped `support` projects the
    // DAMAGE arm of down contribution (it lands on `statsAll.downContribution`,
    // byte-equal to `contribution.by_entity[].downs_contribution.damage` for
    // all 38 players of the 180135 fixture) but silently drops the STRIPS arm.
    // So `support.boonStripDownContribution` was absent on every native parse,
    // and Strip Spikes' "Down Contrib" toggle read 0 for every player on every
    // fight while the plain "Strips" toggle read fine.
    //
    // The count is right there in the carried `blocks.contribution` block, so
    // this projects it rather than waiting on an axilog schema addition.
    // Players join to entities by `instanceID` -> `instid` -> `id` (38/38 on
    // the fixture, and a duplicate agent-instance entry gets its own instid,
    // so it maps to its own entity rather than double-counting).
    //
    // axilog 1.24.0 fills `boonStripDownContribution` and
    // `boonStripDownContributionTime` itself, so a fresh parse never reaches
    // the fill below. It stays for details files cached by an older axilog,
    // which `readCachedDetailsFile` hands back without checking the parse key.
    // Those older files have no strip duration, so the time stays absent.
    // Only ever FILLS a missing value, like the icon backfill above.
    const entityIdByInstid = new Map<number, number>();
    for (const entity of nativeEntities) {
        if (isFiniteNumber(entity?.instid) && isFiniteNumber(entity?.id)) {
            entityIdByInstid.set(entity.instid, entity.id);
        }
    }
    const contributionByEntity = details.native?.blocks?.contribution?.by_entity;
    if (contributionByEntity && typeof contributionByEntity === 'object') {
        for (const player of players) {
            const support = Array.isArray(player?.support) ? player.support[0] : player?.support;
            if (!support || typeof support !== 'object') continue;
            if (support.boonStripDownContribution !== undefined) continue;
            const entityId = entityIdByInstid.get(Number(player?.instanceID));
            if (entityId === undefined) continue;
            const strips = (contributionByEntity as any)[String(entityId)]?.downs_contribution?.strips;
            if (isFiniteNumber(strips)) support.boonStripDownContribution = strips;
        }
    }

    // Player down/dead intervals. Coarse-mode pruning (the default
    // `parseCombatReplay: false`) used to delete players' whole
    // `combatReplayData`, and pruned details are what the cache stores — so
    // every such log read as "predates revive tracking" in the Revives section.
    // `blocks.replay.by_entity` survived that pruning and carries the same
    // intervals (50/50 squad players identical on a real log), so a cached log
    // repairs itself on its next read. An entity with no row was never downed
    // or killed. Only ever FILLS, like the backfills above.
    const replayByEntity = details.native?.blocks?.replay?.by_entity;
    if (replayByEntity && typeof replayByEntity === 'object') {
        for (const player of players) {
            if (!player || typeof player !== 'object') continue;
            const existing = player.combatReplayData;
            if (Array.isArray(existing?.down) && Array.isArray(existing?.dead)) continue;
            const entityId = entityIdByInstid.get(Number(player.instanceID));
            if (entityId === undefined) continue;
            const row = (replayByEntity as any)[String(entityId)];
            const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {};
            player.combatReplayData = {
                ...base,
                down: Array.isArray(base.down) ? base.down : (Array.isArray(row?.down) ? row.down : []),
                dead: Array.isArray(base.dead) ? base.dead : (Array.isArray(row?.dead) ? row.dead : []),
            };
        }
    }

    applyNativeHeaderFacts(details);
    return details;
};

/**
 * The encounter half of {@link applyEiCompatShims}: projects the native
 * encounter's header facts (`zone`, `fightName`, `durationMS`, `success`,
 * `encounterDuration`, `timeStart`/`timeEnd`) onto the top-level names the
 * log lists, cache keys and manifest read. Touches top-level fields only,
 * never `details.native`. Exported for the corpus oracle's Step N check.
 */
export const applyNativeHeaderFacts = (details: any): any => {
    if (!details || typeof details !== 'object') return details;
    const encounter = details.native?.encounter;
    let nativeMap = typeof encounter?.map === 'string' ? encounter.map.trim() : '';

    // Before 1.24.0, axilog named only the five WvW maps GW2EI has a
    // combat-replay case for (`axilog-core/src/wvw/maps.rs`); every other WvW
    // map id fell back to the generic `"World vs World"`. Obsidian Sanctum
    // (899) and Armistice Bastion (1315) were among them, so an OS night listed
    // as N identical "World vs World" fights -- the same symptom the PvE
    // `encounter_name` fix above was written for. axilog 1.24.0 names both;
    // this stays for details files cached by an older axilog.
    //
    // `fightName` is rewritten alongside `zone` because it, not `zone`, is what
    // the replay/history/sector-owner paths read.
    const namedByMapId: Record<number, string> = { 899: 'Obsidian Sanctum', 1315: 'Armistice Bastion' };
    const unnamedMap = namedByMapId[Number(encounter?.map_id)];
    if (unnamedMap && (!nativeMap || nativeMap === 'World vs World')) {
        nativeMap = unnamedMap;
        if (typeof details.fightName === 'string') {
            details.fightName = details.fightName.replace(/World vs World$/, unnamedMap);
        }
    }

    // PvE encounters name themselves; only WvW names itself after its map.
    // axilog 1.5.0 added `encounter_name` (plus `kind`/`trigger_id`/
    // `success`) and, in the same change, started emitting an EMPTY
    // `encounter.map` for PvE logs -- because the WvW map table it used to
    // fall through returned the literal "World vs World" for every raid,
    // strike and fractal map id. That is the bug users saw: a night of Wing
    // 1-4 raids listed as four "World vs World" fights.
    //
    // Reading `encounter_name` first rather than relying on the empty-map
    // fallback below keeps this correct if a future axilog ever does learn
    // PvE map names and fills `map` in again.
    const nativeEncounterName =
        typeof encounter?.encounter_name === 'string' ? encounter.encounter_name.trim() : '';

    if (details.zone === undefined) {
        if (nativeEncounterName) {
            details.zone = nativeEncounterName;
        } else if (nativeMap) {
            details.zone = nativeMap;
        } else if (typeof details.fightName === 'string') {
            // `"Detailed WvW - Green Alpine Borderlands"` -> `"Green Alpine
            // Borderlands"`. When `fightName` carries no `" - "` separator the
            // regex simply does not match and the WHOLE name becomes the zone,
            // which is the right fallback: axilog's `fightName` is built from
            // the map name, so an unprefixed one already is the zone.
            const zone = details.fightName.replace(/^.*?\s-\s/, '').trim();
            if (zone) details.zone = zone;
        }
    }

    // Step N: the header facts every log list, cache key and manifest reads
    // come from the native encounter whenever the EI copy did not supply them,
    // so they survive axilog no longer emitting that copy.
    // `nativeMap` carries the Obsidian Sanctum / Armistice Bastion fix above.
    if (details.fightName === undefined) {
        const fightName = encounter?.kind === 'wvw' && nativeMap
            ? `Detailed WvW - ${nativeMap}`
            : getEncounterEiFightName(details);
        if (fightName) details.fightName = fightName;
    }
    if (details.durationMS === undefined && isFiniteNumber(encounter?.duration_ms)) {
        details.durationMS = encounter.duration_ms;
    }
    // As axilog's EI writer (`encounter.success.unwrap_or(true)`): only a PvE
    // encounter carries a success flag; a WvW fight counts as successful. It
    // decides `isWin` for a fight with no downs or deaths on either side.
    if (details.success === undefined && encounter && typeof encounter === 'object') {
        details.success = typeof encounter.success === 'boolean' ? encounter.success : true;
    }

    const nativeDurationMs = Number(encounter?.duration_ms);
    const durationMs = isFiniteNumber(nativeDurationMs) ? nativeDurationMs : Number(details.durationMS);
    if (isFiniteNumber(durationMs) && durationMs > 0 && details.encounterDuration === undefined) {
        details.encounterDuration = formatEncounterDuration(durationMs);
    }

    const startedAtUnix = Number(encounter?.started_at_unix);
    if (details.timeEnd === undefined && details.timeStart === undefined
        && isFiniteNumber(startedAtUnix) && startedAtUnix > 0) {
        const startMs = startedAtUnix * 1000;
        const endMs = startMs + (isFiniteNumber(durationMs) && durationMs > 0 ? durationMs : 0);
        details.timeStart = Math.floor(startMs / 1000);
        details.timeEnd = Math.floor(endMs / 1000);
        details.timeStartStd = toStdTimestamp(startMs);
        details.timeEndStd = toStdTimestamp(endMs);
    }

    return details;
};

// ─── Manager ──────────────────────────────────────────────────────────────────

/** The slice of `@axiapps/axilog` this module needs; injectable for tests. */
export type AxilogBinding = AxilogDetailsBinding;

let cachedBinding: AxilogBinding | null | undefined;

const loadBinding = (): AxilogBinding | null => {
    if (cachedBinding !== undefined) return cachedBinding;
    try {
        const mod = require('@axiapps/axilog');
        cachedBinding = typeof mod?.parseFileEi === 'function' ? (mod as AxilogBinding) : null;
    } catch {
        cachedBinding = null;
    }
    return cachedBinding;
};

type ParseProgressCallback = (line: string) => void;

/**
 * The parser. Ships as an npm dependency with prebuilt platform binaries, so
 * there is nothing to install, update or download — {@link isInstalled} reports
 * whether this platform's binding loaded, and nothing more.
 */
export class AxilogManager {
    private settings: Partial<ParserSettings> = {};
    private parseProgressCallback: ParseProgressCallback | null = null;
    private binding: AxilogBinding | null;
    /**
     * Only the production path parses off-thread. An injected binding is a
     * test double, and it exists on *this* thread — the worker would load the
     * real one and ignore it.
     */
    private readonly useWorker: boolean;

    constructor(binding?: AxilogBinding | null) {
        this.useWorker = binding === undefined;
        this.binding = binding !== undefined ? binding : loadBinding();
    }

    /** True when the native binding for this platform actually loaded. */
    isInstalled(): boolean {
        return this.binding !== null;
    }

    getStatus(): { installed: boolean; version: string | null; updateAvailable: string | null } {
        let version: string | null = null;
        try {
            version = require('@axiapps/axilog/package.json').version ?? null;
        } catch {
            version = null;
        }
        return { installed: this.isInstalled(), version, updateAvailable: null };
    }

    setSettings(settings: Partial<ParserSettings>): void {
        this.settings = { ...settings };
    }

    getSettings(): Partial<ParserSettings> {
        return { ...this.settings };
    }

    setParseProgressCallback(cb: ParseProgressCallback): void {
        this.parseProgressCallback = cb;
    }

    /** No external process to kill, but the parse worker is ours to close. */
    killActiveProcess(): void {
        void shutdownParseWorker();
    }

    /**
     * Parse `logPath` and return an EI-JSON-shaped object. `logId` is used
     * only for progress reporting.
     */
    async parseLog(logPath: string, logId: string): Promise<unknown> {
        const binding = this.binding;
        if (!binding) {
            throw new Error('axilog native binding is not available on this platform');
        }
        const options = mapParserSettingsToAxilogOptions(this.settings);
        this.parseProgressCallback?.(`[axilog] parsing ${logId}\n`);
        const started = Date.now();
        // The native calls are synchronous and hold their thread for the whole
        // parse, so they run on a worker: on the browser process's main thread
        // they stop the window presenting frames and freeze the entire app.
        // `parseOffThread` rejects with ParseWorkerUnavailable when the worker
        // could not be used, and only then do we parse here instead.
        const parseAt = async (target: string): Promise<any> => {
            try {
                if (!this.useWorker) throw new ParseWorkerUnavailable('binding was injected');
                const parsed = await parseOffThread(target, options);
                this.reportParseErrors(logId, parsed);
                return parsed.details;
            } catch (err) {
                // Quitting: reject rather than parse synchronously while the app closes.
                if (err instanceof ParsePoolShutDown || !(err instanceof ParseWorkerUnavailable)) throw err;
                return this.parseInProcess(binding, target, logId, options);
            }
        };
        // An axidps fight has a paired `.axlog` holding its stored results, so
        // parse that instead. A real failure there falls back to the `.zevtc`;
        // a ParsePoolShutDown never does (quitting must not start a second parse).
        const axlogPath = pairedAxlogPath(logPath);
        let details: any;
        if (axlogPath) {
            try {
                details = await parseAt(axlogPath);
            } catch (err) {
                if (err instanceof ParsePoolShutDown) throw err;
                const message = err instanceof Error ? err.message : String(err);
                this.parseProgressCallback?.(`[axilog] .axlog parse failed for ${logId}, parsed the .zevtc instead: ${message}\n`);
                details = await parseAt(logPath);
            }
        } else {
            details = await parseAt(logPath);
        }
        // After the carry-set: the shims project native encounter facts onto
        // the legacy EI field names, so they need `details.native` in place.
        applyEiCompatShims(details, logPath);
        this.parseProgressCallback?.(`[axilog] parsed ${logId} in ${Date.now() - started}ms\n`);
        return details;
    }

    /**
     * The pre-worker parse, kept as the fallback for when the worker cannot
     * run. Blocks this thread for the length of the parse — which is the bug
     * the worker exists to fix — so it is strictly a last resort.
     *
     * Carry native alongside EI for the duration of the migration. Migrated
     * readers read `details.native`; unmigrated ones keep reading EI. Both
     * halves come from ONE axilog version, so they cannot disagree about
     * anything except shape. The EI half is deleted at Step N.
     *
     * A native failure must never fail the parse: EI-shaped compute is still
     * the majority of the app. It degrades the migrated readers only.
     */
    private parseInProcess(
        binding: AxilogBinding,
        logPath: string,
        logId: string,
        options: AxilogParseOptions
    ): any {
        const parsed = parseDetailsWithNative(binding, logPath, options);
        this.reportParseErrors(logId, parsed);
        return parsed.details;
    }

    private reportParseErrors(
        logId: string,
        parsed: { nativeError: string | null; singleParseError: string | null }
    ): void {
        if (parsed.singleParseError) {
            this.parseProgressCallback?.(`[axilog] one-call parse failed for ${logId}, used parseFile instead: ${parsed.singleParseError}\n`);
        }
        if (parsed.nativeError) {
            this.parseProgressCallback?.(`[axilog] native parse failed for ${logId}: ${parsed.nativeError}\n`);
        }
    }
}
