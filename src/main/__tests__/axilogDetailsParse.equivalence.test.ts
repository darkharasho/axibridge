/**
 * The one-call parse must produce exactly the details the two calls do, on
 * real logs, through the real addon. The details cache key does not record
 * which route ran (see `axilogDetailsParse.ts`), so this is what makes that
 * safe.
 *
 * Skips while the installed `@axiapps/axilog` has no `parse` (1.18.0 and
 * earlier). Logs: the committed anonymized fixture, plus every `.zevtc` in
 * `testdata/` (gitignored, local only) or in `AXILOG_EQUIVALENCE_DIR`.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseDetailsWithNative } from '../axilogDetailsParse';
import { mapParserSettingsToAxilogOptions } from '../axilogParser';
import { DEFAULT_PARSER_SETTINGS } from '../parserSettings';

let binding: any = null;
try {
    binding = require('@axiapps/axilog');
} catch {
    binding = null;
}
const hasParse = typeof binding?.parse === 'function';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const listLogs = (dir: string | undefined): string[] => {
    if (!dir || !fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
        .filter((name) => /\.z?evtc$/i.test(name))
        .sort()
        .map((name) => path.join(dir, name));
};
const LOGS = [
    path.join(REPO_ROOT, 'test-fixtures/axilog/wvw-small.anon.zevtc'),
    ...listLogs(path.join(REPO_ROOT, 'testdata')),
    ...listLogs(process.env.AXILOG_EQUIVALENCE_DIR),
].filter((log) => fs.existsSync(log));

const defaults = mapParserSettingsToAxilogOptions(DEFAULT_PARSER_SETTINGS);
const OPTION_SETS = {
    defaults,
    // The two the user can turn off. Without `timeseries`, `blocks.cc` has no
    // `taken_events`, which the projection and the carry set must agree on.
    'timelines and modifiers off': { ...defaults, timeseries: false, modifiers: false },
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

describe.skipIf(!hasParse)('one-call parse equivalence (real addon)', () => {
    const twoCall = { parseFileEi: binding?.parseFileEi, parseFile: binding?.parseFile };

    for (const log of LOGS) {
        for (const [label, options] of Object.entries(OPTION_SETS)) {
            it(`${path.basename(log)} (${label})`, () => {
                const single = parseDetailsWithNative(binding, log, options);
                // A silent fallback would make this test compare the old path to itself.
                expect(single.singleParseError).toBeNull();
                expect(single.nativeError).toBeNull();
                const old = parseDetailsWithNative(twoCall, log, options);
                expect(old.nativeError).toBeNull();

                expect(single.details.native).toBeDefined();
                const same = JSON.stringify(single.details) === JSON.stringify(old.details);
                expect(same ? [] : diffPaths(single.details, old.details)).toEqual([]);
            }, 120_000);
        }
    }
});
