import { getEncounterEiFightName } from '@axiapps/bridge-metrics/nativeEncounter';
import {
    classifyResurrectSkill,
    getEncounterDurationMs,
    getEntityActiveMs,
    getEntityCastCounts,
    getEntityProfession,
    getSkillInfo,
    squadEntities,
} from '@axiapps/bridge-metrics';
import { SkillUsageLogRecord, SkillUsagePlayer, SkillUsageSummary } from './statsTypes';
import { resolveFightTimestamp } from './utils/timestampUtils';

const SPECIAL_SKILL_NAMES: Record<number, string> = {
    23275: 'Dodge',
};

/**
 * True when `name` is not a real skill name — absent, blank, or the
 * `"Skill <id>"` placeholder.
 *
 * axilog names a skill from the arcdps log's own skill table and synthesizes
 * `"Skill <id>"` for every id that table left unnamed (its GW2-API catalog
 * supplies icons and auto-attack status, but no names). The native
 * `catalogs.skills` (read through `getSkillInfo`) is the source now, and it
 * carries the same placeholders. That placeholder is a truthy string, so a
 * plain `name || FALLBACK` chain takes it and no override downstream ever
 * fires — which is why the dodge action still rendered as "Skill 23275" after
 * it was given a label.
 *
 * Matched against THIS id only: `"Skill 999"` sitting on id 23275 is a real
 * name (however odd), not a placeholder.
 */
export const isPlaceholderSkillName = (name: unknown, id: number): boolean => {
    if (typeof name !== 'string') return true;
    const trimmed = name.trim();
    return trimmed === '' || trimmed === `Skill ${id}`;
};

export interface SkillUsageAccumulator {
    skillTotals: Map<string, number>;
    playerMap: Map<string, SkillUsagePlayer>;
    logRecords: SkillUsageLogRecord[];
    skillNameMap: Map<string, string>;
    skillIconMap: Map<string, string>;
    skillAutoAttackMap: Map<string, boolean>;
    skillProcMap: Map<string, { isTraitProc?: boolean; isGearProc?: boolean; isUnconditionalProc?: boolean }>;
}

export function createSkillUsageAccumulator(): SkillUsageAccumulator {
    return {
        skillTotals: new Map(),
        playerMap: new Map(),
        logRecords: [],
        skillNameMap: new Map(),
        skillIconMap: new Map(),
        skillAutoAttackMap: new Map(),
        skillProcMap: new Map(),
    };
}

export function ingestLogSkillUsage(log: any, acc: SkillUsageAccumulator): void {
    const details = log.details;
    if (!details) return;
    const label = getEncounterEiFightName(details) || 'Log';
    const timestamp = resolveFightTimestamp(details, log) || Date.now();

    const record: SkillUsageLogRecord = {
        id: log.filePath || log.id || label,
        label, timestamp, skillEntries: {}, playerActiveSeconds: {},
        durationSeconds: (getEncounterDurationMs(details) ?? 0) / 1000
    };

    // Casts come from blocks.rotation (signed ids; see nativeSkills), metadata
    // from catalogs.skills. An entity whose `casts` is absent was never
    // measured and contributes nothing — not a zero-cast player — so a log
    // without cast data cannot dilute APM denominators.
    squadEntities(details?.native ?? {}).forEach((entity) => {
        const counts = getEntityCastCounts(details, entity.id);
        if (!counts) return;
        const account = String(entity?.account || entity?.character || 'Unknown');
        const profession = String(getEntityProfession(entity) || 'Unknown');
        const key = `${account}|${profession}`;
        let pr = acc.playerMap.get(key);
        if (!pr) {
            pr = { key, account, displayName: account, profession, professionList: [profession], logs: 0, totalActiveSeconds: 0, skillTotals: {} };
            acc.playerMap.set(key, pr);
        }
        pr.logs++;
        const activeSec = getEntityActiveMs(details, entity.id, 0) / 1000;
        pr.totalActiveSeconds = (pr.totalActiveSeconds || 0) + activeSec;
        record.playerActiveSeconds![key] = activeSec;

        // Keys are canonical (same-name ids share one row) and signed.
        counts.forEach((count, skillId) => {
            const sId = `s${skillId}`;
            const info = getSkillInfo(details, skillId);
            const sName = isPlaceholderSkillName(info.name, skillId)
                ? (SPECIAL_SKILL_NAMES[skillId] || `Skill ${skillId}`)
                : info.name;
            const sIcon = info.icon;
            pr!.skillTotals[sId] = (pr!.skillTotals[sId] || 0) + count;
            acc.skillTotals.set(sId, (acc.skillTotals.get(sId) || 0) + count);
            acc.skillNameMap.set(sId, sName);
            if (sIcon && !acc.skillIconMap.has(sId)) acc.skillIconMap.set(sId, sIcon);
            if (!acc.skillAutoAttackMap.has(sId) && typeof info.autoAttack === 'boolean') {
                acc.skillAutoAttackMap.set(sId, info.autoAttack);
            }
            if (!acc.skillProcMap.has(sId)) {
                acc.skillProcMap.set(sId, {
                    isTraitProc: info.isTraitProc,
                    isGearProc: info.isGearProc,
                    isUnconditionalProc: info.isUnconditionalProc,
                });
            }
            if (!record.skillEntries[sId]) record.skillEntries[sId] = { name: sName, icon: sIcon, players: {} };
            record.skillEntries[sId].players[key] = (record.skillEntries[sId].players[key] || 0) + count;
        });
    });
    acc.logRecords.push(record);
}

