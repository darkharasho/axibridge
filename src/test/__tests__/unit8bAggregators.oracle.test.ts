/**
 * Unit 8b oracle. Fight-level results, commander stats and the incremental
 * aggregator's own reads, native vs the frozen pre-migration copies over
 * SHIMMED EI, on the committed fixture parsed both ways at one axilog version.
 */
import { describe, expect, it } from 'vitest';
import { shimmedOracleFixture } from '../shimmedOracle';
import { type DivergenceAllowlist } from '../axilogOracle';

const ALLOWLIST: DivergenceAllowlist = {
    'replay.spikeOrder': {
        reason: 'Neither side is wrong. Damage spikes in the same second were listed in roster order, which '
            + 'is EI players[] order on one side and native entity order on the other; native now breaks the '
            + 'tie on member key, as target-focus samples already did. Compared as sets ordered by (time, key); '
            + 'the time order itself is asserted.',
    },
};
import {
    computePlayerAggregation,
    getFightDownsDeaths,
    getFightOutcome,
    getFightSquadCount,
    getFightFriendlyCount,
    getFightEnemyCount,
    getFightEnemyClassLabels,
    hasNativeSquad,
    partitionSquadPlayers,
    resolveProfessionLabel,
} from '@axiapps/bridge-metrics';
import {
    computePlayerAggregation as computePlayerAggregationEi,
    getFightDownsDeaths as getFightDownsDeathsEi,
    getFightOutcome as getFightOutcomeEi,
} from '../legacy/computePlayerAggregationEi';
import { IncrementalAggregator, buildReplayFightPayload, logHasDetailedRoster } from '../../renderer/stats/incrementalAggregation';
import {
    processIncomingDamagePerSecondEi,
    processSquadCompEi,
    computeSquadDpsSamplesEi,
    computeDamageSpikeEventsEi,
} from '../legacy/incrementalAggregationEi';
import { ingestLogCommanderStats } from '../../renderer/stats/computeCommanderStats';
import { ingestLogCommanderStats as ingestLogCommanderStatsEi } from '../legacy/computeCommanderStatsEi';

const opts = { method: 'count' as any, skillDamageSource: 'target', splitPlayersByClass: false };
const FIGHT_FIELDS = ['wins', 'losses', 'totalSquadSizeAccum', 'totalEnemiesAccum', 'totalSquadDeaths', 'totalSquadKills',
    'totalEnemyDeaths', 'totalEnemyKills', 'totalSquadDowns', 'totalEnemyDowns', 'enemyProfessionCounts'] as const;

describe('unit 8b oracle — fight-level results', () => {
    const { ei, native } = shimmedOracleFixture();
    const details = { ...ei, native };

    it('downs and deaths equal EI on both sides (13 / 15 / 0 / 6)', () => {
        expect(getFightDownsDeaths(details)).toEqual(getFightDownsDeathsEi(ei));
        expect(getFightDownsDeaths(details)).toEqual({ squadDownsDeaths: 13, enemyDownsDeaths: 15, squadDeaths: 0, enemyDeaths: 6 });
        expect(getFightOutcome(details)).toBe(getFightOutcomeEi(ei));
    });

    it('squad, friendly and enemy counts equal EI', () => {
        const { squadPrimaries, pugPrimaries } = partitionSquadPlayers(ei.players);
        expect(getFightSquadCount(details)).toBe(squadPrimaries.length);
        expect(getFightSquadCount(details)).toBe(37);
        expect(getFightFriendlyCount(details)).toBe(pugPrimaries.length);
        expect(getFightEnemyCount(details)).toBe(ei.targets.filter((t: any) => !t.isFake).length);
        expect(getFightEnemyCount(details)).toBe(32);
    });

    it('enemy class labels equal EI targets[].profession as a multiset (elite spec, not base profession)', () => {
        const eiLabels = ei.targets.filter((t: any) => !t.isFake).map((t: any) => resolveProfessionLabel(t.profession || t.name || t.id));
        expect([...getFightEnemyClassLabels(details)].sort()).toEqual([...eiLabels].sort());
        expect(getFightEnemyClassLabels(details)).toContain('Harbinger');
        expect(getFightEnemyClassLabels(details)).not.toContain('Necromancer');
    });

    it('the aggregator\'s fight-level fields equal the frozen EI copy', () => {
        const next: any = computePlayerAggregation({ validLogs: [{ details }], ...opts });
        const prev: any = computePlayerAggregationEi({ validLogs: [{ details: ei }], ...opts });
        for (const f of FIGHT_FIELDS) expect([f, next[f]]).toEqual([f, prev[f]]);
    });
});

