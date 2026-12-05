/**
 * Unit 11a (revives). Mirrors src/test/__tests__/unit11aRevives.oracle.test.ts:
 * the revive derivation and the Revives section accumulator built from the
 * native report vs their frozen EI copies (src/test/legacy/), over the details
 * as the app holds them (EI + native carry set, shimmed).
 *
 * PRIVACY: revive rows are keyed `account|elite spec`. Rows here never print a
 * key: a player is `r<n>`, its rank among the EI keys sorted (the native row
 * is looked up by the same key), and the key sets themselves are compared as
 * `redact: true`. Utilities are keyed by skill id; casters likewise by rank.
 * The downstream consumers (player aggregation's `revives`, the Discord
 * Revives board) are covered by unit8a.players and unit10.fields.
 */
import { deriveReviveLogSummary } from '../../../packages/bridge-metrics/src/reviveDerivation';
import { deriveReviveLogSummary as deriveReviveLogSummaryEi } from '../../../src/test/legacy/reviveDerivationEi';
import {
    createReviveDetailAccumulator, ingestLogReviveDetail, finalizeReviveDetail,
} from '../../../src/renderer/stats/computeReviveDetail';
import {
    createReviveDetailAccumulator as createEi, ingestLogReviveDetail as ingestEi, finalizeReviveDetail as finalizeEi,
} from '../../../src/test/legacy/computeReviveDetailEi';
import type { Check, FightContext, Row } from '../types';

const memo = <T>(fn: (ctx: FightContext) => T) => {
    const cache = new WeakMap<object, T>();
    return (ctx: FightContext) => {
        if (!cache.has(ctx)) cache.set(ctx, fn(ctx));
        return cache.get(ctx)!;
    };
};

const summaries = memo((ctx) => ({ n: deriveReviveLogSummary(ctx.details), e: deriveReviveLogSummaryEi(ctx.details) }));

const detailOf = (create: any, ingest: any, finalize: any, details: any) => {
    const acc = create();
    ingest({ details }, acc);
    return finalize(acc);
};
const details = memo((ctx) => ({
    n: detailOf(createReviveDetailAccumulator, ingestLogReviveDetail, finalizeReviveDetail, ctx.details),
    e: detailOf(createEi, ingestEi, finalizeEi, ctx.details),
}));

const COUNT_FIELDS = ['attempts', 'attemptTimeMs', 'handRevives', 'utilityCasts', 'utilityRevives', 'selfRevives', 'assists'] as const;
const ROW_FIELDS = [...COUNT_FIELDS, 'activeMs', 'successRate', 'revivesPerCast', 'totalRevives'] as const;

/** Keys sorted; `rank` maps a key to its anonymous `r<n>` tag. */
const ranks = (keys: Iterable<string>) => {
    const sorted = [...new Set(keys)].sort();
    return { sorted, tag: (k: string) => `r${sorted.indexOf(k)}` };
};

