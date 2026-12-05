import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as os from 'node:os';

import {
    AxilogManager,
    GENERIC_SKILL_ICON,
    applyEiCompatShims,
    formatEncounterDuration,
    mapParserSettingsToAxilogOptions,
} from '../axilogParser';
import { DEFAULT_PARSER_SETTINGS } from '../parserSettings';
import { pruneDetailsForStats, buildDashboardSummaryFromDetails, hasUsableFightDetails } from '../detailsProcessing';
import { getDistanceScalars, getPositionTracks, getArena } from '@axiapps/bridge-metrics/nativePositioning';
import { squadEntities } from '@axiapps/bridge-metrics/nativeRoster';
import { curatedTargetEntities } from '@axiapps/bridge-metrics/nativeDamage';

/**
 * Anonymized WvW fixture — every character name in it is an `Anon<N>`
 * placeholder, every account `:Anon<N>.<digits>`, every guild id zeroed, so it
 * carries no PII. It **is committed**, under an owner-authorized, narrow
 * negation of the blanket `*.zevtc` PII guard
 * (`!test-fixtures/axilog/*.anon.zevtc`), specifically so the real-parse block
 * below runs in CI rather than skipping. See `test-fixtures/axilog/README.md`
 * for the verification that was run before committing it.
 *
 * Resolution order (first hit wins):
 *   1. `AXILOG_FIXTURE` env var
 *   2. `test-fixtures/axilog/wvw-small.anon.zevtc` — the committed one
 *   3. a sibling axilog checkout's `fixtures/wvw-small.anon.zevtc`
 *
 * The skip guard on the block stays: the native binding resolves per-platform
 * via `optionalDependencies` and may genuinely be missing. The *fixture* half
 * of it should no longer ever fire in this repo.
 */
const COMMITTED_FIXTURE = path.resolve(__dirname, '../../../test-fixtures/axilog/wvw-small.anon.zevtc');

const FIXTURE_CANDIDATES = [
    process.env.AXILOG_FIXTURE,
    COMMITTED_FIXTURE,
    path.resolve(__dirname, '../../../../axilog/fixtures/wvw-small.anon.zevtc'),
].filter((p): p is string => Boolean(p));

const FIXTURE = FIXTURE_CANDIDATES.find((p) => fs.existsSync(p)) ?? FIXTURE_CANDIDATES[1];

// ─── Settings mapping ─────────────────────────────────────────────────────────

describe('mapParserSettingsToAxilogOptions', () => {
    it('maps the default parser settings onto the full read surface', () => {
        expect(mapParserSettingsToAxilogOptions(DEFAULT_PARSER_SETTINGS)).toEqual({
            replay: true,
            skillDamage: true,
            timeseries: true,
            rotation: true,
            modifiers: true,
        });
    });

    it('always requests replay, whatever the retention setting says', () => {
        // `parseCombatReplay` controls post-parse RETENTION, not parsing —
        // the positions are what the derived distToCom/stackDist are built from.
        const off = mapParserSettingsToAxilogOptions({ ...DEFAULT_PARSER_SETTINGS, parseCombatReplay: false });
        const on = mapParserSettingsToAxilogOptions({ ...DEFAULT_PARSER_SETTINGS, parseCombatReplay: true });
        expect(off.replay).toBe(true);
        expect(on.replay).toBe(true);
    });

    it('maps computeDamageModifiers -> modifiers and rawTimelineArrays -> timeseries', () => {
        const opts = mapParserSettingsToAxilogOptions({
            ...DEFAULT_PARSER_SETTINGS,
            computeDamageModifiers: false,
            rawTimelineArrays: false,
        });
        expect(opts.modifiers).toBe(false);
        expect(opts.timeseries).toBe(false);
        // These have no user-facing counterpart; forced on for the read surface.
        expect(opts.skillDamage).toBe(true);
        expect(opts.rotation).toBe(true);
    });

    it('treats missing settings as the permissive default', () => {
        expect(mapParserSettingsToAxilogOptions(undefined)).toEqual({
            replay: true,
            skillDamage: true,
            timeseries: true,
            rotation: true,
            modifiers: true,
        });
    });
});

// ─── Derived distance scalars: deleted in unit 3 ──────────────────────────────

