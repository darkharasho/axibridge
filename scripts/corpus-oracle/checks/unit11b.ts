/**
 * Unit 11b (fight-level renderer stats). Mirrors
 * src/test/__tests__/unit11bFightStats.oracle.test.ts: incoming skills by
 * player, the CC/strip timeline, stab performance, tag-distance deaths and the
 * fight breakdown row, native vs the frozen EI copies (src/test/legacy/), over
 * the details as the app holds them. The EI breakdown gets
 * `boonsAppliedCount` the way pruneDetailsForStats derived it.
 *
 * PRIVACY: players are keyed by account in these outputs. Rows never print a
 * key: a player is `r<n>`, its rank among the EI keys sorted; display names
 * and accounts are compared as `redact: true`.
 */
import { computeAll } from '../../../src/test/unit11bFightStats';
import { getSkillInfo, GENERIC_SKILL_ICON } from '@axiapps/bridge-metrics';
import type { Check, FightContext, Row } from '../types';

const memo = <T>(fn: (ctx: FightContext) => T) => {
    const cache = new WeakMap<object, T>();
    return (ctx: FightContext) => {
        if (!cache.has(ctx)) cache.set(ctx, fn(ctx));
        return cache.get(ctx)!;
    };
};

const results = memo((ctx) => computeAll(ctx.details));

/**
 * An icon difference the reviewed unit-7 rule explains: EI's shimmed skillMap
 * showed the generic placeholder for a catalogued skill with no art of its
 * own, and native borrows a same-name member's art (`getSkillInfo`).
 */
const borrowedIcon = (ctx: FightContext, id: string, ei: unknown, native: unknown) =>
    ei === GENERIC_SKILL_ICON && typeof native === 'string' && native !== GENERIC_SKILL_ICON
    && !ctx.native?.catalogs?.skills?.[id]?.icon && getSkillInfo(ctx.details, Number(id)).icon === native;

/** The anonymous member key: neither account nor character (unit 10's mitigation finding). */
const ANONYMOUS = 'Unknown';

const ranks = (keys: Iterable<string>) => {
    const sorted = [...new Set(keys)].sort();
    return { sorted, tag: (k: string) => `r${sorted.indexOf(k)}` };
};
const arr = (v: unknown) => (Array.isArray(v) ? v.join(',') : null);

/** Enemy team counts per colour: what the team columns display (rows summed by colour). */
const colourSums = (rows: any[]) => {
    const out: Record<string, number> = {};
    for (const row of rows ?? []) out[row.color] = (out[row.color] ?? 0) + Number(row.count || 0);
    return Object.keys(out).sort().map((k) => `${k}:${out[k]}`).join(',');
};

const BREAKDOWN_FIELDS = [
    'label', 'fullLabel', 'duration', 'isWin', 'squadCount', 'allyCount', 'enemyCount', 'alliesDown', 'alliesDead',
    'alliesRevived', 'rallies', 'enemyDeaths', 'enemyDowns', 'totalOutgoingDamage', 'totalIncomingDamage',
    'totalOutgoingStrips', 'totalIncomingStrips', 'totalBoonsApplied', 'incomingBarrierAbsorbed',
    'squadBarrierGenerated', 'outgoingBarrierAbsorbed', 'timestamp', 'mapName',
] as const;

