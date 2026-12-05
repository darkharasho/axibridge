/**
 * Unit 11c (shared helpers). Mirrors
 * src/test/__tests__/unit11cSharedHelpers.oracle.test.ts: the Commander view,
 * the replay map member data, squad guild detection and boon-source skill
 * names, native vs the frozen EI copies (src/test/legacy/), over the details
 * as the app holds them. Both sides come from src/test/unit11cSharedHelpers.ts.
 *
 * PRIVACY: accounts and character names (death events, map members) and guild
 * ids are compared as `redact: true`. Map members are keyed by entity id.
 */
import { computeAll } from '../../../src/test/unit11cSharedHelpers';
import { squadEntities, GENERIC_SKILL_ICON } from '@axiapps/bridge-metrics';
import { partitionSquadPlayers } from '../../../src/shared/playerIdentity';
import type { Check, FightContext, Row, RowValue } from '../types';

const memo = <T>(fn: (ctx: FightContext) => T) => {
    const cache = new WeakMap<object, T>();
    return (ctx: FightContext) => {
        if (!cache.has(ctx)) cache.set(ctx, fn(ctx));
        return cache.get(ctx)!;
    };
};

const results = memo((ctx) => computeAll(ctx.details));

/** A non-squad ally with no account (the EI join key). */
const isAccountlessAlly = (m: any) => !m.isEnemy && !m.inSquad && !m.account;

/** EI: no icon; native: the generic placeholder for a catalogued skill without art. */
const placeholderIcon = (ctx: FightContext, id: string, ei: unknown, native: unknown) =>
    ei === null && native === GENERIC_SKILL_ICON && !ctx.native?.catalogs?.skills?.[id]?.icon;