export function finalizeSkillUsage(acc: SkillUsageAccumulator): SkillUsageSummary {
    const skillOptions = Array.from(acc.skillTotals.entries()).map(([id, total]) => ({
        id, name: acc.skillNameMap.get(id) || id, total, icon: acc.skillIconMap.get(id),
        autoAttack: acc.skillAutoAttackMap.get(id),
        ...acc.skillProcMap.get(id)
    })).sort((a, b) => b.total - a.total);

    return {
        logRecords: acc.logRecords,
        players: Array.from(acc.playerMap.values()),
        skillOptions,
        resUtilitySkills: skillOptions
            .filter((option) => {
                const id = Number(String(option.id).replace(/^s/, ''));
                if (!Number.isFinite(id)) return false;
                return classifyResurrectSkill(id, { [option.id]: { name: option.name } })?.kind === 'utility';
            })
            .map((option) => ({ id: option.id, name: option.name, icon: option.icon }))
    };
}

/**
 * Aggregates skill rotation data across all valid logs.
 * Produces per-skill totals, per-player skill histories, and per-log skill matrices.
 */
export const computeSkillUsageData = (validLogs: any[]): SkillUsageSummary => {
    const acc = createSkillUsageAccumulator();
    for (const log of validLogs) ingestLogSkillUsage(log, acc);
    return finalizeSkillUsage(acc);
};

export interface SkillUsageFrame {
    acc: SkillUsageAccumulator;
}

export function extractSkillUsageFrame(acc: SkillUsageAccumulator): SkillUsageFrame {
    if (acc.logRecords.length !== 1) {
        throw new Error(`extractSkillUsageFrame expects exactly one log, got ${acc.logRecords.length}`);
    }
    return { acc };
}

/**
 * Merge one fight's skill usage into a running accumulator.
 *
 * Two metadata rules, and they are opposites — `skillNameMap` is `set`
 * unconditionally during ingest, so the LAST log wins; the icon, auto-attack
 * and proc maps are `has()`-guarded, so the FIRST log wins. Merging frames in
 * fight order reproduces both.
 */
export function mergeSkillUsageFrame(target: SkillUsageAccumulator, frame: SkillUsageFrame): void {
    const source = frame.acc;

    source.skillTotals.forEach((total, sId) => {
        target.skillTotals.set(sId, (target.skillTotals.get(sId) || 0) + total);
    });

    source.playerMap.forEach((sourcePlayer, key) => {
        const existing = target.playerMap.get(key);
        if (!existing) {
            target.playerMap.set(key, {
                ...sourcePlayer,
                professionList: [...sourcePlayer.professionList],
                skillTotals: { ...sourcePlayer.skillTotals },
            });
            return;
        }
        existing.logs += sourcePlayer.logs;
        existing.totalActiveSeconds = (existing.totalActiveSeconds || 0) + (sourcePlayer.totalActiveSeconds || 0);
        Object.entries(sourcePlayer.skillTotals).forEach(([sId, count]) => {
            existing.skillTotals[sId] = (existing.skillTotals[sId] || 0) + count;
        });
        sourcePlayer.professionList.forEach((profession) => {
            if (!existing.professionList.includes(profession)) existing.professionList.push(profession);
        });
    });

    source.logRecords.forEach((record) => target.logRecords.push(record));

    // Last-wins.
    source.skillNameMap.forEach((name, sId) => target.skillNameMap.set(sId, name));

    // First-wins.
    source.skillIconMap.forEach((icon, sId) => {
        if (!target.skillIconMap.has(sId)) target.skillIconMap.set(sId, icon);
    });
    source.skillAutoAttackMap.forEach((autoAttack, sId) => {
        if (!target.skillAutoAttackMap.has(sId)) target.skillAutoAttackMap.set(sId, autoAttack);
    });
    source.skillProcMap.forEach((proc, sId) => {
        if (!target.skillProcMap.has(sId)) target.skillProcMap.set(sId, proc);
    });
}
