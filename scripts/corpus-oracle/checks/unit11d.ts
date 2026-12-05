/**
 * Unit 11d (UI drill-downs). Mirrors
 * src/test/__tests__/unit11dUiDrilldowns.oracle.test.ts: the log card's data
 * and StatsView's Spike Damage / Incoming Strike drill-down fallbacks, native
 * vs the frozen EI shaping (src/test/legacy/), over the details as the app
 * holds them. Both sides come from src/test/unit11dDrilldowns.ts.
 *
 * PRIVACY: top-list names/accounts are `redact: true`; spike members are
 * `r<n>`, their rank among the EI keys sorted.
 */
import { computeCard, computeDrilldowns } from '../../../src/test/unit11dDrilldowns';
import { buildFightLabelV2 } from '../../../src/renderer/stats/utils/labelUtils';
import { curatedTargetEntities } from '@axiapps/bridge-metrics';
import type { Check, FightContext, Row } from '../types';

/** Some curated enemy's team colour is `unknown` (as unit10.excluded.unknownTeam). */
const unresolvedEnemyTeam = (ctx: FightContext) =>
    curatedTargetEntities(ctx.details).some((e: any) => e?.team === 'unknown' || !e?.team);
const rowText = (r: any) => `${r.account}|${r.name}|${r.profession}|${r.value}`;

const memo = <T>(fn: (ctx: FightContext) => T) => {
    const cache = new WeakMap<object, T>();
    return (ctx: FightContext) => {
        if (!cache.has(ctx)) cache.set(ctx, fn(ctx));
        return cache.get(ctx)!;
    };
};
const card = memo((ctx) => computeCard(ctx.details));
const drill = memo((ctx) => computeDrilldowns(ctx.details));
const tagger = (keys: string[]) => {
    const sorted = [...keys].sort();
    return (k: string) => `r${sorted.indexOf(k)}`;
};
const DAMAGE_FIELDS = ['hit', 'burst1s', 'burst5s', 'burst30s', 'buckets5s'] as const;
const DOWN_FIELDS = ['hitDown', 'burst1sDown', 'burst5sDown', 'burst30sDown', 'buckets5sDown'] as const;
const val = (v: any) => (Array.isArray(v) ? v.join(',') : v ?? null);

