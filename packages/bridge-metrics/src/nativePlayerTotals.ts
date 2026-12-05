/**
 * Per-player totals for `computePlayerAggregation`, read from native blocks
 * and projected onto the metric field names `statsMetrics.ts` is keyed on
 * (`DEFENSE_METRICS`, `SUPPORT_METRICS`, `OFFENSE_METRICS`). Those names are
 * the published metric ids — the spec, `metrics-methods.json` and every
 * persisted `playerStats` frame use them — so the projection keeps them and
 * only the source moves.
 *
 * Units: three support fields are published in SECONDS because Elite Insights
 * reported them that way (`boonStripsTime`, `boonStripDownContributionTime`,
 * `removedStunDuration`); native is ms everywhere, so those three are divided
 * by 1000 here and nothing else is. `appliedCrowdControlDuration` is ms on
 * both sides.
 *
 * `null` means the block is not here (not computed, or not carried) and the
 * caller must not write anything; a zero row means the block is here and this
 * entity did nothing.
 */
import { curatedTargetPredicate } from './nativeDamage';
import { getEntityCasts } from './nativeSkills';
import { getEntityStrips } from './nativeSupport';
import { resolveDisruptionValue } from './combatMetrics';
import { DisruptionMethod, DEFAULT_DISRUPTION_METHOD } from './metricsSettings';
import { VINDICATOR_DODGE_SKILL_ID } from './dashboardMetrics';

const blocksOf = (details: any): any => details?.native?.blocks ?? null;

/** `undefined` = no block; `null` = block present, no row for this entity. */
const rowOf = (details: any, block: string, entityId: number): any | null | undefined => {
    const byEntity = blocksOf(details)?.[block]?.by_entity;
    if (!byEntity || typeof byEntity !== 'object') return undefined;
    return byEntity[String(entityId)] ?? null;
};

const num = (v: unknown): number => {
    const n = Number(v ?? 0);
    return Number.isFinite(n) ? n : 0;
};

/** `defenses[0]` field -> `blocks.defenses` field. */
const DEFENSE_FIELDS: Record<string, string> = {
    blockedCount: 'blocked_count',
    evadedCount: 'evaded_count',
    dodgeCount: 'dodge_count',
    missedCount: 'missed_count',
    interruptedCount: 'interrupted_count',
    invulnedCount: 'invulned_count',
    damageBarrier: 'barrier_damage',
    damageBarrierCount: 'barrier_count',
    conditionDamageTaken: 'condition_damage',
    conditionDamageTakenCount: 'condition_count',
    powerDamageTaken: 'power_damage',
    powerDamageTakenCount: 'power_count',
    strikeDamageTaken: 'strike_damage',
    strikeDamageTakenCount: 'strike_count',
    lifeLeechDamageTaken: 'life_leech_damage',
    lifeLeechDamageTakenCount: 'life_leech_count',
    breakbarDamageTaken: 'breakbar_damage',
    breakbarDamageTakenCount: 'breakbar_count',
    downCount: 'downs_taken',
    deadCount: 'deaths',
    receivedCrowdControl: 'received_cc_count',
    receivedCrowdControlDuration: 'received_cc_duration_ms',
    boonStrips: 'boon_strips_taken',
};

/**
 * Incoming defenses under `defenses[0]` names, plus `damageTaken` from
 * `blocks.damage`. Fields EI reported that native has no source for
 * (`damageTakenCount`, `downedDamageTaken`, `downedDamageTakenCount`,
 * `conditionCleanses`) are omitted — axilog's EI output never carried them
 * either, so callers reading them get the same `undefined`.
 */
export const getEntityDefenseTotals = (details: any, entityId: number): Record<string, number> | null => {
    const row = rowOf(details, 'defenses', entityId);
    if (row === undefined) return null;
    const out: Record<string, number> = {};
    for (const [field, nativeField] of Object.entries(DEFENSE_FIELDS)) out[field] = num(row?.[nativeField]);
    out.boonStripsTime = num(row?.boon_strips_taken_duration_ms) / 1000;
    out.damageTaken = num(rowOf(details, 'damage', entityId)?.taken);
    return out;
};

