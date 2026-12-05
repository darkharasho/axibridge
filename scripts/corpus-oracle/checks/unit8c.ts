/**
 * Unit 8c (aggregator leftovers). Mirrors src/test/__tests__/unit8cAggregatorLeftovers.oracle.test.ts:
 * computePlayerAggregation's global skill-damage maps, mitigation and roster
 * identity, computeFightDiffMode, computeTimelineAndMapData and the replay
 * label, against the frozen EI copies in src/test/legacy/, over the details as
 * the app holds them (EI + native carry set, shimmed).
 *
 * Deliberate, reviewed differences are routed to `*.excluded.*` twins:
 *   - target-mode skill hits: EI double-counted the supplement (its target
 *     sums read connectedHits, which targetDamageDist rows never carry);
 *   - skill-damage icons on canonical-merged rows: native draws the canonical
 *     id, EI whichever member came first.
 *
 * Keys are skill ids, `m<entityId>` tags, metric ids or `fight`. Rows whose
 * value could carry a name are counts or `redact: true`.
 */
import { computePlayerAggregation, normalizeAccountName } from '@axiapps/bridge-metrics';
import { computePlayerAggregation as computePlayerAggregationEi } from '../../../src/test/legacy/computePlayerAggregationEi';
import { ingestLogFightDiffMode } from '../../../src/renderer/stats/computeFightDiffMode';
import { ingestLogFightDiffMode as ingestLogFightDiffModeEi } from '../../../src/test/legacy/computeFightDiffModeEi';
import { computeTimelineAndMapData } from '../../../src/renderer/stats/computeTimelineAndMapData';
import { computeTimelineAndMapData as computeTimelineAndMapDataEi } from '../../../src/test/legacy/computeTimelineAndMapDataEi';
import { buildReplayFightPayload } from '../../../src/renderer/stats/incrementalAggregation';
import { buildFightLabelV2, computeFightAvgPosition } from '../../../src/shared/mapUtils';
import type { Check, FightContext, Row } from '../types';

const memo = <T>(fn: (ctx: FightContext) => T) => {
    const cache = new WeakMap<object, T>();
    return (ctx: FightContext): T => {
        if (!cache.has(ctx)) cache.set(ctx, fn(ctx));
        return cache.get(ctx)!;
    };
};

const log = (ctx: FightContext, details: any) => ({ filePath: `fight-${ctx.index}`, status: 'success', details });

const aggregation = memo((ctx) => {
    const run = (fn: any, details: any, source: string) => fn({
        validLogs: [log(ctx, details)], method: 'count', skillDamageSource: source, splitPlayersByClass: false,
    });
    return {
        target: { next: run(computePlayerAggregation, ctx.details, 'target'), prev: run(computePlayerAggregationEi, ctx.details, 'target') },
        total: { next: run(computePlayerAggregation, ctx.details, 'total'), prev: run(computePlayerAggregationEi, ctx.details, 'total') },
    };
});

/** computePlayerAggregation key -> anonymous tag. */
const aggTags = memo((ctx) => {
    const map = new Map<string, string>();
    for (const j of ctx.joins) {
        if (!j.player) continue;
        const raw = (j.player.account && j.player.account !== 'Unknown') ? j.player.account : (j.player.name || 'Unknown');
        map.set(normalizeAccountName(String(raw)), ctx.anon(j.entity));
    }
    const unknown = new Map<string, string>();
    return (key: string) => map.get(key) ?? (unknown.get(key) ?? (unknown.set(key, `x${unknown.size + 1}`), unknown.get(key)!));
});

const skillRows = (ctx: FightContext, source: 'target' | 'total', fields: string[]): Row[] => {
    const { next, prev } = aggregation(ctx)[source];
    const rows: Row[] = [];
    for (const k of new Set([...Object.keys(prev.skillDamageMap), ...Object.keys(next.skillDamageMap)])) {
        const a = prev.skillDamageMap[k]; const b = next.skillDamageMap[k];
        for (const f of fields) rows.push({ key: `s${k}`, field: f, ei: a?.[f] ?? null, native: b?.[f] ?? null });
    }
    return rows;
};

