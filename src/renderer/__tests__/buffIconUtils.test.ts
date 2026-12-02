import { describe, expect, it } from 'vitest';
import { resolveBuffIcon } from '../buffIconUtils';

describe('resolveBuffIcon', () => {
    it('resolves by id (numeric, string, b-prefixed)', () => {
        expect(resolveBuffIcon({ id: 740 })).toMatch(/^data:image\/svg\+xml;base64,/);
        expect(resolveBuffIcon({ id: 'b740' })).toBe(resolveBuffIcon({ id: '740' }));
        expect(resolveBuffIcon({ id: 736 })).toBeTruthy();
    });
    it('falls back to name aliases', () => {
        expect(resolveBuffIcon({ name: 'Chill' })).toBe(resolveBuffIcon({ id: 722 }));
        expect(resolveBuffIcon({ name: 'Immobilize' })).toBe(resolveBuffIcon({ id: 727 }));
    });
    it('returns the original icon for unknown buffs', () => {
        expect(resolveBuffIcon({ id: 1, name: 'Mystery' }, 'https://x/y.png')).toBe('https://x/y.png');
        expect(resolveBuffIcon({ id: 1 })).toBeUndefined();
    });
    it('covers all 26 ids', () => {
        const ids = [740,725,1187,30328,717,718,726,743,1122,719,26980,873,736,737,861,723,19426,720,722,721,791,727,26766,27705,738,742];
        const urls = new Set(ids.map((id) => resolveBuffIcon({ id })));
        expect(urls.size).toBe(26);
        expect(urls.has(undefined)).toBe(false);
    });
});