/** `support[0]` field -> `blocks.support` field. */
const SUPPORT_FIELDS: Record<string, string> = {
    condiCleanse: 'cleanses',
    condiCleanseSelf: 'cleanses_self',
    condiCleanseMinions: 'cleanses_minions',
    condiCleanseArcdps: 'cleanses_arcdps',
    condiCleanseArcdpsByMinion: 'cleanses_arcdps_by_minion',
    condiCleanseArcdpsOnMinion: 'cleanses_arcdps_on_minion',
    boonStrips: 'strips',
    boonStripsArcdps: 'strips_arcdps',
    boonStripsArcdpsByMinion: 'strips_arcdps_by_minion',
    boonStripsArcdpsOnMinion: 'strips_arcdps_on_minion',
    resurrects: 'resurrects',
};

/** Support fields whose absence means "this axilog did not measure it". */
const OPTIONAL_SUPPORT_FIELDS = new Set([
    'cleanses_minions',
    'cleanses_arcdps', 'cleanses_arcdps_by_minion', 'cleanses_arcdps_on_minion',
    'strips_arcdps', 'strips_arcdps_by_minion', 'strips_arcdps_on_minion',
]);

/**
 * Outgoing support under `support[0]` names: `blocks.support`, with the stun
 * fields from `blocks.cc` (EI v3.24 moved them to `defenses[0]`; natively they
 * were always the cc row's) and the strip down-contribution pair from
 * `blocks.contribution`. A missing `cc`/`contribution` row reads 0.
 */
export const getEntitySupportTotals = (details: any, entityId: number): Record<string, number> | null => {
    const row = rowOf(details, 'support', entityId);
    if (row === undefined) return null;
    const out: Record<string, number> = {};
    for (const [field, nativeField] of Object.entries(SUPPORT_FIELDS)) {
        // The arcdps-parity extras arrived in later axilog versions, and their
        // PRESENCE is what the cleanse-scope availability counters test. A
        // carried row from an axilog that predates them must not grow them.
        if (row && OPTIONAL_SUPPORT_FIELDS.has(nativeField) && !(nativeField in row)) continue;
        out[field] = num(row?.[nativeField]);
    }
    out.boonStripsTime = num(row?.strips_duration_ms) / 1000;
    const cc = rowOf(details, 'cc', entityId);
    out.stunBreak = num(cc?.stun_breaks);
    out.removedStunDuration = num(cc?.removed_stun_duration_ms) / 1000;
    const contribution = rowOf(details, 'contribution', entityId)?.downs_contribution;
    out.boonStripDownContribution = num(contribution?.strips);
    out.boonStripDownContributionTime = num(contribution?.strips_duration_ms) / 1000;
    return out;
};

/**
 * Outgoing damage scalars under `dpsAll[0]` names. `dps` is native's own
 * `total / duration` — unrounded, where EI emitted an integer. `null` when
 * `blocks.damage` is absent.
 */
export const getEntityOutgoingDamage = (
    details: any, entityId: number,
): { damage: number; dps: number; breakbarDamage: number } | null => {
    const row = rowOf(details, 'damage', entityId);
    if (row === undefined) return null;
    // `breakbar_damage_dealt` is in arcdps's raw TENTHS of a breakbar point; EI's
    // `breakbarDamage` (and every display) is points: EI == native / 10 on every
    // player of the 184-fight corpus. The committed fixture deals no breakbar
    // damage, which is how unit 8a's oracle missed it.
    return { damage: num(row?.total), dps: num(row?.dps), breakbarDamage: num(row?.breakbar_damage_dealt) / 10 };
};

