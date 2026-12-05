/**
 * Unit 8a (player aggregation). Mirrors src/test/__tests__/unit8aPlayerAggregation.oracle.test.ts
 * row by row: the frozen EI-reading aggregator (src/test/legacy/
 * computePlayerAggregationEi.ts, over the shimmed EI half) against the
 * rewritten per-player totals, which read the joined native entity.
 *
 * Both sides get `ctx.details` (EI + native carry set): the legacy aggregator
 * reads native for every slice an EARLIER unit migrated, and EI for the
 * slices unit 8a moved.
 *
 * Deliberate, reviewed differences (cutover report, unit 8a) are never
 * failures in a strict check. Each is routed to a `*.excluded.*` twin with a
 * `note`, so its row count is reported and a mismatch there is the expected
 * difference, not a regression:
 *   - stab: EI rounds boon generation to 3 dp, scaled by duration x squad size;
 *   - dps: EI emits an integer; native is total / duration (strict at 0.5);
 *   - Critical Rate: EI substituted statsAll's whole-fight pair (NPC hits
 *     included); native has the per-target denominator;
 *   - incoming non-damaging condition uptime: absent from axilog's EI output.
 * Strips are compared under the default `count` method, where both sides
 * agree; the duration-method unit fix (follow-up 8) is pinned by the unit test.
 *
 * Keys: `m<entityId>` from the instid join; a key the join cannot resolve
 * becomes `x<n>` (never a name).
 */
import { computePlayerAggregation, normalizeAccountName } from '@axiapps/bridge-metrics';
import { computePlayerAggregation as computePlayerAggregationEi } from '../../../src/test/legacy/computePlayerAggregationEi';
import type { Check, FightContext, Row } from '../types';

const memo = <T>(fn: (ctx: FightContext) => T) => {
    const cache = new WeakMap<object, T>();
    return (ctx: FightContext): T => {
        if (!cache.has(ctx)) cache.set(ctx, fn(ctx));
        return cache.get(ctx)!;
    };
};

/** computePlayerAggregation key (splitPlayersByClass=false) -> anonymous tag. */
const aggTags = memo((ctx) => {
    const map = new Map<string, string>();
    for (const j of ctx.joins) {
        if (!j.player) continue;
        const raw = (j.player.account && j.player.account !== 'Unknown') ? j.player.account : (j.player.name || 'Unknown');
        const key = normalizeAccountName(String(raw));
        const tag = ctx.anon(j.entity);
        map.set(key, map.has(key) && map.get(key) !== tag ? `${map.get(key)}+` : tag);
    }
    const unknown = new Map<string, string>();
    return (key: string) => map.get(key) ?? (unknown.get(key) ?? (unknown.set(key, `x${unknown.size + 1}`), unknown.get(key)!));
});

const aggregation = memo((ctx) => {
    const opts = { validLogs: [{ filePath: `fight-${ctx.index}`, details: ctx.details }], method: 'count' as any, skillDamageSource: 'target', splitPlayersByClass: false };
    return { next: computePlayerAggregation(opts), prev: (computePlayerAggregationEi as any)(opts) };
});

const SCALARS = [
    'downContrib', 'cleanses', 'strips', 'healing', 'barrier', 'cc', 'interrupts', 'dodges', 'downs', 'deaths',
    'kills', 'enemyDowns', 'damageTaken', 'breakbar', 'blocks', 'evades', 'misses', 'invulns', 'damage', 'revives',
    'squadActiveMs', 'defenseActiveMs', 'supportActiveMs', 'healingActiveMs', 'totalFightMs', 'logsJoined',
];

/** One row per (member, field) over the union of both sides' players. */
const perMember = (ctx: FightContext, each: (key: string, a: any, b: any, push: (field: string, ei: any, nat: any) => void) => void): Row[] => {
    const { next, prev } = aggregation(ctx);
    const tag = aggTags(ctx);
    const rows: Row[] = [];
    for (const k of new Set([...next.playerStats.keys(), ...prev.playerStats.keys()])) {
        const key = tag(k);
        each(key, prev.playerStats.get(k), next.playerStats.get(k), (field, ei, nat) => rows.push({ key, field, ei: ei ?? null, native: nat ?? null }));
    }
    return rows;
};

/** Every numeric field of a `Record<string, number>` member, union of both sides. */
const recordRows = (prop: string, skip: (field: string) => boolean = () => false) => (ctx: FightContext) =>
    perMember(ctx, (_key, a, b, push) => {
        const ra = a?.[prop] ?? {}; const rb = b?.[prop] ?? {};
        for (const f of new Set([...Object.keys(ra), ...Object.keys(rb)])) {
            if (skip(f)) continue;
            push(`${prop}.${f}`, ra[f] ?? 0, rb[f] ?? 0);
        }
    });

const DMOD_FIELDS = ['damageGain', 'hitCount', 'totalHitCount', 'totalDamage'];