describe('the parser no longer fabricates distance scalars', () => {
    it('exports no deriveDistanceScalars', async () => {
        const mod: any = await import('../axilogParser');
        expect(mod.deriveDistanceScalars).toBeUndefined();
        expect(mod.NO_DISTANCE).toBeUndefined();
        expect(mod.DEFAULT_POLLING_RATE_MS).toBeUndefined();
    });
});


// ─── EI-shape shims ───────────────────────────────────────────────────────────

describe('formatEncounterDuration', () => {
    it("uses EI's spelling", () => {
        expect(formatEncounterDuration(49285)).toBe('0m 49s 285ms');
        expect(formatEncounterDuration(83456)).toBe('1m 23s 456ms');
        expect(formatEncounterDuration(3723004)).toBe('1h 2m 3s 4ms');
    });
});

describe('applyEiCompatShims', () => {
    it('aliases character_name onto name and derives zone/encounterDuration', () => {
        const details: any = {
            fightName: 'Detailed WvW - Green Alpine Borderlands',
            durationMS: 49285,
            players: [{ account: ':Anon1.1111', character_name: 'Anon1' }],
        };
        applyEiCompatShims(details, FIXTURE);
        expect(details.players[0].name).toBe('Anon1');
        expect(details.zone).toBe('Green Alpine Borderlands');
        expect(details.encounterDuration).toBe('0m 49s 285ms');
    });

    it('names Obsidian Sanctum in details cached by axilog before 1.24.0', () => {
        // Before 1.24.0, axilog's WvW map table covered only the five maps
        // GW2EI has a combat-replay case for; 899 fell back to the generic
        // name, and a night in OS listed as N identical "World vs World"
        // fights. Cached details from then still carry it. `fightName` matters
        // as much as `zone`: it is what the replay, history and sector-owner
        // paths read.
        const details: any = {
            fightName: 'Detailed WvW - World vs World',
            players: [],
            native: { axilog: {}, encounter: { map_id: 899, map: 'World vs World' } },
        };
        applyEiCompatShims(details, FIXTURE);
        expect(details.fightName).toBe('Detailed WvW - Obsidian Sanctum');
        expect(details.zone).toBe('Obsidian Sanctum');
    });

    it('names Armistice Bastion in details cached by axilog before 1.24.0', () => {
        const details: any = {
            fightName: 'Detailed WvW - World vs World',
            players: [],
            native: { axilog: {}, encounter: { map_id: 1315, map: 'World vs World' } },
        };
        applyEiCompatShims(details, FIXTURE);
        expect(details.fightName).toBe('Detailed WvW - Armistice Bastion');
        expect(details.zone).toBe('Armistice Bastion');
    });

    it("bakes axilog's variant_label into skillMap names, idempotently", () => {
        const details: any = {
            players: [],
            skillMap: {
                s72911: { name: "Harrier's Toss" },
                s73006: { name: "Harrier's Toss" },
                s73024: { name: "Harrier's Toss" },
            },
            native: {
                axilog: {},
                catalogs: {
                    skills: {
                        72911: { name: "Harrier's Toss", variant_label: 'Adrenaline 1' },
                        73006: { name: "Harrier's Toss", variant_label: 'Adrenaline 3' },
                        73024: { name: "Harrier's Toss" },
                    },
                },
            },
        };
        applyEiCompatShims(details, FIXTURE);
        applyEiCompatShims(details, FIXTURE);
        expect(details.skillMap.s72911.name).toBe("Harrier's Toss (Adrenaline 1)");
        expect(details.skillMap.s73006.name).toBe("Harrier's Toss (Adrenaline 3)");
        expect(details.skillMap.s73024.name).toBe("Harrier's Toss");
    });

    it('leaves a map axilog CAN name alone', () => {
        const details: any = {
            fightName: 'Detailed WvW - Green Alpine Borderlands',
            players: [],
            native: { axilog: {}, encounter: { map_id: 95, map: 'Green Alpine Borderlands' } },
        };
        applyEiCompatShims(details, FIXTURE);
        expect(details.fightName).toBe('Detailed WvW - Green Alpine Borderlands');
        expect(details.zone).toBe('Green Alpine Borderlands');
    });

    it('derives timeStart/timeEnd from the native encounter start', () => {
        const details: any = {
            players: [],
            native: { axilog: {}, encounter: { started_at_unix: 1768702180, duration_ms: 10000 } },
        };
        applyEiCompatShims(details, FIXTURE);
        expect(details.timeStart).toBe(1768702180);
        expect(details.timeEnd).toBe(1768702190);
        expect(details.timeStartStd).toBe('2026-01-18 02:09:40 +00');
    });

    it('no longer infers timestamps from the log file mtime', () => {
        // The mtime is the fight end only for a log still sitting where arcdps
        // wrote it. Copied, restored or re-synced logs got a date wrong by
        // months — on the committed fixture, by 204 days. Absent beats invented:
        // callers fall back to uploadTime.
        const details: any = { durationMS: 10000, players: [] };
        applyEiCompatShims(details, __filename);
        expect(details.timeStart).toBeUndefined();
        expect(details.timeEnd).toBeUndefined();
        expect(details.timeStartStd).toBeUndefined();
    });

    it('prefers the native map over the fightName prefix-strip', () => {
        const details: any = {
            fightName: 'Detailed WvW - Eternal Battlegrounds',
            players: [],
            native: { axilog: {}, encounter: { map: 'Green Alpine Borderlands' } },
        };
        applyEiCompatShims(details, FIXTURE);
        expect(details.zone).toBe('Green Alpine Borderlands');
    });

    it('names a PvE fight after its encounter, not its map', () => {
        // The reported bug: a night of Wing 1-4 raids listed as four "World
        // vs World" fights. axilog had no PvE identification at all, so
        // `encounter.map` came back as the WvW table's fallback string for
        // every raid map id, and `zone` read it straight through.
        const details: any = {
            fightName: 'Gorseval the Multifarious',
            players: [],
            native: {
                axilog: {},
                encounter: {
                    kind: 'raid_wing',
                    map: '',
                    map_id: 1062,
                    encounter_name: 'Gorseval the Multifarious',
                    trigger_id: 15429,
                    sub_category: 'SpiritVale',
                    success: true,
                },
            },
        };
        applyEiCompatShims(details, FIXTURE);
        expect(details.zone).toBe('Gorseval the Multifarious');
    });

    it('prefers encounter_name over a map name if axilog ever supplies both', () => {
        // axilog blanks `map` for PvE today, so the empty-map fallback would
        // reach the same answer by accident. Reading `encounter_name` FIRST
        // is what keeps this correct if a PvE map-name table lands later.
        const details: any = {
            players: [],
            native: {
                axilog: {},
                encounter: { kind: 'raid_wing', map: 'Spirit Vale', encounter_name: 'Gorseval the Multifarious' },
            },
        };
        applyEiCompatShims(details, FIXTURE);
        expect(details.zone).toBe('Gorseval the Multifarious');
    });

    it('never overwrites values the parser already supplied', () => {
        const details: any = {
            fightName: 'X - Y',
            zone: 'Kept',
            durationMS: 1000,
            encounterDuration: 'Kept',
            timeStart: 42,
            timeEnd: 43,
            players: [{ name: 'Kept', character_name: 'Other' }],
        };
        applyEiCompatShims(details, FIXTURE);
        expect(details.zone).toBe('Kept');
        expect(details.encounterDuration).toBe('Kept');
        expect(details.timeStart).toBe(42);
        expect(details.players[0].name).toBe('Kept');
    });

    it('backfills boonStripDownContribution from the native contribution block', () => {
        // The reported bug: Strip Spikes' "Down Contrib" toggle read 0 for
        // every player on every fight. axilog's EI-shaped `support` projects
        // the DAMAGE arm of down contribution (`statsAll.downContribution`)
        // but not the STRIPS arm, even though
        // `blocks.contribution.by_entity[].downs_contribution.strips` carries
        // it. Players join to entities by `instanceID` -> `instid` -> `id`.
        const details: any = {
            players: [
                { account: 'A.1111', instanceID: 4704, support: [{ boonStrips: 40 }] },
                { account: 'B.2222', instanceID: 4723, support: [{ boonStrips: 9 }] },
            ],
            native: {
                axilog: {},
                entities: [
                    { id: 0, instid: 4704, account: 'A.1111' },
                    { id: 7, instid: 4723, account: 'B.2222' },
                ],
                blocks: {
                    contribution: {
                        by_entity: {
                            '0': { downs_contribution: { damage: 14395, strips: 22, cc: 3 } },
                            '7': { downs_contribution: { damage: 0, strips: 0, cc: 0 } },
                        },
                    },
                },
            },
        };
        applyEiCompatShims(details, FIXTURE);
        expect(details.players[0].support[0].boonStripDownContribution).toBe(22);
        expect(details.players[1].support[0].boonStripDownContribution).toBe(0);
    });

    it('never overwrites a boonStripDownContribution the parser supplied', () => {
        const details: any = {
            players: [{ account: 'A.1111', instanceID: 4704, support: [{ boonStrips: 40, boonStripDownContribution: 99 }] }],
            native: {
                axilog: {},
                entities: [{ id: 0, instid: 4704 }],
                blocks: { contribution: { by_entity: { '0': { downs_contribution: { strips: 22 } } } } },
            },
        };
        applyEiCompatShims(details, FIXTURE);
        expect(details.players[0].support[0].boonStripDownContribution).toBe(99);
    });

    it('backfills player down/dead intervals from blocks.replay for cached coarse-mode logs', () => {
        // Coarse-mode pruning used to delete players' whole combatReplayData,
        // so every cached default-settings log read as "predates revive
        // tracking". The native intervals survived and match EI's exactly
        // (50/50 squad players on a real log).
        const details: any = {
            players: [
                { account: 'A.1111', instanceID: 4704 },
                { account: 'B.2222', instanceID: 4723, combatReplayData: { start: 0 } },
            ],
            native: {
                axilog: {},
                entities: [{ id: 0, instid: 4704 }, { id: 7, instid: 4723 }],
                blocks: { replay: { by_entity: { '0': { down: [[1000, 4000]], dead: [] } } } },
            },
        };
        applyEiCompatShims(details, FIXTURE);
        expect(details.players[0].combatReplayData).toEqual({ down: [[1000, 4000]], dead: [] });
        // No by_entity row means the entity was never downed or killed.
        expect(details.players[1].combatReplayData).toEqual({ start: 0, down: [], dead: [] });
    });

    it('never overwrites down/dead intervals the parser supplied', () => {
        const details: any = {
            players: [{ account: 'A.1111', instanceID: 4704, combatReplayData: { down: [[5, 6]], dead: [[6, 9]] } }],
            native: {
                axilog: {},
                entities: [{ id: 0, instid: 4704 }],
                blocks: { replay: { by_entity: { '0': { down: [[1, 2]], dead: [] } } } },
            },
        };
        applyEiCompatShims(details, FIXTURE);
        expect(details.players[0].combatReplayData).toEqual({ down: [[5, 6]], dead: [[6, 9]] });
    });

    it('leaves boonStripDownContribution alone when the native block is absent', () => {
        const details: any = { players: [{ account: 'A.1111', instanceID: 4704, support: [{ boonStrips: 40 }] }] };
        applyEiCompatShims(details, FIXTURE);
        expect(details.players[0].support[0].boonStripDownContribution).toBeUndefined();
    });

    it('survives a missing log file', () => {
        const details: any = { durationMS: 1000, players: [] };
        expect(() => applyEiCompatShims(details, '/nope/does-not-exist.zevtc')).not.toThrow();
        expect(details.timeStart).toBeUndefined();
    });

    it('leaves timestamps undefined when the native parse failed', () => {
        // No native, no invented date — the whole point of retiring the mtime.
        const details: any = { durationMS: 1000, players: [], fightName: 'X - Y' };
        applyEiCompatShims(details, FIXTURE);
        expect(details.timeStart).toBeUndefined();
        expect(details.zone).toBe('Y');
        expect(details.encounterDuration).toBe('0m 1s 0ms');
    });
});

