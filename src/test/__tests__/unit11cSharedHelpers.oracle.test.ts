/**
 * Unit 11c oracle. The shared helpers built from the native report vs their
 * frozen pre-migration EI copies (src/test/legacy/), on the committed fixture
 * parsed both ways (shimmed EI, as the app displays it): the Commander view
 * (`computeCommanderFightData`), the replay map's member data
 * (`buildMovementData`), squad guild detection (`extractSquadGuilds`) and the
 * boon-source skill names (`collectBoonSourceSkills`). Both sides are computed
 * by src/test/unit11cSharedHelpers.ts.
 */
import { describe, expect, it } from 'vitest';
import { type DivergenceAllowlist } from '../axilogOracle';
import { shimmedOracleFixture } from '../shimmedOracle';
import { computeAll } from '../unit11cSharedHelpers';
import { extractSquadGuilds } from '../../shared/squadGuilds';
import { computeCommanderFightData } from '../../shared/commanderMetrics';
import { buildMovementData } from '../../shared/movementData';
import { collectBoonSourceSkills } from '../../../packages/bridge-metrics/src/nativeBoons';
import { TRACKED_REPLAY_STATE_IDS } from '../../shared/replayBuffs';
import { KNOWN_PROFESSIONS } from '../../shared/commanderMetrics/shared';
import { getEntityProfession } from '../../../packages/bridge-metrics/src/nativeRoster';
import { extractSquadGuilds as extractSquadGuildsEi } from '../legacy/squadGuildsEi';

export const ALLOWLIST: DivergenceAllowlist = {
    'commander.matchup.enemyComp': {
        reason: 'Native is right. The Commander view read each enemy\'s class off the first word of its EI target '
            + 'name ("Tempest pl-2421"). axilog\'s EI output does not name enemy targets that way, so every enemy '
            + 'scraped as "Unknown" (32 of 32 on the fixture). Native reads the enemy entity\'s elite spec, so the '
            + 'enemy composition shows real classes. Asserted: native counts sum to the same enemy total, every '
            + 'native class is a known profession, and nothing else in the Commander view differs.',
    },
};

const withoutEnemyComp = (d: any) => ({ ...d, matchup: { ...d.matchup, enemyComp: undefined } });

describe('unit 11c oracle — shared helpers', () => {
    const { ei } = shimmedOracleFixture();
    const r = computeAll(ei);
    const precise = computeAll(ei, { precise: true });

    it('is not vacuous', () => {
        expect(r.commander.next.matchup.squadCount).toBeGreaterThan(30);
        expect(r.commander.next.series.stabUptime.some((v: number) => v > 0)).toBe(true);
        expect(r.commander.next.series.incomingDps.some((v: number) => v > 0)).toBe(true);
        expect(r.commander.next.survival.downs).toBeGreaterThan(0);
        expect(r.movement.next!.members.some((m: any) => m.skillCasts?.length && m.boonStates && m.healthPercents?.length)).toBe(true);
        // The anonymized fixture carries no guild ids (both sides: none); the
        // guild path is covered by the sentinels below and the corpus.
        expect(r.guilds.prev).toBeUndefined();
        // No `sources` rows on the fixture's boons (axilog < 1.18 carry): both
        // sides empty; covered by the corpus.
        expect(r.boonSources.prev).toEqual({});
    });

    it('the Commander view equals EI, except the allowlisted enemy composition', () => {
        expect(withoutEnemyComp(r.commander.next)).toEqual(withoutEnemyComp(r.commander.prev));
    });

    it('allowlisted commander.matchup.enemyComp: same total, known classes, EI had only "Unknown"', () => {
        expect(ALLOWLIST['commander.matchup.enemyComp']).toBeDefined();
        const sum = (comp: any[]) => comp.reduce((s, e) => s + e.count, 0);
        expect(sum(r.commander.next.matchup.enemyComp)).toBe(sum(r.commander.prev.matchup.enemyComp));
        expect(r.commander.prev.matchup.enemyComp.map((e: any) => e.profession)).toEqual(['Unknown']);
        expect(r.commander.next.matchup.enemyComp.some((e: any) => e.profession === 'Unknown')).toBe(false);
    });

    it('the replay map member data equals EI (rounded and precise)', () => {
        expect(r.movement.next).toEqual(r.movement.prev);
        expect(precise.movement.next).toEqual(precise.movement.prev);
    });

    it('squad guilds and boon-source skill names equal EI', () => {
        expect(r.guilds.next).toEqual(r.guilds.prev);
        expect(r.boonSources.next).toEqual(r.boonSources.prev);
    });
});

