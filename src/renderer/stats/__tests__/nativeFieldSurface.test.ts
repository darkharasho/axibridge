/**
 * Fails when a field AxiBridge reads from axilog's native report disappears
 * or is renamed.
 *
 * A missing field never throws here: the readers fall back to 0 or empty,
 * and the stat quietly goes blank (units 4 and 5b shipped that way). So this
 * test watches the reads instead of the values. It parses the shared
 * anonymized fixture through the installed `@axiapps/axilog` exactly as the
 * app does, wraps the native report in a recorder, runs the whole stats
 * computation, and lists every read of a key that is not there.
 *
 * A missing read is fine in two cases:
 * - it looks up an id (entity, skill, buff) that has no row, which is a
 *   normal miss, not a field;
 * - axilog's published types declare that field optional (`name?:`), so it is
 *   left out when there is nothing to report.
 * Any other missing read is a field axilog does not declare at all: renamed
 * or removed. That fails, naming the path.
 *
 * Paths are normalized: array positions become `[]` and numeric map keys
 * (entity ids, skill ids) become `*`.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseDetailsWithNative } from '../../../main/axilogDetailsParse';
import { mapParserSettingsToAxilogOptions } from '../../../main/axilogParser';
import { DEFAULT_PARSER_SETTINGS } from '../../../main/parserSettings';
import { pruneDetailsForStats } from '../../../main/detailsProcessing';
import { computeStatsSync } from '../incrementalAggregation';

let binding: any = null;
try {
    binding = require('@axiapps/axilog');
} catch {
    binding = null;
}

const FIXTURE = path.resolve(__dirname, '../../../../test-fixtures/axilog/wvw-small.anon.zevtc');
const runnable = typeof binding?.parse === 'function' && fs.existsSync(FIXTURE);

/** Every field name axilog's published types declare optional. */
const optionalFields = (): Set<string> => {
    const dir = path.dirname(require.resolve('@axiapps/axilog/package.json'));
    const names = new Set<string>();
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.d.ts'))) {
        const text = fs.readFileSync(path.join(dir, file), 'utf8');
        for (const m of text.matchAll(/^\s+([A-Za-z_]\w*)\?:/gm)) names.add(m[1]);
    }
    return names;
};

const IGNORED_PROPS = new Set(['then', 'toJSON', 'constructor', 'length', 'prototype', '$$typeof', 'nodeType', 'asymmetricMatch']);

const segment = (key: string, parentIsArray: boolean): string => {
    if (parentIsArray && /^\d+$/.test(key)) return '[]';
    if (/^-?\d+$/.test(key)) return '*';
    return key;
};

/** Wrap `value` so every read of an absent key on it (or below it) is recorded. */
const record = (value: any, at: string, missing: Set<string>, cache = new WeakMap<object, any>()): any => {
    if (value === null || typeof value !== 'object') return value;
    const known = cache.get(value);
    if (known) return known;
    const isArray = Array.isArray(value);
    const proxy = new Proxy(value, {
        get(target, prop, receiver) {
            const out = Reflect.get(target, prop, receiver);
            if (typeof prop !== 'string' || IGNORED_PROPS.has(prop)) return out;
            if (isArray && !/^\d+$/.test(prop)) return out; // methods
            const next = isArray ? `${at}${segment(prop, true)}` : `${at}.${segment(prop, false)}`;
            if (!(prop in target)) {
                // Probing past the end of an array is bounds-checking, not a field.
                if (!isArray) missing.add(next);
                return out;
            }
            return record(out, next, missing, cache);
        },
    });
    cache.set(value, proxy);
    return proxy;
};

/** Missing reads of `details.native` while the stats run over the fixture. */
const missingReads = (): Set<string> => {
    const options = mapParserSettingsToAxilogOptions(DEFAULT_PARSER_SETTINGS);
    const parsed = parseDetailsWithNative(binding, FIXTURE, options);
    expect(parsed.nativeError).toBeNull();
    const details = pruneDetailsForStats(parsed.details);
    expect(details.native).toBeDefined();
    const missing = new Set<string>();
    details.native = record(details.native, 'native', missing);
    computeStatsSync({ logs: [{ id: 'fixture', filePath: FIXTURE, details }] });
    return missing;
};

describe.skipIf(!runnable)('native field surface (installed axilog, shared fixture)', () => {
    it('reads no field axilog does not declare', () => {
        const optional = optionalFields();
        // The parse must expose a decent number of optional fields, or the
        // type file moved and this test would pass on nothing.
        expect(optional.size).toBeGreaterThan(50);
        const missing = missingReads();
        expect(missing.size).toBeGreaterThan(0);
        const undeclared = [...missing]
            .filter((p) => !p.endsWith('*'))
            .filter((p) => !optional.has(p.slice(p.lastIndexOf('.') + 1)))
            .sort();
        expect(undeclared).toEqual([]);
    }, 120_000);

    it('catches a renamed field', () => {
        // Prove the recorder works: drop a field the stats code reads and
        // check its path shows up as missing.
        const options = mapParserSettingsToAxilogOptions(DEFAULT_PARSER_SETTINGS);
        const parsed = parseDetailsWithNative(binding, FIXTURE, options);
        const details = pruneDetailsForStats(parsed.details);
        for (const entity of details.native.entities ?? []) {
            entity.renamed_role = entity.role;
            delete entity.role;
        }
        const missing = new Set<string>();
        details.native = record(details.native, 'native', missing);
        computeStatsSync({ logs: [{ id: 'fixture', filePath: FIXTURE, details }] });
        expect(missing.has('native.entities[].role')).toBe(true);
        expect(optionalFields().has('role')).toBe(false);
    }, 120_000);
});