// ─── Manager ──────────────────────────────────────────────────────────────────

describe('AxilogManager', () => {
    it('reports unavailable when the native binding could not be loaded', async () => {
        const mgr = new AxilogManager(null);
        expect(mgr.isInstalled()).toBe(false);
        expect(mgr.getStatus().installed).toBe(false);
        await expect(mgr.parseLog(FIXTURE, 'log-1')).rejects.toThrow(/not available/i);
    });

    it('forwards the mapped options to parseFileEi and reports progress', async () => {
        const calls: any[] = [];
        const progress: string[] = [];
        const mgr = new AxilogManager({
            parseFileEi: (p, opts) => {
                calls.push([p, opts]);
                return { durationMS: 1000, players: [], fightName: 'Detailed WvW - Somewhere' };
            },
        });
        mgr.setSettings({ ...DEFAULT_PARSER_SETTINGS, computeDamageModifiers: false });
        mgr.setParseProgressCallback((line) => progress.push(line));

        const result: any = await mgr.parseLog('/tmp/fake.zevtc', 'log-1');

        expect(calls).toHaveLength(1);
        expect(calls[0][0]).toBe('/tmp/fake.zevtc');
        expect(calls[0][1]).toEqual({ replay: true, skillDamage: true, timeseries: true, rotation: true, modifiers: false });
        // Shims applied on the way out.
        expect(result.zone).toBe('Somewhere');
        expect(progress.join('')).toContain('log-1');
    });

    describe('paired .axlog', () => {
        const dirs: string[] = [];
        const mkDir = () => {
            const d = fs.mkdtempSync(path.join(os.tmpdir(), 'axlog-pair-'));
            dirs.push(d);
            return d;
        };
        afterEach(() => {
            for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
        });
        const details = (name: string) => ({ durationMS: 1000, players: [], fightName: name });
        const record = (throwFor?: (p: string) => boolean) => {
            const paths: string[] = [];
            const binding = {
                parseFileEi: (p: string) => {
                    paths.push(p);
                    if (throwFor?.(p)) throw new Error('bad axlog');
                    return details(p.endsWith('.axlog') ? 'Detailed WvW - FromAxlog' : 'Detailed WvW - FromZevtc');
                },
            };
            return { paths, binding };
        };

        it('parses the paired axlog', async () => {
            const dir = mkDir();
            fs.writeFileSync(path.join(dir, '20261118-200601_axidps.zevtc'), '');
            fs.writeFileSync(path.join(dir, '20261118-200601.axlog'), '');
            const { paths, binding } = record();
            await new AxilogManager(binding).parseLog(path.join(dir, '20261118-200601_axidps.zevtc'), 'a');
            expect(paths).toEqual([path.join(dir, '20261118-200601.axlog')]);
        });

        it('parses the zevtc when there is no axlog', async () => {
            const dir = mkDir();
            const zevtc = path.join(dir, '20261118-200601_axidps.zevtc');
            fs.writeFileSync(zevtc, '');
            const { paths, binding } = record();
            await new AxilogManager(binding).parseLog(zevtc, 'a');
            expect(paths).toEqual([zevtc]);
        });

        it('falls back to the zevtc when the axlog parse throws', async () => {
            const dir = mkDir();
            const zevtc = path.join(dir, '20261118-200601_axidps.zevtc');
            fs.writeFileSync(zevtc, '');
            fs.writeFileSync(path.join(dir, '20261118-200601.axlog'), '');
            const { paths, binding } = record((p) => p.endsWith('.axlog'));
            const progress: string[] = [];
            const mgr = new AxilogManager(binding);
            mgr.setParseProgressCallback((l) => progress.push(l));
            const result: any = await mgr.parseLog(zevtc, 'log-9');
            expect(paths).toEqual([path.join(dir, '20261118-200601.axlog'), zevtc]);
            expect(result.zone).toBe('FromZevtc');
            expect(progress.join('')).toContain('[axilog] .axlog parse failed for log-9, parsed the .zevtc instead: bad axlog');
        });
    });

    it('stores the options axidps stores', () => {
        expect(mapParserSettingsToAxilogOptions(DEFAULT_PARSER_SETTINGS)).toEqual({
            replay: true,
            skillDamage: true,
            timeseries: true,
            rotation: true,
            modifiers: true,
        });
    });

    it('round-trips settings', () => {
        const mgr = new AxilogManager(null);
        mgr.setSettings({ ...DEFAULT_PARSER_SETTINGS, parseCombatReplay: true });
        expect(mgr.getSettings().parseCombatReplay).toBe(true);
    });
});

