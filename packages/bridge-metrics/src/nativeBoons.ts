/**
 * The only reader that knows `blocks.boons` and `catalogs.buffs` shape.
 *
 * Two facts drive this file. First, native reports `avg_stacks` (intensity
 * buffs only) alongside `uptime_pct`, and EI's `uptime` corresponds to
 * whichever of the two matches the buff's stacking mode -- so callers must go
 * through `getEntityBuffUptime` rather than reaching for a field. Second,
 * `catalogs.buffs` states `kind` and `stacking` outright, which retires both
 * the hardcoded boon-id table and the `classification` string sniffing.
 */
import { getSkillInfo, GENERIC_SKILL_ICON } from './nativeSkills';

export interface NativeBuffMeta {
    id: number;
    name: string;
    /**
     * axilog's catalog is three-valued: a buff that is neither a boon nor a
     * condition is `effect` (Frost Aura and friends). Passing it through
     * rather than folding it into `boon` keeps this in step with
     * `listBoonIds`, which filters on `kind === 'boon'` exactly.
     */
    kind: 'boon' | 'condition' | 'effect';
    /** True for intensity stacking. Normalized to the boolean the display math takes. */
    stacking: boolean;
    maxStacks: number;
}

export interface NativeBuffGeneration {
    self: number;
    group: number;
    squad: number;
    selfWasted: number;
    groupWasted: number;
    squadWasted: number;
}

const ZERO_GENERATION: NativeBuffGeneration = {
    self: 0, group: 0, squad: 0, selfWasted: 0, groupWasted: 0, squadWasted: 0,
};

const nativeOf = (details: any): any => details?.native ?? null;

const boonsOf = (details: any, entityId: number): any =>
    nativeOf(details)?.blocks?.boons?.by_entity?.[String(entityId)] ?? null;

const entryOf = (details: any, entityId: number, buffId: number): any =>
    boonsOf(details, entityId)?.[String(buffId)] ?? null;

export const getBuffMeta = (details: any, buffId: number | string): NativeBuffMeta | null => {
    const raw = nativeOf(details)?.catalogs?.buffs?.[String(buffId)];
    if (!raw) return null;
    return {
        id: Number(buffId),
        name: String(raw.name ?? `Buff ${buffId}`),
        kind: raw.kind === 'condition' || raw.kind === 'effect' ? raw.kind : 'boon',
        stacking: raw.stacking === 'intensity',
        maxStacks: Number(raw.max_stacks ?? 0),
    };
};

export const listBoonIds = (details: any): number[] => {
    const buffs = nativeOf(details)?.catalogs?.buffs;
    if (!buffs) return [];
    return Object.keys(buffs)
        .filter((id) => buffs[id]?.kind === 'boon')
        .map(Number)
        .filter((id) => Number.isFinite(id))
        .sort((a, b) => a - b);
};

/**
 * No production consumer as of unit 5a — the boon-uptime surfaces still read EI
 * and move in the aggregators unit (`computePlayerAggregation`,
 * `commanderMetrics/*`). It is exercised by tests and by the carry-set guard,
 * and it is the function those consumers will call, so it stays. Do not read
 * its presence as evidence that uptime is already migrated.
 */
export const getEntityBuffUptime = (details: any, entityId: number, buffId: number): number => {
    const entry = entryOf(details, entityId, buffId);
    if (!entry) return 0;
    // Intensity buffs report a mean stack count; duration buffs report a
    // percentage. EI collapsed both into `uptime`, so the branch lives here.
    const meta = getBuffMeta(details, buffId);
    if (meta?.stacking) return Number(entry.avg_stacks ?? 0);
    return Number(entry.uptime_pct ?? 0);
};

export const getEntityBuffPresence = (details: any, entityId: number, buffId: number): number =>
    Number(entryOf(details, entityId, buffId)?.uptime_pct ?? 0);

