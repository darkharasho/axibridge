/**
 * Unit 8c oracle. The last EI reads of computePlayerAggregation (global
 * skill-damage maps, mitigation, the roster loop and identity) and the
 * fight-outcome copies, native vs the frozen pre-migration copies over SHIMMED
 * EI, on the committed fixture parsed both ways at one axilog version.
 */
import { describe, expect, it } from 'vitest';
import { type DivergenceAllowlist } from '../axilogOracle';
import { shimmedOracleFixture } from '../shimmedOracle';
import { computePlayerAggregation, canonicalNativeSkillId, getSkillInfo, toSignedSkillId, createPlayerAggregationAccumulators, precomputeGlobalEnemySkillStats } from '@axiapps/bridge-metrics';
import { createPlayerAggregationAccumulators as createAccEi, precomputeGlobalEnemySkillStats as precomputeEi } from '../legacy/computePlayerAggregationEi';
import { computePlayerAggregation as computePlayerAggregationEi } from '../legacy/computePlayerAggregationEi';

const ALLOWLIST: DivergenceAllowlist = {
    'fightDiff.alliesRevived': {
        reason: 'Owner decision (follow-up 18): Allies Revived counts revives, downed squad members picked back up by '
            + 'another player (hand or revive skill) as the Revives page attributes them. EI\'s value was '
            + '`statsAll[0].saved`, the aftercast-save count (37 members on the fixture), not a revive count. '
            + 'Asserted: equals countAllyRevives (1 on the fixture), and the label drops "(Players)".',
    },
    'skillDamage.targetHits': {
        reason: 'Native is right. In target mode EI accumulated each skill\'s target hits from connectedHits, which '
            + 'targetDamageDist rows never carry, so the target sum read 0 and the total-damage supplement added the '
            + 'skill\'s FULL connected hits on top of the target hits already counted (168 of the fixture\'s skills '
            + 'double-counted). Native adds only the remainder, connected hits minus target hits. Both sides are '
            + 'recomputed from the native blocks and asserted exactly.',
    },
    'skillDamage.mergedIcon': {
        reason: 'Native is right; the unit-7 merged-row icon rule. A canonical-merged row took the art of whichever '
            + 'member id EI pushed first; native uses the canonical id\'s own art, else the lowest same-name member '
            + 'with art. s31348 only (a canonical-merged row).',
    },
};

const runBoth = (source: string, details?: any) => {
    const { ei, native } = shimmedOracleFixture();
    const opts = { method: 'count' as any, skillDamageSource: source, splitPlayersByClass: false };
    return {
        next: computePlayerAggregation({ validLogs: [{ details: details ?? { ...ei, native } }], ...opts }) as any,
        prev: computePlayerAggregationEi({ validLogs: [{ details: ei }], ...opts }) as any,
    };
};
const MITIGATION = ['damageMitigationPlayersMap', 'damageMitigationMinionsMap', 'mitigationCumulativeCounts', 'mitigationMinionCumulativeCounts'];
const strip = (m: Record<string, any>, f: string) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, { ...v, [f]: undefined }]));

