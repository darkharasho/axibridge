import { get as idbGet, set as idbSet, del as idbDel, keys as idbKeys } from 'idb-keyval';

import { digestString } from '../stats/slice/sliceSettingsHash';
import type { FrameState } from '../stats/slice/sliceTypes';

export const FRAME_IDB_PREFIX = 'frame:';

type FrameEntry = { keyMaterial: string; state: FrameState; storedAt: number };

export const frameIdbKey = (detailsKey: string, keyMaterial: string): string =>
    `${FRAME_IDB_PREFIX}${digestString(keyMaterial)}:${detailsKey}`;

/** The details key inside a frame IndexedDB key: the text after the second
 *  colon (the details key itself may contain colons, the digest never does). */
export const detailsKeyOfFrameIdbKey = (idbKey: string): string | null => {
    if (!idbKey.startsWith(FRAME_IDB_PREFIX)) return null;
    const second = idbKey.indexOf(':', FRAME_IDB_PREFIX.length);
    return second === -1 ? null : idbKey.slice(second + 1);
};

export async function listFrameIdbKeys(): Promise<Set<string>> {
    try {
        const all = await idbKeys();
        return new Set(all.filter((k): k is string => typeof k === 'string' && k.startsWith(FRAME_IDB_PREFIX)));
    } catch {
        return new Set();
    }
}

/** The stored frame, or null for a missing entry, a different key material
 *  (a digest collision or a stale entry) or any storage error. */
export async function readFrame(idbKey: string, keyMaterial: string): Promise<FrameState | null> {
    try {
        const entry = await idbGet<FrameEntry>(idbKey);
        if (!entry || entry.keyMaterial !== keyMaterial || !entry.state) return null;
        return entry.state;
    } catch {
        return null;
    }
}

async function deleteKeys(idbKeysToDelete: Iterable<string>): Promise<number> {
    let deleted = 0;
    await Promise.all([...idbKeysToDelete].map(async (k) => {
        try {
            await idbDel(k);
            deleted++;
        } catch {
            // skip: one failed delete must not stop the rest
        }
    }));
    return deleted;
}

/** Stores the frame as the only one for `detailsKey`. Never rejects. */
export async function writeFrame(detailsKey: string, keyMaterial: string, state: FrameState): Promise<boolean> {
    try {
        const key = frameIdbKey(detailsKey, keyMaterial);
        const stale = [...(await listFrameIdbKeys())].filter((k) => k !== key && detailsKeyOfFrameIdbKey(k) === detailsKey);
        await deleteKeys(stale);
        await idbSet(key, { keyMaterial, state, storedAt: Date.now() } satisfies FrameEntry);
        return true;
    } catch {
        return false;
    }
}

export async function deleteFramesFor(detailsKey: string): Promise<number> {
    try {
        const mine = [...(await listFrameIdbKeys())].filter((k) => detailsKeyOfFrameIdbKey(k) === detailsKey);
        return await deleteKeys(mine);
    } catch {
        return 0;
    }
}

/** Deletes frames whose details key is not in `liveDetailsKeys`. */
export async function sweepFrames(liveDetailsKeys: ReadonlySet<string>): Promise<number> {
    try {
        const dead = [...(await listFrameIdbKeys())].filter((k) => {
            const id = detailsKeyOfFrameIdbKey(k);
            return id === null || !liveDetailsKeys.has(id);
        });
        return await deleteKeys(dead);
    } catch {
        return 0;
    }
}
