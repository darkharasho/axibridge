/**
 * A fight parsed through its paired axidps `.axlog` must give the same details
 * as a fresh `.zevtc` parse. Only the fields that say where the parse came
 * from may differ.
 *
 * What each case proves:
 * - `defaults`: the fixture's stored results (RSLT) were made with default
 *   options, so this call is a stored-results hit. A separate test pins that
 *   by speed (see below).
 * - `timelines and modifiers off`: the options differ from the ones stamped in
 *   RSLT, so this is a miss by construction. It proves parsing the `.axlog`'s
 *   events equals parsing the `.zevtc`, not stored results.
 *
 * The binding exposes no field that says "served from RSLT" (`generated_from`
 * and `input_format` are present on a hit and a miss alike, and `axilog.version`
 * is the same build here), so the hit is pinned by timing: the same bytes under
 * a different file name cannot match RSLT (the name is part of the match) and
 * must be re-analyzed, which takes a multiple of the time of a hit.
 *
 * Skips while the installed `@axiapps/axilog` is older than 1.20.0 or has no
 * `parse`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AxilogManager, mapParserSettingsToAxilogOptions } from '../axilogParser';
import { pairedAxlogPath } from '../axlogPair';
import { DEFAULT_PARSER_SETTINGS } from '../parserSettings';
import { CARRIED_BLOCK_PATHS } from '../nativeCarrySet';

let binding: any = null;
let version = '0.0.0';
try {
    binding = require('@axiapps/axilog');
    version = require('@axiapps/axilog/package.json').version ?? version;
} catch {
    binding = null;
}
const atLeast = (have: string, want: string): boolean => {
    const a = have.split('.').map((n) => parseInt(n, 10) || 0);
    const b = want.split('.').map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < 3; i++) {
        if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
    }
    return true;
};
const supported = typeof binding?.parse === 'function' && atLeast(version, '1.20.0');

const REPO_ROOT = path.resolve(__dirname, '../../..');
const FIXTURE_DIR = path.join(REPO_ROOT, 'test-fixtures/axilog');
const ZEVTC = path.join(FIXTURE_DIR, 'wvw-small.anon.zevtc');
const AXLOG = path.join(FIXTURE_DIR, 'wvw-small.anon.axlog');

const DEFAULT_OPTIONS = mapParserSettingsToAxilogOptions(DEFAULT_PARSER_SETTINGS);
// The exact call shape `parseDetailsWithNative` uses. A blocks path axilog
// rejects would turn every stored hit into a silent miss, so time this shape.
const APP_CALL_OPTIONS = {
    ...DEFAULT_OPTIONS,
    outputs: ['ei', 'native'],
    blocks: [...CARRIED_BLOCK_PATHS],
    raw: true,
};
const SETTINGS = {
    defaults: { ...DEFAULT_PARSER_SETTINGS },
    'timelines and modifiers off': { ...DEFAULT_PARSER_SETTINGS, rawTimelineArrays: false, computeDamageModifiers: false },
};

/** First few paths where `a` and `b` differ, for a readable failure. */
const diffPaths = (a: any, b: any, at = '$', out: string[] = []): string[] => {
    if (out.length >= 5) return out;
    if (Object.is(a, b)) return out;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) {
        out.push(`${at}: ${JSON.stringify(a)?.slice(0, 80)} !== ${JSON.stringify(b)?.slice(0, 80)}`);
        return out;
    }
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.join() !== keysB.join()) out.push(`${at}: keys [${keysA}] !== [${keysB}]`);
    for (const key of keysA) if (key in b) diffPaths(a[key], b[key], `${at}.${key}`, out);
    return out;
};

describe.skipIf(!supported)('paired .axlog equals a fresh .zevtc parse (real addon)', () => {
    let root = '';
    let paired = '';
    let alone = '';

    beforeAll(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'axlog-stored-'));
        const dirA = path.join(root, 'a');
        const dirB = path.join(root, 'b');
        fs.mkdirSync(dirA);
        fs.mkdirSync(dirB);
        // axidps pairing: `<stem>_axidps.zevtc` beside `<stem>.axlog`.
        paired = path.join(dirA, 'wvw-small.anon_axidps.zevtc');
        fs.copyFileSync(ZEVTC, paired);
        fs.copyFileSync(AXLOG, path.join(dirA, 'wvw-small.anon.axlog'));
        alone = path.join(dirB, 'wvw-small.anon_axidps.zevtc');
        fs.copyFileSync(ZEVTC, alone);
    });
    afterAll(() => {
        if (root) fs.rmSync(root, { recursive: true, force: true });
    });

    it('serves default-option results from RSLT instead of re-analyzing', () => {
        // Same bytes, a name RSLT was not stored under: a guaranteed miss.
        const renamed = path.join(root, 'renamed.axlog');
        fs.copyFileSync(AXLOG, renamed);
        const hitPath = path.join(path.dirname(paired), 'wvw-small.anon.axlog');
        const best = (file: string): number => {
            let min = Infinity;
            for (let i = 0; i < 5; i++) {
                const t = process.hrtime.bigint();
                binding.parse(file, APP_CALL_OPTIONS);
                min = Math.min(min, Number(process.hrtime.bigint() - t) / 1e6);
            }
            return min;
        };
        binding.parse(hitPath, APP_CALL_OPTIONS); // warm up
        const hit = best(hitPath);
        const miss = best(renamed);
        // Measured about 80 ms vs 235 ms; leave room for a noisy machine.
        expect(hit, `hit ${hit.toFixed(0)} ms vs miss ${miss.toFixed(0)} ms`).toBeLessThan(miss * 0.65);
    }, 120_000);

    for (const [label, settings] of Object.entries(SETTINGS)) {
        it(`gives the same details (${label}: ${label === 'defaults' ? 'stored-results hit' : '.axlog event parse, no RSLT hit'})`, async () => {
            // The temp layout must really be one the app pairs.
            expect(pairedAxlogPath(paired)).not.toBeNull();
            expect(pairedAxlogPath(alone)).toBeNull();

            const run = async (log: string) => {
                const messages: string[] = [];
                const mgr = new AxilogManager(binding);
                mgr.setSettings(settings);
                mgr.setParseProgressCallback((m: string) => { messages.push(m); });
                const details: any = await mgr.parseLog(log, 'fight');
                return { details, messages };
            };
            const a = await run(paired);
            const b = await run(alone);
            // A silent fallback to the .zevtc would compare the .zevtc to itself.
            expect(a.messages.join('')).not.toContain('.axlog parse failed');

            const na = a.details.native?.axilog;
            const nb = b.details.native?.axilog;
            expect(na).toBeDefined();
            expect(nb).toBeDefined();
            // The two runs really did read different inputs.
            expect(na.input_format).not.toEqual(nb.input_format);
            for (const meta of [na, nb]) {
                delete meta.generated_from;
                delete meta.input_format;
                // A stored hit carries the version of the axilog that wrote it.
                delete meta.version;
            }

            const same = JSON.stringify(a.details) === JSON.stringify(b.details);
            expect(same ? [] : diffPaths(a.details, b.details)).toEqual([]);
            expect(a.details).toEqual(b.details);
        }, 120_000);
    }
});
