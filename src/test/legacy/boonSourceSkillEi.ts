/**
 * The pre-migration `resolveBoonSourceSkill` / `collectBoonSourceSkills` from
 * `packages/bridge-metrics/src/nativeBoons.ts` at e0f84a47 (before unit 11c), verbatim.
 * Test-only: the unit 11c oracle baseline, deleted at Step N.
 * DO NOT "fix" anything in here.
 */
const nativeOf = (details: any): any => details?.native ?? null;

export interface BoonSourceSkillMeta {
    /** `null` when no source names the skill; such ids are grouped, never shown raw. */
    name: string | null;
    icon?: string;
}

const PLACEHOLDER_SKILL_NAME = /^(Skill )?\d+$/;

/**
 * Display name for a `sources` skill id: the EI-shaped `skillMap` first
 * (it carries axilog's curated variant labels), then `catalogs.skills`.
 * A projection that dropped both can pre-resolve into `boonSourceSkills`.
 */
export const resolveBoonSourceSkill = (details: any, id: number): BoonSourceSkillMeta => {
    const pre = details?.boonSourceSkills?.[String(id)];
    if (pre) return pre;
    const candidates = [
        details?.skillMap?.[`s${id}`],
        details?.skillMap?.[String(id)],
        nativeOf(details)?.catalogs?.skills?.[String(id)],
    ];
    let icon: string | undefined;
    for (const entry of candidates) {
        if (!entry) continue;
        icon = icon || (typeof entry.icon === 'string' && entry.icon ? entry.icon : undefined);
        const name = typeof entry.name === 'string' ? entry.name.trim() : '';
        if (name && !PLACEHOLDER_SKILL_NAME.test(name)) return { name, icon };
    }
    return { name: null, icon };
};

/**
 * Every skill id any `sources` row references, resolved. Lets a projection
 * that drops `skillMap`/`catalogs.skills` keep the boon split readable.
 */
export const collectBoonSourceSkills = (details: any): Record<string, BoonSourceSkillMeta> => {
    const out: Record<string, BoonSourceSkillMeta> = {};
    const byEntity = nativeOf(details)?.blocks?.boons?.by_entity;
    if (!byEntity || typeof byEntity !== 'object') return out;
    for (const rows of Object.values<any>(byEntity)) {
        for (const row of Object.values<any>(rows ?? {})) {
            for (const key of Object.keys(row?.sources?.by_skill ?? {})) {
                if (!out[key]) out[key] = resolveBoonSourceSkill(details, Number(key));
            }
        }
    }
    return out;
};
