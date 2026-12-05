/**
 * Unit 9 oracle. The published-report producers that read log data (report
 * meta, primary commander, share card, share-link report) native vs the frozen
 * pre-migration copies over SHIMMED EI, on the committed fixture parsed both
 * ways. Published shapes must not change: no new keys, no path strings.
 */
import { describe, expect, it } from 'vitest';
import { shimmedOracleFixture } from '../shimmedOracle';
import { buildReportMeta } from '../../renderer/stats/utils/buildReportMeta';
import { buildReportMeta as buildReportMetaEi } from '../legacy/buildReportMetaEi';
import { computePrimaryCommanderIdentity } from '../../renderer/stats/utils/computePrimaryCommander';
import { computePrimaryCommanderIdentity as computePrimaryCommanderIdentityEi } from '../legacy/computePrimaryCommanderEi';
import { buildShareSummary, SUMMARY_BUDGET_BYTES } from '../../shared/shareSummary';
import { buildShareSummary as buildShareSummaryEi } from '../legacy/shareSummaryEi';
import { buildShareReport } from '../../web/share/buildShareReport';

/** The random id suffix and generation time are not log data. */
const stable = (meta: any) => ({ ...meta, id: meta.id.slice(0, 15), generatedAt: undefined });
/** A filesystem path: two or more `/name` segments starting with a letter, a drive root, or a log file name. */
const PATHISH = /(?:\/[A-Za-z_.~-][^\s/"]*){2,}|[A-Za-z]:\\|\.zevtc\b|\.evtc\b/;

describe('unit 9 oracle — published report meta', () => {
    const { ei, native } = shimmedOracleFixture();
    const details = { ...ei, native };

    it('primary commander equals EI', () => {
        expect(computePrimaryCommanderIdentity([details])).toEqual(computePrimaryCommanderIdentityEi([ei]));
        expect(computePrimaryCommanderIdentity([details]).account).not.toBe('');
    });

    it('meta equals EI on every published key (id prefix, title, commanders, guild, dates)', () => {
        const next = buildReportMeta([details]);
        const prev = buildReportMetaEi([ei]);
        expect(Object.keys(next).sort()).toEqual(Object.keys(prev).sort());
        expect(stable(next)).toEqual(stable(prev));
        expect(next.commanders.length).toBe(1);
    });

    it('sentinel: a log without native data names no commander and falls back to uploadTime, though EI still tags one', () => {
        const { native: _n, ...eiOnly } = details;
        expect(eiOnly.players.some((p: any) => p.hasCommanderTag)).toBe(true);
        const meta = buildReportMeta([{ ...eiOnly, uploadTime: 1_700_000_000_000 }]);
        expect(meta.commanders).toEqual([]);
        expect(meta.title).toBe('Unknown Commander');
        expect(meta.dateStart).toBe(new Date(1_700_000_000_000).toISOString());
        expect(computePrimaryCommanderIdentity([eiOnly])).toEqual({ name: '', account: '' });
    });
});

describe('unit 9 oracle — public share card', () => {
    const { ei, native } = shimmedOracleFixture();
    const details = { ...ei, native };

    it('equals the EI card field for field, inside the byte budget, with no new keys', () => {
        const next = buildShareSummary(details);
        const prev = buildShareSummaryEi(ei);
        expect(next).toEqual(prev);
        expect(Object.keys(next).sort()).toEqual(['d', 'en', 'f', 'm', 'sq', 't']);
        expect(new TextEncoder().encode(JSON.stringify(next)).length).toBeLessThanOrEqual(SUMMARY_BUDGET_BYTES);
        expect(next).toMatchObject({ f: 'Detailed WvW - Green Alpine Borderlands', sq: 41, en: 32 });
    });

    it('sentinel: no native data -> the documented fallbacks, never EI fields', () => {
        const { native: _n, ...eiOnly } = details;
        expect(buildShareSummary(eiOnly)).toEqual({ f: 'Unknown fight', m: 'Unknown', d: 0, t: 0, sq: 0, en: 0 });
    });

    it('a PvE encounter is named by encounter_name', () => {
        const pve = { native: { ...native, encounter: { ...native.encounter, kind: 'pve', map: '', encounter_name: 'Vale Guardian' } } };
        expect(buildShareSummary(pve)).toMatchObject({ f: 'Vale Guardian', m: 'Vale Guardian' });
    });
});

describe('unit 9 oracle — share-link report', () => {
    const { ei, native } = shimmedOracleFixture();

    it('renders the fixture\'s details with the same published keys, and publishes no paths', () => {
        const report: any = buildShareReport({ ...ei, native });
        expect(Object.keys(report.meta).sort()).toEqual(Object.keys(buildReportMetaEi([ei])).sort());
        expect(report.meta.commanders.length).toBe(1);
        expect(report.stats.total).toBe(1);
        expect(JSON.stringify(report.meta)).not.toMatch(PATHISH);
        expect(PATHISH.test('/home/user/logs/a.zevtc')).toBe(true);
        expect(PATHISH.test('1/17/2026, 6:09:40 PM')).toBe(false);
    });

    it('sentinel: a legacy EI-only upload is still recognised (immutable links), a non-report is not', () => {
        const { native: _n, ...eiOnly } = { ...ei, native };
        expect(() => buildShareReport(eiOnly)).not.toThrow();
        expect(() => buildShareReport({ hello: 'world' })).toThrow('not an AxiBridge report');
    });
});