export const unit11aChecks: Check[] = [
    {
        name: 'unit11a.summary',
        unit: '11a',
        description: 'revive derivation per fight: hasData, downs, recovered, died, attribution by kind, IoL revives',
        run: (ctx) => {
            const { n, e } = summaries(ctx);
            const rows: Row[] = [
                { key: 'fight', field: 'hasData', ei: e.hasData, native: n.hasData },
                { key: 'fight', field: 'downs', ei: e.downs, native: n.downs },
                { key: 'fight', field: 'recovered', ei: e.recovered, native: n.recovered },
                { key: 'fight', field: 'died', ei: e.died, native: n.died },
                { key: 'fight', field: 'iolRevives', ei: e.iolRevives.length, native: n.iolRevives.length },
                { key: 'fight', field: 'iolRevives.at', ei: e.iolRevives.map((r) => r.at).sort((a, b) => a - b).join(','), native: n.iolRevives.map((r) => r.at).sort((a, b) => a - b).join(',') },
            ];
            for (const kind of ['hand', 'utility', 'self', 'unattributed'] as const) {
                rows.push({ key: 'fight', field: `byKind.${kind}`, ei: e.byKind[kind], native: n.byKind[kind] });
            }
            return rows;
        },
    },
    {
        name: 'unit11a.players',
        unit: '11a',
        description: 'per-player revive counts (attempts, channel time, hand/utility/self revives, assists), by anonymous rank',
        run: (ctx) => {
            const { n, e } = summaries(ctx);
            const { sorted, tag } = ranks(e.players.keys());
            const rows: Row[] = [
                { key: 'fight', field: 'players.count', ei: e.players.size, native: n.players.size },
                { key: 'fight', field: 'players.keys', ei: sorted.join(';'), native: [...n.players.keys()].sort().join(';'), redact: true },
            ];
            for (const key of sorted) {
                const ep: any = e.players.get(key);
                const np: any = n.players.get(key);
                for (const f of COUNT_FIELDS) rows.push({ key: tag(key), field: f, ei: ep[f], native: np?.[f] ?? null });
            }
            return rows;
        },
    },
    {
        name: 'unit11a.utilities',
        unit: '11a',
        description: 'per-utility casts, revives, name and icon, and per-caster casts/revives (casters by anonymous rank)',
        run: (ctx) => {
            const { n, e } = summaries(ctx);
            const ids = [...new Set([...e.utilities.keys(), ...n.utilities.keys()])].sort((a, b) => a - b);
            const rows: Row[] = [];
            for (const id of ids) {
                const eu: any = e.utilities.get(id);
                const nu: any = n.utilities.get(id);
                for (const f of ['casts', 'revives', 'name', 'icon']) rows.push({ key: `s${id}`, field: f, ei: eu?.[f] ?? null, native: nu?.[f] ?? null });
                const { sorted, tag } = ranks([...(eu?.byCaster?.keys() ?? []), ...(nu?.byCaster?.keys() ?? [])]);
                for (const caster of sorted) {
                    for (const f of ['casts', 'revives']) {
                        rows.push({ key: `s${id}/c${tag(caster).slice(1)}`, field: f, ei: eu?.byCaster?.get(caster)?.[f] ?? null, native: nu?.byCaster?.get(caster)?.[f] ?? null });
                    }
                }
            }
            return rows;
        },
    },
    {
        name: 'unit11a.detail',
        unit: '11a',
        description: 'the Revives section after finalize: coverage, squad, IoL outcomes, per-player rows and utilities (order-insensitive)',
        run: (ctx) => {
            const { n, e } = details(ctx);
            const rows: Row[] = [
                { key: 'section', field: 'coverage', ei: JSON.stringify(e?.coverage), native: JSON.stringify(n?.coverage) },
                { key: 'section', field: 'squad', ei: JSON.stringify(e?.squad), native: JSON.stringify(n?.squad) },
                { key: 'section', field: 'iol', ei: JSON.stringify(e?.iol), native: JSON.stringify(n?.iol) },
                { key: 'section', field: 'players.count', ei: e?.players?.length ?? null, native: n?.players?.length ?? null },
                { key: 'section', field: 'utilities.count', ei: e?.utilities?.length ?? null, native: n?.utilities?.length ?? null },
            ];
            const { sorted, tag } = ranks((e?.players ?? []).map((p: any) => p.key));
            for (const key of sorted) {
                const ep = e.players.find((p: any) => p.key === key);
                const np = n?.players?.find((p: any) => p.key === key);
                for (const f of ROW_FIELDS) rows.push({ key: tag(key), field: f, ei: ep[f], native: np?.[f] ?? null });
            }
            for (const eu of e?.utilities ?? []) {
                const nu = n?.utilities?.find((u: any) => u.skillId === eu.skillId);
                for (const f of ['casts', 'revives', 'revivesPerCast', 'name', 'icon']) rows.push({ key: `s${eu.skillId}`, field: f, ei: eu[f], native: nu?.[f] ?? null });
                const top = (u: any) => {
                    const max = Math.max(0, ...(u?.casters ?? []).map((c: any) => c.revives));
                    return max > 0 ? u.casters.filter((c: any) => c.revives === max).map((c: any) => c.key).sort().join(';') : null;
                };
                rows.push({ key: `s${eu.skillId}`, field: 'topCasters', ei: top(eu), native: top(nu), redact: true });
            }
            return rows;
        },
    },
    {
        name: 'unit11a.excluded.detailOrder',
        unit: '11a',
        description: 'the Revives section rows in exact display order',
        note: 'Ties (equal total revives; equal utility revives; the top caster among equals) were left in roster order: EI players[] = arcdps agent order, which native does not carry. Native breaks them on the player key / skill id. Neither is wrong; the values are compared order-insensitively in unit11a.detail.',
        run: (ctx) => {
            const { n, e } = details(ctx);
            return [
                { key: 'section', field: 'players.order', ei: (e?.players ?? []).map((p: any) => p.key).join(';'), native: (n?.players ?? []).map((p: any) => p.key).join(';'), redact: true },
                { key: 'section', field: 'utilities.order', ei: (e?.utilities ?? []).map((u: any) => u.skillId).join(','), native: (n?.utilities ?? []).map((u: any) => u.skillId).join(',') },
                { key: 'section', field: 'topCasterKey', ei: (e?.utilities ?? []).map((u: any) => u.topCasterKey).join(';'), native: (n?.utilities ?? []).map((u: any) => u.topCasterKey).join(';'), redact: true },
                { key: 'section', field: 'casters.order', ei: (e?.utilities ?? []).map((u: any) => u.casters.map((c: any) => c.key).join(',')).join(';'), native: (n?.utilities ?? []).map((u: any) => u.casters.map((c: any) => c.key).join(',')).join(';'), redact: true },
            ];
        },
    },
];
