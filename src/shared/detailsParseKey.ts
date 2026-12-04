/**
 * The parse key a fight's details were produced under, carried on the details
 * object itself so anything that only sees the details (the renderer, a frame
 * cache key) knows which parse they came from.
 */
export const DETAILS_PARSE_KEY_FIELD = 'axibridgeParseKey';

/**
 * Record `parseKey` on `details`. A non-object `details` or a missing/empty
 * key leaves `details` untouched. Returns `details` for chaining.
 */
export const stampDetailsParseKey = <T>(details: T, parseKey: string | null | undefined): T => {
    if (details && typeof details === 'object' && typeof parseKey === 'string' && parseKey) {
        (details as Record<string, unknown>)[DETAILS_PARSE_KEY_FIELD] = parseKey;
    }
    return details;
};

/** The parse key stamped on `details`, or null when it has none. */
export const readDetailsParseKey = (details: unknown): string | null => {
    if (!details || typeof details !== 'object') return null;
    const value = (details as Record<string, unknown>)[DETAILS_PARSE_KEY_FIELD];
    return typeof value === 'string' && value ? value : null;
};
