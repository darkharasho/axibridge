/**
 * Unit 7 (rotation & skills). Mirrors src/test/__tests__/unit7RotationSkills.oracle.test.ts
 * row by row: the frozen EI-reading copies in src/test/legacy/ (what the app
 * computed before unit 7, over the shimmed EI half) against the rewritten
 * native readers (computeSkillUsageData, computeRotationTimeline,
 * computePlayerAggregation's three computeSpecialTables inputs).
 *
 * Both sides get `ctx.details` (EI + native carry set): the legacy aggregator
 * reads native for every OTHER migrated unit, and the legacy skill-usage and
 * rotation copies read EI fields only.
 *
 * Deliberate, reviewed differences (cutover report, unit 7) are never failures
 * in a strict check. Each one is routed to a `*.excluded.*` twin carrying a
 * `note`, so its row count is reported and a mismatch there is the expected
 * difference, not a regression:
 *   - auto_attack: EI skillMap never carried it, native catalog does (F1).
 *     APM no-auto / no-procs are compared strictly with ONE auto rule (native
 *     catalog flag, else the name heuristic) on both sides, and as displayed
 *     (each side's own rule) one-sided: native <= EI.
 *   - icon fallback / merged rows: either side GENERIC or empty, the canonical
 *     id has no art of its own (native borrows a same-name member's), or the
 *     row is canonical-merged and native shows the canonical id's own art
 *     (EI showed whichever member id it pushed first).
 *   - proc flags false vs undefined: strict compares truthiness; the raw twin
 *     counts the undefined -> false materializations.
 *   - members with no collected casts (casts absent): native drops them from
 *     skill usage; EI listed them with 0 casts.
 *
 * Keys: `m<entityId>` from the instid join; a key the join cannot resolve
 * becomes `x<n>` (never a name).
 */
import {
    canonicalNativeSkillId,
    computePlayerAggregation,
    getEntityCasts,
    getEntityProfession,
    normalizeAccountName,
    toSignedSkillId,
    GENERIC_SKILL_ICON,
} from '@axiapps/bridge-metrics';
import { computeSkillUsageData } from '../../../src/renderer/stats/computeSkillUsageData';
import { computeSkillUsageDataEi } from '../../../src/test/legacy/computeSkillUsageDataEi';
import {
    createRotationTimelineAccumulator,
    decodeRotation,
    ingestLogRotationTimeline,
    type RotationTimelineAccumulator,
} from '../../../src/renderer/stats/computeRotationTimeline';
import { ingestLogRotationTimelineEi } from '../../../src/test/legacy/computeRotationTimelineEi';
import { computePlayerAggregation as computePlayerAggregationEi } from '../../../src/test/legacy/computePlayerAggregationEi';
import { isAutoAttackName } from '../../../src/renderer/stats/utils/dashboardUtils';
import { isApmPseudoAction } from '../../../src/renderer/stats/utils/apmPseudoActions';
import type { Check, FightContext, Row } from '../types';

// ─── memo + identity ──────────────────────────────────────────────────────────

const memo = <T>(fn: (ctx: FightContext) => T) => {
    const cache = new WeakMap<object, T>();
    return (ctx: FightContext): T => {
        if (!cache.has(ctx)) cache.set(ctx, fn(ctx));
        return cache.get(ctx)!;
    };
};

/** Resolves a compute's player key to an anonymous tag, per side. */
interface Tags { ei: (key: string) => string; nat: (key: string) => string }

const makeTagger = (pairs: Array<[string, string]>) => {
    const map = new Map<string, string>();
    for (const [k, tag] of pairs) map.set(k, map.has(k) && map.get(k) !== tag ? `${map.get(k)}+` : tag);
    const unknown = new Map<string, string>();
    return (key: string) => map.get(key) ?? (unknown.get(key) ?? (unknown.set(key, `x${unknown.size + 1}`), unknown.get(key)!));
};

