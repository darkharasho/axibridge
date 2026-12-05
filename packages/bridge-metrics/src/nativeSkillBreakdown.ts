/**
 * The per-entity folds behind `computeSpecialTables`' three inputs: the
 * player skill breakdown, the healing/barrier breakdown and the special-buff
 * (non-boon) uptime rows.
 *
 * Traps, each measured on `wvw-small.anon.zevtc` against EI:
 *
 * - `blocks.damage.by_entity[id].per_target` includes NPC targets (guards,
 *   lords, critters). EI's `targetDamageDist` covered `enemy_player` targets
 *   only: restricted to that role the per-skill sums match 383/383,
 *   unrestricted 165/383. Min/Max Hit are taken from enemy-target rows
 *   precisely so a crit on a critter cannot set them.
 * - Hits come from different fields per path. Enemy-target rows contribute
 *   native `hits` (what EI's target rows carried). Rows sourced from
 *   `by_skill` -- the `total` source, and target-mode skills with no
 *   enemy-target row -- contribute `outcomes.attempt_hits ?? hits`, EI's
 *   `totalDamageDist` `hits`. The target-mode supplement adds deltas with 0
 *   hits.
 * - Per-skill down contribution comes ONLY from
 *   `blocks.contribution.by_entity[id].downs_contribution_by_skill` (529/529);
 *   `per_target` rows carry none.
 * - Special-buff uptime is stacking-dependent: `uptime_pct` is EI `presence`
 *   for intensity buffs and EI `uptime` for duration buffs; `avg_stacks` is EI
 *   `uptime` for intensity buffs. The source is `blocks.squad_buffs`, not
 *   `blocks.self_effects` (899/899 cells vs 0/899).
 * - `squad_buffs` has no per-source states, so the special-buff OUTPUT tables
 *   (EI `statesPerSource`) have no native source. EI carries none for non-boon
 *   buffs on an axilog parse either, so nothing displayed moves (unit 7 F3).
 *
 * Every skill id key passes through `toSignedSkillId` before canonicalizing
 * (native writes arcdps's negative ids as u32). Deliberately does not reuse
 * `getEntitySkillRows` (no role filter, reads `hits`; pinned by unit 4).
 *
 * `null` = not measured (the block is absent or was not carried).
 */
import type { PlayerHealingSkillEntry, PlayerSkillDamageEntry } from './aggregationTypes';
import { getBuffMeta } from './nativeBoons';
import { canonicalNativeSkillId, getEntityCastCounts, getSkillInfo, toSignedSkillId } from './nativeSkills';

export interface NativeSpecialBuffRow {
    buffId: number;
    name: string;
    /** True for intensity stacking. */
    stacking: boolean;
    icon?: string;
    /** EI `uptime`: `avg_stacks` for intensity buffs, `uptime_pct` for duration buffs. */
    uptime: number;
    /** EI `presence` for intensity buffs: `uptime_pct`. */
    presence: number;
}

export interface NativeHealingBreakdown {
    healingSkills: Map<string, PlayerHealingSkillEntry>;
    barrierSkills: Map<string, PlayerHealingSkillEntry>;
    hasHealAddon: boolean;
}

export interface NativeSkillBreakdownOptions {
    source: 'target' | 'total';
    /** Supplement target-mode rows from `by_skill` (EI: `!details.detailedWvW`). */
    supplement: boolean;
}

const nativeOf = (details: any): any => details?.native ?? null;
const num = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
};

/**
 * Name and icon for a breakdown row. Same fallback as the EI path's
 * `resolveSkillMeta`: a placeholder skill name yields to a buff of the same id
 * (and its art), which is how a few proc-only ids are named.
 */
const skillMetaOf = (details: any, canonicalId: number): { name: string; icon?: string } => {
    const info = getSkillInfo(details, canonicalId);
    if (info.name.startsWith('Skill ')) {
        const buff = nativeOf(details)?.catalogs?.buffs?.[String(canonicalId)];
        if (typeof buff?.name === 'string' && buff.name) {
            return { name: buff.name, icon: (typeof buff.icon === 'string' && buff.icon) || info.icon };
        }
    }
    return { name: info.name, icon: info.icon };
};

const canonicalKeyOf = (details: any, rawKey: string | number): { id: number; key: string } | null => {
    const signed = toSignedSkillId(Number(rawKey));
    if (!Number.isFinite(signed) || !signed) return null;
    const id = canonicalNativeSkillId(details, signed);
    return { id, key: `s${id}` };
};

