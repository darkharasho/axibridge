import { decodeSeries, type NativeSeries } from './nativeSeries';
import { withVariantLabel } from './skillCanonicalId';
import { enemyPlayerEntities, combatParticipantEnemies } from './nativeRoster';

export interface NativeSkillRow {
    skillId: number;
    skillName: string;
    icon?: string;
    damage: number;
    hits: number;
    connectedHits: number;
    /**
     * Condition/indirect damage. `per_target.by_skill` does not carry it, so it
     * is joined from the entity's own top-level `by_skill` — which is also the
     * only correct source: the flag is a per-(entity, skill) fact in native, not
     * a property of the skill.
     */
    indirect: boolean;
}

const nativeOf = (details: any): any => details?.native ?? null;
const damageOf = (details: any, entityId: number): any =>
    nativeOf(details)?.blocks?.damage?.by_entity?.[String(entityId)] ?? null;
const seriesOf = (details: any, entityId: number): any =>
    nativeOf(details)?.blocks?.series?.by_entity?.[String(entityId)] ?? null;

/**
 * Which `per_target` keys count as EI's curated targets.
 *
 * Native `per_target` keys EVERY entity a squad member hit: enemy players, but
 * also lords, guards, siege, ambient critters. EI's `targetDamageDist` and
 * `targetDamage1S` — what every per-target reader here replaced — covered only
 * its curated `targets[]`, which on a WvW log are the enemy players. Summing
 * every `per_target` row therefore counted NPC damage that EI never put in
 * these views (on the committed fixture 298 of 1,042 squad rows are NPCs, and
 * unrestricted per-skill sums match EI's `targetDamageDist` 165/383 against
 * 383/383 restricted).
 *
 * Rules:
 *  - When the report has enemy players, a target counts only if its native
 *    entity has role `enemy_player`. A target id with no entity, or an entity
 *    with no role, is NOT treated as an enemy player: it is not confirmed as
 *    one, and EI would not have curated it either. Where a caller asks for the
 *    supplement, its damage still reaches the view through the remainder.
 *  - A WvW log (`encounter.kind === 'wvw'`) with no enemy players counts
 *    nothing: EI's `targets[]` was empty there (a short fight against guards
 *    or siege), so its `targetDamageDist` was all zero.
 *  - Any other report with no enemy players (golem, PvE, or a report with no
 *    roles or no encounter kind) counts every target. EI's `targets[]` there
 *    were the NPCs being fought, and this is also the pre-filter behaviour, so
 *    a report without roles degrades to what shipped rather than to zero.
 */
export const curatedTargetPredicate = (details: any): ((targetId: string | number) => boolean) => {
    const native = nativeOf(details);
    const enemyIds = new Set(enemyPlayerEntities(native ?? {}).map((e: any) => String(e?.id)));
    if (enemyIds.size === 0) {
        const isWvw = native?.encounter?.kind === 'wvw';
        return isWvw ? () => false : () => true;
    }
    return (targetId) => enemyIds.has(String(targetId));
};

/**
 * The entities EI's curated `targets[]` listed, by the same rules as
 * {@link curatedTargetPredicate}: enemy players when the report has any; none
 * on a WvW log without them; otherwise every combat-participant non-squad
 * entity (the PvE case, where EI's targets were the bosses — unmeasured: no
 * PvE fixture exists).
 */
export const curatedTargetEntities = (details: any): any[] => {
    const native = nativeOf(details);
    const enemies = enemyPlayerEntities(native ?? {});
    if (enemies.length > 0) return enemies;
    if (native?.encounter?.kind === 'wvw') return [];
    return combatParticipantEnemies(native ?? {}).filter((e: any) => e?.role !== 'friendly_player');
};

export const resolveSkillMeta = (details: any, skillId: number | string): { name: string; icon?: string } => {
    const entry = nativeOf(details)?.catalogs?.skills?.[String(skillId)];
    const name = entry?.name ? String(entry.name) : `Skill ${skillId}`;
    return { name: withVariantLabel(name, entry?.variant_label), icon: entry?.icon };
};