/** `statsTargets[t][0]` field -> `per_target[t].detail` field. */
const TARGET_FIELDS: Record<string, string> = {
    connectedDamageCount: 'connected_hits',
    connectedDmg: 'connected_damage',
    connectedDirectDamageCount: 'direct_count',
    directDmg: 'direct_damage',
    criticalRate: 'crit_count',
    criticalDmg: 'crit_damage',
    flankingRate: 'flank_count',
    glanceRate: 'glance_count',
    critableDirectDamageCount: 'critable_direct_count',
    againstDownedCount: 'against_downed_count',
    againstDownedDamage: 'against_downed_damage',
    missed: 'missed',
    evaded: 'evaded',
    blocked: 'blocked',
    invulned: 'invulned',
    interrupts: 'interrupts',
    killed: 'killed',
    downed: 'downed',
    downContribution: 'downs_contribution_damage',
    appliedCrowdControl: 'applied_total',
    appliedCrowdControlDuration: 'applied_duration_ms',
    appliedCrowdControlDownContribution: 'applied_downs_contribution',
    appliedCrowdControlDurationDownContribution: 'applied_duration_downs_contribution_ms',
};

export interface NativeTargetStats {
    /** Σ over curated targets, under `statsTargets` names. */
    totals: Record<string, number>;
    /** Curated targets that carried a `detail` row (the `skillDamage`-gated half). */
    targets: number;
}

/**
 * EI's `statsTargets` summed over its curated targets: `per_target[t].detail`
 * for every `t` `curatedTargetPredicate` accepts (enemy players; none on a WvW
 * log without them). Unfiltered sums count NPC targets EI never curated and
 * match on as few as 1/37 players for the hit-count columns.
 *
 * `critableDirectDamageCount` is included: native reports the Critical Rate
 * denominator per target, which EI's `statsTargets` never did.
 */
export const getEntityTargetStats = (details: any, entityId: number): NativeTargetStats | null => {
    const row = rowOf(details, 'damage', entityId);
    if (row === undefined) return null;
    const totals: Record<string, number> = {};
    for (const field of Object.keys(TARGET_FIELDS)) totals[field] = 0;
    let targets = 0;
    const isCurated = curatedTargetPredicate(details);
    for (const [targetId, perTarget] of Object.entries<any>(row?.per_target ?? {})) {
        if (!isCurated(targetId)) continue;
        const detail = perTarget?.detail;
        if (!detail) continue;
        targets += 1;
        for (const [field, nativeField] of Object.entries(TARGET_FIELDS)) totals[field] += num(detail[nativeField]);
    }
    return { totals, targets };
};

/** Hits of one skill on curated targets (`per_target[t].by_skill[id].hits`). */
export const getEntityTargetSkillHits = (details: any, entityId: number, skillId: number): number => {
    const row = rowOf(details, 'damage', entityId);
    const isCurated = curatedTargetPredicate(details);
    let hits = 0;
    for (const [targetId, perTarget] of Object.entries<any>(row?.per_target ?? {})) {
        if (!isCurated(targetId)) continue;
        hits += num(perTarget?.by_skill?.[String(skillId)]?.hits);
    }
    return hits;
};

/** The aggregator's minion-name normalization (`Juvenile ` dropped, unknowns folded). */
export const normalizeMinionName = (raw: unknown): string => {
    let name = String(raw || 'Unknown').replace(/^Juvenile\s+/i, '') || 'Unknown';
    if (name.toUpperCase().includes('UNKNOWN')) name = 'Unknown';
    return name;
};

/**
 * Damage this entity's minions took, by normalized minion name, from
 * `blocks.minions` (names via `catalogs.minions[minion_id]`). `null` when the
 * block is absent; `{}` when present and this entity has no minions.
 */
export const getEntityMinionDamageTaken = (details: any, entityId: number): Record<string, number> | null => {
    const rows = rowOf(details, 'minions', entityId);
    if (rows === undefined) return null;
    const catalog = details?.native?.catalogs?.minions ?? {};
    const out: Record<string, number> = {};
    for (const row of Array.isArray(rows) ? rows : []) {
        const name = normalizeMinionName(catalog[String(row?.minion_id)]?.name);
        for (const taken of Object.values<any>(row?.taken ?? {})) {
            out[name] = (out[name] ?? 0) + num(taken?.total);
        }
    }
    return out;
};

/**
 * The in-game arcdps meter's cleanse count — native twin of
 * `getPlayerCleansesArcdps`, with the same tiers: the arcdps-methodology
 * family when the row carries it (both "npcs" toggles on), else EI parity
 * plus `cleanses_minions`. `0` when `blocks.support` is absent.
 */