// ─── Healing ──────────────────────────────────────────────────────────────────

export const getEntityHealingBreakdown = (details: any, entityId: number): NativeHealingBreakdown | null => {
    const block = nativeOf(details)?.blocks?.healing;
    if (!block?.by_entity) return null;
    const row = block.by_entity[String(entityId)];
    const fold = (bySkill: Record<string, any> | undefined) => {
        const out = new Map<string, PlayerHealingSkillEntry>();
        for (const [rawId, v] of Object.entries<any>(bySkill ?? {})) {
            const total = num(v?.total);
            if (total <= 0) continue;
            const canon = canonicalKeyOf(details, rawId);
            if (!canon) continue;
            let entry = out.get(canon.key);
            if (!entry) {
                const { name, icon } = skillMetaOf(details, canon.id);
                entry = { id: canon.key, name, icon, total: 0, hits: 0, max: 0 };
                out.set(canon.key, entry);
            }
            entry.total += total;
            entry.hits += num(v?.hits);
            entry.max = Math.max(entry.max, num(v?.max));
        }
        return out;
    };
    // `runs_extension` is the set of players whose OWN addon reported a heal or
    // barrier event. The recorder is missing from it when they healed nobody,
    // yet the addon's registration (`block.extension`) is only in the log
    // because the recorder's arcdps loaded it, so their numbers are complete.
    // EI's `runningExtension` seeds the PoV for exactly that reason (axilog
    // docs/EI-PARITY.md); without it the recorder was marked "partial" in 79
    // of 184 corpus fights. A block with no registration (empty) seeds nobody.
    const recorder = nativeOf(details)?.encounter?.recorded_by;
    const isRecorder = block.extension != null && typeof recorder === 'number' && recorder === entityId;
    return {
        healingSkills: fold(row?.detail?.by_skill),
        barrierSkills: fold(row?.detail?.barrier_by_skill),
        hasHealAddon: row?.runs_extension === true || isRecorder,
    };
};

// ─── Skill damage ─────────────────────────────────────────────────────────────

const entityIndexCache = new WeakMap<object, Map<number, any>>();
const entityById = (native: any, id: number): any => {
    const entities: any[] = Array.isArray(native?.entities) ? native.entities : [];
    let index = entityIndexCache.get(entities);
    if (!index) {
        index = new Map(entities.map((e) => [Number(e?.id), e]));
        entityIndexCache.set(entities, index);
    }
    return index.get(id);
};

const isEnemyPlayer = (native: any, targetKey: string): boolean =>
    entityById(native, Number(targetKey))?.role === 'enemy_player';

/**
 * Whether any player in the log (squad or friendly, the EI `players[]` set)
 * has an enemy-target damage row. Decided per LOG: a player who only hit NPCs
 * in a log with enemy targets has no real max, but a log with no enemy-target
 * rows at all keeps the total rows' own min/max.
 */
const targetRowsCache = new WeakMap<object, boolean>();
const logHasEnemyTargetRows = (native: any): boolean => {
    const byEntity = native?.blocks?.damage?.by_entity;
    if (!byEntity || typeof byEntity !== 'object') return false;
    const cached = targetRowsCache.get(byEntity);
    if (cached !== undefined) return cached;
    const players = (Array.isArray(native?.entities) ? native.entities : [])
        .filter((e: any) => e?.role === 'squad' || e?.role === 'friendly_player');
    const has = players.some((e: any) => Object.entries<any>(byEntity[String(e.id)]?.per_target ?? {})
        .some(([t, row]) => isEnemyPlayer(native, t) && Object.keys(row?.by_skill ?? {}).length > 0));
    targetRowsCache.set(byEntity, has);
    return has;
};