describe.each(['target', 'total'])('unit 8c oracle — skillDamageSource=%s', (source) => {
    const { next, prev } = runBoth(source);

    it('incoming skill damage map equals EI (names, icons, damage, hits, player split)', () => {
        expect(next.incomingSkillDamageMap).toEqual(prev.incomingSkillDamageMap);
        expect(Object.keys(next.incomingSkillDamageMap).length).toBeGreaterThan(100);
    });

    it('mitigation equals EI: rows, cumulative counts and the global enemy skill stats', () => {
        for (const k of MITIGATION) expect([k, next[k]]).toEqual([k, prev[k]]);
        const { ei, native: n } = shimmedOracleFixture();
        const a = createPlayerAggregationAccumulators(); precomputeGlobalEnemySkillStats({ details: { ...ei, native: n } }, a);
        const b = createAccEi(); precomputeEi({ details: ei }, b);
        expect(a.globalEnemySkillStats).toEqual(b.globalEnemySkillStats);
        expect(a.globalEnemySkillStats.size).toBeGreaterThan(50);
        const { native } = shimmedOracleFixture();
        expect(next.damageMitigationPlayersMap.size).toBe(37);
        expect(next.damageMitigationMinionsMap.size).toBeGreaterThan(0);
        expect(native).toBeTruthy();
    });

    it('skill damage map: damage, down contribution and names equal EI; icons differ only on the merged row', () => {
        expect(strip(strip(next.skillDamageMap, 'hits'), 'icon')).toEqual(strip(strip(prev.skillDamageMap, 'hits'), 'icon'));
        const details = { native: shimmedOracleFixture().native };
        const iconDiffs = Object.keys(next.skillDamageMap).filter((k) => next.skillDamageMap[k].icon !== prev.skillDamageMap[k].icon);
        expect(iconDiffs).toEqual(['31348']);
        expect(ALLOWLIST['skillDamage.mergedIcon']).toBeDefined();
        // Every row is drawn by its canonical id; the differing one is a canonical-merged row.
        for (const k of Object.keys(next.skillDamageMap)) expect(next.skillDamageMap[k].icon).toBe(getSkillInfo(details, Number(k)).icon);
        const members = Object.keys(details.native.catalogs.skills).filter((id) => canonicalNativeSkillId(details, toSignedSkillId(Number(id))) === 31348);
        expect(members.length).toBeGreaterThan(1);
    });

    it('the rest of the aggregator is unchanged (roster loop and identity included)', () => {
        const rest = ({ skillDamageMap: _a, ...r }: any) => r;
        // Unit 8a/8b allowlisted playerStats fields are pinned by their own oracles.
        const ps = (m: Map<string, any>) => [...m.keys()].sort();
        expect(ps(next.playerStats)).toEqual(ps(prev.playerStats));
        const identity = (m: Map<string, any>) => Object.fromEntries([...m].map(([k, v]) => [k, {
            name: v.name, account: v.account, characterNames: [...v.characterNames].sort(), isCommander: v.isCommander,
            totalDist: v.totalDist, distCount: v.distCount, stackedLogCount: v.stackedLogCount, logsJoined: v.logsJoined,
            firstSeenFightTs: v.firstSeenFightTs, lastSeenFightTs: v.lastSeenFightTs, lastSeenFightDurationMs: v.lastSeenFightDurationMs,
            revivesCompleted: v.revivesCompleted, profession: v.profession,
        }]));
        expect(identity(next.playerStats)).toEqual(identity(prev.playerStats));
        const others = ({ playerStats: _p, incomingCondiTotals: _i, playerSkillBreakdownMap: _b, healingBreakdownMap: _h, specialBuffAgg: _s, specialBuffMeta: _m, ...r }: any) => rest(r);
        expect(others(next)).toEqual(others(prev));
    });
});