// ─── Real-parse integration ───────────────────────────────────────────────────

// The native binding resolves per-platform via optionalDependencies; skip
// rather than fail on a platform npm has no prebuilt binary for.
let binding: any = null;
try {
    binding = require('@axiapps/axilog');
} catch {
    binding = null;
}

describe('real-parse fixture availability', () => {
    it('resolves the committed anonymized fixture, so the block below is not silently skipped', () => {
        // Follow-up 3 in docs/axilog-cutover-report.md, resolved: the fixture
        // is in-tree behind a narrow .gitignore negation. Without this
        // assertion a deleted or re-ignored fixture would turn the whole
        // integration block into a green no-op.
        expect(fs.existsSync(COMMITTED_FIXTURE)).toBe(true);
        expect(fs.existsSync(FIXTURE)).toBe(true);
    });
});

describe.runIf(binding && fs.existsSync(FIXTURE))('axilog real parse (anonymized WvW fixture)', () => {
    let details: any;

    beforeAll(async () => {
        const mgr = new AxilogManager();
        mgr.setSettings(DEFAULT_PARSER_SETTINGS);
        details = await mgr.parseLog(FIXTURE, 'fixture');
    }, 120_000);

    it('produces native-only details with the header facts projected', () => {
        // Step N: AxiBridge asks axilog for the native report only. The EI
        // document's tests (its player rows, maps and per-target split) went
        // with it; axilog's own tests cover its EI writer.
        expect(details).toBeTruthy();
        expect(details.error).toBeUndefined();
        expect(details.native?.axilog).toBeTruthy();
        expect(details.players).toBeUndefined();
        expect(details.targets).toBeUndefined();
        expect(details.skillMap).toBeUndefined();
        expect(hasUsableFightDetails(details)).toBe(true);
        expect(details.durationMS).toBeGreaterThan(0);
        expect(details.fightName).toMatch(/^Detailed WvW - /);
        expect(typeof details.success).toBe('boolean');
        expect(typeof details.encounterDuration).toBe('string');
        expect(details.timeStart).toBeGreaterThan(0);
    });

    it('carries every block the enabled ParseOptions gate', () => {
        const blocks = details.native.blocks;
        for (const block of ['damage', 'boons', 'defenses', 'support', 'healing', 'rotation', 'replay']) {
            expect(blocks[block], block).toBeTruthy();
        }
        expect(details.native.catalogs?.skills).toBeTruthy();
        expect(details.native.catalogs?.buffs).toBeTruthy();
        // replay: true
        expect(getPositionTracks(details).size).toBeGreaterThan(0);
    });

    it('carries plausible native distToCom/stackDist for every squad player', () => {
        // These come from axilog's in-core pass now, not from a reconstruction
        // over EI's pixel arrays, and they are already world inches — there is
        // no inchToPixel division on this path to get wrong.
        const scalars = getDistanceScalars(details);
        expect(scalars.size).toBeGreaterThan(0);

        const squadIds = squadEntities(details.native).map((e: any) => e.id);
        expect(squadIds.length).toBeGreaterThan(0);

        const measured = squadIds
            .map((id: number) => scalars.get(id))
            .filter((s: any) => s && s.distToCom !== null && s.distToCom >= 0);
        expect(measured.length).toBeGreaterThan(squadIds.length / 2);

        for (const s of measured) {
            // Sane world-inch magnitudes: no NaN, no pixel-scale leakage, and
            // nothing wider than a WvW borderlands map.
            expect(Number.isFinite(s!.distToCom!)).toBe(true);
            expect(s!.distToCom!).toBeLessThan(200000);
            expect(s!.stackDist!).toBeGreaterThanOrEqual(0);
            expect(s!.stackDist!).toBeLessThan(200000);
        }
        // Not every player can be sitting exactly on the tag.
        expect(measured.some((s: any) => s.distToCom > 1)).toBe(true);

        // The bulk of a WvW squad stacks within a few hundred inches of the
        // tag; stragglers are real, so assert the median rather than the max.
        const sorted = measured.map((s: any) => s.distToCom).sort((a: number, b: number) => a - b);
        const median = sorted[Math.floor(sorted.length / 2)];
        expect(median).toBeGreaterThan(0);
        expect(median).toBeLessThan(2000);
    });

    it('survives the stats pruning pipeline in both retention modes', () => {
        const kept = pruneDetailsForStats(details, { keepReplayPositions: true });
        expect(getPositionTracks(kept).size).toBeGreaterThan(0);
        expect(getDistanceScalars(kept).size).toBeGreaterThan(0);

        const coarse = pruneDetailsForStats(details, { keepReplayPositions: false });
        // Coarse mode drops the native sample tracks (284 KB against 6.0 KB of
        // intervals on this fixture)...
        expect(getPositionTracks(coarse).size).toBe(0);
        expect(getArena(coarse)).toBeNull();
        // ...but the scalars survive: they ARE the coarse data this mode exists
        // to keep, and Closest-to-Tag still resolves from them.
        expect(getDistanceScalars(coarse).size).toBeGreaterThan(0);

        // And the source object is untouched — pruning returns a new tree.
        expect(getPositionTracks(details).size).toBeGreaterThan(0);
    });

    it('builds a dashboard summary with a non-degenerate enemy count', () => {
        const summary = buildDashboardSummaryFromDetails(details);
        expect(summary.hasPlayers).toBe(true);
        expect(summary.hasTargets).toBe(true);
        expect(summary.squadCount).toBeGreaterThan(0);
        expect(summary.enemyCount).toBeGreaterThan(0);
        expect(summary.isWin).not.toBeNull();
    });

    it('keeps the enemy roster free of squad-side minions', () => {
        // Squad pets, spirits, banners, conjures and food are not enemies; a
        // down credited against a squad member's own pet would count as an
        // enemy down.
        const enemies = curatedTargetEntities(details);
        expect(enemies.length).toBeGreaterThan(0);
        expect(enemies.every((e: any) => e.role === 'enemy_player')).toBe(true);
    });

    /// Ground markers, from a REAL log rather than a synthetic one.
    ///
    /// I first reported this fixture as having none — it has six, and they
    /// were invisible only because `CBTS_SQUADMARKER` was never decoded. What
    /// they contain happens to exercise every decode rule at once: one arrow,
    /// moved five times, then left in place.
    it('decodes the fixture\'s ground markers into contiguous windows', () => {
        const markers = details.native?.encounter?.ground_markers ?? [];
        expect(markers.length).toBe(6);
        // All one shape, all with art.
        expect(new Set(markers.map((m: any) => m.name))).toEqual(new Set(['arrow']));
        expect(markers.every((m: any) => typeof m.icon === 'string' && m.icon)).toBe(true);

        // A MOVED marker closes the old window where the new one opens, so the
        // windows tile without gaps. A gap would mean a removal was invented;
        // an overlap would mean two arrows existed at once, which the game
        // does not allow.
        for (let i = 1; i < markers.length; i += 1) {
            expect(markers[i].start_ms, `window ${i} must abut window ${i - 1}`)
                .toBe(markers[i - 1].end_ms);
        }
        // Only the last is still placed at log end; every other one closed.
        expect(markers[markers.length - 1].end_ms).toBeUndefined();
        expect(markers.slice(0, -1).every((m: any) => typeof m.end_ms === 'number')).toBe(true);
    });

});

