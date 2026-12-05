import { getEncounterEiFightName, getEncounterDurationMs } from '@axiapps/bridge-metrics/nativeEncounter';
import {
    squadEntities, resolveSkillMeta, getEntityDamageTakenTotal, getEntityIncomingSkillRows,
    getEntityAllyOutput, getEntityHealingSkillRows, getBuffMeta,
} from '@axiapps/bridge-metrics';
import { buildFightLabelV2, computeFightAvgPosition } from './utils/labelUtils';
import { resolveFightTimestamp } from './utils/timestampUtils';

export interface HealEffectivenessSkillRow {
    skillName: string;
    icon?: string;
    amount: number;
    hits: number;
}

export interface HealEffectivenessFight {
    id: string;
    shortLabel: string;
    fullLabel: string;
    timestamp: number;
    incomingDamage: number;
    healing: number;
    barrier: number;
    healingSkills: HealEffectivenessSkillRow[];
    incomingDamageSkills: HealEffectivenessSkillRow[];
}

/**
 * Name/icon for one skill id. `catalogs.skills` resolves every id a block
 * references (240/240 on the fixture); the `catalogs.buffs` fallback mirrors
 * the old `buffMap` fallback for the placeholder `Skill <id>` names.
 */
const skillMetaOf = (details: any, skillId: number) => {
    const meta = resolveSkillMeta(details, skillId);
    if (/^Skill \d+$/.test(meta.name)) {
        const buff = getBuffMeta(details, skillId);
        if (buff?.name && !/^Buff \d+$/.test(buff.name)) return { name: buff.name, icon: meta.icon };
    }
    return meta;
};

const foldRows = (
    map: Map<number, HealEffectivenessSkillRow>,
    rows: Array<{ skillId: number; total: number; hits: number }>,
    details: any,
) => {
    for (const row of rows) {
        if (!Number.isFinite(row.skillId) || !(row.total > 0)) continue;
        const meta = skillMetaOf(details, row.skillId);
        const current = map.get(row.skillId) || { skillName: meta.name, icon: meta.icon, amount: 0, hits: 0 };
        current.amount += row.total;
        current.hits += Number.isFinite(row.hits) ? row.hits : 0;
        map.set(row.skillId, current);
    }
};

export function ingestLogHealEffectiveness(log: any, index: number): HealEffectivenessFight | null {
    const details = log?.details;
    if (!details) return null;

    // Squad members only, as before. Incoming damage lives on blocks.damage;
    // healing/barrier on blocks.healing, which is omitted (coverage
    // `unsupported`) on a log recorded without the arcdps healing addon.
    const members = squadEntities(details?.native ?? {});
    const incomingDamage = members.reduce((s, e) => s + getEntityDamageTakenTotal(details, e.id), 0);
    // null (not measured: healing addon absent) reads as 0, as EI's missing extHealingStats did.
    const healing = members.reduce((s, e) => s + (getEntityAllyOutput(details, e.id)?.healing ?? 0), 0);
    const barrier = members.reduce((s, e) => s + (getEntityAllyOutput(details, e.id)?.barrier ?? 0), 0);

    const healingSkillMap = new Map<number, HealEffectivenessSkillRow>();
    const incomingSkillMap = new Map<number, HealEffectivenessSkillRow>();

    members.forEach((e) => {
        foldRows(healingSkillMap, getEntityHealingSkillRows(details, e.id), details);
        foldRows(incomingSkillMap, getEntityIncomingSkillRows(details, e.id), details);
    });

    return {
        id: log.filePath || log.id || `fight-${index + 1}`,
        shortLabel: `F${index + 1}`,
        fullLabel: buildFightLabelV2({
            zone: getEncounterEiFightName(details) || log?.fightName || `Fight ${index + 1}`,
            durationMs: getEncounterDurationMs(details) ?? 0,
            avgPosition: computeFightAvgPosition(details),
        }),
        timestamp: resolveFightTimestamp(details, log),
        incomingDamage,
        healing,
        barrier,
        healingSkills: Array.from(healingSkillMap.values())
            .sort((a, b) => b.amount - a.amount || b.hits - a.hits || a.skillName.localeCompare(b.skillName))
            .slice(0, 25),
        incomingDamageSkills: Array.from(incomingSkillMap.values())
            .sort((a, b) => b.amount - a.amount || b.hits - a.hits || a.skillName.localeCompare(b.skillName))
            .slice(0, 25)
    };
}

export const computeHealEffectivenessData = (validLogs: any[]): HealEffectivenessFight[] => {
    return validLogs
        .map((log) => ({ log, timestamp: resolveFightTimestamp(log?.details, log) }))
        .sort((a, b) => a.timestamp - b.timestamp)
        .flatMap(({ log }, index) => {
            const result = ingestLogHealEffectiveness(log, index);
            return result ? [result] : [];
        });
};
