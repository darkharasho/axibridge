import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    writeFrame, readFrame, frameIdbKey, listFrameIdbKeys, sweepFrames, deleteFramesFor, detailsKeyOfFrameIdbKey,
} from '../FrameStore';

const store = new Map<string, any>();
const mocks = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), del: vi.fn(), keys: vi.fn() }));
vi.mock('idb-keyval', () => mocks);

const install = (): void => {
    mocks.get.mockReset().mockImplementation(async (key: string) => (store.has(key) ? structuredClone(store.get(key)) : undefined));
    mocks.set.mockReset().mockImplementation(async (key: string, value: any) => { store.set(key, structuredClone(value)); });
    mocks.del.mockReset().mockImplementation(async (key: string) => { store.delete(key); });
    mocks.keys.mockReset().mockImplementation(async () => [...store.keys()]);
};

describe('FrameStore', () => {
    beforeEach(() => {
        store.clear();
        install();
    });

    it('round-trips a Map/Set-bearing state by structured clone', async () => {
        expect(await writeFrame('log-1', 'M', { m: new Map([['a', 1]]), s: new Set(['x']) })).toBe(true);
        const got: any = await readFrame(frameIdbKey('log-1', 'M'), 'M');
        expect(got.m).toBeInstanceOf(Map);
        expect(got.s).toBeInstanceOf(Set);
        expect(got.m.get('a')).toBe(1);
    });

    it('returns null when the stored key material differs', async () => {
        await writeFrame('log-1', 'M', { a: 1 });
        expect(await readFrame(frameIdbKey('log-1', 'M'), 'other')).toBeNull();
    });

    it('returns null for a missing entry and when the store throws', async () => {
        expect(await readFrame('frame:x:y', 'M')).toBeNull();
        mocks.get.mockRejectedValue(new Error('boom'));
        expect(await readFrame(frameIdbKey('log-1', 'M'), 'M')).toBeNull();
    });

    it('keeps one frame per details key', async () => {
        await writeFrame('log-1', 'M1', { a: 1 });
        await writeFrame('log-1', 'M2', { a: 2 });
        expect(await listFrameIdbKeys()).toEqual(new Set([frameIdbKey('log-1', 'M2')]));
    });

    it('parses the details key out of an idb key, including colons in it', () => {
        expect(detailsKeyOfFrameIdbKey(frameIdbKey('log-1', 'M'))).toBe('log-1');
        expect(detailsKeyOfFrameIdbKey(frameIdbKey('C:/logs/a.zevtc', 'M'))).toBe('C:/logs/a.zevtc');
        expect(detailsKeyOfFrameIdbKey('details:abc')).toBeNull();
    });

    it('ignores non-frame keys when listing', async () => {
        store.set('details:log-1', {});
        await writeFrame('log-1', 'M', { a: 1 });
        expect((await listFrameIdbKeys()).size).toBe(1);
    });

    it('deleteFramesFor removes only that details key', async () => {
        await writeFrame('a', 'M', {});
        await writeFrame('b', 'M', {});
        expect(await deleteFramesFor('a')).toBe(1);
        expect(await listFrameIdbKeys()).toEqual(new Set([frameIdbKey('b', 'M')]));
    });

    it('sweepFrames deletes frames whose details key is not live', async () => {
        await writeFrame('a', 'M', {});
        await writeFrame('b', 'M', {});
        expect(await sweepFrames(new Set(['a']))).toBe(1);
        expect(await listFrameIdbKeys()).toEqual(new Set([frameIdbKey('a', 'M')]));
    });

    it('writeFrame resolves false when the store rejects', async () => {
        mocks.set.mockRejectedValue(new Error('quota'));
        await expect(writeFrame('a', 'M', {})).resolves.toBe(false);
    });
});
