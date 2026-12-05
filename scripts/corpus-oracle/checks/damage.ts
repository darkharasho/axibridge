/**
 * Unit 4 (damage) and #90 (per-target damage restricted to enemy players).
 * Mirrors damageNative.oracle.test.ts, row by row instead of whole-fight.
 */
import { getEntitySkillRows, getEntityDamageTakenTotal, getEntityIncomingSkillRows } from '@axiapps/bridge-metrics';
import { computeAllDamageData } from '../../../src/renderer/stats/computeAllDamageData';
import type { Check, FightContext, Row } from '../types';

/** computeAllDamageData over this one fight, memoized per context. */
const allDamage = new WeakMap<object, ReturnType<typeof computeAllDamageData>>();
const allDamageOf = (ctx: FightContext) => {
    let data = allDamage.get(ctx);
    if (!data) {
        data = computeAllDamageData([{ filePath: `fight-${ctx.index}`, details: ctx.details }]);
        allDamage.set(ctx, data);
    }
    return data;
};

/** computeAllDamageData keys players by account (or character); map back to the join. */
const playerRowsByJoin = (ctx: FightContext) => {
    const fight = allDamageOf(ctx).fights[0];
    const byKey = new Map(fight?.players.map((p) => [p.account, p]) ?? []);
    return ctx.joins.map((j) => ({
        ...j,
        row: byKey.get(String(j.entity?.account || j.entity?.character || 'Unknown')) ?? null,
    }));
};

const sumBy = <T>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);