/** Skill usage / rotation key: `${account||name}|${profession}`. */
const usageTags = memo((ctx): Tags => ({
    ei: makeTagger(ctx.joins.filter((j) => j.player).map((j) => [
        `${j.player.account || j.player.name || 'Unknown'}|${j.player.profession || 'Unknown'}`, ctx.anon(j.entity)])),
    nat: makeTagger(ctx.joins.map((j) => [
        `${String(j.entity?.account || j.entity?.character || 'Unknown')}|${String(getEntityProfession(j.entity) || 'Unknown')}`, ctx.anon(j.entity)])),
}));

/** computePlayerAggregation key (splitPlayersByClass=false): normalized account. */
const aggTags = memo((ctx) => makeTagger(ctx.joins.filter((j) => j.player).map((j) => {
    const raw = (j.player.account && j.player.account !== 'Unknown') ? j.player.account : (j.player.name || 'Unknown');
    return [normalizeAccountName(String(raw)), ctx.anon(j.entity)];
})));

const sId = (s: string) => Number(String(s).replace(/^s/, ''));

const U32 = 2 ** 32;
const catalogKey = (id: number) => String(id < 0 ? id + U32 : id);

/** canonical id -> number of catalog ids folded into it (a merged row has > 1). */
const mergedCounts = memo((ctx) => {
    const out = new Map<number, number>();
    for (const key of Object.keys(ctx.native?.catalogs?.skills ?? {})) {
        const c = canonicalNativeSkillId(ctx.details, toSignedSkillId(Number(key)));
        out.set(c, (out.get(c) ?? 0) + 1);
    }
    return out;
});

/**
 * An icon difference the reviewed merged-row / fallback rule explains:
 * either side GENERIC or empty; the canonical id has no art of its own (native
 * borrowed a same-name member's); or the row is canonical-merged and native
 * shows the canonical id's own art (EI showed whichever member it pushed first).
 */
const iconExpected = (ctx: FightContext, id: number, ei: unknown, nat: unknown) => {
    if (ei === nat) return false;
    if (ei === GENERIC_SKILL_ICON || nat === GENERIC_SKILL_ICON || !ei || !nat) return true;
    const own = ctx.native?.catalogs?.skills?.[catalogKey(id)]?.icon;
    if (!(typeof own === 'string' && own)) return true;
    return (mergedCounts(ctx).get(id) ?? 0) > 1 && nat === own;
};

// ─── skill usage ─────────────────────────────────────────────────────────────

const usage = memo((ctx) => ({
    next: computeSkillUsageData([{ filePath: `fight-${ctx.index}`, details: ctx.details }]),
    prev: computeSkillUsageDataEi([{ filePath: `fight-${ctx.index}`, details: ctx.details }]),
}));

/** Per tag: { active seconds, skillTotals }. Duplicate tags (one key, two entities) merge. */
const usagePlayers = (players: any[], tag: (k: string) => string) => {
    const out = new Map<string, { active: number; totals: Record<string, number> }>();
    for (const p of players) {
        const t = tag(p.key);
        const cur = out.get(t) ?? { active: 0, totals: {} };
        cur.active += Number(p.totalActiveSeconds || 0);
        for (const [s, n] of Object.entries<number>(p.skillTotals)) cur.totals[s] = (cur.totals[s] ?? 0) + n;
        out.set(t, cur);
    }
    return out;
};

const usageSplit = memo((ctx) => {
    const { next, prev } = usage(ctx);
    const tags = usageTags(ctx);
    const ep = usagePlayers(prev.players, tags.ei);
    const np = usagePlayers(next.players, tags.nat);
    const dropped = new Set<string>();
    ep.forEach((p, t) => {
        const casts = Object.values(p.totals).reduce((s, n) => s + n, 0);
        if (!np.has(t) && casts === 0) dropped.add(t);
    });
    return { ep, np, dropped };
});

// ─── APM inputs (useApmStats' per-player arithmetic, outside React) ──────────

