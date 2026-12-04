import type { DetailsCache, DurableDetailsEntry } from '../../cache/DetailsCache';
import { frameIdbKey, listFrameIdbKeys } from '../../cache/FrameStore';
import { buildFrameKeyMaterial, frameDetailsKey, getFrameAppVersion } from './frameKey';

/** What the stream needs to decide, per log and without reading its details,
 *  whether a stored frame can stand in for it. */
export interface FrameLookup {
    entries: Map<string, DurableDetailsEntry>;
    frameKeys: Set<string>;
    settingsHash: string;
    appVersion: string;
}

export interface FrameHit {
    idbKey: string;
    keyMaterial: string;
    hasAxilog: boolean;
}

/** Null when frames can't be used: the cache has no manifest reader, the app
 *  version is unknown, or either read fails. */
export async function loadFrameLookup(
    detailsCache: DetailsCache | null | undefined,
    settingsHash: string
): Promise<FrameLookup | null> {
    if (!detailsCache || typeof detailsCache.durableEntries !== 'function') return null;
    try {
        const appVersion = await getFrameAppVersion();
        if (!appVersion) return null;
        const [entries, frameKeys] = await Promise.all([
            detailsCache.durableEntries(),
            listFrameIdbKeys(),
        ]);
        return { entries, frameKeys, settingsHash, appVersion };
    } catch {
        return null;
    }
}

/** A hit needs a manifest entry with a parse key, a file path, a stored frame
 *  under the key those produce, and a key the worker hasn't rejected. */
export function resolveFrameHit(log: any, lookup: FrameLookup, rejected: ReadonlySet<string>): FrameHit | null {
    const detailsKey = frameDetailsKey(log);
    if (!detailsKey) return null;
    const entry = lookup.entries.get(detailsKey);
    if (!entry?.parseKey) return null;
    if (typeof log?.filePath !== 'string' || !log.filePath) return null;
    const keyMaterial = buildFrameKeyMaterial({
        parseKey: entry.parseKey,
        filePath: log.filePath,
        settingsHash: lookup.settingsHash,
        appVersion: lookup.appVersion,
        dashboardSummary: log?.dashboardSummary,
    });
    const idbKey = frameIdbKey(detailsKey, keyMaterial);
    if (!lookup.frameKeys.has(idbKey) || rejected.has(idbKey)) return null;
    return { idbKey, keyMaterial, hasAxilog: entry.hasAxilog };
}
