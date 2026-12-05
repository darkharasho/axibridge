/**
 * axilog encodes every 1s series as `{ data, enc, interval_ms, len }`.
 *
 * `len` is authoritative, not `data.length`: an "rle" payload is a list of
 * [value, runLength] pairs whose runs may sum to less than `len` when the
 * value stops changing before the fight ends. These series are CUMULATIVE, so
 * a short run must be padded by REPEATING the last value — padding with zero
 * would make the next delta negative and silently zero out a player's tail.
 */
export const SERIES_INTERVAL_MS = 1000;

export interface NativeSeries {
    data: number[] | Array<[number, number]>;
    enc: string;
    interval_ms: number;
    len: number;
}

const fit = (values: number[], len: number): number[] => {
    if (values.length === len) return values;
    if (values.length > len) return values.slice(0, len);
    const last = values.length > 0 ? values[values.length - 1] : 0;
    return values.concat(new Array<number>(len - values.length).fill(last));
};

export const decodeSeries = (series: NativeSeries | null | undefined): number[] => {
    if (!series || !Array.isArray(series.data)) return [];
    const len = Number(series.len);
    if (!Number.isFinite(len) || len <= 0) return [];

    if (series.enc === 'raw') {
        const raw = (series.data as number[]).map((v) => Number(v) || 0);
        return fit(raw, len);
    }
    if (series.enc !== 'rle') return [];

    const out: number[] = [];
    for (const pair of series.data as Array<[number, number]>) {
        if (!Array.isArray(pair)) continue;
        const value = Number(pair[0]) || 0;
        const run = Number(pair[1]) || 0;
        for (let i = 0; i < run && out.length < len; i++) out.push(value);
        if (out.length >= len) break;
    }
    return fit(out, len);
};

/**
 * `decodeSeries`'s counterpart for NON-cumulative series — per-bucket counts
 * such as `cc_applied`, `downs` and `strips`.
 *
 * The difference is the padding rule and it is not cosmetic. `decodeSeries`
 * pads a short run by REPEATING the last value, which is correct for a
 * cumulative series and catastrophic for a count series: a fight whose last
 * encoded run is `[3, 1]` would report 3 CC applications in every remaining
 * second of the fight. Counts pad with zero.
 */
export const decodeCountSeries = (series: NativeSeries | null | undefined): number[] => {
    if (!series || !Array.isArray(series.data)) return [];
    const len = Number(series.len);
    if (!Number.isFinite(len) || len <= 0) return [];
    if (series.interval_ms !== SERIES_INTERVAL_MS) {
        throw new Error(
            `decodeCountSeries: expected interval_ms ${SERIES_INTERVAL_MS}, got ${series.interval_ms}`
        );
    }

    const out: number[] = [];
    if (series.enc === 'raw') {
        for (const v of series.data as number[]) {
            if (out.length >= len) break;
            out.push(Number(v) || 0);
        }
    } else if (series.enc === 'rle') {
        for (const pair of series.data as Array<[number, number]>) {
            if (!Array.isArray(pair)) continue;
            const value = Number(pair[0]) || 0;
            const run = Number(pair[1]) || 0;
            for (let i = 0; i < run && out.length < len; i++) out.push(value);
            if (out.length >= len) break;
        }
    } else {
        return [];
    }
    while (out.length < len) out.push(0);
    return out;
};

export type SquadSeriesLane = 'damage' | 'cc_applied' | 'downs' | 'strips';
/**
 * `cc_taken` arrived in axilog 1.9.0, later than the other three, so a
 * report parsed by 1.8.x carries every other lane and not this one. Callers
 * must therefore check this lane's own presence rather than inferring it
 * from a sibling — see `ControlFightData.ccInRecorded`.
 */
export type EntitySeriesLane = 'cc_applied' | 'strips' | 'strips_taken' | 'cc_taken';

/**
 * Read a squad-level lane out of a native report.
 *
 * Returns `null` when the lane was not recorded — a report parsed by an
 * axilog older than 1.8.0, or no native report at all — and an array
 * otherwise. `null` and `[]` mean different things and callers must keep
 * them apart: an all-zero grid drawn from `null` is a lie.
 */
export const readSquadSeries = (native: any, lane: SquadSeriesLane): number[] | null => {
    const series = native?.blocks?.series?.squad?.[lane];
    if (!series) return null;
    return decodeCountSeries(series as NativeSeries);
};

/**
 * Read a per-entity lane. These are gated on axilog's `timeseries` option
 * (bound to the `rawTimelineArrays` setting), so `null` additionally means
 * "the user has raw timeline arrays switched off".
 */
export const readEntitySeries = (
    native: any,
    entityId: string,
    lane: EntitySeriesLane,
): number[] | null => {
    const series = native?.blocks?.series?.by_entity?.[entityId]?.[lane];
    if (!series) return null;
    return decodeCountSeries(series as NativeSeries);
};

