import { getEncounterDurationMs } from '@axiapps/bridge-metrics/nativeEncounter';
import { getEntityAbove90Hits } from '@axiapps/bridge-metrics/nativeDamage';
import { getEntityHealthPercents } from '@axiapps/bridge-metrics/nativeSeries';
import { getEntityProfession, squadEntities } from '@axiapps/bridge-metrics/nativeRoster';

/**
 * Hits, damage and time above 90% health, per squad member — how often the
 * condition of a "while above 90% health" effect was met. The health is always
 * the player's OWN, never the target's.
 *
 * Every percentage is pooled (sum over sum) rather than averaged across fights,
 * and a fight that lacks the data is counted as unmeasured, never as zero.
 */

const THRESHOLD_PERCENT = 90;

export type Above90Contribution = {
    account: string;
    profession: string;
    hits: number;
    damage: number;
    hitsAbove90: number;
    damageAbove90: number;
    /** Time up (not downed, dead or disconnected) with known health; 0 when no health was recorded. */
    upMs: number;
    upAbove90Ms: number;
};

export type Above90Ingest = {
    measurable: boolean;
    contributions: Above90Contribution[];
};

export type Above90Row = Above90Contribution & {
    professionList: string[];
    fightCount: number;
    /** 0–1, or `null` when the player landed no hits. */
    hitShare: number | null;
    /** 0–1, or `null` when the player dealt no damage. */
    damageShare: number | null;
    /** 0–1, or `null` when no health was recorded. */
    uptime: number | null;
};

export type Above90Result = {
    rows: Above90Row[];
    measuredFightCount: number;
    unmeasuredFightCount: number;
};

export const EMPTY_ABOVE_90: Above90Result = { rows: [], measuredFightCount: 0, unmeasuredFightCount: 0 };

const toIntervals = (value: unknown): Array<[number, number]> =>
    (Array.isArray(value) ? value : [])
        .filter((e) => Array.isArray(e) && Number(e[1]) > Number(e[0]))
        .map((e) => [Number(e[0]), Number(e[1])] as [number, number]);

/** `[start, end]` minus `holes`, which may overlap each other. */
const subtract = (start: number, end: number, holes: Array<[number, number]>): Array<[number, number]> => {
    const out: Array<[number, number]> = [];
    let cursor = start;
    for (const [from, to] of [...holes].sort((a, b) => a[0] - b[0])) {
        if (from >= end) break;
        if (from > cursor) out.push([cursor, from]);
        cursor = Math.max(cursor, to);
    }
    if (cursor < end) out.push([cursor, end]);
    return out;
};

/** Time up, and time up above 90%, from the health step function. */
const measureUptime = (details: any, entityId: number, durationMs: number): { upMs: number; upAbove90Ms: number } => {
    const health = getEntityHealthPercents(details, entityId);
    if (!health || health.length === 0) return { upMs: 0, upAbove90Ms: 0 };
    const row = details?.native?.blocks?.replay?.by_entity?.[String(entityId)];
    // Presence, not the whole fight: a late joiner's or relogged player's series
    // is still seeded with 100% at t=0.
    const up = subtract(
        Number(row?.start_ms ?? 0),
        Number(row?.end_ms ?? durationMs),
        [...toIntervals(row?.down), ...toIntervals(row?.dead), ...toIntervals(row?.dc)],
    );
    let upMs = 0;
    let upAbove90Ms = 0;
    for (let i = 0; i < health.length; i++) {
        const [from, percent] = health[i];
        const to = i + 1 < health.length ? health[i + 1][0] : Infinity;
        for (const [start, end] of up) {
            const ms = Math.min(to, end) - Math.max(from, start);
            if (ms <= 0) continue;
            upMs += ms;
            if (percent > THRESHOLD_PERCENT) upAbove90Ms += ms;
        }
    }
    return { upMs, upAbove90Ms };
};

export const ingestLogAbove90 = (log: any): Above90Ingest => {
    const details = log?.details;
    if (!details?.native?.blocks?.hit_stats?.by_entity) return { measurable: false, contributions: [] };

    const durationMs = Math.max(0, Number(getEncounterDurationMs(details) ?? 0));
    // One entry per account: a relog gives the same player two entities.
    const byAccount = new Map<string, Above90Contribution>();
    for (const entity of squadEntities(details.native)) {
        const hits = getEntityAbove90Hits(details, entity.id);
        if (!hits) continue;
        const uptime = measureUptime(details, entity.id, durationMs);
        const account = entity?.account || 'Unknown';
        const existing = byAccount.get(account);
        if (!existing) {
            byAccount.set(account, {
                account, profession: getEntityProfession(entity) || 'Unknown', ...hits, ...uptime,
            });
            continue;
        }
        existing.hits += hits.hits;
        existing.damage += hits.damage;
        existing.hitsAbove90 += hits.hitsAbove90;
        existing.damageAbove90 += hits.damageAbove90;
        existing.upMs += uptime.upMs;
        existing.upAbove90Ms += uptime.upAbove90Ms;
    }
    return { measurable: true, contributions: [...byAccount.values()] };
};

const share = (part: number, whole: number): number | null => (whole > 0 ? part / whole : null);

export const finalizeAbove90 = (ingests: Above90Ingest[]): Above90Result => {
    const byAccount = new Map<string, Above90Contribution[]>();
    let measuredFightCount = 0;
    let unmeasuredFightCount = 0;
    for (const ingest of ingests) {
        if (!ingest?.measurable) { unmeasuredFightCount += 1; continue; }
        measuredFightCount += 1;
        for (const c of ingest.contributions || []) {
            const list = byAccount.get(c.account);
            if (list) list.push(c); else byAccount.set(c.account, [c]);
        }
    }

    const rows = [...byAccount.entries()].map(([account, contributions]): Above90Row => {
        const sum = (key: 'hits' | 'damage' | 'hitsAbove90' | 'damageAbove90' | 'upMs' | 'upAbove90Ms') =>
            contributions.reduce((total, c) => total + c[key], 0);
        const professions = new Map<string, number>();
        contributions.forEach((c) => professions.set(c.profession, (professions.get(c.profession) ?? 0) + 1));
        const professionList = [...professions.entries()]
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
            .map(([name]) => name);
        const totals = {
            hits: sum('hits'), damage: sum('damage'),
            hitsAbove90: sum('hitsAbove90'), damageAbove90: sum('damageAbove90'),
            upMs: sum('upMs'), upAbove90Ms: sum('upAbove90Ms'),
        };
        return {
            account,
            profession: professionList[0] ?? 'Unknown',
            professionList,
            fightCount: contributions.length,
            ...totals,
            hitShare: share(totals.hitsAbove90, totals.hits),
            damageShare: share(totals.damageAbove90, totals.damage),
            uptime: share(totals.upAbove90Ms, totals.upMs),
        };
    });
    rows.sort((a, b) => b.damageAbove90 - a.damageAbove90 || a.account.localeCompare(b.account));
    return { rows, measuredFightCount, unmeasuredFightCount };
};