describe('unit 11c sentinels — shared helpers', () => {
    const { ei, native } = shimmedOracleFixture();
    const withoutBlock = (block: string) => {
        const { [block]: _omitted, ...blocks } = native.blocks;
        return { ...ei, native: { ...native, blocks } };
    };

    it('no blocks.boons: no Stability uptime and no replay boon states, though EI buffUptimes is there', () => {
        const r = computeAll(withoutBlock('boons'));
        expect(r.commander.next.series.stabUptime.every((v: number) => v === 0)).toBe(true);
        expect(r.commander.prev.series.stabUptime.some((v: number) => v > 0)).toBe(true);
        expect(r.movement.next!.members.every((m: any) => m.boonStates === undefined)).toBe(true);
        expect(Object.keys(r.boonSources.next)).toEqual([]);
    });

    it('no blocks.series: no incoming DPS, healing or health, though EI damageTaken1S / healthPercents are there', () => {
        const r = computeAll(withoutBlock('series'));
        expect(r.commander.next.series.incomingDps.every((v: number) => v === 0)).toBe(true);
        expect(r.commander.next.engage.squadHpAtEngage).toBe(1);
        expect(r.movement.next!.members.every((m: any) => m.healthPercents === undefined && m.damageTaken1SPerSec === undefined)).toBe(true);
        expect(r.commander.prev.series.incomingDps.some((v: number) => v > 0)).toBe(true);
    });

    it('no blocks.rotation: no key cooldowns and no replay casts, though EI rotation is there', () => {
        const r = computeAll(withoutBlock('rotation'));
        expect(r.commander.next.engage.keyCdsUsed0to10s).toBe(0);
        expect(r.movement.next!.members.every((m: any) => m.skillCasts === undefined)).toBe(true);
    });

    it('no blocks.replay rows: no downs or deaths, though EI combatReplayData is there', () => {
        const replay = { ...native.blocks.replay, by_entity: {} };
        const r = computeAll({ ...ei, native: { ...native, blocks: { ...native.blocks, replay } } });
        expect(r.commander.next.survival.downs).toBe(0);
        expect(r.commander.prev.survival.downs).toBeGreaterThan(0);
    });

    it('profession trap: deaths and enemy classes carry the elite spec, not the base profession', () => {
        // The fixture squad never died: give one member a death, on both sides.
        const victim = native.entities.find((e: any) => e.role === 'squad');
        const player = ei.players.find((p: any) => p.instanceID === victim.instid);
        const byEntity = { ...native.blocks.replay.by_entity, [victim.id]: { ...native.blocks.replay.by_entity[victim.id], dead: [[20000, 30000]] } };
        const killed = {
            ...ei,
            players: ei.players.map((p: any) => (p === player ? { ...p, combatReplayData: { ...p.combatReplayData, dead: [[20000, 30000]] } } : p)),
            native: { ...native, blocks: { ...native.blocks, replay: { ...native.blocks.replay, by_entity: byEntity } } },
        };
        const r = computeAll(killed);
        expect(r.commander.next.series.deathsTimeline.length).toBe(1);
        expect(r.commander.next.series.deathsTimeline).toEqual(r.commander.prev.series.deathsTimeline);
        expect(r.commander.next.series.deathsTimeline[0].profession).toBe(victim.elite_spec);
        // Enemy classes are each enemy's `getEntityProfession`: the elite spec, or
        // the base profession for a core build (no elite spec).
        const specs = new Map<string, number>();
        for (const e of native.entities.filter((x: any) => x.role === 'enemy_player')) {
            const profession = getEntityProfession(e);
            const spec = KNOWN_PROFESSIONS.has(profession) ? profession : 'Unknown';
            specs.set(spec, (specs.get(spec) ?? 0) + 1);
        }
        expect(Object.fromEntries(r.commander.next.matchup.enemyComp.map((e: any) => [e.profession, e.count]))).toEqual(Object.fromEntries(specs));
    });

    const GUILD_A = '11111111-AAAA-4AAA-8AAA-111111111111';
    const GUILD_B = '22222222-BBBB-4BBB-8BBB-222222222222';
    const withGuilds = () => {
        const squad = native.entities.filter((e: any) => e.role === 'squad');
        const guildOf = (i: number) => (i < 3 ? GUILD_A : i < 5 ? GUILD_B : undefined);
        const byInstid = new Map(squad.map((e: any, i: number) => [e.instid, guildOf(i)]));
        return {
            ...ei,
            players: ei.players.map((p: any) => ({ ...p, guildID: byInstid.get(p.instanceID) })),
            native: { ...native, entities: native.entities.map((e: any) => (e.role === 'squad' ? { ...e, guild_id: byInstid.get(e.instid)?.toLowerCase() } : e)) },
        };
    };

    it('guild detection reads native guild_id, as EI read guildID', () => {
        const d = withGuilds();
        expect(extractSquadGuilds(d)).toEqual([GUILD_A, GUILD_B]);
        expect(extractSquadGuilds(d)).toEqual(extractSquadGuildsEi(d));
        // Native wins: EI guilds alone are not read when there is a native squad.
        expect(extractSquadGuilds({ ...d, native })).toBeUndefined();
    });

    it('guild detection still reads EI players[] for details with no native report (old cache entries; Step N)', () => {
        const { native: _n, ...eiOnly } = withGuilds();
        expect(extractSquadGuilds(eiOnly)).toEqual([GUILD_A, GUILD_B]);
        expect(extractSquadGuilds(eiOnly)).toEqual(extractSquadGuildsEi(eiOnly));
    });

    it('kills still read EI targets (native tracks drop deaths that end in a despawn; follow-up 22), native only as a fallback', () => {
        const enemy = ei.targets.find((t: any) => t.enemyPlayer === true);
        const withEiKill = {
            ...ei,
            targets: ei.targets.map((t: any) => (t === enemy ? { ...t, combatReplayData: { ...(t.combatReplayData ?? {}), dead: [[1000, 2000]] } } : t)),
        };
        const base = computeCommanderFightData(ei).outcome.kills;
        expect(computeCommanderFightData(withEiKill).outcome.kills).toBe(base + ((enemy.combatReplayData?.dead ?? []).length > 0 ? 0 : 1));
        // Without EI targets: the native tracks' dead intervals.
        const { targets: _t, ...noTargets } = ei;
        const tracks = native.blocks.replay.tracks.by_entity;
        const nativeKills = native.entities.filter((e: any) => e.role === 'enemy_player' && (tracks[e.id]?.dead_intervals ?? []).length > 0).length;
        expect(computeCommanderFightData(noTargets).outcome.kills).toBe(nativeKills);
    });

    it('a parse with native but no EI fields: the helpers do not need EI', () => {
        const nativeOnly = { native };
        const full = computeAll(ei);
        expect(computeCommanderFightData(nativeOnly)).toEqual(computeCommanderFightData(ei));
        expect(buildMovementData(nativeOnly, { trackedBuffIds: TRACKED_REPLAY_STATE_IDS })).toEqual(full.movement.next);
        expect(collectBoonSourceSkills(nativeOnly)).toEqual(full.boonSources.next);
    });
});
