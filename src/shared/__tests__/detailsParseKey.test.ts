import { describe, expect, it } from 'vitest';
import { DETAILS_PARSE_KEY_FIELD, readDetailsParseKey, stampDetailsParseKey } from '../detailsParseKey';

describe('detailsParseKey', () => {
    it('stamps and reads back a parse key', () => {
        const d: any = { players: [] };
        expect(stampDetailsParseKey(d, 'axilog=1.2.3;schema=2')).toBe(d);
        expect(readDetailsParseKey(d)).toBe('axilog=1.2.3;schema=2');
    });

    it('leaves details unstamped for a missing key', () => {
        const d: any = {};
        stampDetailsParseKey(d, null);
        stampDetailsParseKey(d, '');
        stampDetailsParseKey(d, undefined);
        expect(DETAILS_PARSE_KEY_FIELD in d).toBe(false);
        expect(readDetailsParseKey(d)).toBeNull();
    });

    it('tolerates non-object details', () => {
        expect(stampDetailsParseKey(null, 'k')).toBeNull();
        expect(readDetailsParseKey(null)).toBeNull();
        expect(readDetailsParseKey('x')).toBeNull();
    });
});
