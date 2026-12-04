// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { bulkProcessConcurrency, defaultParseConcurrency, resolveParseConcurrency } from '../parseConcurrency';

describe('parseConcurrency', () => {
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
});