export const unit8cChecks: Check[] = [
    {
        name: 'unit8c.skillDamage.target',
        unit: '8c',
        description: 'global skill-damage map (target source) per skill: damage, down contribution, name',
        run: (ctx) => skillRows(ctx, 'target', ['damage', 'downContribution', 'name']),
    },
    {
        name: 'unit8c.skillDamage.total',
        unit: '8c',
        description: 'global skill-damage map (total source) per skill: damage, hits, down contribution, name',
        run: (ctx) => skillRows(ctx, 'total', ['damage', 'hits', 'downContribution', 'name']),
    },
    {
        name: 'unit8c.excluded.skillDamage.targetHits',
        unit: '8c',
        description: 'global skill-damage map (target source) per skill: hits',
        note: 'EI added a supplemented skill\'s full connected hits on top of its target hits (targetDamageDist rows carry no connectedHits, so the target sum read 0). Native adds the remainder only; native <= EI.',
        run: (ctx) => skillRows(ctx, 'target', ['hits']).map((r) => ({ ...r, cmp: 'lte' as const })),
    },
    {
        name: 'unit8c.excluded.skillDamage.icon',
        unit: '8c',
        description: 'global skill-damage map icons',
        note: 'Canonical-merged rows: native draws the canonical id\'s art (unit 7 rule), EI whichever member it pushed first.',
        run: (ctx) => skillRows(ctx, 'total', ['icon']).filter((r) => r.ei !== r.native),
    },
    {
        name: 'unit8c.incomingSkills',
        unit: '8c',
        description: 'incoming skill-damage map per skill: damage, hits, player damage, split damage, name',
        run: (ctx) => {
            const { next, prev } = aggregation(ctx).target;
            const rows: Row[] = [];
            for (const k of new Set([...Object.keys(prev.incomingSkillDamageMap), ...Object.keys(next.incomingSkillDamageMap)])) {
                const a = prev.incomingSkillDamageMap[k]; const b = next.incomingSkillDamageMap[k];
                for (const f of ['damage', 'hits', 'playerDamage', 'splitDamage', 'name']) rows.push({ key: `s${k}`, field: f, ei: a?.[f] ?? null, native: b?.[f] ?? null });
            }
            return rows;
        },
    },
    {
        name: 'unit8c.mitigation',
        unit: '8c',
        description: 'mitigation per member and per member minion: every total; cumulative-count map sizes',
        tol: { abs: 1e-6 },
        run: (ctx) => {
            const { next, prev } = aggregation(ctx).target;
            const tag = aggTags(ctx);
            const rows: Row[] = [];
            for (const [mapKey, label] of [['damageMitigationPlayersMap', 'p'], ['damageMitigationMinionsMap', 'm']] as const) {
                const a: Map<string, any> = prev[mapKey]; const b: Map<string, any> = next[mapKey];
                for (const k of new Set([...a.keys(), ...b.keys()])) {
                    const [acct, ...rest] = k.split('::');
                    const key = `${label}/${tag(acct)}${rest.length ? `/minion${rest.join('')}`.replace(/[^/\w]/g, '') : ''}`;
                    const ta = a.get(k)?.mitigationTotals ?? {}; const tb = b.get(k)?.mitigationTotals ?? {};
                    for (const f of new Set([...Object.keys(ta), ...Object.keys(tb)])) rows.push({ key, field: f, ei: ta[f] ?? null, native: tb[f] ?? null });
                }
            }
            rows.push({ key: 'fight', field: 'mitigationCumulativeCounts.size', ei: prev.mitigationCumulativeCounts.size, native: next.mitigationCumulativeCounts.size });
            rows.push({ key: 'fight', field: 'mitigationMinionCumulativeCounts.size', ei: prev.mitigationMinionCumulativeCounts.size, native: next.mitigationMinionCumulativeCounts.size });
            return rows;
        },
    },
    {
        name: 'unit8c.identity',
        unit: '8c',
        description: 'per member (native squad loop vs EI players[]): presence, commander flag, distance, stacked count, character-name count, logs joined',
        run: (ctx) => {
            const { next, prev } = aggregation(ctx).target;
            const tag = aggTags(ctx);
            const rows: Row[] = [];
            for (const k of new Set([...prev.playerStats.keys(), ...next.playerStats.keys()])) {
                const a = prev.playerStats.get(k); const b = next.playerStats.get(k);
                const key = tag(k);
                rows.push({ key, field: 'present', ei: Boolean(a), native: Boolean(b) });
                for (const f of ['isCommander', 'totalDist', 'distCount', 'stackedLogCount', 'logsJoined', 'firstSeenFightTs', 'lastSeenFightDurationMs']) {
                    rows.push({ key, field: f, ei: a?.[f] ?? null, native: b?.[f] ?? null });
                }
                rows.push({ key, field: 'characterNames.size', ei: a?.characterNames?.size ?? null, native: b?.characterNames?.size ?? null });
                rows.push({ key, field: 'profession', ei: a?.profession ?? null, native: b?.profession ?? null });
            }
            return rows;
        },
    },
    {
        name: 'unit8c.fightDiff',
        unit: '8c',
        description: 'fight diff mode: every squad metric, the outcome, and target focus per class',
        tol: { abs: 1e-6 },
        run: (ctx) => {
            const n: any = ingestLogFightDiffMode(log(ctx, ctx.details), 0);
            const e: any = ingestLogFightDiffModeEi(log(ctx, ctx.details), 0);
            const rows: Row[] = [{ key: 'fight', field: 'isWin', ei: e?.isWin ?? null, native: n?.isWin ?? null }];
            const em = new Map((e?.squadMetrics ?? []).map((m: any) => [m.metricId, m.value]));
            for (const m of n?.squadMetrics ?? []) {
                if (m.metricId === 'alliesRevived') continue;   // unit8c.excluded.alliesRevived
                rows.push({ key: m.metricId, field: 'value', ei: (em.get(m.metricId) as any) ?? null, native: m.value });
            }
            const ef = new Map((e?.targetFocus ?? []).map((t: any) => [t.label, t]));
            const nf = new Map((n?.targetFocus ?? []).map((t: any) => [t.label, t]));
            for (const label of new Set([...ef.keys(), ...nf.keys()])) {
                const a: any = ef.get(label); const b: any = nf.get(label);
                rows.push({ key: `focus/${label}`, field: 'damage', ei: a?.damage ?? null, native: b?.damage ?? null });
                rows.push({ key: `focus/${label}`, field: 'hits', ei: a?.hits ?? null, native: b?.hits ?? null });
            }
            return rows;
        },
    },
    {
        name: 'unit8c.excluded.alliesRevived',
        unit: '8c',
        description: 'fight diff mode: the Allies Revived metric',
        note: 'Owner decision (follow-up 18): Allies Revived counts revives (downed squad members picked back up by another player, by hand or a revive skill, as the Revives page attributes them). EI\'s value was `statsAll[0].saved`, the aftercast-save count, which is not a revive count. Checked strictly against the Revives page by fu18.alliesRevived.',
        run: (ctx) => {
            const n: any = ingestLogFightDiffMode(log(ctx, ctx.details), 0);
            const e: any = ingestLogFightDiffModeEi(log(ctx, ctx.details), 0);
            const pick = (f: any) => (f?.squadMetrics ?? []).find((m: any) => m.metricId === 'alliesRevived')?.value ?? null;
            return [{ key: 'alliesRevived', field: 'value', ei: pick(e), native: pick(n) }];
        },
    },
    {
        name: 'unit8c.timeline',
        unit: '8c',
        description: 'timeline entry: squad, friendly and enemy counts and the outcome',
        run: (ctx) => {
            const n: any = computeTimelineAndMapData([log(ctx, ctx.details)], [log(ctx, ctx.details)]).timelineData[0];
            const e: any = computeTimelineAndMapDataEi([log(ctx, ctx.details)], [log(ctx, ctx.details)]).timelineData[0];
            return ['squadCount', 'friendlyCount', 'enemies', 'isWin'].map((f) => ({ key: 'fight', field: f, ei: e?.[f] ?? null, native: n?.[f] ?? null }));
        },
    },
    {
        name: 'unit8c.replayLabel',
        unit: '8c',
        description: 'replay fight label from the native encounter vs from EI fightName',
        run: (ctx) => {
            const payload: any = buildReplayFightPayload(log(ctx, ctx.details), 0);
            if (!payload) return [{ key: 'fight', field: 'payload', ei: null, native: null }];
            const ei = buildFightLabelV2({ zone: ctx.details.fightName || `Fight 1`, durationMs: payload.durationMs, avgPosition: computeFightAvgPosition(ctx.details) });
            return [{ key: 'fight', field: 'label', ei, native: payload.label }];
        },
    },
];