export const getEntityDamageSeries = (details: any, entityId: number): number[] =>
    decodeSeries(seriesOf(details, entityId)?.damage as NativeSeries | undefined);

export const getEntityDamageTakenSeries = (
    details: any, entityId: number, opts: { power?: boolean } = {},
): number[] =>
    decodeSeries(
        seriesOf(details, entityId)?.[opts.power ? 'power_damage_taken' : 'damage_taken'] as NativeSeries | undefined,
    );

/** One squad member's outgoing damage against one specific enemy, cumulative. */
export const getEntityVsTargetSeries = (
    details: any, entityId: number, targetId: number, opts: { power?: boolean } = {},
): number[] =>
    decodeSeries(
        seriesOf(details, entityId)?.per_target?.[String(targetId)]?.[
            opts.power ? 'power_damage' : 'damage'
        ] as NativeSeries | undefined,
    );

/**
 * One squad member's cumulative damage against EI's curated targets (see
 * {@link curatedTargetPredicate}) — the native counterpart of EI's
 * `targetDamage1S` summed over targets, which never included NPCs.
 *
 * `[]` only when the entity has no per-target series at all, which callers
 * treat as "fall back to the entity total". An entity whose per-target series
 * are ALL on non-curated targets gets a zero series of the same length
 * instead: EI emitted a `targetDamage1S` row per target for every player, so
 * the EI path saw zeros there and never fell back to `damage1S`.
 */
export const getEntityTargetDamageSeries = (
    details: any, entityId: number, opts: { power?: boolean } = {},
): number[] => {
    const perTarget = seriesOf(details, entityId)?.per_target;
    if (!perTarget) return [];
    const field = opts.power ? 'power_damage' : 'damage';
    const isCurated = curatedTargetPredicate(details);
    const decoded = Object.entries<any>(perTarget)
        .map(([targetId, t]) => ({ curated: isCurated(targetId), s: decodeSeries(t?.[field] as NativeSeries | undefined) }))
        .filter(({ s }) => s.length > 0);
    if (decoded.length === 0) return [];
    const len = decoded.reduce((n, { s }) => Math.max(n, s.length), 0);
    const out = new Array<number>(len).fill(0);
    for (const { curated, s } of decoded) {
        if (!curated) continue;
        for (let i = 0; i < len; i++) out[i] += Number(s[i] ?? s[s.length - 1] ?? 0);
    }
    return out;
};

export const getEntityDamageTotal = (details: any, entityId: number): number =>
    Number(damageOf(details, entityId)?.total ?? 0);

export interface NativeAbove90Hits {
    hits: number;
    damage: number;
    hitsAbove90: number;
    damageAbove90: number;
}

/**
 * An entity's connected hits, and the part of them landed while the ATTACKER's
 * own health was above 90% (arcdps's per-hit `is_ninety` flag; axilog's
 * `types.d.ts` says "target", which is wrong -- see its `hit_stats.rs`).
 *
 * Power (strikes + life leech) and condition hits are summed. Both halves are
 * actor-only, so pet and minion hits are in neither. `null` when
 * `blocks.hit_stats` has no row for the entity.
 */
export const getEntityAbove90Hits = (details: any, entityId: number): NativeAbove90Hits | null => {
    const row = nativeOf(details)?.blocks?.hit_stats?.by_entity?.[String(entityId)];
    if (!row) return null;
    return {
        hits: Number(row.connected_count ?? 0),
        damage: Number(row.connected_damage ?? 0),
        hitsAbove90: Number(row.above90_power_count ?? 0) + Number(row.above90_condition_count ?? 0),
        damageAbove90: Number(row.above90_power_damage ?? 0) + Number(row.above90_condition_damage ?? 0),
    };
};

export const getEntityDownContribution = (details: any, entityId: number): number =>
    Number(
        nativeOf(details)?.blocks?.contribution?.by_entity?.[String(entityId)]
            ?.downs_contribution?.damage ?? 0,
    );

export const getEntityDownContributionBySkill = (details: any, entityId: number): Map<number, number> => {
    const raw = nativeOf(details)?.blocks?.contribution?.by_entity?.[String(entityId)]
        ?.downs_contribution_by_skill ?? {};
    return new Map(Object.entries<any>(raw).map(([id, v]) => [Number(id), Number(v ?? 0)]));
};

