import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../cache/FrameStore', async (orig) => ({
    ...(await orig<typeof import('../../../cache/FrameStore')>()),
    listFrameIdbKeys: vi.fn(async () => new Set<string>()),
}));
vi.mock('../frameKey', async (orig) => ({
    ...(await orig<typeof import('../frameKey')>()),
    getFrameAppVersion: vi.fn(async () => '1.2.3'),
}));

import { listFrameIdbKeys, frameIdbKey } from '../../../cache/FrameStore';
import { buildFrameKeyMaterial, getFrameAppVersion } from '../frameKey';
import { loadFrameLookup, resolveFrameHit, type FrameLookup } from '../frameLookup';

const material = (parseKey: string, filePath: string, dashboardSummary?: unknown) =>
    buildFrameKeyMaterial({ parseKey, filePath, settingsHash: 'h1', appVersion: '1.2.3', dashboardSummary });

const makeLookup = (frameKeys: string[] = []): FrameLookup => ({
    entries: new Map([['log-1', { parseKey: 'pk', hasAxilog: true }], ['log-2', { parseKey: null, hasAxilog: false }]]),
    frameKeys: new Set(frameKeys),
    settingsHash: 'h1',
    appVersion: '1.2.3',
});

afterEach(() => {
    vi.mocked(getFrameAppVersion).mockResolvedValue('1.2.3');
    vi.mocked(listFrameIdbKeys).mockResolvedValue(new Set());
});

describe('resolveFrameHit', () => {
    const log = { id: 'log-1', filePath: '/logs/a.zevtc' };
    const idbKey = frameIdbKey('log-1', material('pk', '/logs/a.zevtc'));

    it('resolves a hit only when the manifest parse key, filePath and stored key line up', () => {
        const lookup = makeLookup([idbKey]);
        expect(resolveFrameHit(log, lookup, new Set())).toEqual({
            idbKey,
            keyMaterial: material('pk', '/logs/a.zevtc'),
            hasAxilog: true,
        });
        // parse key null in the manifest
        expect(resolveFrameHit({ id: 'log-2', filePath: '/logs/b.zevtc' }, lookup, new Set())).toBeNull();
        // not in the manifest at all
        expect(resolveFrameHit({ id: 'nope', filePath: '/logs/c.zevtc' }, lookup, new Set())).toBeNull();
        // missing filePath
        expect(resolveFrameHit({ id: 'log-1' }, lookup, new Set())).toBeNull();
        // stored key absent
        expect(resolveFrameHit(log, makeLookup([]), new Set())).toBeNull();
        // rejected key
        expect(resolveFrameHit(log, lookup, new Set([idbKey]))).toBeNull();
    });

    it('a record whose dashboardSummary changed since the frame was built is a miss', () => {
        const summary = { enemyCount: 3 };
        const built = frameIdbKey('log-1', material('pk', '/logs/a.zevtc', summary));
        const lookup = makeLookup([built]);
        expect(resolveFrameHit({ ...log, dashboardSummary: { enemyCount: 3 } }, lookup, new Set())?.idbKey).toBe(built);
        expect(resolveFrameHit({ ...log, dashboardSummary: { enemyCount: 7 } }, lookup, new Set())).toBeNull();
        expect(resolveFrameHit(log, lookup, new Set())).toBeNull();
    });
});

describe('loadFrameLookup', () => {
    it('returns null without durableEntries or app version, or when a read throws', async () => {
        expect(await loadFrameLookup({ peek: () => null } as any, 'h1')).toBeNull();
        expect(await loadFrameLookup(null, 'h1')).toBeNull();
        vi.mocked(getFrameAppVersion).mockResolvedValue(null);
        expect(await loadFrameLookup({ durableEntries: async () => new Map() } as any, 'h1')).toBeNull();
        vi.mocked(getFrameAppVersion).mockResolvedValue('1.2.3');
        expect(await loadFrameLookup({ durableEntries: async () => { throw new Error('x'); } } as any, 'h1')).toBeNull();
        vi.mocked(listFrameIdbKeys).mockRejectedValue(new Error('y'));
        expect(await loadFrameLookup({ durableEntries: async () => new Map() } as any, 'h1')).toBeNull();
    });

    it('loads entries, frame keys, settings hash and app version', async () => {
        vi.mocked(listFrameIdbKeys).mockResolvedValue(new Set(['frame:a:b']));
        const entries = new Map([['x', { parseKey: 'p', hasAxilog: false }]]);
        const lookup = await loadFrameLookup({ durableEntries: async () => entries } as any, 'h1');
        expect(lookup).toEqual({ entries, frameKeys: new Set(['frame:a:b']), settingsHash: 'h1', appVersion: '1.2.3' });
    });
});