export const damageChecks: Check[] = [
    {
        name: 'damage.memberTotal',
        unit: '4',
        description: 'per squad member and fight total: EI dpsAll[0].damage vs computeAllDamageData totalDamage',
        run: (ctx) => {
            const rows: Row[] = [];
            let eiSum = 0;
            for (const { entity, player, row } of playerRowsByJoin(ctx)) {
                if (!player) continue;
                const ei = Number(player?.dpsAll?.[0]?.damage ?? 0);
                eiSum += ei;
                rows.push({ key: ctx.anon(entity), field: 'totalDamage', ei, native: row?.totalDamage ?? null });
            }
            rows.push({ key: 'fight', field: 'squadTotalDamage', ei: eiSum, native: allDamageOf(ctx).fights[0]?.totalDamage ?? null });
            return rows;
        },
    },
    {
        name: 'damage.bySkill',
        unit: '4',
        description: 'per member per skill id: EI totalDamageDist vs native by_skill (getEntitySkillRows)',
        run: ({ details, joins, anon }) => {
            const rows: Row[] = [];
            for (const { entity, player } of joins) {
                if (!player) continue;
                const ei = new Map<number, number>();
                for (const r of player.totalDamageDist?.[0] ?? []) ei.set(r.id, (ei.get(r.id) ?? 0) + Number(r.totalDamage ?? 0));
                const nat = new Map(getEntitySkillRows(details, entity.id).map((r) => [r.skillId, r.damage]));
                for (const id of new Set([...ei.keys(), ...nat.keys()])) {
                    rows.push({ key: `${anon(entity)}/s${id}`, field: 'damage', ei: ei.get(id) ?? 0, native: nat.get(id) ?? 0 });
                }
            }
            return rows;
        },
    },
    {
        name: 'damage.perTargetSkill',
        unit: '#90',
        description: 'per member per skill id: EI targetDamageDist (summed over targets) vs getEntitySkillRows({perTarget}), enemy players only',
        run: ({ details, joins, anon }) => {
            const rows: Row[] = [];
            for (const { entity, player } of joins) {
                if (!player) continue;
                const ei = new Map<number, number>();
                for (const target of player.targetDamageDist ?? []) {
                    for (const r of target?.[0] ?? []) ei.set(r.id, (ei.get(r.id) ?? 0) + Number(r.totalDamage ?? 0));
                }
                const nat = new Map(getEntitySkillRows(details, entity.id, { perTarget: true }).map((r) => [r.skillId, r.damage]));
                for (const id of new Set([...ei.keys(), ...nat.keys()])) {
                    rows.push({ key: `${anon(entity)}/s${id}`, field: 'damage', ei: ei.get(id) ?? 0, native: nat.get(id) ?? 0 });
                }
            }
            return rows;
        },
    },
    {
        name: 'damage.targetSeries5s',
        unit: '#90',
        description: 'per member per 5s bucket: EI targetDamage1S (summed over targets, de-cumulated) vs computeAllDamageData buckets5s',
        run: (ctx) => {
            const rows: Row[] = [];
            for (const { entity, player, row } of playerRowsByJoin(ctx)) {
                if (!player || !row) continue;
                const series = (player.targetDamage1S ?? []).map((t: any) => t?.[0] ?? []);
                const len = Math.max(0, ...series.map((s: number[]) => s.length));
                const cumulative = Array.from({ length: len }, (_, i) =>
                    series.reduce((sum: number, s: number[]) => sum + Number(s[i] ?? 0), 0));
                const perSecond = cumulative.map((v, i) => Math.max(0, v - (i > 0 ? cumulative[i - 1] : 0)));
                row.buckets5s.forEach((nat, b) => {
                    const ei = perSecond.slice(b * 5, b * 5 + 5).reduce((s, v) => s + v, 0);
                    rows.push({ key: `${ctx.anon(entity)}/b${b}`, field: 'bucket5s', ei, native: nat });
                });
            }
            return rows;
        },
    },
    {
        name: 'damage.strikeRowsTotal',
        unit: '#90',
        description: 'per member: all-damage drilldown strike rows total vs EI targetDamageDist minus indirect ids (from totalDamageDist)',
        run: (ctx) => {
            const rows: Row[] = [];
            for (const { entity, player, row } of playerRowsByJoin(ctx)) {
                if (!player || !row) continue;
                const indirect = new Set((player.totalDamageDist?.[0] ?? []).filter((r: any) => r.indirectDamage).map((r: any) => r.id));
                const ei = (player.targetDamageDist ?? [])
                    .flatMap((t: any) => t?.[0] ?? [])
                    .filter((r: any) => !indirect.has(r.id))
                    .reduce((s: number, r: any) => s + Number(r.totalDamage ?? 0), 0);
                rows.push({ key: ctx.anon(entity), field: 'strikeDamage', ei, native: sumBy(row.skillRows, (r) => r.damage) });
            }
            return rows;
        },
    },
    {
        name: 'damage.taken',
        unit: '4',
        description: 'per member: EI defenses[0].damageTaken vs native damage taken; per skill: EI totalDamageTaken vs by_skill_taken (attempt hits)',
        run: ({ details, joins, anon }) => {
            const rows: Row[] = [];
            for (const { entity, player } of joins) {
                if (!player) continue;
                const key = anon(entity);
                rows.push({ key, field: 'damageTaken', ei: Number(player.defenses?.[0]?.damageTaken ?? 0), native: getEntityDamageTakenTotal(details, entity.id) });
                const ei = new Map<number, { total: number; hits: number }>();
                for (const r of player.totalDamageTaken?.[0] ?? []) {
                    const cur = ei.get(r.id) ?? { total: 0, hits: 0 };
                    cur.total += Number(r.totalDamage ?? 0);
                    cur.hits += Number(r.hits ?? 0);
                    ei.set(r.id, cur);
                }
                const nat = new Map(getEntityIncomingSkillRows(details, entity.id).map((r) => [r.skillId, r]));
                for (const id of new Set([...ei.keys(), ...nat.keys()])) {
                    rows.push({ key: `${key}/s${id}`, field: 'takenSkill.total', ei: ei.get(id)?.total ?? 0, native: nat.get(id)?.total ?? 0 });
                    rows.push({ key: `${key}/s${id}`, field: 'takenSkill.hits', ei: ei.get(id)?.hits ?? 0, native: nat.get(id)?.hits ?? 0 });
                }
            }
            return rows;
        },
    },
];