export const getEntitySkillRows = (
    details: any, entityId: number, opts: { perTarget?: boolean; supplement?: boolean } = {},
): NativeSkillRow[] => {
    const entity = damageOf(details, entityId);
    if (!entity) return [];

    const indirectById = new Map<string, boolean>();
    for (const [id, v] of Object.entries<any>(entity.by_skill ?? {})) {
        indirectById.set(id, Boolean(v?.outcomes?.indirect));
    }

    const source: Record<string, any> = {};
    const add = (id: string, v: any) => {
        const row = source[id] ?? (source[id] = { total: 0, hits: 0, connected_hits: 0 });
        row.total += Number(v?.total ?? 0);
        row.hits += Number(v?.hits ?? 0);
        row.connected_hits += Number(v?.connected_hits ?? v?.hits ?? 0);
    };

    if (opts.perTarget) {
        // Only curated targets (enemy players on a WvW log), as EI's
        // `targetDamageDist` was — see curatedTargetPredicate.
        const isCurated = curatedTargetPredicate(details);
        for (const [targetId, target] of Object.entries<any>(entity.per_target ?? {})) {
            if (!isCurated(targetId)) continue;
            for (const [id, v] of Object.entries<any>(target?.by_skill ?? {})) add(id, v);
        }
        if (opts.supplement) {
            // The remainder `by_skill` minus the curated per-target sum:
            // splash that landed on nothing tracked AND, deliberately, damage
            // on NPCs. That is exactly EI's reconciliation, which added
            // `totalDamageDist - targetDamageDist` per skill; NPCs were in the
            // former (native `by_skill` equals `totalDamageDist` 529/529 on
            // the fixture) and never in the latter, so EI's remainder carried
            // them. Callers suppress the supplement on detailed WvW logs,
            // where the per-target slices are authoritative and the totals
            // carry known-bogus outliers — and there NPC damage stays out.
            for (const [id, v] of Object.entries<any>(entity.by_skill ?? {})) {
                const seen = source[id];
                const deltaDamage = Number(v?.total ?? 0) - Number(seen?.total ?? 0);
                const deltaHits = Number(v?.hits ?? 0) - Number(seen?.hits ?? 0);
                if (deltaDamage <= 0 && deltaHits <= 0) continue;
                add(id, {
                    total: Math.max(0, deltaDamage),
                    hits: Math.max(0, deltaHits),
                    connected_hits: Math.max(0, Number(v?.connected_hits ?? v?.hits ?? 0) - Number(seen?.connected_hits ?? 0)),
                });
            }
        }
    } else {
        for (const [id, v] of Object.entries<any>(entity.by_skill ?? {})) add(id, v);
    }

    return Object.entries(source).map(([id, v]) => {
        const meta = resolveSkillMeta(details, id);
        return {
            skillId: Number(id),
            skillName: meta.name,
            icon: meta.icon,
            damage: v.total,
            hits: v.hits,
            connectedHits: v.connected_hits,
            indirect: indirectById.get(id) ?? false,
        };
    });
};

export const getEntityDamageTakenTotal = (details: any, entityId: number): number =>
    Number(damageOf(details, entityId)?.taken ?? 0);

/**
 * Incoming per-skill damage. `hits` is EI's `hits` — the ATTEMPT count,
 * `outcomes.attempt_hits` — not native `hits` (819/1391 on the fixture).
 * Rows with no `outcomes` (8/1391, all skill 23279) fall back to `hits`,
 * which equals EI there.
 */
export const getEntityIncomingSkillRows = (
    details: any, entityId: number,
): Array<{ skillId: number; total: number; hits: number }> =>
    Object.entries<any>(damageOf(details, entityId)?.by_skill_taken ?? {}).map(([id, v]) => ({
        skillId: Number(id),
        total: Number(v?.total ?? 0),
        hits: Number(v?.outcomes?.attempt_hits ?? v?.hits ?? 0),
    }));