describe('unit 8b oracle — the copies now call the shared helpers', () => {
    const { ei, native } = shimmedOracleFixture();
    const log = { filePath: 'anon.zevtc', status: 'success', details: { ...ei, native } };

    it('the incremental timeline entry and enemy classes match the EI values', () => {
        const agg = new IncrementalAggregator({} as any);
        agg.ingestLog(log);
        const frame: any = agg.exportFrameState();
        const { squadPrimaries, pugPrimaries } = partitionSquadPlayers(ei.players);
        expect(frame.timelineEntries[0]).toMatchObject({
            squadCount: squadPrimaries.length,
            friendlyCount: squadPrimaries.length + pugPrimaries.length,
            enemies: ei.targets.filter((t: any) => !t.isFake).length,
            isWin: getFightOutcomeEi(ei),
        });
        const eiCounts: Record<string, number> = {};
        for (const t of ei.targets.filter((x: any) => !x.isFake)) {
            const name = resolveProfessionLabel(t.profession && t.profession !== 'Unknown' ? t.profession : (t.name || t.id));
            eiCounts[name] = (eiCounts[name] || 0) + 1;
        }
        expect(frame.enemyNameCounts).toEqual(eiCounts);
    });

    it('commander stats take kills, downs and the outcome from the shared helper', () => {
        const commanders = new Map<string, any>();
        ingestLogCommanderStats(log, 0, commanders);
        const row = [...commanders.values()][0];
        const { enemyDeaths, enemyDownsDeaths } = getFightDownsDeathsEi(ei);
        expect([row.totalKills, row.totalDowns, row.wins]).toEqual([enemyDeaths, enemyDownsDeaths - enemyDeaths, getFightOutcomeEi(ei) ? 1 : 0]);
    });

    it('an EI-only log (no native) reaches the timeline from details.success, not from EI players', () => {
        const { native: _n, ...eiOnly } = log.details;
        const agg = new IncrementalAggregator({} as any);
        agg.ingestLog({ ...log, details: { ...eiOnly, success: false } });
        expect((agg.exportFrameState() as any).timelineEntries[0].isWin).toBe(false);
    });
});