export const getEntityBuffGeneration = (
    details: any, entityId: number, buffId: number,
): NativeBuffGeneration => {
    const gen = entryOf(details, entityId, buffId)?.generation;
    if (!gen) return { ...ZERO_GENERATION };
    return {
        self: Number(gen.self_pct ?? 0),
        group: Number(gen.group_pct ?? 0),
        squad: Number(gen.squad_pct ?? 0),
        selfWasted: Number(gen.self_wasted ?? 0),
        groupWasted: Number(gen.group_wasted ?? 0),
        squadWasted: Number(gen.squad_wasted ?? 0),
    };
};

const toStates = (raw: any): Array<[number, number]> => {
    if (!Array.isArray(raw)) return [];
    const out: Array<[number, number]> = [];
    for (const pair of raw) {
        if (!Array.isArray(pair)) continue;
        const time = Number(pair[0]);
        const stacks = Number(pair[1]);
        if (!Number.isFinite(time) || !Number.isFinite(stacks)) continue;
        out.push([time, stacks]);
    }
    return out;
};

export const getEntityBuffStates = (
    details: any, entityId: number, buffId: number,
): Array<[number, number]> => toStates(entryOf(details, entityId, buffId)?.states);

export const getEntityBuffStatesPerSource = (
    details: any, entityId: number, buffId: number,
): Map<number, Array<[number, number]>> => {
    const bySource = entryOf(details, entityId, buffId)?.per_source?.by_source ?? {};
    const out = new Map<number, Array<[number, number]>>();
    for (const [sourceId, states] of Object.entries<any>(bySource)) {
        const id = Number(sourceId);
        if (!Number.isFinite(id)) continue;
        out.set(id, toStates(states));
    }
    return out;
};

/** Value of a step timeline at `t`: the last entry at or before `t`, else 0. */
const stepValueAt = (timeline: Array<[number, number]>, t: number): number => {
    let lo = 0, hi = timeline.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (timeline[mid][0] <= t) lo = mid + 1; else hi = mid;
    }
    return lo === 0 ? 0 : timeline[lo - 1][1];
};

/**
 * How many boons the entity GAINED over the fight: the positive steps of its
 * "number of boons present" timeline, summed. That timeline is EI's
 * `boonsStates`, which axilog folds from these same `blocks.boons` rows: each
 * row's `states` clamped to presence (25 Might stacks count once), the
 * timelines summed at every transition time, consecutive equal values
 * dropped, starting from `[0, 0]` (axilog `boon_count_states` /
 * `merge_step_timelines`). The first value is the baseline, not a gain — the
 * same reduction `countBoonApplications` applies to EI's array
 * (`src/main/detailsProcessing.ts`). 0 when no row carries states.
 */
export const countEntityBoonApplications = (details: any, entityId: number): number => {
    const rows = nativeOf(details)?.blocks?.boons?.by_entity?.[String(entityId)];
    if (!rows || typeof rows !== 'object') return 0;
    const timelines: Array<Array<[number, number]>> = [];
    for (const row of Object.values<any>(rows)) {
        const states = toStates(row?.states);
        if (states.length === 0) continue;
        timelines.push(states.map(([t, v]) => [t, Math.min(v, 1)] as [number, number]));
    }
    if (timelines.length === 0) return 0;
    const times = [...new Set([0, ...timelines.flatMap((tl) => tl.map(([t]) => t))])].sort((a, b) => a - b);
    let applied = 0;
    let prev: number | null = null;
    for (const t of times) {
        let value = 0;
        for (const tl of timelines) value += stepValueAt(tl, t);
        if (prev !== null && value > prev) applied += value - prev;
        prev = value;
    }
    return applied;
};

/**
 * The entity's active time from `blocks.replay`. `fallbackMs` only when there
 * is no recorded value: a recorded 0 stays 0, as EI's `activeTimes` kept it.
 * Treating 0 as missing credited a member who was never active with the
 * whole fight (100%-uptime special-buff rows the EI path never produced).
 */
