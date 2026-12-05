/**
 * The pre-migration, Elite-Insights-shaped `ingestLogSkillUsage`, preserved
 * verbatim from `src/renderer/stats/computeSkillUsageData.ts` at b8bef3f9 (the
 * commit before unit 7 rewrote it), with only its import paths re-rooted, its
 * exports renamed `*Ei`, and the accumulator, finalize and
 * `isPlaceholderSkillName` imported from the renderer module so both sides
 * share one finalize.
 *
 * It exists only so the unit 7 oracle has something to compare the native
 * implementation against. It is test-only and is deleted at Step N with the
 * rest of the EI path.
 *
 * DO NOT "fix" anything in here. Its value is that it is unchanged.
 */
import { canonicalSkillId } from '@axiapps/bridge-metrics';
import type { SkillUsageLogRecord, SkillUsageSummary } from '../../renderer/stats/statsTypes';
import { resolveFightTimestamp } from '../../renderer/stats/utils/timestampUtils';
import {
    createSkillUsageAccumulator,
    finalizeSkillUsage,
    isPlaceholderSkillName,
    type SkillUsageAccumulator,
} from '../../renderer/stats/computeSkillUsageData';

const SPECIAL_SKILL_NAMES: Record<number, string> = {
    23275: 'Dodge',
};

export function ingestLogSkillUsageEi(log: any, acc: SkillUsageAccumulator): void {
    const details = log.details;
    if (!details) return;
    const skillMap = details.skillMap || {};
    const label = details.fightName || 'Log';
    const timestamp = resolveFightTimestamp(details, log) || Date.now();

    const record: SkillUsageLogRecord = {
        id: log.filePath || log.id || label,
        label, timestamp, skillEntries: {}, playerActiveSeconds: {},
        durationSeconds: details.durationMS ? details.durationMS / 1000 : 0
    };

    const players = (details.players || []) as any[];
    players.forEach((p) => {
        if (p.notInSquad) return;
        const account = p.account || p.name || 'Unknown';
        const profession = p.profession || 'Unknown';
        const key = `${account}|${profession}`;
        let pr = acc.playerMap.get(key);
        if (!pr) {
            pr = { key, account, displayName: account, profession, professionList: [profession], logs: 0, totalActiveSeconds: 0, skillTotals: {} };
            acc.playerMap.set(key, pr);
        }
        pr.logs++;
        const activeSec = (Array.isArray(p.activeTimes) ? p.activeTimes[0] : 0) / 1000;
        pr.totalActiveSeconds = (pr.totalActiveSeconds || 0) + activeSec;
        record.playerActiveSeconds![key] = activeSec;

        (p.rotation || []).forEach((rot: any) => {
            if (!rot?.id) return;
            const count = rot.skills?.length || 0;
            if (count <= 0) return;
            // Same-name ids (a cast id and its hit id) share one row.
            const skillId = canonicalSkillId(details, rot.id);
            const sId = `s${skillId}`;
            const mappedName = skillMap[sId]?.name;
            const sName = isPlaceholderSkillName(mappedName, skillId)
                ? (SPECIAL_SKILL_NAMES[skillId] || `Skill ${skillId}`)
                : mappedName;
            const sIcon = skillMap[sId]?.icon;
            pr!.skillTotals[sId] = (pr!.skillTotals[sId] || 0) + count;
            acc.skillTotals.set(sId, (acc.skillTotals.get(sId) || 0) + count);
            acc.skillNameMap.set(sId, sName);
            if (sIcon && !acc.skillIconMap.has(sId)) acc.skillIconMap.set(sId, sIcon);
            if (!acc.skillAutoAttackMap.has(sId) && typeof skillMap[sId]?.autoAttack === 'boolean') {
                acc.skillAutoAttackMap.set(sId, skillMap[sId].autoAttack);
            }
            if (!acc.skillProcMap.has(sId)) {
                const entry = skillMap[sId];
                if (entry) {
                    const proc: { isTraitProc?: boolean; isGearProc?: boolean; isUnconditionalProc?: boolean } = {};
                    if (typeof entry.isTraitProc === 'boolean') proc.isTraitProc = entry.isTraitProc;
                    if (typeof entry.isGearProc === 'boolean') proc.isGearProc = entry.isGearProc;
                    if (typeof entry.isUnconditionalProc === 'boolean') proc.isUnconditionalProc = entry.isUnconditionalProc;
                    if (Object.keys(proc).length > 0) acc.skillProcMap.set(sId, proc);
                }
            }

            if (!record.skillEntries[sId]) record.skillEntries[sId] = { name: sName, icon: sIcon, players: {} };
            if (!record.skillEntries[sId].icon && sIcon) record.skillEntries[sId].icon = sIcon;
            record.skillEntries[sId].players[key] = (record.skillEntries[sId].players[key] || 0) + count;
        });
    });
    acc.logRecords.push(record);
}

export const computeSkillUsageDataEi = (validLogs: any[]): SkillUsageSummary => {
    const acc = createSkillUsageAccumulator();
    for (const log of validLogs) ingestLogSkillUsageEi(log, acc);
    return finalizeSkillUsage(acc);
};
