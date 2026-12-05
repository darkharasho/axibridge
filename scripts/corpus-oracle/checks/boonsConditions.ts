/**
 * Unit 5a (boons) and 5b/5c (outgoing and incoming conditions).
 * Mirrors boonsNative.oracle.test.ts and conditionsNative.oracle.test.ts.
 *
 * The condition oracle on the fixture subtracts a hard-coded table of EI
 * name misattributions ("Burning Speed" strike damage booked as Burning).
 * Over a corpus that table cannot be hard-coded, so each condition check runs
 * twice: `*.raw` is legacy EI as it was, and the unsuffixed check feeds the
 * legacy EI code only the damage-dist rows it matched to a condition BY BUFF
 * ID (buffMap), dropping the rows it matched only by tokenizing the SKILL
 * NAME. That is the same correction, derived per fight instead of pinned,
 * and it uses nothing from native, so it cannot hide a native gap.
 *
 * `blocks.boons` holds `kind: "boon"` buffs only (measured: also under
 * `everything`), while EI `buffUptimes` lists effects too (sigils, auras,
 * relics). Effects are not on the migrated boon path, so boons.uptime
 * compares boon ids only, exactly as the fixture oracle's 492 pairs did.
 */
import { computeOutgoingConditions, getEntityConditionDamageTakenRows } from '@axiapps/bridge-metrics';
import { computeOutgoingConditionsEi, resolveConditionNameFromEntry } from '../../../src/test/legacy/conditionsMetricsEi';
import type { Check, FightContext, Row } from '../types';

const PCT = { abs: 0.011 };

/** EI matched this damage-dist id to a condition through buffMap, not through its skill name. */
const isEiIdCondition = (ctx: FightContext, id: number) => Boolean(id) && resolveConditionNameFromEntry('', id, ctx.eiOnly.buffMap) !== null;

const accountToAnon = (ctx: FightContext) => {
    const m = new Map<string, string>();
    for (const { entity } of ctx.joins) m.set(String(entity.account || entity.character || 'Unknown'), ctx.anon(entity));
    return m;
};

const outgoingRows = (ctx: FightContext, filterToIdMatched: boolean): Row[] => {
    const players = (ctx.eiOnly.players ?? []).map((p: any) => (filterToIdMatched
        ? { ...p, totalDamageDist: (p.totalDamageDist ?? []).map((list: any[]) => (list ?? []).filter((e: any) => isEiIdCondition(ctx, e?.id))) }
        : p));
    const ei = computeOutgoingConditionsEi({ players, targets: ctx.eiOnly.targets ?? [], skillMap: ctx.eiOnly.skillMap, buffMap: ctx.eiOnly.buffMap });
    const nat = computeOutgoingConditions({ details: { native: ctx.native } });
    const rows: Row[] = [];
    for (const name of new Set([...Object.keys(ei.summary), ...Object.keys(nat.summary)])) {
        const e: any = ei.summary[name] ?? {};
        const n: any = nat.summary[name] ?? {};
        rows.push({ key: name, field: 'damage', ei: e.damage ?? 0, native: n.damage ?? 0 });
        rows.push({ key: name, field: 'applications', ei: e.applications ?? 0, native: n.applications ?? 0 });
        // The npc ruling: native also counts conditions on enemy pets/minions,
        // which EI's curated targets[] dropped. Native must be >= EI.
        for (const f of ['applicationsFromBuffs', 'applicationsFromBuffsActive', 'uptimeMs']) {
            rows.push({ key: name, field: f, ei: e[f] ?? 0, native: n[f] ?? 0, cmp: 'gte' });
        }
    }
    const anon = accountToAnon(ctx);
    for (const acct of new Set([...Object.keys(ei.playerConditions), ...Object.keys(nat.playerConditions)])) {
        const key = anon.get(acct);
        if (!key) continue; // never print an unjoined account key
        const e = ei.playerConditions[acct] ?? {};
        const n = nat.playerConditions[acct] ?? {};
        for (const cond of new Set([...Object.keys(e), ...Object.keys(n)])) {
            rows.push({ key: `${key}/${cond}`, field: 'member.damage', ei: e[cond]?.damage ?? 0, native: n[cond]?.damage ?? 0 });
            rows.push({ key: `${key}/${cond}`, field: 'member.applications', ei: e[cond]?.applications ?? 0, native: n[cond]?.applications ?? 0 });
        }
    }
    return rows;
};

const incomingRows = (ctx: FightContext, filterToIdMatched: boolean): Row[] => {
    const ei = ctx.eiOnly;
    const rows: Row[] = [];
    for (const { entity, player } of ctx.joins) {
        if (!player) continue;
        const eiTotals: Record<string, { applications: number; damage: number }> = {};
        for (const list of player.totalDamageTaken ?? []) {
            for (const entry of list ?? []) {
                if (!entry?.id) continue;
                if (filterToIdMatched && !isEiIdCondition(ctx, entry.id)) continue;
                let sName = `Skill ${entry.id}`;
                const sm = ei.skillMap?.[`s${entry.id}`] ?? ei.skillMap?.[`${entry.id}`];
                if (sm?.name) sName = sm.name;
                const bm = ei.buffMap?.[`b${entry.id}`];
                if (sName.startsWith('Skill ') && bm?.name) sName = bm.name;
                const finalName = resolveConditionNameFromEntry(sName, entry.id, ei.buffMap);
                if (!finalName) continue;
                const t = eiTotals[finalName] ?? (eiTotals[finalName] = { applications: 0, damage: 0 });
                t.applications += Number(entry.hits ?? 0);
                t.damage += Number(entry.totalDamage ?? 0);
            }
        }
        const natTotals: Record<string, { applications: number; damage: number }> = {};
        for (const row of getEntityConditionDamageTakenRows({ native: ctx.native }, entity.id)) {
            const t = natTotals[row.conditionName] ?? (natTotals[row.conditionName] = { applications: 0, damage: 0 });
            t.applications += row.attemptHits;
            t.damage += row.damage;
        }
        for (const cond of new Set([...Object.keys(eiTotals), ...Object.keys(natTotals)])) {
            const key = `${ctx.anon(entity)}/${cond}`;
            rows.push({ key, field: 'damage', ei: eiTotals[cond]?.damage ?? 0, native: natTotals[cond]?.damage ?? 0 });
            rows.push({ key, field: 'applications', ei: eiTotals[cond]?.applications ?? 0, native: natTotals[cond]?.applications ?? 0 });
        }
    }
    return rows;
};