/** Per-guild member counts: native (one per person) and EI (`partitionSquadPlayers` primaries). */
const guildCounts = (details: any): Map<string, number> => {
    const out = new Map<string, number>();
    const seen = new Set<string>();
    for (const e of squadEntities(details?.native ?? {})) {
        const key = e.account ? `a:${e.account}` : `i:${e.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const g = String((e as any).guild_id ?? '').toUpperCase();
        if (g && !/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(g)) out.set(g, (out.get(g) ?? 0) + 1);
    }
    return out;
};
const guildCountsEi = (details: any): Map<string, number> => {
    const out = new Map<string, number>();
    const { squadPrimaries, idleSquadPrimaries } = partitionSquadPlayers(details?.players ?? []);
    for (const p of [...squadPrimaries, ...idleSquadPrimaries]) {
        const g = String(p?.guildID ?? '').toUpperCase();
        if (g && !/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(g)) out.set(g, (out.get(g) ?? 0) + 1);
    }
    return out;
};

/** Leaf fields whose values can carry a name. */
const NAME_FIELDS = new Set(['account', 'name']);

/** Flatten to leaf rows; arrays of primitives compare as one joined value. */
const flatten = (value: any, path: string, out: Map<string, RowValue>) => {
    if (value === null || value === undefined || typeof value !== 'object') { out.set(path, value as RowValue); return; }
    if (Array.isArray(value) && value.every((v) => v === null || typeof v !== 'object')) { out.set(path, value.join(',')); return; }
    if (Array.isArray(value)) { out.set(`${path}.length`, value.length); value.forEach((v, i) => flatten(v, `${path}.${i}`, out)); return; }
    for (const k of Object.keys(value)) flatten(value[k], path ? `${path}.${k}` : k, out);
};

const leafRows = (key: string, ei: any, native: any, skip: (path: string) => boolean = () => false): Row[] => {
    const e = new Map<string, RowValue>(); const n = new Map<string, RowValue>();
    flatten(ei, '', e); flatten(native, '', n);
    const rows: Row[] = [];
    for (const path of new Set([...e.keys(), ...n.keys()])) {
        if (skip(path)) continue;
        const leaf = path.split('.').pop() ?? '';
        rows.push({ key, field: path.replace(/\.\d+\./g, '.#.').replace(/\.\d+$/, '.#'), ei: e.get(path) ?? null, native: n.get(path) ?? null, ...(NAME_FIELDS.has(leaf) ? { redact: true } : {}) });
    }
    return rows;
};

/** Paths routed to excluded twins (each compared strictly in a reduced form). */
const isExcludedPath = (path: string) => path.startsWith('matchup.enemyComp')
    || path.startsWith('matchup.enemyByTeam')
    || path.startsWith('series.deathsTimeline.')
    || path.startsWith('survival.firstSquadDeath.')
    || path.startsWith('survival.firstSupportDeath.');

/** Enemy counts per team colour: what the bar shows. */
const colourSums = (rows: any[]) => {
    const out: Record<string, number> = {};
    for (const row of rows ?? []) out[row.color] = (out[row.color] ?? 0) + Number(row.count || 0);
    return Object.keys(out).sort().map((k) => `${k}:${out[k]}`).join(',');
};
const deathKey = (d: any) => (d ? `${d.account}|${d.tSec}|${d.profession}|${d.role}|${d.distFromTag}` : null);

export const unit11cChecks: Check[] = [
    {
        name: 'unit11c.commander',
        unit: '11c',
        description: 'Commander view: every field of every section; enemy teams as colour sums, deaths as an order-free set (redacted)',
        tol: { rel: 1e-9 },
        run: (ctx) => {
            const { commander } = results(ctx);
            const e: any = commander.prev, n: any = commander.next;
            const rows = leafRows('fight', e, n, isExcludedPath);
            rows.push({ key: 'fight', field: 'matchup.enemyByTeam.colourSums', ei: colourSums(e.matchup.enemyByTeam), native: colourSums(n.matchup.enemyByTeam) });
            const set = (list: any[]) => list.map(deathKey).sort().join(';');
            rows.push({ key: 'fight', field: 'series.deathsTimeline.set', ei: set(e.series.deathsTimeline), native: set(n.series.deathsTimeline), redact: true });
            const firstTimes = (d: any) => (d ? d.tSec : null);
            rows.push({ key: 'fight', field: 'survival.firstSquadDeath.tSec', ei: firstTimes(e.survival.firstSquadDeath), native: firstTimes(n.survival.firstSquadDeath) });
            rows.push({ key: 'fight', field: 'survival.firstSupportDeath.tSec', ei: firstTimes(e.survival.firstSupportDeath), native: firstTimes(n.survival.firstSupportDeath) });
            return rows;
        },
    },
    {
        name: 'unit11c.excluded.teamRows',
        unit: '11c',
        description: 'Commander view enemy team rows exactly (team id, count, colour, order)',
        note: 'Native groups enemies by team COLOUR (entities carry no team id); EI grouped by raw team id, so it listed each id the WvW team table cannot colour as its own "unknown" row. Native shows one unknown row (id 0). The bar is drawn by colour; colour sums are compared strictly in unit11c.commander. Same root cause as unit10.excluded.unknownTeam (follow-up 21).',
        run: (ctx) => {
            const { commander } = results(ctx);
            const fmt = (rows: any[]) => (rows ?? []).map((r) => `${r.teamID}:${r.count}:${r.color}`).join(',');
            return [{ key: 'fight', field: 'enemyByTeam', ei: fmt(commander.prev.matchup.enemyByTeam), native: fmt(commander.next.matchup.enemyByTeam) }];
        },
    },
    {
        name: 'unit11c.excluded.deathOrder',
        unit: '11c',
        description: 'Commander deaths timeline order and the first (support) death among equal times',
        note: 'Deaths at the same time were listed in roster order (EI players[] = arcdps agent order), and the first squad / support death among equal times was the first in that order. Native lists the entity order. Neither is wrong; the deaths themselves (account, time, class, role, distance) are compared as a set in unit11c.commander.',
        run: (ctx) => {
            const { commander } = results(ctx);
            const e: any = commander.prev, n: any = commander.next;
            return [
                { key: 'fight', field: 'deathsTimeline.order', ei: e.series.deathsTimeline.map(deathKey).join(';'), native: n.series.deathsTimeline.map(deathKey).join(';'), redact: true },
                { key: 'fight', field: 'firstSquadDeath', ei: deathKey(e.survival.firstSquadDeath), native: deathKey(n.survival.firstSquadDeath), redact: true },
                { key: 'fight', field: 'firstSupportDeath', ei: deathKey(e.survival.firstSupportDeath), native: deathKey(n.survival.firstSupportDeath), redact: true },
            ];
        },
    },
    {
        name: 'unit11c.excluded.enemyComp',
        unit: '11c',
        description: 'Commander view enemy composition (class per enemy)',
        note: 'Native is right. EI scraped each enemy\'s class from the first word of its target name ("Tempest pl-2421"); axilog\'s EI output does not name enemies that way, so the class read "Unknown". Native reads the entity\'s elite spec. The total is the same (compared strictly as matchup.enemyCount).',
        run: (ctx) => {
            const { commander } = results(ctx);
            const fmt = (comp: any[]) => (comp ?? []).map((e) => `${e.profession}:${e.count}`).sort().join(',');
            return [{ key: 'fight', field: 'enemyComp', ei: fmt(commander.prev.matchup.enemyComp), native: fmt(commander.next.matchup.enemyComp) }];
        },
    },
    {
        name: 'unit11c.movement',
        unit: '11c',
        description: 'replay map member data: every member (by entity id) and field, positions, boons, casts, health, damage taken; icons and timing',
        run: (ctx) => {
            const { movement } = results(ctx);
            const n: any = movement.next, e: any = movement.prev;
            const rows: Row[] = [{ key: 'fight', field: 'present', ei: !!e, native: !!n }];
            if (!e || !n) return rows;
            for (const f of ['pollingRate', 'durationMs']) rows.push({ key: 'fight', field: f, ei: e[f], native: n[f] });
            for (const f of ['pixelsPerInch', 'boonIcons', 'skillIcons', 'groundMarkers']) rows.push({ key: 'fight', field: f, ei: JSON.stringify(e[f]), native: JSON.stringify(n[f]) });
            rows.push({ key: 'fight', field: 'members.ids', ei: e.members.map((m: any) => m.id).join(','), native: n.members.map((m: any) => m.id).join(',') });
            const nById = new Map(n.members.map((m: any) => [m.id, m]));
            for (const em of e.members) {
                if (isAccountlessAlly(em)) continue;   // unit11c.excluded.accountlessAllies
                const nm: any = nById.get(em.id);
                const key = `m${em.id}`;
                for (const f of Object.keys({ ...em, ...(nm ?? {}) })) {
                    const redact = f === 'name' || f === 'account';
                    rows.push({ key, field: f, ei: JSON.stringify(em[f] ?? null), native: JSON.stringify(nm?.[f] ?? null), ...(redact ? { redact: true } : {}) });
                }
            }
            return rows;
        },
    },
    {
        name: 'unit11c.excluded.accountlessAllies',
        unit: '11c',
        description: 'replay map data of non-squad allies with no account',
        note: 'The EI path joined players[] to native entities by account, so an ally without one (a WvW pug: no account, a rank-title name) got no boons, casts, health or damage taken on the replay map. Native reads the entity\'s own rows, so those panels fill in. Native is right.',
        run: (ctx) => {
            const { movement } = results(ctx);
            const n: any = movement.next, e: any = movement.prev;
            if (!n || !e) return [];
            const nById = new Map(n.members.map((m: any) => [m.id, m]));
            const rows: Row[] = [];
            for (const em of e.members.filter(isAccountlessAlly)) {
                const nm: any = nById.get(em.id);
                for (const f of ['boonStates', 'skillCasts', 'healthPercents', 'damageTaken1SPerSec']) {
                    rows.push({ key: `m${em.id}`, field: f, ei: JSON.stringify(em[f] ?? null), native: JSON.stringify(nm?.[f] ?? null) });
                }
            }
            return rows;
        },
    },
    {
        name: 'unit11c.guilds',
        unit: '11c',
        description: 'squad guild detection (top 3 guild ids, redacted)',
        run: (ctx) => {
            const { guilds } = results(ctx);
            // Order-free: tie order is the excluded twin's.
            const counts = (d: any) => guildCounts(d);
            return [
                { key: 'fight', field: 'count', ei: guilds.prev?.length ?? 0, native: guilds.next?.length ?? 0 },
                { key: 'fight', field: 'topCounts', ei: (guilds.prev ?? []).map((g: string) => counts(ctx.details).get(g) ?? 0).join(','), native: (guilds.next ?? []).map((g: string) => counts(ctx.details).get(g) ?? 0).join(',') },
                { key: 'fight', field: 'allCounts', ei: [...guildCountsEi(ctx.details).entries()].sort().join(';'), native: [...counts(ctx.details).entries()].sort().join(';'), redact: true },
            ];
        },
    },
    {
        name: 'unit11c.excluded.guildOrder',
        unit: '11c',
        description: 'the top-3 squad guild ids, in order',
        note: 'Guilds with equal member counts were ordered by roster (EI players[] = arcdps agent order), which native does not carry; native breaks the tie on the guild id. The full per-guild counts and the top-3 counts are compared strictly in unit11c.guilds. Neither is wrong.',
        run: (ctx) => {
            const { guilds } = results(ctx);
            return [{ key: 'fight', field: 'guilds', ei: (guilds.prev ?? []).join(','), native: (guilds.next ?? []).join(','), redact: true }];
        },
    },
    {
        name: 'unit11c.boonSources',
        unit: '11c',
        description: 'boon-source skill names and icons, per skill id',
        run: (ctx) => {
            const { boonSources } = results(ctx);
            const rows: Row[] = [];
            for (const id of new Set([...Object.keys(boonSources.prev), ...Object.keys(boonSources.next)])) {
                rows.push({ key: `s${id}`, field: 'name', ei: boonSources.prev[id]?.name ?? null, native: boonSources.next[id]?.name ?? null });
                const ei = boonSources.prev[id]?.icon ?? null, nat = boonSources.next[id]?.icon ?? null;
                if (!placeholderIcon(ctx, id, ei, nat)) rows.push({ key: `s${id}`, field: 'icon', ei, native: nat });
            }
            return rows;
        },
    },
    {
        name: 'unit11c.excluded.boonSourceIcon',
        unit: '11c',
        description: 'boon-source skill icons for catalogued skills with no art',
        note: 'A catalogued skill with no art of its own: EI showed no icon when the skill was missing from its skillMap (built from damage and rotation only) and the generic placeholder when it was in it. Native cannot tell the two apart and always shows the placeholder.',
        run: (ctx) => {
            const { boonSources } = results(ctx);
            return Object.keys(boonSources.prev)
                .filter((id) => placeholderIcon(ctx, id, boonSources.prev[id]?.icon ?? null, boonSources.next[id]?.icon ?? null))
                .map((id) => ({ key: `s${id}`, field: 'icon', ei: boonSources.prev[id]?.icon ?? null, native: boonSources.next[id]?.icon ?? null }));
        },
    },
];
