/**
 * Unit 10 (Discord). Mirrors src/test/__tests__/unit10Discord.oracle.test.ts:
 * the rich embed `DiscordNotifier` posts, built from the native report, vs the
 * frozen pre-migration notifier (src/test/legacy/discordEi.ts) over the same
 * app-held details (EI + native carry set, shimmed).
 *
 * Nothing is sent: `axios.post` is swapped for a capture for the duration of
 * one build and restored. Every stat is enabled. `timestamp` and the footer
 * clock are left out (wall-clock, not log data).
 *
 * PRIVACY: field values carry player names, so every value row is
 * `redact: true` — the runner reports only match/differ, keyed by the field's
 * stat label. The Stability board is routed to an excluded twin (unit 6's
 * 3-dp rounding, reviewed in the cutover report).
 */
import axios from 'axios';
import { DiscordNotifier } from '../../../src/main/discord';
import { DiscordNotifier as DiscordNotifierEi } from '../../../src/test/legacy/discordEi';
import type { Check, FightContext, Row } from '../types';

const ALL_STATS = {
    showSquadSummary: true, showEnemySummary: true, showIncomingStats: true, showClassSummary: true,
    showDamage: true, showDownContribution: true, showHealing: true, showBarrier: true, showCleanses: true,
    showBoonStrips: true, showCC: true, showStability: true, showResurrects: true, showDistanceToTag: true,
    showKills: true, showDowns: true, showBreakbarDamage: true, showDamageTaken: true, showDeaths: true,
    showDodges: true, showDamageMitigation: true, showBlocks: true, showEvades: true, showInvulns: true,
    maxTopListRows: 10, includeMapSlice: false, classDisplay: 'short',
};

const capture = async (Notifier: any, details: any, split: boolean): Promise<any[]> => {
    const bodies: any[] = [];
    const original = axios.post;
    (axios as any).post = async (_url: string, body: any) => { bodies.push(body); return { status: 204, data: {} }; };
    try {
        const n = new Notifier();
        n.setDestinations([{ id: 'w', kind: 'webhook', url: 'https://discord.invalid/x' }]);
        n.setEmbedStatSettings(ALL_STATS);
        await n.sendLog({ permalink: 'https://dps.report/x', id: 'corpus', filePath: 'fight', mode: 'embed', splitEnemiesByTeam: split }, details);
    } finally {
        (axios as any).post = original;
    }
    return bodies.flatMap((b) => b?.embeds ?? []);
};

const memo = <T>(fn: (ctx: FightContext) => Promise<T>) => {
    const cache = new WeakMap<object, Promise<T>>();
    return (ctx: FightContext) => {
        if (!cache.has(ctx)) cache.set(ctx, fn(ctx));
        return cache.get(ctx)!;
    };
};

const embeds = memo(async (ctx) => ({
    next: await capture(DiscordNotifier, ctx.details, false),
    prev: await capture(DiscordNotifierEi, ctx.details, false),
    nextSplit: await capture(DiscordNotifier, ctx.details, true),
    prevSplit: await capture(DiscordNotifierEi, ctx.details, true),
}));

/** One redacted row per field, keyed by its stat label (ordinal-suffixed for repeats). */
const fieldRows = (next: any[], prev: any[], keep: (name: string) => boolean, prefix: string): Row[] => {
    const flat = (list: any[]) => list.flatMap((e) => e?.fields ?? []).filter((f: any) => keep(String(f?.name ?? '')));
    const a = flat(prev); const b = flat(next);
    const rows: Row[] = [{ key: prefix, field: 'fields.length', ei: a.length, native: b.length }];
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const label = String(a[i]?.name ?? b[i]?.name ?? '').replace(/[^\w ]/g, '').trim() || 'spacer';
        rows.push({ key: `${prefix}/${i}:${label}`, field: 'value', ei: a[i] ? `${a[i].name}\n${a[i].value}` : null, native: b[i] ? `${b[i].name}\n${b[i].value}` : null, redact: true });
    }
    return rows;
};

/** All four checks share one capture per fight (memoised on the context). */
const rowsFor = memo(async (ctx) => {
    const { next, prev, nextSplit, prevSplit } = await embeds(ctx);
    const head = (list: any[]) => list[0] ?? {};
    return {
        header: [
            { key: 'embed', field: 'title', ei: head(prev).title ?? null, native: head(next).title ?? null, redact: true },
            { key: 'embed', field: 'description', ei: head(prev).description ?? null, native: head(next).description ?? null, redact: true },
            { key: 'embed', field: 'color', ei: head(prev).color ?? null, native: head(next).color ?? null },
            { key: 'embed', field: 'embeds.length', ei: prev.length, native: next.length },
        ] as Row[],
        fields: fieldRows(next, prev, (n) => n !== 'Stability:', 'combined'),
        split: fieldRows(nextSplit, prevSplit, (n) => n !== 'Stability:', 'split'),
        stability: fieldRows(next, prev, (n) => n === 'Stability:', 'stability'),
    };
});

export const unit10Checks: Check[] = [
    {
        name: 'unit10.header',
        unit: '10',
        description: 'embed title, description (recorder, duration), colour and embed count (title/description redacted)',
        run: async (ctx) => (await rowsFor(ctx)).header,
    },
    {
        name: 'unit10.fields',
        unit: '10',
        description: 'every embed field (summaries, classes, incoming, top lists) except Stability, byte for byte (redacted)',
        run: async (ctx) => (await rowsFor(ctx)).fields,
    },
    {
        name: 'unit10.teamSplit',
        unit: '10',
        description: 'the same with the enemy summary split by WvW team',
        run: async (ctx) => (await rowsFor(ctx)).split,
    },
    {
        name: 'unit10.excluded.stability',
        unit: '10',
        description: 'the Stability top list',
        note: 'Unit 6 3-dp rounding: EI rounds generation to 3 dp, scaled by duration x squad size; displayed values move by about 1 and near-ties can reorder. Native is right. Top-list ties elsewhere break on the display name rather than EI agent order (cutover report, unit 10).',
        run: async (ctx) => (await rowsFor(ctx)).stability,
    },
];