export const computeEntityCleansesArcdps = (details: any, entityId: number): number => {
    const row = rowOf(details, 'support', entityId);
    if (row && 'cleanses_arcdps' in row) {
        return num(row.cleanses_arcdps) + num(row.cleanses_arcdps_on_minion) + num(row.cleanses_arcdps_by_minion);
    }
    // An axilog that predates the arcdps family: EI parity plus the minion extra.
    return num(row?.cleanses) + num(row?.cleanses_self) + num(row?.cleanses_minions);
};

/**
 * Boon strips under a disruption method — native twin of `getPlayerStrips`.
 * Unlike the EI function, the duration really is ms: EI's `boonStripsTime`
 * is seconds and was passed as ms, so the `duration`/`tiered` methods read it
 * 1000x low (cutover-report follow-up 8). `count` is unaffected.
 */
export const computeEntityStrips = (
    details: any, entityId: number, method: DisruptionMethod = DEFAULT_DISRUPTION_METHOD,
): number => {
    const strips = getEntityStrips(details, entityId);
    return resolveDisruptionValue(strips?.count ?? 0, strips?.durationMs ?? 0, method);
};

/**
 * Vindicator's dodge (Death Drop, 62730) casts — native twin of
 * `getVindicatorDodgeCasts`; `dodge_count` never tallies it, as EI's did not.
 * 0 when the cast gate never ran (`casts` absent).
 */
export const getEntityVindicatorDodgeCasts = (details: any, entityId: number): number =>
    (getEntityCasts(details, entityId) ?? []).filter((c) => c.skillId === VINDICATOR_DODGE_SKILL_ID).length;

export interface NativeDamageModTotals { damageGain: number; hitCount: number; totalHitCount: number; totalDamage: number }

/**
 * Whole-fight damage modifiers from `blocks.damage_mods.by_entity[id].overall`,
 * split by the SIGN of the modifier id (negative = incoming) and keyed
 * `d<signed id>` — the keys EI's `damageModifiers` / `incomingDamageModifiers`
 * produced (EI already spelled incoming ids negative). `null` when the block is
 * absent; empty maps when present and this entity has no row.
 */
export const getEntityDamageModTotals = (
    details: any, entityId: number,
): { outgoing: Record<string, NativeDamageModTotals>; incoming: Record<string, NativeDamageModTotals> } | null => {
    const row = rowOf(details, 'damage_mods', entityId);
    if (row === undefined) return null;
    const outgoing: Record<string, NativeDamageModTotals> = {};
    const incoming: Record<string, NativeDamageModTotals> = {};
    for (const [id, mod] of Object.entries<any>(row?.overall ?? {})) {
        const signed = Number(id);
        if (!Number.isFinite(signed)) continue;
        (signed < 0 ? incoming : outgoing)[`d${signed}`] = {
            damageGain: num(mod?.damage_gain),
            hitCount: num(mod?.hit_count),
            totalHitCount: num(mod?.total_hit_count),
            totalDamage: num(mod?.total_damage),
        };
    }
    return { outgoing, incoming };
};

export interface NativeSelfEffectRow { buffId: number; uptimePct: number; avgStacks?: number }

/**
 * Conditions and control effects HELD by this squad entity, from
 * `blocks.self_effects` — the squad-side condition uptimes EI kept in each
 * player's `buffUptimes`. axilog's EI output never put a condition in
 * `buffUptimes` (0 of 1,343 squad rows on the fixture), so this is the only
 * source. `avgStacks` only for intensity effects. `null` when the block is
 * absent (it rides the `timeseries` gate, and its `coverage` entry settles it).
 */
export const getEntitySelfEffectRows = (details: any, entityId: number): NativeSelfEffectRow[] | null => {
    const row = rowOf(details, 'self_effects', entityId);
    if (row === undefined) return null;
    return Object.entries<any>(row ?? {}).map(([buffId, v]) => ({
        buffId: Number(buffId),
        uptimePct: num(v?.uptime_pct),
        ...(typeof v?.avg_stacks === 'number' ? { avgStacks: v.avg_stacks } : {}),
    }));
};

export interface NativeDamageModMeta { name: string; icon: string; description: string; incoming: boolean }