describe('unit 8c oracle — target-mode skill hits (allowlisted)', () => {
    const { next, prev } = runBoth('target');
    const { native } = shimmedOracleFixture();
    const details = { native };
    const enemy = new Set(native.entities.filter((e: any) => e.role === 'enemy_player').map((e: any) => String(e.id)));

    it('EI double-counted supplemented hits; native adds only the remainder — both recomputed from the blocks', () => {
        expect(ALLOWLIST['skillDamage.targetHits']).toBeDefined();
        const eiHits = new Map<number, number>();
        const natHits = new Map<number, number>();
        const add = (m: Map<number, number>, id: number, v: number) => { const k = canonicalNativeSkillId(details, toSignedSkillId(id)); m.set(k, (m.get(k) ?? 0) + v); };
        for (const e of native.entities.filter((x: any) => x.role === 'squad')) {
            const row = native.blocks.damage.by_entity[String(e.id)];
            const downs = native.blocks.contribution.by_entity[String(e.id)]?.downs_contribution_by_skill ?? {};
            const target = new Map<string, { damage: number; hits: number }>();
            for (const [t, pt] of Object.entries<any>(row?.per_target ?? {})) {
                if (!enemy.has(t)) continue;
                for (const [id, r] of Object.entries<any>(pt.by_skill ?? {})) {
                    add(eiHits, Number(id), r.hits); add(natHits, Number(id), r.hits);
                    const x = target.get(id) ?? { damage: 0, hits: 0 }; x.damage += r.total; x.hits += r.hits; target.set(id, x);
                }
            }
            for (const [id, r] of Object.entries<any>(row?.by_skill ?? {})) {
                const t = target.get(id);
                const connected = r.connected_hits ?? 0;
                if (!t) { add(eiHits, Number(id), connected); add(natHits, Number(id), connected); continue; }
                const dd = r.total - t.damage; const down = downs[id] ?? 0;
                if (dd > 0 || connected > 0 || down > 0) add(eiHits, Number(id), connected);
                if (dd > 0 || connected - t.hits > 0 || down > 0) add(natHits, Number(id), Math.max(0, connected - t.hits));
            }
        }
        let differs = 0;
        for (const k of Object.keys(prev.skillDamageMap)) {
            expect([k, prev.skillDamageMap[k].hits]).toEqual([k, eiHits.get(Number(k)) ?? 0]);
            expect([k, next.skillDamageMap[k].hits]).toEqual([k, natHits.get(Number(k)) ?? 0]);
            if (next.skillDamageMap[k].hits !== prev.skillDamageMap[k].hits) differs += 1;
            expect(next.skillDamageMap[k].hits).toBeLessThanOrEqual(prev.skillDamageMap[k].hits);
        }
        expect(differs).toBe(168);
    });
});

describe('unit 8c sentinels', () => {
    const { ei, native } = shimmedOracleFixture();
    const withoutBlock = (block: string) => {
        const { [block]: _omitted, ...blocks } = native.blocks;
        return { ...ei, native: { ...native, blocks } };
    };
    const run = (details: any) => runBoth('target', details).next;

    it('no blocks.damage: no skill-damage maps, no player mitigation rows, no enemy skill stats — though EI rows remain', () => {
        const r = run(withoutBlock('damage'));
        expect(Object.keys(r.skillDamageMap)).toEqual([]);
        expect(Object.keys(r.incomingSkillDamageMap)).toEqual([]);
        expect(r.damageMitigationPlayersMap.size).toBe(0);
        const acc = createPlayerAggregationAccumulators();
        precomputeGlobalEnemySkillStats({ details: withoutBlock('damage') }, acc);
        expect(acc.globalEnemySkillStats.size).toBe(0);
    });

    it('no blocks.minions: no minion mitigation rows, though EI minions[] remain', () => {
        expect(ei.players.some((p: any) => p.minions?.length)).toBe(true);
        expect(run(withoutBlock('minions')).damageMitigationMinionsMap.size).toBe(0);
    });

    it('no native squad: nothing is aggregated from EI players', () => {
        const { native: _n, ...eiOnly } = { ...ei, native };
        const r = run(eiOnly);
        expect(r.playerStats.size).toBe(0);
        expect(Object.keys(r.skillDamageMap)).toEqual([]);
    });

    it('a member with no distance scalar scores 0 (unknown), as the EI fallback did', () => {
        const { replay } = native.blocks;
        const byEntity = Object.fromEntries(Object.entries<any>(replay.by_entity).map(([id, row]) => {
            const { dist_to_com: _d, stack_dist: _s, ...rest } = row;
            return [id, rest];
        }));
        const r = run({ ...ei, native: { ...native, blocks: { ...native.blocks, replay: { ...replay, by_entity: byEntity } } } });
        r.playerStats.forEach((s: any) => { expect(s.totalDist).toBe(0); expect(s.distCount).toBe(1); });
    });
});

import { ingestLogFightDiffMode } from '../../renderer/stats/computeFightDiffMode';
import { countAllyRevives } from '@axiapps/bridge-metrics';
import { ingestLogFightDiffMode as ingestLogFightDiffModeEi } from '../legacy/computeFightDiffModeEi';
import { computeTimelineAndMapData } from '../../renderer/stats/computeTimelineAndMapData';
import { computeTimelineAndMapData as computeTimelineAndMapDataEi } from '../legacy/computeTimelineAndMapDataEi';