export const getEntityActiveMs = (details: any, entityId: number, fallbackMs: number): number => {
    const active = nativeOf(details)?.blocks?.replay?.by_entity?.[String(entityId)]?.active_ms;
    if (active === null || active === undefined) return fallbackMs;
    const value = Number(active);
    return Number.isFinite(value) && value >= 0 ? value : fallbackMs;
};

/**
 * axilog's per-skill split of the boon an entity APPLIED (`sources` on a
 * `blocks.boons` row, axilog >= 1.18.0). It is an ESTIMATE from cast->apply
 * timing -- arcdps records no causing skill -- and `otherMs` (trait and relic
 * procs, unmatched pulses) is routinely half the total, so every reader must
 * show it. Durations are ms summed over targets (stack-ms for intensity
 * boons): shares of what was applied, not of `generation`'s percentages.
 * `null` when the entity applied none of the boon or the log predates the
 * arcdps buff rework.
 */
export interface NativeBoonSources {
    bySkill: Array<{ id: number; ms: number }>;
    otherMs: number;
}

export const getEntityBoonSources = (
    details: any, entityId: number, buffId: number,
): NativeBoonSources | null => {
    const raw = entryOf(details, entityId, buffId)?.sources;
    if (!raw || typeof raw !== 'object') return null;
    const bySkill: Array<{ id: number; ms: number }> = [];
    for (const [key, value] of Object.entries<any>(raw.by_skill ?? {})) {
        const id = Number(key);
        const ms = Number(value);
        if (!Number.isFinite(id) || !Number.isFinite(ms) || ms <= 0) continue;
        bySkill.push({ id, ms });
    }
    const otherMs = Math.max(0, Number(raw.other_ms) || 0);
    if (bySkill.length === 0 && otherMs === 0) return null;
    return { bySkill, otherMs };
};

export interface BoonSourceSkillMeta {
    /** `null` when no source names the skill; such ids are grouped, never shown raw. */
    name: string | null;
    icon?: string;
}

const PLACEHOLDER_SKILL_NAME = /^(Skill )?\d+$/;

/**
 * Display name for a `sources` skill id, from the native skill catalog
 * (`getSkillInfo`: the variant-labelled name EI's shimmed `skillMap` carried)
 * and the skill's own art. A projection that dropped `catalogs.skills` can
 * pre-resolve into `boonSourceSkills` (a stored frame keeps that).
 *
 * Unit 11c: no longer reads the EI-shaped `skillMap`; the pre-migration copy
 * is src/test/legacy/boonSourceSkillEi.ts.
 */
export const resolveBoonSourceSkill = (details: any, id: number): BoonSourceSkillMeta => {
    const pre = details?.boonSourceSkills?.[String(id)];
    if (pre) return pre;
    const catalog = nativeOf(details)?.catalogs?.skills;
    if (!catalog) return { name: null };
    const info = getSkillInfo(details, id);
    if (!info.known) return { name: null };
    // The skill's own art, else EI's generic placeholder — what the shimmed
    // `skillMap` carried (it never borrowed a same-name variant's art).
    const own = catalog[String(id)]?.icon;
    const icon = typeof own === 'string' && own ? own : GENERIC_SKILL_ICON;
    const name = info.name.trim();
    return { name: name && !PLACEHOLDER_SKILL_NAME.test(name) ? name : null, icon };
};

/**
 * Every skill id any `sources` row references, resolved. Lets a projection
 * that drops `catalogs.skills` keep the boon split readable.
 */
export const collectBoonSourceSkills = (details: any): Record<string, BoonSourceSkillMeta> => {
    const out: Record<string, BoonSourceSkillMeta> = {};
    const byEntity = nativeOf(details)?.blocks?.boons?.by_entity;
    if (!byEntity || typeof byEntity !== 'object') return out;
    for (const rows of Object.values<any>(byEntity)) {
        for (const row of Object.values<any>(rows ?? {})) {
            for (const key of Object.keys(row?.sources?.by_skill ?? {})) {
                if (!out[key]) out[key] = resolveBoonSourceSkill(details, Number(key));
            }
        }
    }
    return out;
};