type AutoRule = (id: string, name: string) => boolean;
const apmInputs = (summary: any, tag: (k: string) => string, auto: AutoRule) => {
    const opts = new Map<string, any>((summary.skillOptions || []).map((o: any) => [o.id, o]));
    const isProc = (id: string) => {
        const o = opts.get(id);
        return o?.isTraitProc === true || o?.isGearProc === true || o?.isUnconditionalProc === true;
    };
    const out = new Map<string, { casts: number; noAuto: number; noProcs: number; active: number }>();
    for (const p of summary.players || []) {
        let casts = 0; let autoC = 0; let procC = 0;
        for (const [id, raw] of Object.entries<number>(p.skillTotals || {})) {
            const n = Number(raw);
            if (!Number.isFinite(n) || n <= 0 || isApmPseudoAction(id)) continue;
            const a = auto(id, opts.get(id)?.name || id);
            casts += n;
            if (a) autoC += n;
            if (!a && isProc(id)) procC += n;
        }
        const t = tag(p.key);
        const cur = out.get(t) ?? { casts: 0, noAuto: 0, noProcs: 0, active: 0 };
        cur.casts += casts;
        cur.noAuto += Math.max(0, casts - autoC);
        cur.noProcs += Math.max(0, casts - autoC - procC);
        cur.active += Number(p.totalActiveSeconds || 0);
        out.set(t, cur);
    }
    return out;
};
const ownAuto = (summary: any): AutoRule => {
    const opts = new Map<string, any>((summary.skillOptions || []).map((o: any) => [o.id, o]));
    return (id, name) => (typeof opts.get(id)?.autoAttack === 'boolean' ? opts.get(id).autoAttack : isAutoAttackName(name));
};

// ─── rotation timeline ───────────────────────────────────────────────────────

const rotation = memo((ctx) => {
    const run = (fn: (log: any, acc: RotationTimelineAccumulator) => void) => {
        const acc = createRotationTimelineAccumulator();
        fn({ filePath: `fight-${ctx.index}`, details: ctx.details }, acc);
        return acc;
    };
    return { next: run(ingestLogRotationTimeline), prev: run(ingestLogRotationTimelineEi) };
});

const decodedByTag = (acc: RotationTimelineAccumulator, tag: (k: string) => string) => {
    const out = new Map<string, ReturnType<typeof decodeRotation>>();
    const fight = acc.fights[0];
    if (!fight) return out;
    for (const p of fight.players) out.set(tag(p.key), [...(out.get(tag(p.key)) ?? []), ...decodeRotation(fight, p)]);
    return out;
};

/** FNV-1a over a string; a compact fingerprint of a whole cast sequence. */
const fnv = (s: string) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16);
};

// ─── computeSpecialTables inputs ─────────────────────────────────────────────

const aggregation = memo((ctx) => {
    const run = (fn: typeof computePlayerAggregation, source: string) => fn({
        validLogs: [{ filePath: `fight-${ctx.index}`, details: ctx.details }],
        method: 'count' as any, skillDamageSource: source, splitPlayersByClass: false,
    });
    return {
        target: { next: run(computePlayerAggregation, 'target'), prev: run(computePlayerAggregationEi as any, 'target') },
        total: { next: run(computePlayerAggregation, 'total'), prev: run(computePlayerAggregationEi as any, 'total') },
    };
});

const BREAKDOWN_FIELDS = ['damage', 'hits', 'casts', 'min', 'max', 'downContribution'] as const;
const HEALING_FIELDS = ['total', 'hits', 'max'] as const;

/** Per (tag, skill): both sides' entries; tags from one key map so they align. */
const pairSkills = (ctx: FightContext, nextMap: Map<string, any>, prevMap: Map<string, any>, field: string) => {
    const tag = aggTags(ctx);
    const out: Array<{ key: string; id: string; ei: any; nat: any }> = [];
    for (const k of new Set([...nextMap.keys(), ...prevMap.keys()])) {
        const n: Map<string, any> = nextMap.get(k)?.[field] ?? new Map();
        const p: Map<string, any> = prevMap.get(k)?.[field] ?? new Map();
        for (const id of new Set([...n.keys(), ...p.keys()])) out.push({ key: `${tag(k)}/${id}`, id, ei: p.get(id), nat: n.get(id) });
    }
    return out;
};

const finite = (v: number) => (Number.isFinite(v) ? v : null);