export const unit8aChecks: Check[] = [
    {
        name: 'unit8a.scalars',
        unit: '8a',
        description: 'per member: the playerStats dashboard scalars (defenses, support, cc, healing, per-target kills/downs/interrupts, damage, active time)',
        tol: { abs: 1e-6 },
        run: (ctx) => perMember(ctx, (_key, a, b, push) => { for (const f of SCALARS) push(f, a?.[f], b?.[f]); }),
    },
    {
        name: 'unit8a.dps',
        unit: '8a',
        description: 'per member: dps (EI integer vs native total / duration), within 0.5 per log',
        tol: { abs: 0.5 },
        run: (ctx) => perMember(ctx, (_key, a, b, push) => push('dps', a?.dps, b?.dps)),
    },
    {
        name: 'unit8a.excluded.stab',
        unit: '8a',
        description: 'per member: stability generated (EI 3-dp rounded generation vs native)',
        note: 'EI rounds generation to 3 dp and stability is intensity, so the error scales with duration x squad size (0.886 s max on the fixture). Native is right.',
        run: (ctx) => perMember(ctx, (_key, a, b, push) => push('stab', a?.stab, b?.stab)),
    },
    {
        name: 'unit8a.professions',
        unit: '8a',
        description: 'per member: profession time by elite spec (activeTimes vs replay active_ms, profession vs elite_spec)',
        run: (ctx) => perMember(ctx, (_key, a, b, push) => {
            const ta = a?.professionTimeMs ?? {}; const tb = b?.professionTimeMs ?? {};
            for (const p of new Set([...Object.keys(ta), ...Object.keys(tb)])) push(`professionTimeMs.${p}`, ta[p] ?? 0, tb[p] ?? 0);
        }),
    },
    {
        name: 'unit8a.defenseTotals',
        unit: '8a',
        description: 'per member per defense metric (blocks.defenses + damage.taken + minions)',
        run: recordRows('defenseTotals'),
    },
    {
        name: 'unit8a.defenseMinions',
        unit: '8a',
        description: 'per member per minion name: minion damage taken (blocks.minions via catalogs.minions)',
        run: recordRows('defenseMinionDamageTaken'),
    },
    {
        name: 'unit8a.supportTotals',
        unit: '8a',
        description: 'per member per support metric (blocks.support + cc stun fields + contribution strips), times in seconds',
        tol: { abs: 1e-6 },
        run: recordRows('supportTotals'),
    },
    {
        name: 'unit8a.healingTotals',
        unit: '8a',
        description: 'per member: healing/downed/barrier by squad/group/self/off-squad (detail.by_ally) and res-utility casts',
        run: recordRows('healingTotals'),
    },
    {
        name: 'unit8a.offenseTotals',
        unit: '8a',
        description: 'per member per offense column and rate weight (curated per_target.detail), Critical Rate excluded',
        run: (ctx) => [
            ...recordRows('offenseTotals', (f) => f === 'criticalRate')(ctx),
            ...recordRows('offenseRateWeights', (f) => f === 'criticalRate')(ctx),
        ],
    },
    {
        name: 'unit8a.excluded.criticalRate',
        unit: '8a',
        description: 'per member: Critical Rate numerator and weight',
        note: 'EI statsTargets has no critableDirectDamageCount, so EI substituted statsAll\'s whole-fight pair (NPC hits included). Native sums the per-target enemy pair. Native is right.',
        run: (ctx) => perMember(ctx, (_key, a, b, push) => {
            push('offenseTotals.criticalRate', a?.offenseTotals?.criticalRate ?? 0, b?.offenseTotals?.criticalRate ?? 0);
            push('offenseRateWeights.criticalRate', a?.offenseRateWeights?.criticalRate ?? 0, b?.offenseRateWeights?.criticalRate ?? 0);
        }),
    },
    {
        name: 'unit8a.damageMods',
        unit: '8a',
        description: 'per member per modifier id: outgoing and incoming damage-modifier totals (damage_mods overall)',
        tol: { abs: 1e-6 },
        run: (ctx) => perMember(ctx, (_key, a, b, push) => {
            for (const prop of ['damageModTotals', 'incomingDamageModTotals']) {
                const ma = a?.[prop] ?? {}; const mb = b?.[prop] ?? {};
                for (const id of new Set([...Object.keys(ma), ...Object.keys(mb)])) {
                    for (const f of DMOD_FIELDS) push(`${prop}.${id}.${f}`, ma[id]?.[f] ?? null, mb[id]?.[f] ?? null);
                }
            }
        }),
    },
    {
        name: 'unit8a.excluded.incomingUptime',
        unit: '8a',
        description: 'per member per condition: incoming non-damaging condition applicationsFromUptime (self_effects)',
        note: 'axilog\'s EI output never put a condition in squad buffUptimes, so the EI side is absent on every axilog parse. Native supplies it (absent -> present).',
        run: (ctx) => perMember(ctx, (_key, a, b, push) => {
            const ca = a?.incomingConditions ?? {}; const cb = b?.incomingConditions ?? {};
            for (const n of new Set([...Object.keys(ca), ...Object.keys(cb)])) {
                if (ca[n]?.applicationsFromUptime === undefined && cb[n]?.applicationsFromUptime === undefined) continue;
                push(`incomingConditions.${n}.applicationsFromUptime`, ca[n]?.applicationsFromUptime ?? null, cb[n]?.applicationsFromUptime ?? null);
            }
        }),
    },
];