describe('unit 8c oracle — fight-outcome copies removed', () => {
    const { ei, native } = shimmedOracleFixture();
    const log = { filePath: 'anon.zevtc', status: 'success', details: { ...ei, native } };
    const eiLog = { ...log, details: ei };

    it('fight diff mode equals EI on every metric, the outcome and the target focus', () => {
        const next: any = ingestLogFightDiffMode(log, 0);
        const prev: any = ingestLogFightDiffModeEi(eiLog, 0);
        const withoutRevived = (r: any) => ({ ...r, squadMetrics: r.squadMetrics.filter((m: any) => m.metricId !== 'alliesRevived') });
        expect(withoutRevived(next)).toEqual(withoutRevived(prev));
        expect(ALLOWLIST['fightDiff.alliesRevived']).toBeDefined();
        expect(next.squadMetrics.find((m: any) => m.metricId === 'alliesRevived'))
            .toEqual({ metricId: 'alliesRevived', metricLabel: 'Allies Revived', higherIsBetter: true, value: countAllyRevives(log.details) });
        expect(next.targetFocus.length).toBeGreaterThan(5);
        expect(Object.fromEntries(next.squadMetrics.map((m: any) => [m.metricId, m.value]))).toMatchObject({ squadCount: 37, enemyCount: 32, enemyDeaths: 6 });
    });

    it('timeline and map data equal EI', () => {
        const next: any = computeTimelineAndMapData([log], [log]);
        const prev: any = computeTimelineAndMapDataEi([eiLog], [eiLog]);
        expect(next.timelineData).toEqual(prev.timelineData);
        expect(next.timelineData[0]).toMatchObject({ squadCount: 37, enemies: 32 });
    });

    it('sentinel: an EI-only log is a timeline placeholder (success / summary), not a detailed fight', () => {
        const { native: _n, ...eiOnly } = log.details;
        const r: any = computeTimelineAndMapData([{ ...log, details: { ...eiOnly, success: false } }], []);
        expect(r.timelineData[0]).toMatchObject({ isWin: false, squadCount: 0, enemies: 0 });
        expect(ingestLogFightDiffMode({ ...log, details: eiOnly }, 0)).toMatchObject({ targetFocus: [] });
    });
});

import { buildReplayFightPayload } from '../../renderer/stats/incrementalAggregation';
import { buildFightLabelV2, computeFightAvgPosition, resolveMapFromDetails } from '../../shared/mapUtils';

describe('unit 8c oracle — the replay label from the native encounter, not fightName', () => {
    const { ei, native } = shimmedOracleFixture();
    const details = { ...ei, native };

    it('label and map key equal what EI fightName produced', () => {
        const payload: any = buildReplayFightPayload({ filePath: 'anon.zevtc', details }, 0);
        expect(ei.fightName).toBe('Detailed WvW - Green Alpine Borderlands');
        expect(payload.label).toBe(buildFightLabelV2({ zone: ei.fightName, durationMs: ei.durationMS, avgPosition: computeFightAvgPosition(details) }));
        expect(payload.mapKey).toBe(resolveMapFromDetails(details, ei.fightName));
        expect(payload.durationMs).toBe(ei.durationMS);
    });

    it('sentinel: a PvE encounter names itself; without an encounter label the log name is used, not fightName', () => {
        const pve = { ...details, native: { ...native, encounter: { ...native.encounter, encounter_name: 'Vale Guardian' } } };
        expect((buildReplayFightPayload({ filePath: 'anon.zevtc', details: pve }, 0) as any).label).toMatch(/^Vale Guardian/);
        const unnamed = { ...details, fightName: 'Should Not Be Read', native: { ...native, encounter: { ...native.encounter, map: '' } } };
        expect((buildReplayFightPayload({ filePath: 'anon.zevtc', encounterName: 'From Log', details: unnamed }, 0) as any).label).toMatch(/^From Log/);
    });
});