export const unit11dChecks: Check[] = [
    {
        name: 'unit11d.card',
        unit: '11d',
        description: 'log card: counts, duration, totals, class counts, team split, revive flag, every top list (values; names redacted), title label',
        run: (ctx) => {
            const { next: n, prev: e } = card(ctx);
            const rows: Row[] = [];
            for (const f of ['playerCount', 'squadCount', 'nonSquadCount', 'durationLabel', 'reviveHasData'] as const) rows.push({ key: 'card', field: f, ei: e[f] as any, native: n[f] as any });
            rows.push({ key: 'card', field: 'label', ei: buildFightLabelV2({ zone: e.zone }), native: buildFightLabelV2({ zone: n.zone }) });
            for (const f of Object.keys(e.totals) as Array<keyof typeof e.totals>) rows.push({ key: 'totals', field: f, ei: e.totals[f], native: n.totals[f] });
            const teamFields = unresolvedEnemyTeam(ctx) ? [] : (['enemyTeamSummaryStats', 'enemyTeamClassSummaries'] as const);
            for (const f of ['squadClassCounts', 'enemyClassCounts', ...teamFields] as const) {
                rows.push({ key: 'card', field: f, ei: JSON.stringify(e[f]), native: JSON.stringify(n[f]) });
            }
            for (const title of Object.keys(e.topLists)) {
                if (title === 'Stability') continue;   // unit11d.excluded.cardStability
                const el = e.topLists[title], nl = n.topLists[title] ?? [];
                rows.push({ key: title, field: 'values', ei: el.map((r) => r.value).join(','), native: nl.map((r) => r.value).join(',') });
                // Order-free (tie order is unit11d.excluded.cardTieOrder's).
                rows.push({ key: title, field: 'rowSet', ei: el.map(rowText).sort().join(';'), native: nl.map(rowText).sort().join(';'), redact: true });
            }
            return rows;
        },
    },
    {
        name: 'unit11d.excluded.cardTieOrder',
        unit: '11d',
        description: 'log card top lists in exact order',
        note: 'Equal values were listed in roster order (EI players[] = arcdps agent order), which native does not carry; native breaks ties on the display name, as the Discord embed has since unit 10. Values in order and the rows as a set are compared strictly in unit11d.card.',
        run: (ctx) => {
            const { next: n, prev: e } = card(ctx);
            return Object.keys(e.topLists).filter((t) => t !== 'Stability')
                .map((title) => ({ key: title, field: 'rows', ei: e.topLists[title].map(rowText).join(';'), native: (n.topLists[title] ?? []).map(rowText).join(';'), redact: true }));
        },
    },
    {
        name: 'unit11d.excluded.cardUnknownTeam',
        unit: '11d',
        description: 'log card per-team enemy split in fights where an enemy team has no colour',
        note: 'Unit 10\'s unknownTeam: native gives each entity a team colour, and an uncoloured enemy team reads like no team, so the split falls back to the combined summary where EI split by raw id (follow-up 21).',
        run: (ctx) => {
            if (!unresolvedEnemyTeam(ctx)) return [];
            const { next: n, prev: e } = card(ctx);
            return (['enemyTeamSummaryStats', 'enemyTeamClassSummaries'] as const)
                .map((f) => ({ key: 'card', field: f, ei: JSON.stringify(e[f]), native: JSON.stringify(n[f]) }));
        },
    },
    {
        name: 'unit11d.excluded.cardStability',
        unit: '11d',
        description: 'log card Stability top list',
        note: 'Unit 6 / unit 10: EI rounded boon generation to 3 dp before summing stability (an intensity buff), so values move in the decimals and near-equal rows can reorder. Native is right.',
        run: (ctx) => {
            const { next: n, prev: e } = card(ctx);
            return [{ key: 'Stability', field: 'values', ei: e.topLists.Stability.map((r) => r.value).join(','), native: (n.topLists.Stability ?? []).map((r) => r.value).join(',') }];
        },
    },
    {
        name: 'unit11d.spike',
        unit: '11d',
        description: 'spike fallback: fight label and time, member count; per member drill-down markers and offset hints',
        run: (ctx) => {
            const r = drill(ctx);
            const nf: any = r.spike.next.fights[0], ef: any = r.spike.prev.fights[0];
            const rows: Row[] = [{ key: 'fight', field: 'present', ei: !!ef, native: !!nf }];
            if (!nf || !ef) return rows;
            for (const f of ['fullLabel', 'timestamp']) rows.push({ key: 'fight', field: f, ei: ef[f], native: nf[f] });
            rows.push({ key: 'fight', field: 'players.count', ei: r.spike.prev.players.length, native: r.spike.next.players.length });
            const tag = tagger(r.perMember.map((m) => m.eiKey));
            for (const m of r.perMember) {
                rows.push({ key: tag(m.eiKey), field: 'replay', ei: JSON.stringify(m.replay.prev), native: JSON.stringify(m.replay.next) });
            }
            return rows;
        },
    },
    {
        name: 'unit11d.excluded.spikeScope',
        unit: '11d',
        description: 'spike fallback damage view (hit, bursts, 5 s buckets, maxima) vs the EI fallback',
        note: 'The native fallback is the spike aggregator, so it shows what the stored field holds: the highest hit and the per-second series against the curated ENEMY targets. The EI fallback took its peak from totalDamageDist (every target, NPCs and structures included; axilog\'s EI targetDamageDist carries no per-target max) and summed every EI target\'s series. Native is right.',
        run: (ctx) => {
            const r = drill(ctx);
            const nf: any = r.spike.next.fights[0], ef: any = r.spike.prev.fights[0];
            if (!nf || !ef) return [];
            const tag = tagger(r.perMember.map((m) => m.eiKey));
            const rows: Row[] = ['maxHit', 'max1s', 'max5s', 'max30s'].map((f) => ({ key: 'fight', field: f, ei: ef[f], native: nf[f] }));
            for (const m of r.perMember) {
                for (const f of DAMAGE_FIELDS) rows.push({ key: tag(m.eiKey), field: f, ei: val(ef.values[m.eiKey]?.[f]), native: val(nf.values[m.key]?.[f]) });
                rows.push({ key: tag(m.eiKey), field: 'drilldownBuckets', ei: JSON.stringify(m.buckets.prev), native: JSON.stringify(m.buckets.next) });
            }
            return rows;
        },
    },
    {
        name: 'unit11d.excluded.spikeDown',
        unit: '11d',
        description: 'spike fallback down-contribution view and peak skill name',
        note: 'The EI fallback read down contribution from targetDamageDist rows, which carry none in axilog\'s EI output, so its down view was all zero; the native fallback is the aggregator, whose down contribution (unit 4) is what the stored field holds. A peak-hit skill tie resolves in each side\'s own order. Native is right.',
        run: (ctx) => {
            const r = drill(ctx);
            const nf: any = r.spike.next.fights[0], ef: any = r.spike.prev.fights[0];
            if (!nf || !ef) return [];
            const tag = tagger(r.perMember.map((m) => m.eiKey));
            const rows: Row[] = [];
            for (const m of r.perMember) {
                for (const f of DOWN_FIELDS) rows.push({ key: tag(m.eiKey), field: f, ei: val(ef.values[m.eiKey]?.[f]), native: val(nf.values[m.key]?.[f]) });
                rows.push({ key: tag(m.eiKey), field: 'skillName', ei: ef.values[m.eiKey]?.skillName ?? null, native: nf.values[m.key]?.skillName ?? null });
                rows.push({ key: tag(m.eiKey), field: 'drilldownBucketsDown', ei: JSON.stringify(m.buckets.prevDown), native: JSON.stringify(m.buckets.nextDown) });
            }
            return rows;
        },
    },
    {
        name: 'unit11d.excluded.spikeRows',
        unit: '11d',
        description: 'spike fallback per-skill rows vs the EI fallback',
        note: 'The EI fallback added totalDamageDist rows (conditions, procs) on top of the strike rows; the stored rows every aggregation writes are strike rows with their down contribution, and the native fallback returns exactly those. Native is right.',
        run: (ctx) => {
            const r = drill(ctx);
            const tag = tagger(r.perMember.map((m) => m.eiKey));
            return r.perMember.map((m) => ({ key: tag(m.eiKey), field: 'rows', ei: JSON.stringify(m.skillRows.prev), native: JSON.stringify(m.skillRows.next) }));
        },
    },
    {
        name: 'unit11d.incoming',
        unit: '11d',
        description: 'incoming strike fallback per-skill rows per enemy class (skill, damage, hits as a set)',
        run: (ctx) => {
            const set = (rows: any[]) => rows.map((row) => `${row.skillName}|${row.damage}|${row.hits}`).sort().join(';');
            return drill(ctx).incoming.map((c) => ({ key: c.cls, field: 'rows', ei: set(c.prev), native: set(c.next) }));
        },
    },
    {
        name: 'unit11d.excluded.incomingOrder',
        unit: '11d',
        description: 'incoming strike fallback rows in order, with icons',
        note: 'Equal-damage rows list in each side\'s own order; icons follow the reviewed unit 7 rule (native borrows a same-name skill\'s art where EI showed the placeholder). The rows themselves are compared as a set in unit11d.incoming.',
        run: (ctx) => drill(ctx).incoming.map((c) => ({ key: c.cls, field: 'rows', ei: JSON.stringify(c.prev), native: JSON.stringify(c.next) })),
    },
];
