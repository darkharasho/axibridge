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
import { curatedTargetEntities } from '@axiapps/bridge-metrics';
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

/** The top-list boards (fenced `rank name value` rows). */
const TOP_LISTS = new Set([
    'Damage', 'Down Contribution', 'Healing', 'Barrier', 'Cleanses', 'Boon Strips', 'CC', 'Stability', 'Revives',
    'Distance to Tag', 'Kills', 'Downs', 'Breakbar Damage', 'Damage Taken', 'Deaths', 'Dodges', 'Damage Mitigation',
    'Blocks', 'Evades', 'Invulns',
].map((n) => `${n}:`));

/**
 * A top list without its tie order: the multiset of values, plus the
 * multiset of `name value` pairs whose value is NOT the board's cut-off value
 * (at the cut-off a tie decides WHICH equal-valued player makes the board).
 * A real error — a wrong value, a value on the wrong player — still shows.
 */
const tieInsensitive = (value: string): string => {
    const lines = value.split('\n').filter((l) => /\d\s*$/.test(l) && !/^```/.test(l)).map((l) => l.replace(/^\s*\d+\s+/, '').trim());
    const valueOf = (l: string) => (l.match(/([\d,.]+)\s*$/) ?? ['', ''])[1];
    const values = lines.map(valueOf);
    const cutoff = values.length ? values[values.length - 1] : '';
    const pairs = lines.filter((l) => valueOf(l) !== cutoff).sort();
    return `${[...values].sort().join('|')}\n${pairs.join('\n')}`;
};

/** One redacted row per field, keyed by its stat label (ordinal-suffixed for repeats). */
const fieldRows = (next: any[], prev: any[], keep: (name: string) => boolean, prefix: string, normalize?: (name: string, value: string) => string): Row[] => {
    const flat = (list: any[]) => list.flatMap((e) => e?.fields ?? []).filter((f: any) => keep(String(f?.name ?? '')));
    const a = flat(prev); const b = flat(next);
    const text = (f: any) => (f ? `${f.name}\n${normalize ? normalize(String(f.name), String(f.value)) : f.value}` : null);
    const rows: Row[] = [{ key: prefix, field: 'fields.length', ei: a.length, native: b.length }];
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const label = String(a[i]?.name ?? b[i]?.name ?? '').replace(/[^\w ]/g, '').trim() || 'spacer';
        rows.push({ key: `${prefix}/${i}:${label}`, field: 'value', ei: text(a[i]), native: text(b[i]), redact: true });
    }
    return rows;
};

/** Strict: tie order and the tied cut-off row are the reviewed difference (see `unit10.excluded.tieOrder`). */
const strictValue = (name: string, value: string) => (TOP_LISTS.has(name) ? tieInsensitive(value) : value);
/** Boards routed to their own excluded twins. */
const EXCLUDED = new Set(['Stability:', 'Damage Mitigation:', 'Distance to Tag:']);

/** True when some curated enemy's team colour is `unknown` (an id the team table cannot colour, or no team). */
const unresolvedEnemyTeam = (ctx: FightContext) =>
    curatedTargetEntities(ctx.details).some((e: any) => e?.team === 'unknown' || !e?.team);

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
        fields: fieldRows(next, prev, (n) => !EXCLUDED.has(n), 'combined', strictValue),
        // Native gives each entity a team COLOUR; an enemy team whose id has no
        // colour reads `unknown`, the same as arcdps's no-team (team 0), so the
        // split cannot tell them apart and falls back to the combined summary.
        // EI split those enemies into an "Unknown team" by raw id. Such fights go
        // to the excluded twin.
        ...(unresolvedEnemyTeam(ctx)
            ? { split: [{ key: 'split', field: 'routed', ei: 'unknown-colour team', native: 'unknown-colour team' }] as Row[],
                unknownTeam: fieldRows(nextSplit, prevSplit, (n) => !EXCLUDED.has(n), 'split', strictValue) }
            : { split: fieldRows(nextSplit, prevSplit, (n) => !EXCLUDED.has(n), 'split', strictValue), unknownTeam: [] as Row[] }),
        tieOrder: fieldRows(next, prev, (n) => TOP_LISTS.has(n) && !EXCLUDED.has(n), 'ties'),
        stability: fieldRows(next, prev, (n) => n === 'Stability:', 'stability'),
        mitigation: fieldRows(next, prev, (n) => n === 'Damage Mitigation:', 'mitigation', strictValue),
        tagCommander: fieldRows(next, prev, (n) => n === 'Distance to Tag:', 'tag', strictValue),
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
        description: 'every embed field except Stability, Damage Mitigation and Distance to Tag; summaries byte for byte, top lists without tie order (redacted)',
        run: async (ctx) => (await rowsFor(ctx)).fields,
    },
    {
        name: 'unit10.teamSplit',
        unit: '10',
        description: 'the same with the enemy summary split by WvW team',
        run: async (ctx) => (await rowsFor(ctx)).split,
    },
    {
        name: 'unit10.excluded.tieOrder',
        unit: '10',
        description: 'the top lists byte for byte, tie order included',
        note: 'Ties on a board were in EI players[] order (arcdps agent order), which native does not carry; native orders ties by name. A tie at the 10th row also decides which of the tied players is shown. The strict check compares the boards without tie order.',
        run: async (ctx) => (await rowsFor(ctx)).tieOrder,
    },
    {
        name: 'unit10.excluded.mitigation',
        unit: '10',
        description: 'the Damage Mitigation board (without tie order)',
        note: 'A squad member with neither account nor character name: the aggregator files their mitigation under "Unknown"; EI looked them up by an undefined name and dropped them, native finds them. Native is right.',
        run: async (ctx) => (await rowsFor(ctx)).mitigation,
    },
    {
        name: 'unit10.excluded.unknownTeam',
        unit: '10',
        description: 'the per-team split in fights where an enemy team has no colour',
        note: 'Native gives each entity a team colour; an enemy team id the WvW team table cannot colour reads "unknown", exactly like arcdps team 0 (no team), so native cannot tell an unresolved team from no team and shows the combined Enemy Summary (the existing untagged-enemy rule). EI split those enemies into an "Unknown team" by raw id.',
        run: async (ctx) => (await rowsFor(ctx)).unknownTeam,
    },
    {
        name: 'unit10.excluded.tagCommander',
        unit: '10',
        description: 'the Distance to Tag board (without tie order)',
        note: 'Owner decision (follow-up 20): the commander is left out, as the app\'s Closest to Tag board does. The EI embed tested an `isCommander` flag no row carried, so it always listed the commander (distance ~0) at the top.',
        run: async (ctx) => (await rowsFor(ctx)).tagCommander,
    },
    {
        name: 'unit10.excluded.stability',
        unit: '10',
        description: 'the Stability top list',
        note: 'Unit 6 3-dp rounding: EI rounds generation to 3 dp, scaled by duration x squad size; displayed values move by about 1 and near-ties can reorder. Native is right. Top-list ties elsewhere break on the display name rather than EI agent order (cutover report, unit 10).',
        run: async (ctx) => (await rowsFor(ctx)).stability,
    },
];
