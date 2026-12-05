/**
 * The pre-migration, Elite-Insights-shaped `ingestLogRotationTimeline`,
 * preserved verbatim from `src/renderer/stats/computeRotationTimeline.ts` at
 * b8bef3f9 (the commit before unit 7 rewrote it), with only its import paths
 * re-rooted, the function renamed `*Ei`, and its exported types imported from
 * the renderer module so the oracle compares one type.
 *
 * It exists only so the unit 7 oracle has something to compare the native
 * implementation against. It is test-only and is deleted at Step N with the
 * rest of the EI path.
 *
 * DO NOT "fix" anything in here. Its value is that it is unchanged.
 */
import { canonicalSkillId } from '@axiapps/bridge-metrics';
import { isPlaceholderSkillName } from '../../renderer/stats/computeSkillUsageData';
import { buildFightLabelV2, computeFightAvgPosition } from '../../renderer/stats/utils/labelUtils';
import { resolveFightTimestamp } from '../../renderer/stats/utils/timestampUtils';
import type {
    RotationPlayerData,
    RotationSkill,
    RotationTimelineAccumulator,
} from '../../renderer/stats/computeRotationTimeline';

const SPECIAL_SKILL_NAMES: Record<number, string> = {
    23275: 'Dodge',
};

const UNKNOWN_SKILL_NAME = 'Unknown Skill';

export function ingestLogRotationTimelineEi(log: any, acc: RotationTimelineAccumulator): void {
    const details = log?.details;
    if (!details) return;
    const allPlayers = Array.isArray(details.players) ? details.players : [];
    const squadPlayers = allPlayers.filter((p: any) => !p?.notInSquad);
    if (squadPlayers.length === 0) return;
    const fightId = String(log?.filePath || log?.id || '');
    if (!fightId) return;
    const durationMs = Math.max(0, Number(details?.durationMS || 0));
    if (durationMs <= 0) return;

    const skillMap = details.skillMap || {};

    // Palette slots are allocated on first use, so indices are dense and the
    // common skills land on single-digit numbers.
    const palette: RotationSkill[] = [];
    const slotById = new Map<number, number>();
    const slotFor = (rawId: number): number => {
        const skillId = canonicalSkillId(details, rawId);
        const existing = slotById.get(skillId);
        if (existing !== undefined) return existing;
        const entry = skillMap[`s${skillId}`];
        const mapped = entry?.name;
        const name = isPlaceholderSkillName(mapped, skillId)
            ? (SPECIAL_SKILL_NAMES[skillId] || UNKNOWN_SKILL_NAME)
            : String(mapped);
        const skill: RotationSkill = { id: skillId, name };
        if (entry?.icon) skill.icon = entry.icon;
        const slot = palette.length;
        palette.push(skill);
        slotById.set(skillId, slot);
        return slot;
    };

    const players: RotationPlayerData[] = [];

    squadPlayers.forEach((p: any) => {
        const rotation = Array.isArray(p?.rotation) ? p.rotation : [];
        // Flatten EI's group-by-skill nesting into one time-ordered list.
        // The source is NOT globally sorted; delta encoding requires it.
        const flat: Array<{ slot: number; castTime: number; duration: number; interrupted: boolean }> = [];
        rotation.forEach((rot: any) => {
            if (!rot?.id) return;
            const skills = Array.isArray(rot.skills) ? rot.skills : [];
            if (skills.length === 0) return;
            const slot = slotFor(Number(rot.id));
            skills.forEach((s: any) => {
                const castTime = Number(s?.castTime || 0);
                const duration = Number(s?.duration || 0);
                flat.push({
                    slot, castTime, duration,
                    // EI marks an interrupted/cancelled cast by giving back
                    // exactly the time it would have taken. `duration > 0`
                    // excludes instant casts (duration 0, timeGained 0),
                    // where `0 === -0` would otherwise false-positive.
                    interrupted: Number(s?.timeGained) === -duration && duration > 0,
                });
            });
        });
        if (flat.length === 0) return;
        flat.sort((a, b) => a.castTime - b.castTime);

        const skill: number[] = [];
        const dt: number[] = [];
        const dur: number[] = [];
        const interrupted: number[] = [];
        let prev = 0;
        flat.forEach((cast, i) => {
            skill.push(cast.slot);
            dt.push(i === 0 ? cast.castTime : cast.castTime - prev);
            prev = cast.castTime;
            dur.push(cast.duration);
            if (cast.interrupted) interrupted.push(i);
        });

        const account = String(p?.account || p?.name || 'Unknown');
        const profession = String(p?.profession || 'Unknown');
        players.push({
            key: `${account}|${profession}`,
            displayName: String(p?.name || account),
            profession,
            group: Number(p?.group || 0),
            activeMs: Number(Array.isArray(p?.activeTimes) ? p.activeTimes[0] : 0) || 0,
            skill, dt, dur, interrupted,
        });
    });

    // A fight nobody cast in carries no information; omitting it keeps the
    // picker honest instead of offering an empty husk.
    if (players.length === 0) return;

    acc.recorded = true;
    acc.fights.push({
        id: fightId,
        label: buildFightLabelV2({
            zone: details.fightName || log?.fightName || `Fight ${acc.fights.length + 1}`,
            durationMs,
            avgPosition: computeFightAvgPosition(details),
        }),
        durationMs,
        palette,
        players,
        timestampMs: resolveFightTimestamp(details, log),
    });
}
