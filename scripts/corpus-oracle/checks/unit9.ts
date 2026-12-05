/**
 * Unit 9 (rollup & web report). Mirrors src/test/__tests__/unit9RollupWebReport.oracle.test.ts:
 * the producers of published, PUBLIC artifacts that read log data — the
 * report meta header, the primary commander and the share card — native vs
 * the frozen EI copies in src/test/legacy/, over the details as the app holds
 * them (EI + native carry set, shimmed). The legacy copies get the same
 * details: they read EI fields, plus the native times and guild the
 * pre-unit-9 code already read.
 *
 * Every value here is published, so identity rows (commander names and
 * accounts) are `redact: true`: the runner reports only match/differ. The
 * key-set rows guard against publishing a field that was not published
 * before.
 */
import { buildReportMeta } from '../../../src/renderer/stats/utils/buildReportMeta';
import { buildReportMeta as buildReportMetaEi } from '../../../src/test/legacy/buildReportMetaEi';
import { computePrimaryCommanderIdentity } from '../../../src/renderer/stats/utils/computePrimaryCommander';
import { computePrimaryCommanderIdentity as computePrimaryCommanderIdentityEi } from '../../../src/test/legacy/computePrimaryCommanderEi';
import { buildShareSummary } from '../../../src/shared/shareSummary';
import { buildShareSummary as buildShareSummaryEi } from '../../../src/test/legacy/shareSummaryEi';
import type { Check, Row } from '../types';

export const unit9Checks: Check[] = [
    {
        name: 'unit9.meta',
        unit: '9',
        description: 'published report meta: key set, title/commanders/primary commander (redacted), guild, date window',
        run: (ctx) => {
            const n: any = buildReportMeta([ctx.details]);
            const e: any = buildReportMetaEi([ctx.details]);
            const rows: Row[] = [
                { key: 'meta', field: 'keys', ei: Object.keys(e).sort().join(','), native: Object.keys(n).sort().join(',') },
                { key: 'meta', field: 'id.prefix', ei: String(e.id).slice(0, 15), native: String(n.id).slice(0, 15) },
                { key: 'meta', field: 'dateStart', ei: e.dateStart, native: n.dateStart },
                { key: 'meta', field: 'dateEnd', ei: e.dateEnd, native: n.dateEnd },
                { key: 'meta', field: 'commanders.length', ei: e.commanders.length, native: n.commanders.length },
                { key: 'meta', field: 'guildId', ei: e.guildId, native: n.guildId, redact: true },
            ];
            for (const f of ['title', 'primaryCommander', 'primaryCommanderAccount']) rows.push({ key: 'meta', field: f, ei: e[f], native: n[f], redact: true });
            rows.push({ key: 'meta', field: 'commanders', ei: JSON.stringify(e.commanders), native: JSON.stringify(n.commanders), redact: true });
            return rows;
        },
    },
    {
        name: 'unit9.primaryCommander',
        unit: '9',
        description: 'primary commander identity for one fight (redacted)',
        run: (ctx) => {
            const n = computePrimaryCommanderIdentity([ctx.details]);
            const e = computePrimaryCommanderIdentityEi([ctx.details]);
            return [
                { key: 'fight', field: 'name', ei: e.name, native: n.name, redact: true },
                { key: 'fight', field: 'account', ei: e.account, native: n.account, redact: true },
                { key: 'fight', field: 'present', ei: Boolean(e.account || e.name), native: Boolean(n.account || n.name) },
            ];
        },
    },
    {
        name: 'unit9.shareCard',
        unit: '9',
        description: 'public share card: every field and the key set',
        run: (ctx) => {
            const n: any = buildShareSummary(ctx.details);
            const e: any = buildShareSummaryEi(ctx.details);
            return [
                { key: 'card', field: 'keys', ei: Object.keys(e).sort().join(','), native: Object.keys(n).sort().join(',') },
                ...['f', 'm', 'd', 't', 'sq', 'en'].map((f) => ({ key: 'card', field: f, ei: e[f], native: n[f] })),
            ];
        },
    },
];