describe('unit 8b sentinels — fight-level results', () => {
    const { ei, native } = shimmedOracleFixture();
    const withoutBlock = (block: string) => {
        const { [block]: _omitted, ...blocks } = native.blocks;
        return { ...ei, native: { ...native, blocks } };
    };

    it('no squad downs or deaths when blocks.defenses is absent, though EI defenses[0] still has them', () => {
        const r = getFightDownsDeaths(withoutBlock('defenses'));
        expect([r.squadDownsDeaths, r.squadDeaths]).toEqual([0, 0]);
        expect(r.enemyDownsDeaths).toBe(15);
    });

    it('a WvW log with no enemy players has no enemies, no enemy downs and no classes', () => {
        const noEnemies = { ...ei, native: { ...native, entities: native.entities.filter((e: any) => e.role !== 'enemy_player') } };
        expect(getFightEnemyCount(noEnemies)).toBe(0);
        expect(getFightEnemyClassLabels(noEnemies)).toEqual([]);
        expect(getFightDownsDeaths(noEnemies).enemyDownsDeaths).toBe(0);
    });

    it('without native data the outcome falls back to details.success and the roster gate is closed', () => {
        const { native: _n, ...eiOnly } = details();
        expect(hasNativeSquad(eiOnly)).toBe(false);
        expect(getFightOutcome({ ...eiOnly, success: true })).toBe(true);
        expect(getFightOutcome({ ...eiOnly, success: false })).toBe(false);
        expect(getFightSquadCount(eiOnly)).toBe(0);
    });

    it('a squad entity whose rows are all zero does not count toward squad size; one with no rows does (unit 10: as EI)', () => {
        const idle = { id: 9999, instid: 9999, account: 'Idle.0000', character: 'Idle', role: 'squad', elite_spec: 'Firebrand', combat_participant: true };
        const zeroDefenses = Object.fromEntries(Object.keys(native.blocks.defenses.by_entity['17']).map((k) => [k, 0]));
        const blocks = { ...native.blocks, defenses: { by_entity: { ...native.blocks.defenses.by_entity, 9999: zeroDefenses } } };
        expect(getFightSquadCount({ ...ei, native: { ...native, entities: [...native.entities, idle], blocks } })).toBe(37);
        // No rows at all is "not measured": EI's isCombatInactiveEntry counted a row with no combat surface as active.
        expect(getFightSquadCount({ ...ei, native: { ...native, entities: [...native.entities, idle] } })).toBe(38);
    });

    it('self-only boon generation does not make a squad member active (EI never read selfBuffs) — corpus fix', () => {
        const idle = { id: 9999, instid: 9999, account: 'Idle.0000', character: 'Idle', role: 'squad', elite_spec: 'Firebrand', combat_participant: true };
        const zeroDefenses = Object.fromEntries(Object.keys(native.blocks.defenses.by_entity['17']).map((k) => [k, 0]));
        const withBoons = (generation: Record<string, number>) => ({
            ...ei,
            native: {
                ...native,
                entities: [...native.entities, idle],
                blocks: {
                    ...native.blocks,
                    defenses: { by_entity: { ...native.blocks.defenses.by_entity, 9999: zeroDefenses } },
                    boons: { ...native.blocks.boons, by_entity: { ...native.blocks.boons.by_entity, 9999: { 1122: { generation } } } },
                },
            },
        });
        expect(getFightSquadCount(withBoons({ self_pct: 40, group_pct: 0, squad_pct: 0 }))).toBe(37);
        expect(getFightSquadCount(withBoons({ self_pct: 40, group_pct: 5, squad_pct: 1 }))).toBe(38);
    });

    it('friendly players without an account are one each, even when they share a rank-title name — corpus fix', () => {
        const pug = (id: number) => ({ id, instid: id, account: null, character: 'Gold Invader', role: 'friendly_player', elite_spec: 'Scrapper' });
        const base = getFightFriendlyCount(details());
        const withPugs = { ...ei, native: { ...native, entities: [...native.entities, pug(9001), pug(9002)] } };
        expect(getFightFriendlyCount(withPugs)).toBe(base + 2);
    });

    function details() { return { ...ei, native }; }
});

const commanderRow = (details: any, ingest = ingestLogCommanderStats) => {
    const map = new Map<string, any>();
    ingest({ filePath: 'anon.zevtc', status: 'success', details }, 0, map);
    return [...map.values()][0];
};

describe('unit 8b oracle — commander stats', () => {
    const { ei, native } = shimmedOracleFixture();
    const next = commanderRow({ ...ei, native });
    const prev = commanderRow(ei, ingestLogCommanderStatsEi as any);

    it('matches the frozen EI commander entry on every field, fight row included', () => {
        expect(next).toEqual(prev);
    });

    it('is not vacuous', () => {
        expect(next.account).toBe(prev.account);
        expect(next.fights).toBe(1);
        expect(next.incomingSkillMap.size).toBeGreaterThan(10);
        expect(next.incomingBoonMap.size).toBeGreaterThan(5);
        expect(next.boonEntriesSeen).toBeGreaterThan(5);
        const fight = next.fightRows[0];
        expect(fight.incomingDamageBuckets5s.some((v: number) => v > 0)).toBe(true);
        expect(fight.incomingBoonUptimes.some((r: any) => r.buckets5s.length > 0)).toBe(true);
        expect(fight.timeToFirstEnemyDownMs).not.toBeNull();
        expect([fight.squadCount, fight.enemyCount, fight.kills, fight.downs]).toEqual([37, 32, 6, 9]);
    });
});

