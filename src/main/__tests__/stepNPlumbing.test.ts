/**
 * Step N (app plumbing): the main-process helpers that list, count and gate a
 * parsed log answer the same from axilog's native report alone as from the EI
 * copy. The native side is the details as they will look once axilog stops
 * emitting that copy: `native` plus the header facts the parse projects from
 * it. The EI side is the details without `native`, which is also exactly what
 * an imported EI JSON file looks like. The corpus oracle runs the same
 * comparison over every real fight (scripts/corpus-oracle/checks/stepN.ts).
 * Frame-cache eligibility is a renderer module and is tested beside it
 * (frameCache/__tests__/frameKey.test.ts).
 */
import { describe, it, expect } from 'vitest';
import * as path from 'path';
import * as axilog from '@axiapps/axilog';
import { parseDetailsWithNative } from '../axilogDetailsParse';
import { applyEiCompatShims, applyNativeHeaderFacts, mapParserSettingsToAxilogOptions } from '../axilogParser';
import { DEFAULT_PARSER_SETTINGS } from '../parserSettings';
import {
    buildDashboardSummaryFromDetails, buildManifestEntry, getDetailsPlayerCount, hasUsableFightDetails,
} from '../detailsProcessing';
import { recorderIdentities } from '../access';

const FIXTURE = path.resolve(__dirname, '../../../test-fixtures/axilog/wvw-small.anon.zevtc');

const parsed = () => {
    const options = mapParserSettingsToAxilogOptions(DEFAULT_PARSER_SETTINGS);
    // The parse returns native alone now; the EI side comes from axilog's EI
    // writer directly, shimmed the way an EI-shaped parse used to be.
    const { details: nativeOnly } = parseDetailsWithNative(axilog as any, FIXTURE, options);
    applyEiCompatShims(nativeOnly, FIXTURE);
    const eiOnly = applyEiCompatShims((axilog as any).parseFileEi(FIXTURE, options), FIXTURE);
    return { eiOnly, nativeOnly };
};

describe('Step N plumbing on the fixture: native alone matches the EI copy', () => {
    const { eiOnly, nativeOnly } = parsed();

    it('native-only details carry no EI roster', () => {
        expect(nativeOnly.players).toBeUndefined();
        expect(nativeOnly.targets).toBeUndefined();
    });

    it('dashboard summary', () => {
        const summary = buildDashboardSummaryFromDetails(nativeOnly);
        expect(summary).toEqual(buildDashboardSummaryFromDetails(eiOnly));
        expect(summary.hasPlayers).toBe(true);
        expect(summary.squadCount).toBeGreaterThan(0);
    });

    it('manifest entry', () => {
        // The EI document has no fight times of its own (the shim used to
        // project them from the native report riding alongside), so times are
        // asserted on the native side only.
        const pick = (e: any) => {
            const { id: _id, timeStart: _t, timeStartStd: _s, uploadTime: _u, ...rest } = e;
            return rest;
        };
        const native = buildManifestEntry(nativeOnly, 'f', 0);
        expect(pick(native)).toEqual(pick(buildManifestEntry(eiOnly, 'f', 0)));
        expect(native.timeStart).toBeGreaterThan(0);
        expect(native.uploadTime).toBe(native.timeStart);
    });

    it('usable gate, player count and recorder', () => {
        expect(hasUsableFightDetails(nativeOnly)).toBe(true);
        expect(getDetailsPlayerCount(nativeOnly)).toBe(getDetailsPlayerCount(eiOnly));
        expect(recorderIdentities(nativeOnly)).toEqual(recorderIdentities(eiOnly));
    });
});

describe('applyNativeHeaderFacts', () => {
    it('fills fightName, durationMS and success from the encounter when the EI copy is absent', () => {
        const details = applyNativeHeaderFacts({ native: { encounter: { kind: 'wvw', map: 'Eternal Battlegrounds', duration_ms: 61_000 } } });
        expect(details.fightName).toBe('Detailed WvW - Eternal Battlegrounds');
        expect(details.durationMS).toBe(61_000);
        // axilog's EI writer: `encounter.success.unwrap_or(true)`.
        expect(details.success).toBe(true);
    });

    it('keeps a PvE failure and names the encounter', () => {
        const details = applyNativeHeaderFacts({ native: { encounter: { kind: 'pve', encounter_name: 'Vale Guardian', map: '', duration_ms: 5_000, success: false } } });
        expect(details.fightName).toBe('Vale Guardian');
        expect(details.success).toBe(false);
    });

    it('names Obsidian Sanctum from its map id on an older log', () => {
        const details = applyNativeHeaderFacts({ native: { encounter: { kind: 'wvw', map: 'World vs World', map_id: 899, duration_ms: 1_000 } } });
        expect(details.fightName).toBe('Detailed WvW - Obsidian Sanctum');
    });

    it('never overwrites what the EI copy supplied', () => {
        const details = applyNativeHeaderFacts({
            fightName: 'EI name', durationMS: 7, success: false,
            native: { encounter: { kind: 'wvw', map: 'Eternal Battlegrounds', duration_ms: 61_000 } },
        });
        expect(details).toMatchObject({ fightName: 'EI name', durationMS: 7, success: false });
    });

    it('leaves a payload with no native encounter alone', () => {
        expect(applyNativeHeaderFacts({ players: [] })).toEqual({ players: [] });
    });
});

describe('recorderIdentities on native entities', () => {
    it('reads the recorder from squad and pug entities, not enemies', () => {
        const native = {
            encounter: { recorded_by: 'Me' },
            entities: [
                { id: 1, role: 'enemy_player', character: 'Me', account: 'Enemy.1111' },
                { id: 2, role: 'friendly_player', character: 'Me', account: 'Mine.2222' },
            ],
        };
        expect(recorderIdentities({ native } as any)).toEqual([{ kind: 'gw2_account', value: 'Mine.2222' }]);
    });
});