describe('native carry-set at the seam', () => {
    const fakeBinding = (native: any) => ({
        parseFileEi: () => ({ players: [], durationMS: 1000 }),
        parseFile: () => native,
    });

    it('attaches the pruned native report as details.native', async () => {
        const mgr = new AxilogManager(fakeBinding({
            axilog: { schema: '1.0' },
            encounter: { map: 'Green Alpine Borderlands' },
            entities: [],
            coverage: {},
            blocks: { replay: { tracks: [1, 2, 3] }, damage: { by_entity: {} } },
        }) as any);
        const details: any = await mgr.parseLog(FIXTURE, 'log-1');
        expect(details.native.encounter.map).toBe('Green Alpine Borderlands');
        // The whitelist carries `blocks.replay` (unit 3) and `blocks.damage`
        // (unit 4) — and ONLY blocks a migrated reader needs. `blocks`
        // wholesale is 2.4 MB; a silent widening here would be a 100x
        // payload regression in report.json. This fake binding's `blocks`
        // has no `boons`/`series`/`contribution`, so those stay absent even
        // though they are in `CARRIED_PATHS` — there's nothing to carry.
        expect(details.native.blocks.replay.tracks).toEqual([1, 2, 3]);
        expect(Object.keys(details.native.blocks).sort()).toEqual(['damage', 'replay']);
    });

    it('leaves details.native absent when the native parse throws', async () => {
        const binding: any = {
            parseFileEi: () => ({ players: [] }),
            parseFile: () => { throw new Error('native boom'); },
        };
        const details: any = await new AxilogManager(binding).parseLog(FIXTURE, 'log-1');
        // Absent, NOT null and NOT {}: readers must be able to tell
        // "no native data" from "native data that is empty".
        expect('native' in details).toBe(false);
        expect(details.players).toEqual([]);
    });

    it('leaves details.native absent when the binding has no parseFile', async () => {
        const details: any = await new AxilogManager({ parseFileEi: () => ({ players: [] }) } as any)
            .parseLog(FIXTURE, 'log-1');
        expect('native' in details).toBe(false);
    });
});