const breakdownRows = (ctx: FightContext, source: 'target' | 'total', excluded: boolean): Row[] => {
    const { next, prev } = aggregation(ctx)[source];
    const rows: Row[] = [];
    for (const { key, id, ei, nat } of pairSkills(ctx, next.playerSkillBreakdownMap, prev.playerSkillBreakdownMap, 'skills')) {
        const expectedIcon = iconExpected(ctx, sId(id), ei?.icon, nat?.icon);
        if (excluded) {
            if (expectedIcon) rows.push({ key, field: 'icon', ei: ei?.icon ?? null, native: nat?.icon ?? null });
            continue;
        }
        for (const f of BREAKDOWN_FIELDS) rows.push({ key, field: f, ei: finite(ei?.[f] ?? 0), native: finite(nat?.[f] ?? 0) });
        rows.push({ key, field: 'name', ei: ei?.name ?? null, native: nat?.name ?? null });
        if (!expectedIcon) rows.push({ key, field: 'icon', ei: ei?.icon ?? null, native: nat?.icon ?? null });
    }
    return rows;
};

// ─── checks ──────────────────────────────────────────────────────────────────

const AUTO_NOTE = 'EXPECTED (F1): EI skillMap never carried autoAttack; native catalogs.skills.auto_attack does. '
    + 'Rows here are every skill option / member the strict checks route around because of it.';
const ICON_NOTE = 'EXPECTED: merged-row / icon-fallback rule. Native uses the canonical id\'s art, else the lowest '
    + 'same-name member\'s, else GENERIC; EI took whatever the shim/first pushed id had. Rows: icon diffs where either '
    + 'side is GENERIC, the canonical id has no art of its own, or a merged row where native shows the canonical art.';