/**
 * Sum a per-entity lane across the squad, onto the same 1s grid the squad
 * lanes use.
 *
 * axilog carries no squad-level `strips_taken`/`cc_taken`: the incoming
 * lanes exist only under `by_entity`. That is not a symmetry oversight —
 * the squad series is computed unconditionally, while `by_entity` needs
 * `timeseries: true` — so a caller wanting a squad incoming total has to
 * fold the roster itself and must accept that the result is absent far
 * more often than its outgoing counterpart.
 *
 * Returns `null` when NO squad entity carries the lane, which covers every
 * absence that matters: raw timeline arrays switched off, an axilog too old
 * for the lane, or no native report at all. A squad whose members all
 * genuinely recorded zero still returns an array — `null` and an all-zero
 * array are different claims and callers must keep them apart.
 */
export const readSquadSumOfEntitySeries = (
    native: any,
    entityIds: readonly string[],
    lane: EntitySeriesLane,
): number[] | null => {
    let out: number[] | null = null;
    for (const id of entityIds) {
        const series = readEntitySeries(native, id, lane);
        if (!series) continue;
        if (out === null) {
            out = series.slice();
            continue;
        }
        // Rosters are not guaranteed to share a length: a player who joined
        // late can carry a shorter lane. Grow to the longest rather than
        // truncating to the first, which would drop the fight's tail.
        if (series.length > out.length) out.length = series.length;
        for (let i = 0; i < series.length; i++) out[i] = (out[i] || 0) + series[i];
    }
    if (out === null) return null;
    for (let i = 0; i < out.length; i++) out[i] = out[i] || 0;
    return out;
};

/**
 * One crowd-control application that landed on one squad member, attributed.
 *
 * This is the decomposition of the `cc_taken` lane above: the lane counts CC
 * per second, these are the individual rows that lane sums. Both come from the
 * same axilog pass, so a spike on the lane and a cluster of these must agree.
 */
export interface NativeCcTakenEvent {
    timeMs: number;
    /**
     * Who applied it, or `null` when the caster is not in the roster at all —
     * a gadget, an environmental source. The row is still kept, because it
     * happened to a real player.
     */
    sourceId: number | null;
    skillId: number;
    /**
     * The EFFECT, not the cause. arcdps substitutes its own generic control
     * ids for the skill that was cast, so `skillId` almost never names the
     * ability; the kind is resolved through the skill catalog instead of by
     * hardcoding ids. `null` when the catalog cannot classify it.
     */
    controlKind: string | null;
    durationMs: number;
}

/**
 * Whether axilog's attributed-CC pass ran at all.
 *
 * The container's own ABSENCE is the gate signal: `undefined` means the pass
 * never ran, an empty object means it ran and the squad took no CC. Callers
 * must not conflate the two — one renders a "not recorded" notice, the other
 * renders a quiet fight.
 */
export const hasCcTakenEvents = (native: any): boolean => {
    const events = native?.blocks?.cc?.taken_events;
    return !!events && typeof events === 'object';
};

/** One squad member's incoming CC, chronological. Empty when they took none. */
export const readCcTakenEvents = (native: any, entityId: string): NativeCcTakenEvent[] => {
    const rows = native?.blocks?.cc?.taken_events?.[entityId];
    if (!Array.isArray(rows)) return [];
    const skills = native?.catalogs?.skills;
    const out = rows.map((row: any): NativeCcTakenEvent => {
        const skillId = Number(row?.skill_id) || 0;
        const kind = skills?.[String(skillId)]?.control_kind;
        return {
            timeMs: Number(row?.time_ms) || 0,
            sourceId: Number.isFinite(Number(row?.src)) ? Number(row.src) : null,
            skillId,
            controlKind: kind ? String(kind) : null,
            durationMs: Number(row?.duration_ms) || 0,
        };
    });
    // Chronological so consumers can scan in playback order rather than
    // trusting axilog's emission order.
    out.sort((a, b) => a.timeMs - b.timeMs);
    return out;
};

/**
 * An entity's CUMULATIVE outgoing healing per second from the arcdps healing
 * extension (`blocks.series.by_entity[id].healing_1s`, EI's
 * `extHealingStats.healing1S[0]`). `null` when not measured: no extension in
 * the log, an enemy, or the `timeseries` gate off.
 */
export const getEntityHealingSeries = (details: any, entityId: number): number[] | null => {
    const series = details?.native?.blocks?.series?.by_entity?.[String(entityId)]?.healing_1s;
    if (!series) return null;
    return decodeSeries(series as NativeSeries);
};

/**
 * An entity's health as a STEP function, `[[time_ms, percent], ...]`
 * (`blocks.series.by_entity[id].health_percents`, EI's `healthPercents`). Not a
 * fixed-rate series: a value holds until the next pair. `null` when the entity
 * emitted no health update or the `timeseries` gate was off.
 */
export const getEntityHealthPercents = (details: any, entityId: number): Array<[number, number]> | null => {
    const raw = details?.native?.blocks?.series?.by_entity?.[String(entityId)]?.health_percents;
    if (!Array.isArray(raw)) return null;
    return raw
        .filter((pair: any) => Array.isArray(pair) && pair.length >= 2)
        .map((pair: any) => [Number(pair[0]), Number(pair[1])] as [number, number]);
};