export const boonsConditionsChecks: Check[] = [
    {
        name: 'boons.uptime',
        unit: '5a',
        description: 'per member per boon: EI buffUptimes uptime vs native avg_stacks (intensity) / uptime_pct (duration), +-0.011',
        tol: PCT,
        run: ({ native, joins, anon }) => {
            const rows: Row[] = [];
            for (const { entity, player } of joins) {
                if (!player) continue;
                const buffs = native.blocks?.boons?.by_entity?.[String(entity.id)] ?? {};
                const seen = new Set<string>();
                for (const buff of player.buffUptimes ?? []) {
                    const id = String(buff.id);
                    if (native.catalogs?.buffs?.[id]?.kind !== 'boon') continue;
                    seen.add(id);
                    const entry = buffs[id];
                    const ei = buff.buffData?.[0]?.uptime;
                    if (ei == null) continue;
                    const stacking = native.catalogs?.buffs?.[id]?.stacking === 'intensity';
                    const nat = entry ? (stacking ? entry.avg_stacks : entry.uptime_pct) : null;
                    rows.push({ key: `${anon(entity)}/b${id}`, field: 'uptime', ei: Number(ei), native: nat == null ? null : Number(nat) });
                }
                for (const id of Object.keys(buffs)) {
                    if (seen.has(id)) continue;
                    const entry = buffs[id];
                    const stacking = native.catalogs?.buffs?.[id]?.stacking === 'intensity';
                    const nat = Number((stacking ? entry?.avg_stacks : entry?.uptime_pct) ?? 0);
                    if (nat !== 0) rows.push({ key: `${anon(entity)}/b${id}`, field: 'uptime', ei: null, native: nat });
                }
            }
            return rows;
        },
    },
    {
        name: 'boons.generation',
        unit: '5a',
        description: 'per member per boon: EI self/group/squadBuffs generation+wasted vs native generation.*_pct/*_wasted, +-0.011',
        tol: PCT,
        run: ({ native, joins, anon }) => {
            const rows: Row[] = [];
            const cats = [['selfBuffs', 'self'], ['groupBuffs', 'group'], ['squadBuffs', 'squad']] as const;
            for (const { entity, player } of joins) {
                if (!player) continue;
                const buffs = native.blocks?.boons?.by_entity?.[String(entity.id)] ?? {};
                for (const [eiCat, nCat] of cats) {
                    for (const buff of player[eiCat] ?? []) {
                        const id = String(buff.id);
                        if (native.catalogs?.buffs?.[id]?.kind !== 'boon') continue;
                        const d = buff.buffData?.[0] ?? {};
                        const gen = buffs[id]?.generation ?? {};
                        const key = `${anon(entity)}/b${id}`;
                        rows.push({ key, field: `${nCat}.generation`, ei: Number(d.generation ?? 0), native: Number(gen[`${nCat}_pct`] ?? 0) });
                        rows.push({ key, field: `${nCat}.wasted`, ei: Number(d.wasted ?? 0), native: Number(gen[`${nCat}_wasted`] ?? 0) });
                    }
                }
            }
            return rows;
        },
    },
    {
        name: 'conditions.outgoing',
        unit: '5b',
        description: 'outgoing conditions summary + per member: legacy EI (damage-dist rows matched by buff id, not skill name) vs computeOutgoingConditions; buff-state fields native >= EI',
        run: (ctx) => outgoingRows(ctx, true),
    },
    {
        name: 'conditions.outgoing.raw',
        unit: '5b',
        description: 'as conditions.outgoing but legacy EI unfiltered: measures EI skill-name misattribution',
        note: 'expected: EI books strike skills whose NAME contains a condition ("Bleeding Edge", "Chilled to the Bone!") as that condition',
        run: (ctx) => outgoingRows(ctx, false).filter((r) => r.cmp !== 'gte'),
    },
    {
        name: 'conditions.incoming',
        unit: '5c',
        description: 'per member per condition: EI totalDamageTaken (rows matched by buff id, not skill name) vs getEntityConditionDamageTakenRows',
        run: (ctx) => incomingRows(ctx, true),
    },
    {
        name: 'conditions.incoming.raw',
        unit: '5c',
        description: 'as conditions.incoming but EI name-matched unfiltered: measures EI misattribution',
        note: 'expected: same EI skill-name misattribution as conditions.outgoing.raw ("Blinding Flash", "Poison Whirl Combo" too)',
        run: (ctx) => incomingRows(ctx, false),
    },
];
