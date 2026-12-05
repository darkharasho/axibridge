import { describe, expect, it } from 'vitest';
import { sanitizeWvwLabel } from '../mapUtils';

describe('sanitizeWvwLabel', () => {
    it.each([
        ['Detailed WvW - Eternal Battlegrounds', 'Eternal Battlegrounds'],
        ['World vs World - Obsidian Sanctum', 'Obsidian Sanctum'],
        ['WvW - Red Desert Borderlands', 'Red Desert Borderlands'],
        ['detailed wvw-Green Alpine Borderlands ', 'Green Alpine Borderlands'],
        ['Edge of the Mists', 'Edge of the Mists'],
    ])('%s -> %s', (input, expected) => {
        expect(sanitizeWvwLabel(input)).toBe(expected);
    });

    it('returns an empty string for missing labels', () => {
        expect(sanitizeWvwLabel(undefined)).toBe('');
        expect(sanitizeWvwLabel(null)).toBe('');
    });
});