describe('unit 8b sentinels — commander stats', () => {
    const { ei, native } = shimmedOracleFixture();
    const withBlocks = (blocks: any) => ({ ...ei, native: { ...native, blocks } });

    it('no position tracks: enemy down/death timing is unknown (null), not zero', () => {
        const { tracks: _t, ...replay } = native.blocks.replay;
        const row = commanderRow(withBlocks({ ...native.blocks, replay }));
        const fight = row.fightRows[0];
        expect([fight.timeToFirstEnemyDownMs, fight.timeToFirstEnemyDeathMs, fight.hadEarlyDown, fight.wasStalledPush]).toEqual([null, null, null, null]);
        expect(fight.kills).toBe(6);
    });

    it('no boons block: no boon entries and a flat zero boon line, though EI buffUptimes is still there', () => {
        const { boons: _b, ...blocks } = native.blocks;
        const row = commanderRow(withBlocks(blocks));
        expect([row.boonEntriesSeen, row.incomingBoonMap.size]).toEqual([0, 0]);
        expect(row.fightRows[0].incomingBoonBuckets5s.every((v: number) => v === 0)).toBe(true);
    });

    it('no tagged squad entity: no commander row, even if EI still flags hasCommanderTag', () => {
        const entities = native.entities.map((e: any) => {
            const { commander: _c, ...rest } = e;
            return rest;
        });
        expect(ei.players.some((p: any) => p.hasCommanderTag)).toBe(true);
        expect(commanderRow({ ...ei, native: { ...native, entities } })).toBeUndefined();
    });
});

describe('unit 8b oracle — incremental aggregation slices', () => {
    const { ei, native } = shimmedOracleFixture();
    const log = { filePath: 'anon.zevtc', status: 'success', details: { ...ei, native } };
    const agg = new IncrementalAggregator({ omitReplay: true } as any);
    agg.ingestLog(log);
    const frame: any = agg.exportFrameState();

    it('incoming damage per second equals EI (damageTaken1S scaled to defenses damageTaken)', () => {
        const prev = processIncomingDamagePerSecondEi({ ...log, details: ei }, 0);
        expect(frame.incomingDamageEntries[0]).toEqual(prev);
        expect(prev.total).toBeGreaterThan(0);
        expect(prev.perSecond.length).toBeGreaterThan(40);
    });

    it('squad composition equals EI (party = subgroup, class = elite spec)', () => {
        const prev = processSquadCompEi({ ...log, details: ei }, 0);
        expect(frame.squadCompEntries[0]).toEqual(prev);
        const classes = prev.result.parties.flatMap((party: any) => Object.keys(party.classCounts));
        expect(classes).toContain('Amalgam');
        expect(classes).not.toContain('Engineer');
    });

    it('replay DPS samples and damage spikes equal EI damage1S', () => {
        const payload: any = buildReplayFightPayload(log, 0);
        expect(payload.dpsSamples).toEqual(computeSquadDpsSamplesEi(ei));
        expect(ALLOWLIST['replay.spikeOrder']).toBeDefined();
        const byTimeKey = (rows: any[]) => [...rows].sort((a, b) => a.timeMs - b.timeMs || a.memberKey.localeCompare(b.memberKey));
        expect(payload.damageSpikeEvents).toEqual(byTimeKey(computeDamageSpikeEventsEi(ei)));
        expect(payload.damageSpikeEvents.length).toBeGreaterThan(3);
        expect(payload.dpsSamples.length).toBeGreaterThan(40);
    });
});