export const getEntitySkillBreakdown = (
    details: any,
    entityId: number,
    opts: NativeSkillBreakdownOptions,
): Map<string, PlayerSkillDamageEntry> => {
    const out = new Map<string, PlayerSkillDamageEntry>();
    const native = nativeOf(details);
    const damageRow = native?.blocks?.damage?.by_entity?.[String(entityId)];
    const downs: Record<string, any> = native?.blocks?.contribution?.by_entity?.[String(entityId)]?.downs_contribution_by_skill ?? {};
    const bySkill: Record<string, any> = damageRow?.by_skill ?? {};
    const hasTargetRows = logHasEnemyTargetRows(native);

    // Enemy-target rows only, per raw (signed) id.
    const enemyRows: Array<[number, any]> = [];
    for (const [t, row] of Object.entries<any>(damageRow?.per_target ?? {})) {
        if (!isEnemyPlayer(native, t)) continue;
        for (const [rawId, v] of Object.entries<any>(row?.by_skill ?? {})) enemyRows.push([toSignedSkillId(Number(rawId)), v]);
    }
    const range = new Map<number, { min: number; max: number }>();
    for (const [id, v] of enemyRows) {
        const r = range.get(id) ?? { min: Infinity, max: 0 };
        const min = num(v?.min);
        if (min > 0) r.min = Math.min(r.min, min);
        r.max = Math.max(r.max, num(v?.max));
        range.set(id, r);
    }

    const push = (rawId: number, damage: number, hits: number, downContribution: number, ownMin: number, ownMax: number) => {
        if (!rawId) return;
        const id = canonicalNativeSkillId(details, rawId);
        const key = `s${id}`;
        let entry = out.get(key);
        if (!entry) {
            const { name, icon } = skillMetaOf(details, id);
            entry = { id: key, name, icon, damage: 0, downContribution: 0, hits: 0, casts: 0, min: Infinity, max: 0 };
            out.set(key, entry);
        }
        entry.damage += damage;
        entry.hits += hits;
        entry.downContribution += downContribution;
        const r = hasTargetRows ? range.get(rawId) : undefined;
        const min = hasTargetRows ? (r?.min ?? Infinity) : ownMin;
        if (Number.isFinite(min) && min > 0) entry.min = Math.min(entry.min, min);
        entry.max = Math.max(entry.max, hasTargetRows ? (r?.max ?? 0) : ownMax);
    };
    const pushFull = (rawId: number, v: any) => push(
        rawId,
        num(v?.total),
        num(v?.outcomes?.attempt_hits ?? v?.hits),
        num(downs[String(rawId < 0 ? rawId + 2 ** 32 : rawId)]),
        num(v?.min),
        num(v?.max),
    );

    if (opts.source === 'total') {
        for (const [rawKey, v] of Object.entries<any>(bySkill)) pushFull(toSignedSkillId(Number(rawKey)), v);
    } else {
        const targetDamage = new Map<number, number>();
        for (const [id, v] of enemyRows) {
            targetDamage.set(id, (targetDamage.get(id) ?? 0) + num(v?.total));
            push(id, num(v?.total), num(v?.hits), 0, num(v?.min), num(v?.max));
        }
        if (opts.supplement) {
            for (const [rawKey, v] of Object.entries<any>(bySkill)) {
                const id = toSignedSkillId(Number(rawKey));
                const target = targetDamage.get(id);
                if (target === undefined) {
                    pushFull(id, v);
                    continue;
                }
                const delta = Math.max(0, num(v?.total) - target);
                const down = Math.max(0, num(downs[rawKey]));
                if (delta > 0 || down > 0) push(id, delta, 0, down, 0, 0);
            }
        }
    }

    // A skill cast but never damaging (weapon swap, utilities, heals) gets a
    // zero-damage row, so the breakdown lists every cast.
    getEntityCastCounts(details, entityId)?.forEach((count, id) => {
        const key = `s${id}`;
        let entry = out.get(key);
        if (!entry) {
            const { name, icon } = skillMetaOf(details, id);
            entry = { id: key, name, icon, damage: 0, downContribution: 0, hits: 0, casts: 0, min: Infinity, max: 0 };
            out.set(key, entry);
        }
        entry.casts += count;
    });
    return out;
};

// ─── Special buffs ────────────────────────────────────────────────────────────

export const getEntitySpecialBuffRows = (details: any, entityId: number): NativeSpecialBuffRow[] | null => {
    const native = nativeOf(details);
    const block = native?.blocks?.squad_buffs;
    if (!block?.by_entity) return null;
    const row = block.by_entity[String(entityId)] ?? {};
    const out: NativeSpecialBuffRow[] = [];
    for (const [rawId, v] of Object.entries<any>(row)) {
        const meta = getBuffMeta(details, rawId);
        if (!meta || meta.kind === 'boon') continue;
        const icon = native?.catalogs?.buffs?.[rawId]?.icon;
        const uptimePct = num(v?.uptime_pct);
        out.push({
            buffId: Number(rawId),
            name: meta.name,
            stacking: meta.stacking,
            ...(typeof icon === 'string' && icon ? { icon } : {}),
            uptime: meta.stacking ? num(v?.avg_stacks) : uptimePct,
            presence: uptimePct,
        });
    }
    return out;
};
