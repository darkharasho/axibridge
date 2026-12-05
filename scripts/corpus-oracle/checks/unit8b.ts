/**
 * Unit 8b (aggregators). Mirrors src/test/__tests__/unit8bAggregators.oracle.test.ts:
 * the shared native fight-level helpers, commander stats and the incremental
 * aggregator's own slices against the frozen EI copies in src/test/legacy/,
 * over the details exactly as the app holds them (EI + native carry set,
 * shimmed).
 *
 * Deliberate, reviewed differences are routed to `*.excluded.*` twins:
 *   - same-second damage spikes: EI listed them in players[] order, native
 *     tie-breaks on member key; compared as a count strictly and in order in
 *     the twin.
 *
 * Keys are `fight`, party numbers, modifier ids, skill/buff ids or field
 * names. Commander and squad-composition identity rows are `redact: true`.
 */
import {
    computePlayerAggregation,
    getFightDownsDeaths,
    getFightOutcome,
    getFightSquadCount,
    getFightFriendlyCount,
    getFightEnemyCount,
    getFightEnemyClassLabels,
    partitionSquadPlayers,
    resolveProfessionLabel,
} from '@axiapps/bridge-metrics';
import {
    getFightDownsDeaths as getFightDownsDeathsEi,
    getFightOutcome as getFightOutcomeEi,
} from '../../../src/test/legacy/computePlayerAggregationEi';
import { ingestLogCommanderStats } from '../../../src/renderer/stats/computeCommanderStats';
import { ingestLogCommanderStats as ingestLogCommanderStatsEi } from '../../../src/test/legacy/computeCommanderStatsEi';
import { IncrementalAggregator, buildReplayFightPayload } from '../../../src/renderer/stats/incrementalAggregation';
import {
    processIncomingDamagePerSecondEi,
    processSquadCompEi,
    computeSquadDpsSamplesEi,
    computeDamageSpikeEventsEi,
} from '../../../src/test/legacy/incrementalAggregationEi';
import type { Check, FightContext, Row } from '../types';

const memo = <T>(fn: (ctx: FightContext) => T) => {
    const cache = new WeakMap<object, T>();
    return (ctx: FightContext): T => {
        if (!cache.has(ctx)) cache.set(ctx, fn(ctx));
        return cache.get(ctx)!;
    };
};

const log = (ctx: FightContext, details: any) => ({ filePath: `fight-${ctx.index}`, status: 'success', details });

const frame = memo((ctx) => {
    const agg = new IncrementalAggregator({ omitReplay: true } as any);
    agg.ingestLog(log(ctx, ctx.details));
    return agg.exportFrameState() as any;
});

const commander = memo((ctx) => {
    const next = new Map<string, any>();
    const prev = new Map<string, any>();
    ingestLogCommanderStats(log(ctx, ctx.details), 0, next);
    (ingestLogCommanderStatsEi as any)(log(ctx, ctx.details), 0, prev);
    return { next: [...next.values()][0] ?? null, prev: [...prev.values()][0] ?? null };
});

const COMMANDER_TOTALS = ['fights', 'wins', 'losses', 'totalDurationMs', 'totalSquadCount', 'totalEnemyCount', 'totalKills',
    'totalDowns', 'totalCommanderDowns', 'totalCommanderDeaths', 'totalAlliesDown', 'totalAlliesDead', 'totalDamageTaken',
    'totalIncomingBarrierAbsorbed', 'totalIncomingStrips', 'totalIncomingCC', 'boonWeightedPctMs', 'boonDurationMs', 'boonEntriesSeen'];
const COMMANDER_FIGHT = ['isWin', 'squadCount', 'enemyCount', 'kills', 'downs', 'commanderDowns', 'commanderDeaths', 'alliesDown',
    'alliesDead', 'timeToFirstEnemyDownMs', 'timeToFirstEnemyDeathMs', 'downToKillConversionMs', 'hadEarlyDown', 'wasStalledPush',
    'commanderDiedAtMs', 'squadDeathsAfterTagDeath', 'enemyKillsAfterTagDeath', 'boonUptimePct', 'boonEntries'];

