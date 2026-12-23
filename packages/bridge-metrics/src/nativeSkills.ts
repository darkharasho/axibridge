/**
 * The only reader that knows `blocks.rotation` and the per-skill facts in
 * `catalogs.skills` (icon, auto_attack, proc flags, variant_label).
 *
 * Ids: arcdps's negative synthetic ids (-2 Weapon Swap, -28, -32, ...) are
 * written UNSIGNED in native, in both `casts[].skill_id` and the catalog keys
 * (-2 -> 4294967294). Everything this module returns is signed, which is the
 * spelling EI, persisted frames, published reports and apmPseudoActions use;
 * the catalog is looked up by the unsigned key.
 *
 * `casts` absent means the cast gate never ran (`coverage.rotation` cannot
 * say: `aftercast` is always on). Readers return `null` for that, `[]` for
 * "ran, cast nothing".
 */
import { canonicalSkillIdInMap, withVariantLabel } from './skillCanonicalId';

/**
 * Elite Insights' placeholder for a skill it has no art for
 * (`SkillImages.MonsterSkill`, used as `SkillItem.DefaultIcon`). Kept
 * byte-identical to EI's own URL so a log parsed by either backend renders the
 * same image for an unknown id. Moved here from the parse shim
 * (`src/main/axilogParser.ts`, which re-exports it) so renderer code can use it.
 */
export const GENERIC_SKILL_ICON = 'https://render.guildwars2.com/file/1D55D34FB4EE20B1962E315245E40CA5E1042D0E/62248.png';

const U32 = 2 ** 32;
export const toSignedSkillId = (id: number): number => (id > 0x7fffffff && id < U32 ? id - U32 : id);
const catalogKey = (signedId: number): string => String(signedId < 0 ? signedId + U32 : signedId);

export interface NativeSkillInfo {
    id: number;
    name: string;
    icon: string;
    /** Only when the catalog states it; absent means unknown, NOT false. */
    autoAttack?: boolean;
    /** Omitted-when-false in the catalog; always materialized here (EI parity). */
    isTraitProc: boolean;
    isGearProc: boolean;
    isUnconditionalProc: boolean;
    known: boolean;
}

export interface NativeCast {
    skillId: number; castTimeMs: number; durationMs: number; timeGainedMs: number; quickness: number;
    /** Signed id of the enemy skill that interrupted this cast. Only set by
     *  axilog >= 1.27.0, and only on a cast an enemy cut short; see
     *  `castsRecordInterruptSource`. */
    interruptedBy?: number;
}

/**
 * Whether this log's casts say who cut them short. axilog 1.27.0 started
 * writing `interrupted_by` on casts an enemy interrupted; before that a
 * cut-short cast without it could be either kind, so readers must not call it
 * a self-cancel.
 */
export const castsRecordInterruptSource = (details: any): boolean => {
    const [major, minor] = String(details?.native?.axilog?.version ?? '')
        .split('.').map((part) => Number.parseInt(part, 10));
    if (!Number.isFinite(major) || !Number.isFinite(minor)) return false;
    return major > 1 || (major === 1 && minor >= 27);
};

const catalogOf = (details: any): Record<string, any> | null => details?.native?.catalogs?.skills ?? null;

/** `{ "s<signed>": { name: "Name (Label)" } }` — the shape canonicalSkillIdInMap indexes. */
const labelledMapCache = new WeakMap<object, { skillMap: Record<string, { name: string }>; members: Map<number, number[]> }>();
const labelledOf = (catalog: Record<string, any>) => {
    let cached = labelledMapCache.get(catalog);
    if (cached) return cached;
    const skillMap: Record<string, { name: string }> = {};
    for (const [key, entry] of Object.entries<any>(catalog)) {
        if (typeof entry?.name !== 'string') continue;
        skillMap[`s${toSignedSkillId(Number(key))}`] = { name: withVariantLabel(entry.name, entry.variant_label) };
    }
    const members = new Map<number, number[]>();
    for (const key of Object.keys(skillMap)) {
        const id = Number(key.slice(1));
        const canonical = canonicalSkillIdInMap(skillMap, id);
        (members.get(canonical) ?? members.set(canonical, []).get(canonical)!).push(id);
    }
    members.forEach((ids) => ids.sort((a, b) => a - b));
    cached = { skillMap, members };
    labelledMapCache.set(catalog, cached);
    return cached;
};

export const canonicalNativeSkillId = (details: any, signedId: number): number => {
    const catalog = catalogOf(details);
    if (!catalog) return signedId;
    return canonicalSkillIdInMap(labelledOf(catalog).skillMap, signedId);
};

export const getSkillInfo = (details: any, signedId: number): NativeSkillInfo => {
    const catalog = catalogOf(details);
    const entry = catalog?.[catalogKey(signedId)];
    let icon: string | undefined = typeof entry?.icon === 'string' && entry.icon ? entry.icon : undefined;
    if (!icon && catalog) {
        // A same-name member's art: same (labelled) name means same skill.
        const canonical = canonicalNativeSkillId(details, signedId);
        for (const member of labelledOf(catalog).members.get(canonical) ?? []) {
            const art = catalog[catalogKey(member)]?.icon;
            if (typeof art === 'string' && art) { icon = art; break; }
        }
    }
    return {
        id: signedId,
        name: entry?.name ? withVariantLabel(String(entry.name), entry.variant_label) : `Skill ${signedId}`,
        icon: icon ?? GENERIC_SKILL_ICON,
        ...(typeof entry?.auto_attack === 'boolean' ? { autoAttack: entry.auto_attack } : {}),
        isTraitProc: entry?.is_trait_proc === true,
        isGearProc: entry?.is_gear_proc === true,
        isUnconditionalProc: entry?.is_unconditional_proc === true,
        known: Boolean(entry),
    };
};

const rotationRowOf = (details: any, entityId: number): any =>
    details?.native?.blocks?.rotation?.by_entity?.[String(entityId)] ?? null;

export const hasRotationCasts = (details: any): boolean =>
    Object.values<any>(details?.native?.blocks?.rotation?.by_entity ?? {}).some((row) => Array.isArray(row?.casts));

export const getEntityCasts = (details: any, entityId: number): NativeCast[] | null => {
    const casts = rotationRowOf(details, entityId)?.casts;
    if (!Array.isArray(casts)) return null;
    return casts.map((c: any) => ({
        skillId: toSignedSkillId(Number(c?.skill_id)),
        castTimeMs: Number(c?.cast_time_ms ?? 0),
        durationMs: Number(c?.duration_ms ?? 0),
        timeGainedMs: Number(c?.time_gained_ms ?? 0),
        quickness: Number(c?.quickness ?? 0),
        ...(c?.interrupted_by != null ? { interruptedBy: toSignedSkillId(Number(c.interrupted_by)) } : {}),
    }));
};

export const getEntityCastCounts = (details: any, entityId: number): Map<number, number> | null => {
    const casts = getEntityCasts(details, entityId);
    if (!casts) return null;
    const out = new Map<number, number>();
    for (const c of casts) {
        if (!c.skillId) continue;
        const id = canonicalNativeSkillId(details, c.skillId);
        out.set(id, (out.get(id) ?? 0) + 1);
    }
    return out;
};