/**
 * `catalogs.damage_mods` under EI's `damageModMap` spelling: keyed
 * `d<signed id>`, `incoming` from the sign of the id (native has no flag —
 * the sign IS the direction, as in `blocks.damage_mods`). `{}` when the
 * catalog is absent.
 */
export const getDamageModCatalog = (details: any): Record<string, NativeDamageModMeta> => {
    const catalog = details?.native?.catalogs?.damage_mods;
    const out: Record<string, NativeDamageModMeta> = {};
    if (!catalog || typeof catalog !== 'object') return out;
    for (const [id, entry] of Object.entries<any>(catalog)) {
        const signed = Number(id);
        if (!Number.isFinite(signed)) continue;
        out[`d${signed}`] = {
            name: String(entry?.name ?? ''),
            icon: String(entry?.icon ?? ''),
            description: String(entry?.description ?? ''),
            incoming: signed < 0,
        };
    }
    return out;
};

/**
 * `blocks.damage_mods.personal` (spec -> signed modifier ids), EI's
 * `personalDamageMods`. `null` when absent: UNCLASSIFIED, never "nothing is
 * personal".
 */
export const getPersonalDamageMods = (details: any): Record<string, number[]> | null => {
    const personal = details?.native?.blocks?.damage_mods?.personal;
    return personal && typeof personal === 'object' ? personal : null;
};

export interface NativeGlobalSkillRow { skillId: number; damage: number; hits: number; downContribution: number }

const toSigned = (id: number): number => (id > 0x7fffffff && id < 2 ** 32 ? id - 2 ** 32 : id);

/**
 * One entity's outgoing per-skill rows for the GLOBAL skill-damage map, with
 * the semantics of EI's `totalDamageDist` / `targetDamageDist` fold (unit 8c):
 *
 * - `total`: every `by_skill` row — damage `total`, hits `connected_hits`
 *   (EI's `connectedHits`), down contribution from
 *   `contribution.downs_contribution_by_skill`.
 * - `target`: every curated `per_target[t].by_skill` row — damage `total`,
 *   hits `hits` (the per-target rows carry no `connected_hits`, exactly as
 *   EI's `targetDamageDist` carried no `connectedHits`), no down
 *   contribution. With `supplement`, a skill with no target row adds its
 *   whole total row; a skill with target rows adds the positive remainder
 *   (damage, connected hits minus the target hits, down contribution).
 *
 * Skill ids are signed (native writes arcdps's negative ids unsigned).
 * `[]` when `blocks.damage` is absent.
 */
export const getEntityGlobalSkillRows = (
    details: any, entityId: number, opts: { source: 'target' | 'total'; supplement: boolean },
): NativeGlobalSkillRow[] => {
    const row = rowOf(details, 'damage', entityId);
    if (!row) return [];
    const downs = rowOf(details, 'contribution', entityId)?.downs_contribution_by_skill ?? {};
    const totalRow = (id: string, r: any): NativeGlobalSkillRow => ({
        skillId: toSigned(Number(id)), damage: num(r?.total), hits: num(r?.connected_hits), downContribution: num(downs[id]),
    });
    const bySkill: Record<string, any> = row.by_skill ?? {};
    if (opts.source === 'total') return Object.entries(bySkill).map(([id, r]) => totalRow(id, r));
    const out: NativeGlobalSkillRow[] = [];
    const targetTotals = new Map<string, { damage: number; hits: number }>();
    const isCurated = curatedTargetPredicate(details);
    for (const [targetId, perTarget] of Object.entries<any>(row.per_target ?? {})) {
        if (!isCurated(targetId)) continue;
        for (const [id, r] of Object.entries<any>(perTarget?.by_skill ?? {})) {
            out.push({ skillId: toSigned(Number(id)), damage: num(r?.total), hits: num(r?.hits), downContribution: 0 });
            const t = targetTotals.get(id) ?? { damage: 0, hits: 0 };
            t.damage += num(r?.total);
            t.hits += num(r?.hits);
            targetTotals.set(id, t);
        }
    }
    if (!opts.supplement) return out;
    for (const [id, r] of Object.entries(bySkill)) {
        const target = targetTotals.get(id);
        if (!target) { out.push(totalRow(id, r)); continue; }
        const deltaDamage = num(r?.total) - target.damage;
        const deltaHits = num(r?.connected_hits) - target.hits;
        const deltaDown = num(downs[id]);
        if (deltaDamage <= 0 && deltaHits <= 0 && deltaDown <= 0) continue;
        out.push({ skillId: toSigned(Number(id)), damage: Math.max(0, deltaDamage), hits: Math.max(0, deltaHits), downContribution: Math.max(0, deltaDown) });
    }
    return out;
};