export const unit7Checks: Check[] = [
    {
        name: 'unit7.usage.casts',
        unit: '7',
        description: 'skill usage per member per canonical skill: legacy EI rotation[].skills.length vs native blocks.rotation cast counts',
        run: (ctx) => {
            const { ep, np, dropped } = usageSplit(ctx);
            const rows: Row[] = [];
            for (const t of new Set([...ep.keys(), ...np.keys()])) {
                if (dropped.has(t)) continue;
                const e = ep.get(t)?.totals ?? {};
                const n = np.get(t)?.totals ?? {};
                for (const s of new Set([...Object.keys(e), ...Object.keys(n)])) {
                    rows.push({ key: `${t}/${s}`, field: 'casts', ei: e[s] ?? 0, native: n[s] ?? 0 });
                }
            }
            return rows;
        },
    },
    {
        name: 'unit7.usage.members',
        unit: '7',
        description: 'skill usage per member: present, active seconds, total casts; fight: durationSeconds and player count (dropped no-cast members excluded)',
        run: (ctx) => {
            const { ep, np, dropped } = usageSplit(ctx);
            const { next, prev } = usage(ctx);
            const rows: Row[] = [];
            for (const t of new Set([...ep.keys(), ...np.keys()])) {
                if (dropped.has(t)) continue;
                const e = ep.get(t); const n = np.get(t);
                rows.push({ key: t, field: 'present', ei: Boolean(e), native: Boolean(n) });
                rows.push({ key: t, field: 'activeSeconds', ei: e?.active ?? null, native: n?.active ?? null, tol: { abs: 0.001 } });
                const sum = (x?: { totals: Record<string, number> }) => Object.values(x?.totals ?? {}).reduce((s, v) => s + v, 0);
                rows.push({ key: t, field: 'totalCasts', ei: sum(e), native: sum(n) });
            }
            rows.push({ key: 'fight', field: 'durationSeconds', ei: prev.logRecords[0]?.durationSeconds ?? null, native: next.logRecords[0]?.durationSeconds ?? null });
            rows.push({ key: 'fight', field: 'players', ei: ep.size - dropped.size, native: np.size });
            return rows;
        },
    },
    {
        name: 'unit7.usage.excluded.droppedMembers',
        unit: '7',
        description: 'members EI listed with 0 casts that native drops (casts absent = never measured)',
        note: 'EXPECTED: native skill usage drops an entity whose blocks.rotation casts is absent (no logs++, no active seconds). '
            + 'Each row is one such member; ei = EI active seconds, native = null.',
        run: (ctx) => {
            const { ep, dropped } = usageSplit(ctx);
            return [...dropped].map((t) => ({ key: t, field: 'droppedNoCasts', ei: ep.get(t)?.active ?? 0, native: null }));
        },
    },
    {
        name: 'unit7.usage.options',
        unit: '7',
        description: 'skill usage per skill option: total, name, proc flags (truthiness), autoAttack where EI states it, icon outside the fallback rule',
        run: (ctx) => {
            const { next, prev } = usage(ctx);
            const e = new Map<string, any>(prev.skillOptions.map((o: any) => [o.id, o]));
            const n = new Map<string, any>(next.skillOptions.map((o: any) => [o.id, o]));
            const rows: Row[] = [];
            for (const id of new Set([...e.keys(), ...n.keys()])) {
                const a = e.get(id); const b = n.get(id);
                rows.push({ key: id, field: 'total', ei: a?.total ?? 0, native: b?.total ?? 0 });
                rows.push({ key: id, field: 'name', ei: a?.name ?? null, native: b?.name ?? null });
                for (const f of ['isTraitProc', 'isGearProc', 'isUnconditionalProc']) {
                    rows.push({ key: id, field: f, ei: a?.[f] === true, native: b?.[f] === true });
                }
                if (typeof a?.autoAttack === 'boolean') rows.push({ key: id, field: 'autoAttack', ei: a.autoAttack, native: b?.autoAttack ?? null });
                if (!iconExpected(ctx, sId(id), a?.icon, b?.icon)) rows.push({ key: id, field: 'icon', ei: a?.icon ?? null, native: b?.icon ?? null });
            }
            const ru = (s: any) => s.resUtilitySkills.map((r: any) => r.id).sort().join(',');
            rows.push({ key: 'fight', field: 'resUtilitySkills', ei: ru(prev), native: ru(next) });
            return rows;
        },
    },
    {
        name: 'unit7.usage.excluded.autoAttack',
        unit: '7',
        description: 'skill options where EI autoAttack is undefined: EI undefined vs native catalog value',
        note: AUTO_NOTE,
        run: (ctx) => {
            const { next, prev } = usage(ctx);
            const n = new Map<string, any>(next.skillOptions.map((o: any) => [o.id, o]));
            return prev.skillOptions.filter((o: any) => typeof o.autoAttack !== 'boolean')
                .map((o: any) => ({ key: o.id, field: 'autoAttack', ei: o.autoAttack ?? null, native: n.get(o.id)?.autoAttack ?? null }));
        },
    },
    {
        name: 'unit7.usage.excluded.procRaw',
        unit: '7',
        description: 'skill option proc flags compared raw: EI undefined vs native materialized false',
        note: 'EXPECTED: native materializes false for omitted MPROC flags; EI left them undefined when skillMap lacked the key. '
            + 'Mismatches here are undefined -> false only (the truthiness compare is strict in unit7.usage.options).',
        run: (ctx) => {
            const { next, prev } = usage(ctx);
            const n = new Map<string, any>(next.skillOptions.map((o: any) => [o.id, o]));
            const rows: Row[] = [];
            for (const o of prev.skillOptions as any[]) {
                for (const f of ['isTraitProc', 'isGearProc', 'isUnconditionalProc']) {
                    rows.push({ key: o.id, field: f, ei: o[f] === undefined ? 'undefined' : String(o[f]), native: n.get(o.id)?.[f] === undefined ? 'undefined' : String(n.get(o.id)?.[f]) });
                }
            }
            return rows;
        },
    },
    {
        name: 'unit7.usage.excluded.icon',
        unit: '7',
        description: 'skill option icons the fallback rule routes around',
        note: ICON_NOTE,
        run: (ctx) => {
            const { next, prev } = usage(ctx);
            const e = new Map<string, any>(prev.skillOptions.map((o: any) => [o.id, o]));
            return next.skillOptions.filter((o: any) => iconExpected(ctx, sId(o.id), e.get(o.id)?.icon, o.icon))
                .map((o: any) => ({ key: o.id, field: 'icon', ei: e.get(o.id)?.icon ?? null, native: o.icon ?? null }));
        },
    },
    {
        name: 'unit7.apm',
        unit: '7',
        description: 'APM inputs per member: casts (non-pseudo), no-auto and no-procs casts with ONE auto rule on both sides (native catalog flag, else name heuristic)',
        run: (ctx) => {
            const { next, prev } = usage(ctx);
            const { dropped } = usageSplit(ctx);
            const tags = usageTags(ctx);
            const shared = ownAuto(next);
            const e = apmInputs(prev, tags.ei, shared);
            const n = apmInputs(next, tags.nat, shared);
            const rows: Row[] = [];
            for (const t of new Set([...e.keys(), ...n.keys()])) {
                if (dropped.has(t)) continue;
                for (const f of ['casts', 'noAuto', 'noProcs'] as const) rows.push({ key: t, field: f, ei: e.get(t)?.[f] ?? null, native: n.get(t)?.[f] ?? null });
            }
            return rows;
        },
    },
    {
        name: 'unit7.apm.excluded.asShown',
        unit: '7',
        description: 'APM no-auto / no-procs casts as displayed (each side its own auto rule): native <= EI',
        note: AUTO_NOTE + ' One-sided (native <= EI); rows where native < EI are the auto-attacks native now excludes.',
        run: (ctx) => {
            const { next, prev } = usage(ctx);
            const { dropped } = usageSplit(ctx);
            const tags = usageTags(ctx);
            const e = apmInputs(prev, tags.ei, ownAuto(prev));
            const n = apmInputs(next, tags.nat, ownAuto(next));
            const rows: Row[] = [];
            for (const t of new Set([...e.keys(), ...n.keys()])) {
                if (dropped.has(t)) continue;
                for (const f of ['noAuto', 'noProcs'] as const) rows.push({ key: t, field: f, ei: e.get(t)?.[f] ?? null, native: n.get(t)?.[f] ?? null, cmp: 'lte' });
            }
            return rows;
        },
    },
    {
        name: 'unit7.apm.excluded.asShownStrict',
        unit: '7',
        description: 'same as unit7.apm.excluded.asShown but strict equality, to count rows the auto-attack exclusion moves',
        note: AUTO_NOTE + ' Mismatched rows = members whose displayed no-auto/no-procs APM changed.',
        run: (ctx) => {
            const { next, prev } = usage(ctx);
            const { dropped } = usageSplit(ctx);
            const tags = usageTags(ctx);
            const e = apmInputs(prev, tags.ei, ownAuto(prev));
            const n = apmInputs(next, tags.nat, ownAuto(next));
            const rows: Row[] = [];
            for (const t of new Set([...e.keys(), ...n.keys()])) {
                if (dropped.has(t)) continue;
                for (const f of ['noAuto', 'noProcs'] as const) rows.push({ key: t, field: f, ei: e.get(t)?.[f] ?? null, native: n.get(t)?.[f] ?? null });
            }
            return rows;
        },
    },
    {
        name: 'unit7.rotation.casts',
        unit: '7',
        description: 'rotation timeline per member per skill: decoded cast count, summed duration, interrupted count',
        run: (ctx) => {
            const { next, prev } = rotation(ctx);
            const tags = usageTags(ctx);
            const e = decodedByTag(prev, tags.ei); const n = decodedByTag(next, tags.nat);
            const rows: Row[] = [];
            const fold = (casts: any[] = []) => {
                const m = new Map<number, { n: number; dur: number; intr: number }>();
                for (const c of casts) {
                    const cur = m.get(c.skillId) ?? { n: 0, dur: 0, intr: 0 };
                    cur.n++; cur.dur += c.duration; cur.intr += c.interrupted ? 1 : 0;
                    m.set(c.skillId, cur);
                }
                return m;
            };
            for (const t of new Set([...e.keys(), ...n.keys()])) {
                const a = fold(e.get(t)); const b = fold(n.get(t));
                for (const id of new Set([...a.keys(), ...b.keys()])) {
                    const key = `${t}/s${id}`;
                    rows.push({ key, field: 'casts', ei: a.get(id)?.n ?? 0, native: b.get(id)?.n ?? 0 });
                    rows.push({ key, field: 'durationMs', ei: a.get(id)?.dur ?? 0, native: b.get(id)?.dur ?? 0 });
                    rows.push({ key, field: 'interrupted', ei: a.get(id)?.intr ?? 0, native: b.get(id)?.intr ?? 0 });
                }
            }
            return rows;
        },
    },
    {
        name: 'unit7.rotation.sequence',
        unit: '7',
        description: 'rotation timeline per member: whole decoded sequence (id, castTime, duration, interrupted) fingerprint, group, activeMs; fight: header + palette names',
        run: (ctx) => {
            const { next, prev } = rotation(ctx);
            const tags = usageTags(ctx);
            const e = decodedByTag(prev, tags.ei); const n = decodedByTag(next, tags.nat);
            const fp = (casts?: any[]) => (casts ? fnv(casts.map((c) => `${c.skillId}:${c.castTime}:${c.duration}:${c.interrupted ? 1 : 0}`).join(';')) : null);
            const rows: Row[] = [];
            for (const t of new Set([...e.keys(), ...n.keys()])) rows.push({ key: t, field: 'sequence', ei: fp(e.get(t)), native: fp(n.get(t)) });
            const meta = (acc: RotationTimelineAccumulator, tag: (k: string) => string) =>
                new Map((acc.fights[0]?.players ?? []).map((p) => [tag(p.key), p]));
            const em = meta(prev, tags.ei); const nm = meta(next, tags.nat);
            for (const t of new Set([...em.keys(), ...nm.keys()])) {
                rows.push({ key: t, field: 'group', ei: em.get(t)?.group ?? null, native: nm.get(t)?.group ?? null });
                rows.push({ key: t, field: 'activeMs', ei: em.get(t)?.activeMs ?? null, native: nm.get(t)?.activeMs ?? null });
            }
            const ef = prev.fights[0]; const nf = next.fights[0];
            rows.push({ key: 'fight', field: 'recorded', ei: prev.recorded, native: next.recorded });
            rows.push({ key: 'fight', field: 'durationMs', ei: ef?.durationMs ?? null, native: nf?.durationMs ?? null });
            rows.push({ key: 'fight', field: 'players', ei: ef?.players.length ?? 0, native: nf?.players.length ?? 0 });
            const ep = new Map((ef?.palette ?? []).map((s) => [s.id, s])); const np = new Map((nf?.palette ?? []).map((s) => [s.id, s]));
            for (const id of new Set([...ep.keys(), ...np.keys()])) {
                rows.push({ key: `palette/s${id}`, field: 'name', ei: ep.get(id)?.name ?? null, native: np.get(id)?.name ?? null });
                const a = ep.get(id)?.icon; const b = np.get(id)?.icon;
                if (!iconExpected(ctx, id, a, b)) rows.push({ key: `palette/s${id}`, field: 'icon', ei: a ?? null, native: b ?? null });
            }
            return rows;
        },
    },
    {
        name: 'unit7.rotation.excluded.icon',
        unit: '7',
        description: 'rotation palette icons the fallback rule routes around',
        note: ICON_NOTE,
        run: (ctx) => {
            const { next, prev } = rotation(ctx);
            const ep = new Map((prev.fights[0]?.palette ?? []).map((s) => [s.id, s]));
            return (next.fights[0]?.palette ?? []).filter((s) => iconExpected(ctx, s.id, ep.get(s.id)?.icon, s.icon))
                .map((s) => ({ key: `palette/s${s.id}`, field: 'icon', ei: (ep.get(s.id)?.icon as any) ?? null, native: (s.icon as any) ?? null }));
        },
    },
    {
        name: 'unit7.rotation.rawCasts',
        unit: '7',
        description: 'per member: raw native blocks.rotation cast count (skill id != 0) vs EI rotation[] cast count (rot.id != 0)',
        run: (ctx) => {
            const rows: Row[] = [];
            for (const { entity, player } of ctx.joins) {
                if (!player || player.notInSquad) continue;
                const ei = (player.rotation ?? []).filter((r: any) => r?.id).reduce((s: number, r: any) => s + (r.skills?.length ?? 0), 0);
                const casts = getEntityCasts(ctx.details, entity.id);
                rows.push({ key: ctx.anon(entity), field: 'casts', ei, native: casts ? casts.filter((c) => c.skillId).length : null });
            }
            return rows;
        },
    },
    {
        name: 'unit7.breakdown.target',
        unit: '7',
        description: 'player skill breakdown (skillDamageSource=target) per member per skill: damage, hits, casts, min, max, downContribution, name, icon',
        run: (ctx) => breakdownRows(ctx, 'target', false),
    },
    {
        name: 'unit7.breakdown.total',
        unit: '7',
        description: 'player skill breakdown (skillDamageSource=total) per member per skill: same fields',
        run: (ctx) => breakdownRows(ctx, 'total', false),
    },
    {
        name: 'unit7.breakdown.excluded.icon',
        unit: '7',
        description: 'player skill breakdown icons (target source) the fallback rule routes around',
        note: ICON_NOTE,
        run: (ctx) => breakdownRows(ctx, 'target', true),
    },
    {
        name: 'unit7.breakdown.healing',
        unit: '7',
        description: 'healing/barrier breakdown per member per skill: total, hits, max, name; per member hasHealAddon',
        run: (ctx) => {
            const { next, prev } = aggregation(ctx).target;
            const rows: Row[] = [];
            for (const kind of ['healingSkills', 'barrierSkills']) {
                for (const { key, id, ei, nat } of pairSkills(ctx, next.healingBreakdownMap, prev.healingBreakdownMap, kind)) {
                    const k = `${key}/${kind === 'healingSkills' ? 'heal' : 'barrier'}`;
                    for (const f of HEALING_FIELDS) rows.push({ key: k, field: f, ei: ei?.[f] ?? 0, native: nat?.[f] ?? 0 });
                    rows.push({ key: k, field: 'name', ei: ei?.name ?? null, native: nat?.name ?? null });
                    if (!iconExpected(ctx, sId(id), ei?.icon, nat?.icon)) rows.push({ key: k, field: 'icon', ei: ei?.icon ?? null, native: nat?.icon ?? null });
                }
            }
            const tag = aggTags(ctx);
            for (const k of new Set([...next.healingBreakdownMap.keys(), ...prev.healingBreakdownMap.keys()])) {
                rows.push({ key: tag(k), field: 'hasHealAddon', ei: prev.healingBreakdownMap.get(k)?.hasHealAddon ?? null, native: next.healingBreakdownMap.get(k)?.hasHealAddon ?? null });
            }
            return rows;
        },
    },
    {
        name: 'unit7.specialBuffs',
        unit: '7',
        description: 'special (non-boon) buff aggregation per member per buff: every numeric field; per buff: meta name/stacking',
        run: (ctx) => {
            const { next, prev } = aggregation(ctx).target;
            const tag = aggTags(ctx);
            const rows: Row[] = [];
            for (const buff of new Set([...next.specialBuffAgg.keys(), ...prev.specialBuffAgg.keys()])) {
                const n = next.specialBuffAgg.get(buff) ?? new Map(); const p = prev.specialBuffAgg.get(buff) ?? new Map();
                for (const k of new Set([...n.keys(), ...p.keys()])) {
                    const a: any = p.get(k); const b: any = n.get(k);
                    const fields = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})].filter((f) => typeof (a ?? b)?.[f] === 'number'));
                    for (const f of fields) rows.push({ key: `${tag(k)}/b${buff}`, field: f, ei: a?.[f] ?? null, native: b?.[f] ?? null, tol: { abs: 1e-6 } });
                }
                const pm: any = prev.specialBuffMeta.get(buff); const nm: any = next.specialBuffMeta.get(buff);
                rows.push({ key: `b${buff}`, field: 'meta.name', ei: pm?.name ?? null, native: nm?.name ?? null });
                rows.push({ key: `b${buff}`, field: 'meta.stacking', ei: pm?.stacking ?? null, native: nm?.stacking ?? null });
            }
            rows.push({ key: 'fight', field: 'specialBuffOutputAgg.size', ei: prev.specialBuffOutputAgg.size, native: next.specialBuffOutputAgg.size });
            return rows;
        },
    },
];
