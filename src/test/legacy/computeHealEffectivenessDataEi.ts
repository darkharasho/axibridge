/**
 * The pre-migration, Elite-Insights-shaped `computeHealEffectivenessData`,
 * preserved verbatim from `src/renderer/stats/computeHealEffectivenessData.ts`
 * at 7f6afb4e (the commit before unit 6 rewrote it), with only its import
 * paths re-rooted, its exports renamed `*Ei`, and its exported interfaces
 * imported from the renderer module so the oracle compares one type.
 *
 * It exists only so the unit 6 oracle has something to compare the native
 * implementation against. It is test-only and is deleted at Step N with the
 * rest of the EI path.
 *
 * DO NOT "fix" anything in here. Its value is that it is unchanged.
 */
import { buildFightLabelV2, computeFightAvgPosition } from '../../renderer/stats/utils/labelUtils';
import { resolveFightTimestamp } from '../../renderer/stats/utils/timestampUtils';
import type { HealEffectivenessFight, HealEffectivenessSkillRow } from '../../renderer/stats/computeHealEffectivenessData';


const sumPhaseValue = (phases: any[] | undefined, field: string) => {
    if (!Array.isArray(phases)) return 0;
    return phases.reduce((sum, phase) => sum + Number(phase?.[field] ?? 0), 0);
};

const computeOutgoingHealing = (player: any) => {
    const allies = player?.extHealingStats?.outgoingHealingAllies;
    if (!Array.isArray(allies)) return 0;
    return allies.reduce((sum: number, phases: any[]) => sum + sumPhaseValue(phases, 'healing'), 0);
};

const computeOutgoingBarrier = (player: any) => {
    const allies = player?.extBarrierStats?.outgoingBarrierAllies;
    if (!Array.isArray(allies)) return 0;
    return allies.reduce((sum: number, phases: any[]) => sum + sumPhaseValue(phases, 'barrier'), 0);
};

const resolveSkillMeta = (rawId: any, details: any) => {
    const idNum = Number(rawId);
    if (!Number.isFinite(idNum)) {
        return { name: String(rawId || 'Unknown Skill'), icon: undefined as string | undefined };
    }
    let name = `Skill ${idNum}`;
    const skillMap = details?.skillMap || {};
    const buffMap = details?.buffMap || {};
    const mapped = skillMap?.[`s${idNum}`] || skillMap?.[`${idNum}`];
    let icon = mapped?.icon;
    if (mapped?.name) name = String(mapped.name);
    const buffMapped = buffMap?.[`b${idNum}`] || buffMap?.[`${idNum}`];
    if (name.startsWith('Skill ') && buffMapped?.name) {
        name = String(buffMapped.name);
        icon = buffMapped?.icon || icon;
    }
    return { name, icon };
};

const aggregateRows = (
    map: Map<number, HealEffectivenessSkillRow>,
    entries: any[] | undefined,
    details: any,
    amountField: string
) => {
    if (!Array.isArray(entries)) return;
    entries.forEach((entry: any) => {
        const skillId = Number(entry?.id);
        if (!Number.isFinite(skillId)) return;
        const amount = Number(entry?.[amountField] || 0);
        if (!Number.isFinite(amount) || amount <= 0) return;
        const hits = Number(entry?.hits || entry?.connectedHits || 0);
        const meta = resolveSkillMeta(skillId, details);
        const current = map.get(skillId) || {
            skillName: meta.name,
            icon: meta.icon,
            amount: 0,
            hits: 0
        };
        current.amount += amount;
        current.hits += Number.isFinite(hits) ? hits : 0;
        if ((!current.icon || current.skillName.startsWith('Skill ')) && meta.icon) current.icon = meta.icon;
        if (current.skillName.startsWith('Skill ') && !meta.name.startsWith('Skill ')) current.skillName = meta.name;
        map.set(skillId, current);
    });
};

const extractPhaseEntries = (value: any) => {
    if (!Array.isArray(value)) return [] as any[];
    const phase0 = value[0];
    if (Array.isArray(phase0)) return phase0;
    return [];
};

export function ingestLogHealEffectivenessEi(log: any, index: number): HealEffectivenessFight | null {
    const details = log?.details;
    if (!details) return null;

    const players = Array.isArray(details.players) ? details.players : [];
    const squadPlayers = players.filter((player: any) => !player?.notInSquad);
    const incomingDamage = squadPlayers.reduce((sum: number, player: any) => (
        sum + Number(player?.defenses?.[0]?.damageTaken || 0)
    ), 0);
    const healing = squadPlayers.reduce((sum: number, player: any) => sum + computeOutgoingHealing(player), 0);
    const barrier = squadPlayers.reduce((sum: number, player: any) => sum + computeOutgoingBarrier(player), 0);

    const healingSkillMap = new Map<number, HealEffectivenessSkillRow>();
    const incomingSkillMap = new Map<number, HealEffectivenessSkillRow>();

    squadPlayers.forEach((player: any) => {
        aggregateRows(
            healingSkillMap,
            extractPhaseEntries(player?.extHealingStats?.totalHealingDist),
            details,
            'totalHealing'
        );

        const damageTakenPhases = Array.isArray(player?.totalDamageTaken) ? player.totalDamageTaken : [];
        damageTakenPhases.forEach((phaseEntries: any) => {
            aggregateRows(incomingSkillMap, phaseEntries, details, 'totalDamage');
        });
    });

    return {
        id: log.filePath || log.id || `fight-${index + 1}`,
        shortLabel: `F${index + 1}`,
        fullLabel: buildFightLabelV2({
            zone: details?.fightName || log?.fightName || `Fight ${index + 1}`,
            durationMs: details?.durationMS,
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

export const computeHealEffectivenessDataEi = (validLogs: any[]): HealEffectivenessFight[] => {
    return validLogs
        .map((log) => ({ log, timestamp: resolveFightTimestamp(log?.details, log) }))
        .sort((a, b) => a.timestamp - b.timestamp)
        .flatMap(({ log }, index) => {
            const result = ingestLogHealEffectivenessEi(log, index);
            return result ? [result] : [];
        });
};
