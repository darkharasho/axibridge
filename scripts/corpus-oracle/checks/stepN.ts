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
import { applyNativeHeaderFacts } from '../../../src/main/axilogParser';
import {
    buildDashboardSummaryFromDetails, buildManifestEntry, extractSquadGuilds,
    getDetailsPlayerCount, hasUsableFightDetails,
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
