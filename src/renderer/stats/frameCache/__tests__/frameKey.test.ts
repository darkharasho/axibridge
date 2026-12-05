import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildFrameKeyMaterial, frameDetailsKey, isFrameEligibleLog, FRAME_VERSION } from '../frameKey';
import { DETAILS_CACHE_SCHEMA_VERSION } from '../../../cache/detailsCacheSchema';
import { stampDetailsParseKey } from '../../../../shared/detailsParseKey';

const base = { parseKey: 'P', filePath: '/a.zevtc', settingsHash: 'S', appVersion: '3.25.3', dashboardSummary: { enemyCount: 4 } as unknown };

const fixtureDir = resolve(process.cwd(), 'test-fixtures/native');
const fixtureNames = readdirSync(fixtureDir).filter((f) => f.endsWith('.json'));
const loadFixture = (name: string) => JSON.parse(readFileSync(resolve(fixtureDir, name), 'utf8'));

const eligibleLog = () => ({
    id: 'log-1',
    filePath: '/a.zevtc',
    details: stampDetailsParseKey({
        players: [{ name: 'p' }],
        fightName: 'Detailed WvW - Blue Alpine Borderlands',
        timeStartStd: '2026-01-18 01:49:38 +00',
        durationMS: 1000,
    }, 'P'),
});

describe('frame key', () => {
    it('key material changes with each part', () => {
        const m = buildFrameKeyMaterial(base);
        for (const k of Object.keys(base)) expect(buildFrameKeyMaterial({ ...base, [k]: 'x' })).not.toBe(m);
        expect(m).toContain(`frame=${FRAME_VERSION}`);
        expect(m).toContain(`details-schema=${DETAILS_CACHE_SCHEMA_VERSION}`);
    });

    it('key material changes with the dashboard summary', () => {
        const m = buildFrameKeyMaterial(base);
        expect(buildFrameKeyMaterial({ ...base, dashboardSummary: { enemyCount: 5 } })).not.toBe(m);
        expect(buildFrameKeyMaterial({ ...base, dashboardSummary: undefined })).not.toBe(m);
        expect(buildFrameKeyMaterial({ ...base, dashboardSummary: { enemyCount: 4 } })).toBe(m);
        // Absent and null are the same summary.
        expect(buildFrameKeyMaterial({ ...base, dashboardSummary: undefined }))
            .toBe(buildFrameKeyMaterial({ ...base, dashboardSummary: null }));
    });

    it('key material includes filePath', () => {
        expect(buildFrameKeyMaterial(base)).toContain('file=/a.zevtc');
    });

    it('frameDetailsKey prefers id, then filePath, else null', () => {
        expect(frameDetailsKey({ id: 'i', filePath: 'f' })).toBe('i');
        expect(frameDetailsKey({ filePath: 'f' })).toBe('f');
        expect(frameDetailsKey({})).toBeNull();
        expect(frameDetailsKey(null)).toBeNull();
    });

    it('the native fixtures are frame-eligible', () => {
        expect(fixtureNames.length).toBeGreaterThan(0);
        for (const name of fixtureNames) {
            const details = stampDetailsParseKey(loadFixture(name), 'P');
            expect(isFrameEligibleLog({ id: name, filePath: `/${name}.zevtc`, details }), name).toBe(true);
        }
    });

    // Step N: a log whose details carry only the native report (no EI
    // `players`/`fightName`) is eligible on its native roster and name.
    it('native report with no EI roster or name is eligible', () => {
        const log = eligibleLog();
        delete (log.details as any).players;
        delete (log.details as any).fightName;
        (log.details as any).native = {
            encounter: { kind: 'wvw', map: 'Eternal Battlegrounds', duration_ms: 60_000 },
            entities: [{ id: 1, role: 'squad', account: 'A.1234' }],
        };
        expect(isFrameEligibleLog(log)).toBe(true);
    });

    it('eligible baseline is eligible', () => {
        expect(isFrameEligibleLog(eligibleLog())).toBe(true);
    });

    describe('ineligible without', () => {
        const cases: Array<[string, (log: any) => void]> = [
            ['stamp', (l) => { delete l.details.axibridgeParseKey; }],
            ['players', (l) => { l.details.players = []; }],
            ['fightName', (l) => { l.details.fightName = ''; }],
            ['timestamp', (l) => { delete l.details.timeStartStd; }],
            ['duration', (l) => { delete l.details.durationMS; }],
            ['filePath', (l) => { l.filePath = ''; }],
            ['details', (l) => { l.details = null; }],
        ];
        for (const [name, mutate] of cases) {
            it(name, () => {
                const log = eligibleLog();
                mutate(log);
                expect(isFrameEligibleLog(log)).toBe(false);
            });
        }
    });
});

describe('getFrameAppVersion', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.resetModules();
    });

    it('returns the version and memoises it', async () => {
        const getAppVersion = vi.fn().mockResolvedValue('3.25.3');
        vi.stubGlobal('window', { electronAPI: { getAppVersion } });
        vi.resetModules();
        const { getFrameAppVersion } = await import('../frameKey');
        expect(await getFrameAppVersion()).toBe('3.25.3');
        expect(await getFrameAppVersion()).toBe('3.25.3');
        expect(getAppVersion).toHaveBeenCalledTimes(1);
    });

    it('is null when the API is absent or rejects', async () => {
        vi.stubGlobal('window', {});
        vi.resetModules();
        expect(await (await import('../frameKey')).getFrameAppVersion()).toBeNull();
        vi.stubGlobal('window', { electronAPI: { getAppVersion: () => Promise.reject(new Error('x')) } });
        vi.resetModules();
        expect(await (await import('../frameKey')).getFrameAppVersion()).toBeNull();
    });
});