export const unit11bChecks: Check[] = [
    {
        name: 'unit11b.incoming',
        unit: '11b',
        description: 'incoming skills by player: per player per skill damage/hits/casts, skill names/icons, cast measurability, finalized totals',
        run: (ctx) => {
            const { incoming, incomingFinal } = results(ctx);
            const n = incoming.next, e = incoming.prev;
            const rows: Row[] = [
                { key: 'fight', field: 'castsMeasurable', ei: e.castsMeasurable, native: n.castsMeasurable },
                { key: 'fight', field: 'players.count', ei: e.players.length, native: n.players.length },
                { key: 'fight', field: 'players.keys', ei: e.players.map((p: any) => p.account).sort().join(';'), native: n.players.map((p: any) => p.account).sort().join(';'), redact: true },
            ];
            const { sorted, tag } = ranks(e.players.map((p: any) => p.account));
            const nBy = new Map(n.players.map((p: any) => [p.account, p]));
            for (const key of sorted) {
                const ep: any = e.players.find((p: any) => p.account === key);
                const np: any = nBy.get(key);
                rows.push({ key: tag(key), field: 'profession', ei: ep.profession, native: np?.profession ?? null });
                for (const id of new Set([...Object.keys(ep.skills), ...Object.keys(np?.skills ?? {})])) {
                    for (const f of ['damage', 'hits', 'casts']) rows.push({ key: `${tag(key)}/s${id}`, field: f, ei: ep.skills[id]?.[f] ?? null, native: np?.skills?.[id]?.[f] ?? null });
                }
            }
            for (const id of new Set([...Object.keys(e.skillMeta), ...Object.keys(n.skillMeta)])) {
                rows.push({ key: `s${id}`, field: 'name', ei: e.skillMeta[id]?.name ?? null, native: n.skillMeta[id]?.name ?? null });
                const ei = e.skillMeta[id]?.icon ?? null, nat = n.skillMeta[id]?.icon ?? null;
                if (!borrowedIcon(ctx, id, ei, nat)) rows.push({ key: `s${id}`, field: 'icon', ei, native: nat });
            }
            const fn = incomingFinal.next, fe = incomingFinal.prev;
            rows.push({ key: 'final', field: 'order', ei: fe.players.map((p: any) => p.account).join(';'), native: fn.players.map((p: any) => p.account).join(';'), redact: true });
            for (const key of sorted) {
                const ep: any = fe.players.find((p: any) => p.account === key);
                const np: any = fn.players.find((p: any) => p.account === key);
                for (const f of ['totalDamage', 'totalCasts', 'fightCount', 'castFightCount']) rows.push({ key: `final/${tag(key)}`, field: f, ei: ep?.[f] ?? null, native: np?.[f] ?? null });
                // Icons are compared above (with the reviewed borrowed-art rule).
                const noIcon = (skills: any[] | undefined) => JSON.stringify((skills ?? null) && skills!.map(({ icon: _i, ...rest }: any) => rest));
                rows.push({ key: `final/${tag(key)}`, field: 'skills', ei: noIcon(ep?.skills), native: noIcon(np?.skills) });
            }
            return rows;
        },
    },
    {
        name: 'unit11b.control',
        unit: '11b',
        description: 'CC/strip timeline: fight entry (label, buckets, recorded flags) and per player lanes, group, profession',
        run: (ctx) => {
            const { control } = results(ctx);
            const nf: any = control.next.fights[0], ef: any = control.prev.fights[0];
            const rows: Row[] = [
                { key: 'fight', field: 'present', ei: !!ef, native: !!nf },
                { key: 'fight', field: 'recorded', ei: control.prev.recorded, native: control.next.recorded },
            ];
            if (!ef || !nf) return rows;
            for (const f of ['id', 'label', 'bucketCount', 'durationMs', 'recorded', 'ccInRecorded', 'timestampMs']) rows.push({ key: 'fight', field: f, ei: ef[f], native: nf[f] });
            const { sorted, tag } = ranks(Object.keys(ef.players));
            rows.push({ key: 'fight', field: 'players.keys', ei: sorted.join(';'), native: Object.keys(nf.players).sort().join(';'), redact: true });
            for (const key of sorted) {
                const ep = ef.players[key], np = nf.players[key];
                for (const f of ['cc', 'stripsOut', 'stripsIn', 'ccIn']) rows.push({ key: tag(key), field: f, ei: arr(ep[f]), native: arr(np?.[f]) });
                rows.push({ key: tag(key), field: 'group', ei: ep.group, native: np?.group ?? null });
                rows.push({ key: tag(key), field: 'profession', ei: ep.profession, native: np?.profession ?? null });
                rows.push({ key: tag(key), field: 'displayName', ei: ep.displayName, native: np?.displayName ?? null, redact: true });
            }
            return rows;
        },
    },
    {
        name: 'unit11b.stab',
        unit: '11b',
        description: 'stab performance: squad incoming damage per 5 s, per player stacks/deaths/distances and group',
        run: (ctx) => {
            const { stab } = results(ctx);
            const nf: any = stab.next[0], ef: any = stab.prev[0];
            const rows: Row[] = [{ key: 'fight', field: 'present', ei: !!ef, native: !!nf }];
            if (!ef || !nf) return rows;
            for (const f of ['id', 'bucketCount', 'durationMs']) rows.push({ key: 'fight', field: f, ei: ef[f], native: nf[f] });
            rows.push({ key: 'fight', field: 'incomingDamage', ei: arr(ef.incomingDamage), native: arr(nf.incomingDamage) });
            const { sorted, tag } = ranks(Object.keys(ef.players));
            rows.push({ key: 'fight', field: 'players.keys', ei: sorted.join(';'), native: Object.keys(nf.players).sort().join(';'), redact: true });
            for (const key of sorted) {
                if (key === ANONYMOUS) continue;   // unit11b.excluded.anonymous
                const ep = ef.players[key], np = nf.players[key];
                for (const f of ['stacks', 'deaths', 'distances']) rows.push({ key: tag(key), field: f, ei: arr(ep[f]), native: arr(np?.[f]) });
                rows.push({ key: tag(key), field: 'group', ei: ep.group, native: np?.group ?? null });
                rows.push({ key: tag(key), field: 'displayName', ei: ep.displayName, native: np?.displayName ?? null, redact: true });
            }
            return rows;
        },
    },
    {
        name: 'unit11b.tagDeaths',
        unit: '11b',
        description: 'tag-distance deaths: fight summary and every death event (time, distance, commander flag)',
        run: (ctx) => {
            const { tagDeaths } = results(ctx);
            const n: any = tagDeaths.next, e: any = tagDeaths.prev;
            const rows: Row[] = [];
            for (const f of ['fightId', 'shortLabel', 'fullLabel', 'isWin', 'avgDistance', 'eventCount', 'hasReplayData']) rows.push({ key: 'fight', field: f, ei: e[f], native: n[f] });
            e.events.forEach((ev: any, i: number) => {
                const nv = n.events[i];
                for (const f of ['timeIntoFightMs', 'timeIntoFightSec', 'distanceFromTag', 'isCommander', 'isWin', 'fullLabel']) rows.push({ key: `e${i}`, field: f, ei: ev[f], native: nv?.[f] ?? null });
                rows.push({ key: `e${i}`, field: 'playerAccount', ei: ev.playerAccount, native: nv?.playerAccount ?? null, redact: true });
            });
            return rows;
        },
    },
    {
        name: 'unit11b.breakdown',
        unit: '11b',
        description: 'fight breakdown row: every scalar, class counts, and the enemy team columns as displayed (counts per colour)',
        run: (ctx) => {
            const { breakdown } = results(ctx);
            const n: any = breakdown.next, e: any = breakdown.prev;
            const rows: Row[] = BREAKDOWN_FIELDS.map((f) => ({ key: 'fight', field: f, ei: e[f], native: n[f] }));
            for (const f of ['squadClassCountsFight', 'allyClassCountsFight', 'enemyClassCounts']) {
                const sortKeys = (o: any) => JSON.stringify(Object.keys(o ?? {}).sort().map((k) => [k, o[k]]));
                rows.push({ key: 'fight', field: f, ei: sortKeys(e[f]), native: sortKeys(n[f]) });
            }
            rows.push({ key: 'fight', field: 'teamColumns', ei: colourSums(e.teamBreakdown), native: colourSums(n.teamBreakdown) });
            return rows;
        },
    },
    {
        name: 'unit11b.excluded.anonymous',
        unit: '11b',
        description: 'stab performance row of a squad member with neither account nor character',
        note: 'Rows are keyed by account, else character; such a member is "Unknown". EI joined its player rows to native entities by account, so an anonymous member got no entity: zero stacks, no deaths and the zero distance fallback. Native reads the member\'s own entity, so its real stacks and distances show (several anonymous members still share the one "Unknown" row, the last one listed winning, as before). Native is right.',
        run: (ctx) => {
            const { stab } = results(ctx);
            const ep: any = stab.prev[0]?.players?.[ANONYMOUS], np: any = stab.next[0]?.players?.[ANONYMOUS];
            if (!ep && !np) return [];
            return ['stacks', 'deaths', 'distances'].map((f) => ({ key: 'anon', field: f, ei: arr(ep?.[f]), native: arr(np?.[f]) }));
        },
    },
    {
        name: 'unit11b.excluded.icon',
        unit: '11b',
        description: 'incoming skills by player: skill icons the borrowed-art rule explains',
        note: 'The unit 7 rule (unit7.breakdown.excluded.icon): a catalogued skill with no art of its own showed EI\'s generic placeholder in the shimmed skillMap; native shows a same-name member\'s art (getSkillInfo). Native is right.',
        run: (ctx) => {
            const { incoming } = results(ctx);
            const n = incoming.next.skillMeta, e = incoming.prev.skillMeta;
            return Object.keys(e)
                .filter((id) => borrowedIcon(ctx, id, e[id]?.icon ?? null, n[id]?.icon ?? null))
                .map((id) => ({ key: `s${id}`, field: 'icon', ei: e[id]?.icon ?? null, native: n[id]?.icon ?? null }));
        },
    },
    {
        name: 'unit11b.excluded.teamRows',
        unit: '11b',
        description: 'fight breakdown enemy team rows exactly (team id, count, colour, order)',
        note: 'Native groups enemies by team COLOUR (entities carry no team id); EI grouped by raw team id. They differ only where an enemy team has no colour: EI listed each uncoloured id (and team 0) as its own row, native shows one `unknown` row with team id 0. The UI sums rows by colour, so the displayed columns are compared strictly in unit11b.breakdown.teamColumns.',
        run: (ctx) => {
            const { breakdown } = results(ctx);
            const fmt = (rows: any[]) => (rows ?? []).map((r) => `${r.teamId}:${r.count}:${r.color}`).join(',');
            return [{ key: 'fight', field: 'teamBreakdown', ei: fmt(breakdown.prev.teamBreakdown), native: fmt(breakdown.next.teamBreakdown) }];
        },
    },
];
