import { createConcurrencyLimiter } from './concurrencyLimiter';

/**
 * Keeps an in-memory manifest and persists it after every update. Updates run
 * one at a time, so concurrent callers never overlap their writes (which could
 * leave truncated JSON) and each update applies to the latest state. Failures
 * are logged, never thrown.
 */
export function createManifestUpdater<E extends { filePath: string }>(opts: {
    buildEntry: (details: any, filePath: string, index: number) => E;
    write: (entries: E[]) => Promise<void>;
}): (details: any, filePath: string) => Promise<void> {
    const entries: E[] = [];
    const limiter = createConcurrencyLimiter(1);
    return (details, filePath) =>
        limiter.run(async () => {
            try {
                const entry = opts.buildEntry(details, filePath, entries.length);
                const existingIndex = entries.findIndex((item) => item.filePath === filePath);
                if (existingIndex >= 0) {
                    entries[existingIndex] = { ...entries[existingIndex], ...entry };
                } else {
                    entries.push(entry);
                }
                await opts.write(entries);
            } catch (err: any) {
                console.warn('[Main] Failed to update global manifest:', err?.message || err);
            }
        });
}