describe('unit 8b oracle — damage-modifier catalog', () => {
    const { ei, native } = shimmedOracleFixture();
    const agg = new IncrementalAggregator({ omitReplay: true } as any);
    agg.ingestLog({ filePath: 'anon.zevtc', status: 'success', details: { ...ei, native } });
    const frame: any = agg.exportFrameState();

    it('the merged modifier map equals EI damageModMap on name, icon, description and direction (59 mods)', () => {
        const eiMap = Object.fromEntries(Object.entries<any>(ei.damageModMap).map(([k, v]) => [k, {
            name: v.name ?? '', icon: v.icon ?? '', description: v.description ?? '', incoming: v.incoming ?? false,
        }]));
        expect(frame.mergedDamageModMap).toEqual(eiMap);
        expect(Object.keys(eiMap)).toHaveLength(59);
    });

    it('the personal-modifier keys equal EI personalDamageMods', () => {
        const eiKeys = new Set<string>();
        for (const ids of Object.values<any>(ei.personalDamageMods)) for (const id of ids) eiKeys.add(`d${id}`);
        expect([...frame.personalDamageModKeys].sort()).toEqual([...eiKeys].sort());
        expect(eiKeys.size).toBeGreaterThan(10);
    });

    it('sentinel: no catalog and no classification -> empty map and no personal keys (unclassified), though EI still has them', () => {
        const { damage_mods: _c, ...catalogs } = native.catalogs;
        const { damage_mods: _b, ...blocks } = native.blocks;
        const a = new IncrementalAggregator({ omitReplay: true } as any);
        a.ingestLog({ filePath: 'anon.zevtc', status: 'success', details: { ...ei, native: { ...native, catalogs, blocks } } });
        const f: any = a.exportFrameState();
        expect(f.mergedDamageModMap).toEqual({});
        expect(f.personalDamageModKeys.size).toBe(0);
    });
});

describe('unit 8b sentinels — incremental aggregation slices', () => {
    const { ei, native } = shimmedOracleFixture();

    it('no series block: no incoming-damage curve and no DPS samples, though EI damageTaken1S/damage1S are still there', () => {
        const { series: _s, ...blocks } = native.blocks;
        const details = { ...ei, native: { ...native, blocks } };
        const agg = new IncrementalAggregator({ omitReplay: true } as any);
        agg.ingestLog({ filePath: 'anon.zevtc', status: 'success', details });
        const entry = (agg.exportFrameState() as any).incomingDamageEntries[0];
        expect(entry.perSecond).toEqual([]);
        expect(entry.total).toBeGreaterThan(0);
        const payload: any = buildReplayFightPayload({ filePath: 'anon.zevtc', details }, 0);
        expect(payload.dpsSamples).toEqual([]);
        expect(payload.damageSpikeEvents).toEqual([]);
    });
});

describe('unit 8b — the detailed-roster gate and the boon-table projection', () => {
    const { ei, native } = shimmedOracleFixture();

    it('a log is detailed when it carries a native squad roster', () => {
        expect(logHasDetailedRoster({ details: { ...ei, native } })).toBe(true);
    });

    it('sentinel: an EI-only log (players but no native) is NOT detailed — it is kept as a timeline placeholder', () => {
        const { native: _n, ...eiOnly } = { ...ei, native };
        expect(eiOnly.players.length).toBeGreaterThan(0);
        expect(logHasDetailedRoster({ details: eiOnly })).toBe(false);
        const agg = new IncrementalAggregator({ omitReplay: true } as any);
        agg.ingestLog({ filePath: 'ei-only.zevtc', status: 'success', details: { ...eiOnly, success: true } });
        const frame: any = agg.exportFrameState();
        expect(frame.timelineEntries).toHaveLength(1);
        expect(frame.boonTableLogs).toHaveLength(0);
    });

    it('the boon-table projection carries native slices only, no EI players or buffMap', () => {
        const agg = new IncrementalAggregator({ omitReplay: true } as any);
        agg.ingestLog({ filePath: 'anon.zevtc', status: 'success', details: { ...ei, native } });
        const stored = (agg.exportFrameState() as any).boonTableLogs[0].details;
        expect(stored.players).toBeUndefined();
        expect(stored.buffMap).toBeUndefined();
        expect(Object.keys(stored.native.blocks.boons.by_entity).length).toBeGreaterThan(30);
    });
});