export interface NativeIncomingSkillRow {
    skillId: number; total: number; hits: number; playerTotal?: number;
    blocked: number; evaded: number; glanced: number; missed: number; invulned: number; interrupted: number;
}

/**
 * Incoming per-skill rows (`by_skill_taken`) with the outcome columns and the
 * player-sourced refinement EI's `totalDamageTaken` carried: `hits` is the
 * attempt count (`outcomes.attempt_hits ?? hits`, unit 6), `playerTotal` only
 * when native measured it. `[]` when `blocks.damage` is absent.
 */
export const getEntityIncomingSkillDetail = (details: any, entityId: number): NativeIncomingSkillRow[] =>
    Object.entries<any>(rowOf(details, 'damage', entityId)?.by_skill_taken ?? {}).map(([id, r]) => ({
        skillId: toSigned(Number(id)),
        total: num(r?.total),
        hits: num(r?.outcomes?.attempt_hits ?? r?.hits),
        ...(typeof r?.player_total === 'number' ? { playerTotal: r.player_total } : {}),
        blocked: num(r?.outcomes?.blocked),
        evaded: num(r?.outcomes?.evaded),
        glanced: num(r?.outcomes?.glance),
        missed: num(r?.outcomes?.missed),
        invulned: num(r?.outcomes?.invulned),
        interrupted: num(r?.outcomes?.interrupted),
    }));

/**
 * Per-skill damage the curated enemies dealt (`by_skill` on each enemy row):
 * EI's `targets[].totalDamageDist[0]`, which mitigation averages over. One
 * entry per (enemy, skill), as EI listed them (323/323 on the fixture).
 */
export const listCuratedEnemySkillRows = (
    details: any,
): Array<{ skillId: number; totalDamage: number; connectedHits: number; min: number }> => {
    const out: Array<{ skillId: number; totalDamage: number; connectedHits: number; min: number }> = [];
    const isCurated = curatedTargetPredicate(details);
    const byEntity = blocksOf(details)?.damage?.by_entity ?? {};
    for (const entity of (details?.native?.entities ?? []) as any[]) {
        if (!isCurated(entity?.id)) continue;
        for (const [id, r] of Object.entries<any>(byEntity[String(entity.id)]?.by_skill ?? {})) {
            out.push({ skillId: toSigned(Number(id)), totalDamage: num(r?.total), connectedHits: num(r?.connected_hits), min: num(r?.min) });
        }
    }
    return out;
};

/**
 * Per-minion-name, per-skill damage-taken outcome rows from `blocks.minions`
 * (EI's `minions[].totalDamageTakenDist[0]`). `null` when the block is absent.
 */
export const getEntityMinionTakenRows = (
    details: any, entityId: number,
): Array<{ minion: string; skillId: number; hits: number; blocked: number; evaded: number; glanced: number; missed: number; invulned: number; interrupted: number }> | null => {
    const rows = rowOf(details, 'minions', entityId);
    if (rows === undefined) return null;
    const catalog = details?.native?.catalogs?.minions ?? {};
    const out: Array<any> = [];
    for (const row of Array.isArray(rows) ? rows : []) {
        const minion = normalizeMinionName(catalog[String(row?.minion_id)]?.name);
        for (const [id, t] of Object.entries<any>(row?.taken ?? {})) {
            out.push({
                minion, skillId: toSigned(Number(id)), hits: num(t?.hits), blocked: num(t?.blocked), evaded: num(t?.evaded),
                glanced: num(t?.glance), missed: num(t?.missed), invulned: num(t?.invulned), interrupted: num(t?.interrupted),
            });
        }
    }
    return out;
};