const sum = (xs: number[]) => xs.reduce((a, b) => a + Number(b || 0), 0);

export const unit8bChecks: Check[] = [
    {
        name: 'unit8b.fight',
        unit: '8b',
        description: 'per fight: squad/enemy downs and deaths, outcome, squad/friendly/enemy counts (shared native helpers vs EI)',
        run: (ctx) => {
            const n = getFightDownsDeaths(ctx.details);
            const e = getFightDownsDeathsEi(ctx.eiOnly);
            const { squadPrimaries, pugPrimaries } = partitionSquadPlayers(ctx.eiOnly.players ?? []);
            const targets = (ctx.eiOnly.targets ?? []).filter((t: any) => !t?.isFake);
            return [
                ...Object.keys(e).map((f) => ({ key: 'fight', field: f, ei: (e as any)[f], native: (n as any)[f] })),
                { key: 'fight', field: 'outcome', ei: getFightOutcomeEi(ctx.eiOnly), native: getFightOutcome(ctx.details) },
                { key: 'fight', field: 'squadCount', ei: squadPrimaries.length, native: getFightSquadCount(ctx.details) },
                { key: 'fight', field: 'friendlyCount', ei: pugPrimaries.length, native: getFightFriendlyCount(ctx.details) },
                { key: 'fight', field: 'enemyCount', ei: targets.length, native: getFightEnemyCount(ctx.details) },
            ];
        },
    },
    {
        name: 'unit8b.enemyClasses',
        unit: '8b',
        description: 'per enemy class: count of curated enemies (EI targets[].profession vs native elite_spec)',
        run: (ctx) => {
            const count = (labels: string[]) => labels.reduce((m, l) => m.set(l, (m.get(l) ?? 0) + 1), new Map<string, number>());
            const ei = count((ctx.eiOnly.targets ?? []).filter((t: any) => !t?.isFake)
                .map((t: any) => resolveProfessionLabel(t.profession && t.profession !== 'Unknown' ? t.profession : (t.name || t.id))));
            const nat = count(getFightEnemyClassLabels(ctx.details));
            return [...new Set([...ei.keys(), ...nat.keys()])].map((k) => ({ key: k, field: 'count', ei: ei.get(k) ?? 0, native: nat.get(k) ?? 0 }));
        },
    },
    {
        name: 'unit8b.aggregatorFight',
        unit: '8b',
        description: 'computePlayerAggregation fight-level accumulators (wins, losses, squad size, enemies, downs, deaths)',
        run: (ctx) => {
            const r: any = computePlayerAggregation({ validLogs: [log(ctx, ctx.details)], method: 'count' as any, skillDamageSource: 'target', splitPlayersByClass: false });
            const e = getFightDownsDeathsEi(ctx.eiOnly);
            const { squadPrimaries } = partitionSquadPlayers(ctx.eiOnly.players ?? []);
            return [
                { key: 'fight', field: 'totalSquadSizeAccum', ei: squadPrimaries.length, native: r.totalSquadSizeAccum },
                { key: 'fight', field: 'totalSquadDeaths', ei: e.squadDeaths, native: r.totalSquadDeaths },
                { key: 'fight', field: 'totalEnemyDeaths', ei: e.enemyDeaths, native: r.totalEnemyDeaths },
                { key: 'fight', field: 'wins', ei: getFightOutcomeEi(ctx.eiOnly) ? 1 : 0, native: r.wins },
            ];
        },
    },
    {
        name: 'unit8b.commander',
        unit: '8b',
        description: 'commander entry totals and the fight row (native commander/defenses/boons/replay vs EI)',
        tol: { abs: 1e-6 },
        run: (ctx) => {
            const { next, prev } = commander(ctx);
            const rows: Row[] = [{ key: 'cmd', field: 'account', ei: prev?.account ?? null, native: next?.account ?? null, redact: true }];
            if (!next || !prev) return rows;
            for (const f of COMMANDER_TOTALS) rows.push({ key: 'cmd', field: f, ei: prev[f], native: next[f] });
            const a = prev.fightRows[0] ?? {}; const b = next.fightRows[0] ?? {};
            for (const f of COMMANDER_FIGHT) rows.push({ key: 'cmd/fight', field: f, ei: a[f] ?? null, native: b[f] ?? null });
            rows.push({ key: 'cmd/fight', field: 'incomingDamageBuckets5s.sum', ei: sum(a.incomingDamageBuckets5s ?? []), native: sum(b.incomingDamageBuckets5s ?? []) });
            rows.push({ key: 'cmd/fight', field: 'incomingBoonBuckets5s.sum', ei: sum(a.incomingBoonBuckets5s ?? []), native: sum(b.incomingBoonBuckets5s ?? []) });
            for (const id of new Set([...prev.incomingSkillMap.keys(), ...next.incomingSkillMap.keys()])) {
                const x = prev.incomingSkillMap.get(id); const y = next.incomingSkillMap.get(id);
                rows.push({ key: `cmd/${id}`, field: 'damage', ei: x?.damage ?? null, native: y?.damage ?? null });
                rows.push({ key: `cmd/${id}`, field: 'hits', ei: x?.hits ?? null, native: y?.hits ?? null });
                rows.push({ key: `cmd/${id}`, field: 'name', ei: x?.name ?? null, native: y?.name ?? null });
            }
            for (const id of new Set([...prev.incomingBoonMap.keys(), ...next.incomingBoonMap.keys()])) {
                rows.push({ key: `cmd/${id}`, field: 'uptimePctWeightedMs', ei: prev.incomingBoonMap.get(id)?.uptimePctWeightedMs ?? null, native: next.incomingBoonMap.get(id)?.uptimePctWeightedMs ?? null });
            }
            return rows;
        },
    },
    {
        name: 'unit8b.incomingDamage',
        unit: '8b',
        description: 'squad incoming damage per second: total, length, per-second sum, 5 s buckets',
        tol: { abs: 1e-6 },
        run: (ctx) => {
            const n = frame(ctx).incomingDamageEntries?.[0];
            const e = processIncomingDamagePerSecondEi(log(ctx, ctx.eiOnly), 0);
            const rows: Row[] = [
                { key: 'fight', field: 'total', ei: e.total, native: n?.total ?? null },
                { key: 'fight', field: 'perSecond.length', ei: e.perSecond.length, native: n?.perSecond?.length ?? null },
                { key: 'fight', field: 'perSecond.sum', ei: sum(e.perSecond), native: sum(n?.perSecond ?? []) },
            ];
            e.buckets5s.forEach((v: number, i: number) => rows.push({ key: `b${i}`, field: 'bucket5s', ei: v, native: n?.buckets5s?.[i] ?? null }));
            return rows;
        },
    },
    {
        name: 'unit8b.squadComp',
        unit: '8b',
        description: 'squad composition per party: member count and class counts; party roster identity (redacted)',
        run: (ctx) => {
            const n = frame(ctx).squadCompEntries?.[0]?.result;
            const e = processSquadCompEi(log(ctx, ctx.eiOnly), 0).result;
            const rows: Row[] = [];
            const parties = new Set<number>([...(e.parties ?? []), ...(n?.parties ?? [])].map((p: any) => p.party));
            for (const party of parties) {
                const a = (e.parties ?? []).find((p: any) => p.party === party);
                const b = (n?.parties ?? []).find((p: any) => p.party === party);
                rows.push({ key: `g${party}`, field: 'members', ei: a?.players?.length ?? 0, native: b?.players?.length ?? 0 });
                for (const cls of new Set([...Object.keys(a?.classCounts ?? {}), ...Object.keys(b?.classCounts ?? {})])) {
                    rows.push({ key: `g${party}`, field: `class.${cls}`, ei: a?.classCounts?.[cls] ?? 0, native: b?.classCounts?.[cls] ?? 0 });
                }
                rows.push({ key: `g${party}`, field: 'roster', ei: JSON.stringify(a?.players ?? []), native: JSON.stringify(b?.players ?? []), redact: true });
            }
            return rows;
        },
    },
    {
        name: 'unit8b.replayDamage',
        unit: '8b',
        description: 'replay squad DPS samples (count, sum) and damage-spike count from the native damage lanes',
        run: (ctx) => {
            const payload: any = buildReplayFightPayload(log(ctx, ctx.details), 0);
            // No replay payload (no arena projection for this map): neither the
            // EI-era nor the native code builds DPS samples or spikes, so there is
            // nothing to compare. The gate is the native movement data on both
            // sides, unchanged by unit 8b.
            if (!payload) return [{ key: 'fight', field: 'payload', ei: 'not built', native: 'not built' }];
            const dps = computeSquadDpsSamplesEi(ctx.eiOnly);
            const spikes = computeDamageSpikeEventsEi(ctx.eiOnly);
            return [
                { key: 'fight', field: 'dpsSamples.length', ei: dps.length, native: payload?.dpsSamples?.length ?? null },
                { key: 'fight', field: 'dpsSamples.sum', ei: sum(dps.map((d) => d.squadDps)), native: sum((payload?.dpsSamples ?? []).map((d: any) => d.squadDps)) },
                { key: 'fight', field: 'spikes.length', ei: spikes.length, native: payload?.damageSpikeEvents?.length ?? null },
            ];
        },
    },
    {
        name: 'unit8b.excluded.spikeOrder',
        unit: '8b',
        description: 'damage spikes in emitted order (time, magnitude)',
        note: 'Same-second spikes were in roster order (EI players[] vs native entities); native tie-breaks on member key. Neither is wrong.',
        run: (ctx) => {
            const payload: any = buildReplayFightPayload(log(ctx, ctx.details), 0);
            if (!payload) return [{ key: 'fight', field: 'payload', ei: 'not built', native: 'not built' }];
            const spikes = computeDamageSpikeEventsEi(ctx.eiOnly);
            return spikes.map((s, i) => ({ key: `s${i}`, field: 'magnitude', ei: s.magnitude, native: payload?.damageSpikeEvents?.[i]?.magnitude ?? null }));
        },
    },
    {
        name: 'unit8b.damageMods',
        unit: '8b',
        description: 'damage-modifier catalog (name, direction) and personal-modifier keys',
        run: (ctx) => {
            const f = frame(ctx);
            const eiMap = ctx.eiOnly.damageModMap ?? {};
            const rows: Row[] = [];
            for (const k of new Set([...Object.keys(eiMap), ...Object.keys(f.mergedDamageModMap ?? {})])) {
                rows.push({ key: k, field: 'name', ei: eiMap[k]?.name ?? null, native: f.mergedDamageModMap?.[k]?.name ?? null });
                rows.push({ key: k, field: 'incoming', ei: eiMap[k] ? Boolean(eiMap[k].incoming) : null, native: f.mergedDamageModMap?.[k] ? f.mergedDamageModMap[k].incoming : null });
            }
            const eiKeys = new Set<string>();
            for (const ids of Object.values<any>(ctx.eiOnly.personalDamageMods ?? {})) for (const id of ids ?? []) eiKeys.add(`d${id}`);
            const natKeys = new Set<string>(f.personalDamageModKeys ?? []);
            for (const k of new Set([...eiKeys, ...natKeys])) rows.push({ key: k, field: 'personal', ei: eiKeys.has(k), native: natKeys.has(k) });
            return rows;
        },
    },
];
