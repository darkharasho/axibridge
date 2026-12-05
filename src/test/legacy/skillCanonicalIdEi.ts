/**
 * The pre-migration `canonicalSkillId(details, id)` from
 * `packages/bridge-metrics/src/skillCanonicalId.ts` at e0f84a47 (before unit 11c):
 * the canonical id over the EI `skillMap`. Test-only: the EI baseline the
 * legacy copies group skills with, deleted at Step N.
 * DO NOT "fix" anything in here.
 */
const PLACEHOLDER = /^Skill \d+$/;

const cache = new WeakMap<object, Map<number, number>>();

const buildIndex = (skillMap: Record<string, { name?: unknown }>): Map<number, number> => {
    const minIdByName = new Map<string, number>();
    const nameById = new Map<number, string>();
    for (const [key, entry] of Object.entries(skillMap)) {
        const id = Number(String(key).replace(/^s/, ''));
        const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
        if (!Number.isFinite(id) || !name || PLACEHOLDER.test(name)) continue;
        nameById.set(id, name);
        const seen = minIdByName.get(name);
        if (seen === undefined || id < seen) minIdByName.set(name, id);
    }
    const canonical = new Map<number, number>();
    nameById.forEach((name, id) => {
        const min = minIdByName.get(name)!;
        if (min !== id) canonical.set(id, min);
    });
    return canonical;
};

export const canonicalSkillId = (details: any, id: number | string): number => {
    const numeric = Number(id);
    const skillMap = details?.skillMap;
    if (!skillMap || typeof skillMap !== 'object') return numeric;
    let index = cache.get(skillMap);
    if (!index) {
        index = buildIndex(skillMap);
        cache.set(skillMap, index);
    }
    return index.get(numeric) ?? numeric;
};
