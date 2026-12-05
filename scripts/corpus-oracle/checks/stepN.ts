/**
 * Step N (app plumbing). Compares the main-process plumbing that decides how
 * a parsed log is listed, counted and gated, on two inputs:
 *
 * - EI side: `ctx.eiOnly`, the details without `native`, which is exactly what
 *   an imported EI JSON file looks like and takes each helper's EI path.
 * - Native side: the details as they will look once axilog stops emitting the
 *   EI copy: `native` alone, with the parser's header facts projected from it
 *   (`applyNativeHeaderFacts`, the same call the parse makes).
 *
 * PRIVACY: recorder identities and squad guilds are `redact: true`.
 */
import { createHash } from 'node:crypto';
import { applyNativeHeaderFacts } from '../../../src/main/axilogParser';
import { computeStatsSync } from '../../../src/renderer/stats/incrementalAggregation';
import {
    attachConditionMetrics, buildDashboardSummaryFromDetails, buildManifestEntry, extractSquadGuilds,
    getDetailsPlayerCount, hasUsableFightDetails, pruneDetailsForStats,
} from '../../../src/main/detailsProcessing';
import { recorderIdentities } from '../../../src/main/access';
import { isFrameEligibleLog } from '../../../src/renderer/stats/frameCache/frameKey';
import { DETAILS_PARSE_KEY_FIELD } from '../../../src/shared/detailsParseKey';
import type { Check, FightContext, Row } from '../types';

const nativeOnlyCache = new WeakMap<object, any>();
/** `native` alone plus the header facts the parse projects from it. */
const nativeOnly = (ctx: FightContext) => {
    if (!nativeOnlyCache.has(ctx)) nativeOnlyCache.set(ctx, applyNativeHeaderFacts({ native: ctx.native }));
    return nativeOnlyCache.get(ctx);
};

const MANIFEST_FIELDS = [
    'fightName', 'encounterDuration', 'uploadTime', 'timeStart', 'timeStartStd', 'durationMS', 'success',
    'playerCount', 'squadCount', 'nonSquadCount',
] as const;

export const stepNChecks: Check[] = [
    {
        name: 'stepN.dashboardSummary',
        unit: 'N',
        description: 'dashboard summary (counts, deaths, win/loss) from native alone vs the EI reading',
        run: (ctx) => {
            const e = buildDashboardSummaryFromDetails(ctx.eiOnly);
            const n = buildDashboardSummaryFromDetails(nativeOnly(ctx));
            return (Object.keys(e) as Array<keyof typeof e>).map((f) => ({ key: 'summary', field: f, ei: e[f], native: n[f] }));
        },
    },
    {
        name: 'stepN.manifest',
        unit: 'N',
        description: 'manifest entry and header facts (name, duration, times, outcome, counts) from native alone vs EI',
        run: (ctx) => {
            const e: any = buildManifestEntry(ctx.eiOnly, 'f', 0);
            const n: any = buildManifestEntry(nativeOnly(ctx), 'f', 0);
            return MANIFEST_FIELDS.map((f) => ({ key: 'manifest', field: f, ei: e[f] ?? null, native: n[f] ?? null }));
        },
    },
    {
        name: 'stepN.gates',
        unit: 'N',
        description: 'usable-details gate, player count, frame-cache eligibility, recorder identity, squad guilds',
        run: (ctx) => {
            const ei = ctx.eiOnly;
            const nat = nativeOnly(ctx);
            const frame = (details: any) => isFrameEligibleLog({
                filePath: 'f',
                details: { ...details, [DETAILS_PARSE_KEY_FIELD]: 'k' },
            });
            const rows: Row[] = [
                { key: 'gate', field: 'usable', ei: hasUsableFightDetails(ei), native: hasUsableFightDetails(nat) },
                { key: 'gate', field: 'playerCount', ei: getDetailsPlayerCount(ei) ?? null, native: getDetailsPlayerCount(nat) ?? null },
                { key: 'gate', field: 'frameEligible', ei: frame(ei), native: frame(nat) },
                { key: 'gate', field: 'recorder', ei: JSON.stringify(recorderIdentities(ei)), native: JSON.stringify(recorderIdentities(nat)), redact: true },
                { key: 'gate', field: 'squadGuilds', ei: JSON.stringify(extractSquadGuilds(ei) ?? null), native: JSON.stringify(extractSquadGuilds(nat) ?? null), redact: true },
            ];
            return rows;
        },
    },
];

/**
 * The whole stats pipeline (`computeStatsSync`) on the details as the app holds
 * them today vs on native alone — the gate for axilog no longer emitting the EI
 * copy. Both sides go through main's `attachConditionMetrics` and
 * `pruneDetailsForStats` first, as a real parse does. One row per top-level
 * section of the result, compared by digest; section names are code
 * identifiers, and the digests carry no player data.
 */
const digest = (value: unknown) => createHash('sha1').update(JSON.stringify(value) ?? 'undefined').digest('hex').slice(0, 12);
const aggregate = (details: any) => {
    const prepared = pruneDetailsForStats(attachConditionMetrics({ ...details }), { keepReplayPositions: true });
    const log = { id: 'f', filePath: 'f', status: 'success', uploadTime: 1, details: prepared };
    return computeStatsSync({ logs: [log] });
};
stepNChecks.push({
    name: 'stepN.aggregate',
    unit: 'N',
    description: 'every top-level section of the stats aggregation, today\'s details vs native alone (digests)',
    run: (ctx) => {
        const today = aggregate(ctx.details);
        const nat = aggregate(nativeOnly(ctx));
        const rows: Row[] = [];
        for (const part of ['stats', 'skillUsageData'] as const) {
            const a: any = today[part] ?? {};
            const b: any = nat[part] ?? {};
            for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
                rows.push({ key: part, field: key, ei: digest(a[key]), native: digest(b[key]) });
            }
        }
        return rows;
    },
});
