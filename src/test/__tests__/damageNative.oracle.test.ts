/**
 * Damage oracle — EI damage shapes vs native blocks.
 *
 * Unit 4 is close to a like-for-like port: the same quantities, read from a
 * container that states them directly instead of one that had to be guessed
 * at. So most assertions here are equalities, and the interesting ones are
 * the two invariants a hand-built fixture cannot pin:
 *
 *   - the `indirect` join, because `per_target.by_skill` does not carry the
 *     flag and a broken join is silent: condition ticks would simply appear
 *     in the strike tables looking like damage
 *   - the cumulative-series decode, because a mis-decoded RLE run produces
 *     plausible-but-wrong per-second numbers rather than an error
 */
import { describe, expect, it } from 'vitest';
import { oracleFixture, expectEqualOrAllowlisted, type DivergenceAllowlist } from '../axilogOracle';
import { computeAllDamageData } from '../../renderer/stats/computeAllDamageData';
import { computeSpikeDamageData } from '../../renderer/stats/computeSpikeDamageData';
import { computeIncomingStrikeDamageData } from '../../renderer/stats/computeIncomingStrikeDamageData';
import { getEntitySkillRows } from '@axiapps/bridge-metrics';

const CONDITIONS = ['Bleeding', 'Burning', 'Confusion', 'Torment', 'Poison'];

const ALLOWLIST: DivergenceAllowlist = {};

describe('damage oracle — EI shapes vs native blocks', () => {
    const { ei, native } = oracleFixture();
    const details = { ...ei, native } as any;
    const log = { filePath: 'fixture', details };

    const data = computeAllDamageData([log]);
    const squad = native.entities.filter((e: any) => e.role === 'squad');
    const eiPlayer = (account: string) => ei.players.find((p: any) => p.account === account && !p.notInSquad);

    it('totals the same squad damage as EI', () => {
        const eiTotal = ei.players
            .filter((p: any) => !p.notInSquad)
            .reduce((s: number, p: any) => s + Number(p?.dpsAll?.[0]?.damage ?? 0), 0);
        expectEqualOrAllowlisted('squadTotalDamage', eiTotal, data.fights[0].totalDamage, ALLOWLIST);
    });

    it('agrees with the native damage block, which is the arbiter', () => {
        // If our per-entity sum disagreed with axilog's own by_entity totals,
        // the roster filter would be wrong, not the arithmetic.
        const nativeTotal = squad.reduce(
            (s: number, e: any) => s + Number(native.blocks.damage.by_entity[String(e.id)]?.total ?? 0), 0,
        );
        expect(data.fights[0].totalDamage).toBe(nativeTotal);
        expect(data.fights[0].totalDamage).toBeGreaterThan(0);
    });

    it('keeps one row per squad member', () => {
        expect(data.fights[0].players).toHaveLength(squad.length);
    });

    it('excludes condition damage from strike skill rows', () => {
        // The join this unit's correctness rests on: per_target.by_skill carries
        // no `indirect`, so a broken join shows up as Bleeding/Burning here.
        const names = data.fights[0].players.flatMap((p) => p.skillRows.map((r) => r.skillName));
        expect(names.length).toBeGreaterThan(0);
        for (const cond of CONDITIONS) expect(names).not.toContain(cond);

        // And the flag is really present on this fixture, so the assertion
        // above is not passing vacuously against an empty by_skill.
        const withOutcomes = Object.values<any>(native.blocks.damage.by_entity)
            .flatMap((e: any) => Object.values<any>(e.by_skill ?? {}))
            .filter((s: any) => s?.outcomes?.indirect === true);
        expect(withOutcomes.length).toBeGreaterThan(0);
    });

    it('decodes each member series to EI targetDamage1S, enemy players only', () => {
        // Cumulative RLE: a short run padded with zeros instead of the last
        // value would pass every shape check and fail exactly here. The
        // reference is EI's `targetDamage1S` summed over targets, which the
        // pre-native path bucketed; it never covered NPCs, so neither do the
        // buckets (they no longer sum to the block total, which includes them).
        let differsFromTotal = 0;
        for (const player of data.fights[0].players) {
            const ei1s = eiPlayer(player.account).targetDamage1S.map((t: any) => t[0]);
            const len = Math.max(0, ...ei1s.map((s: number[]) => s.length));
            const cumulative = Array.from({ length: len }, (_, i) =>
                ei1s.reduce((sum: number, s: number[]) => sum + Number(s[i] ?? 0), 0));
            const perSecond = cumulative.map((v, i) => Math.max(0, v - (i > 0 ? cumulative[i - 1] : 0)));
            const expected = Array.from({ length: player.buckets5s.length }, (_, b) =>
                perSecond.slice(b * 5, b * 5 + 5).reduce((sum, v) => sum + v, 0));
            expect(player.buckets5s).toEqual(expected);
            if (player.buckets5s.reduce((sum, v) => sum + v, 0) !== player.totalDamage) differsFromTotal += 1;
        }
        // Not vacuous: on this fixture NPC damage is real for most members.
        expect(differsFromTotal).toBeGreaterThan(0);
    });

    it('per-target skill rows equal EI targetDamageDist per skill (enemy players only)', () => {
        // Native per_target keys every entity hit, NPCs included (298 of the
        // squad's 1,042 rows here); EI's targetDamageDist covered only enemy
        // players. Unfiltered, only 165 of 383 per-skill sums matched.
        let compared = 0;
        let npcRows = 0;
        const roleOf = new Map(native.entities.map((e: any) => [String(e.id), e.role]));
        for (const entity of squad) {
            const expected = new Map<number, number>();
            eiPlayer(entity.account).targetDamageDist.forEach((target: any) => target[0]
                .forEach((r: any) => expected.set(r.id, (expected.get(r.id) ?? 0) + r.totalDamage)));
            const actual = new Map(getEntitySkillRows(details, entity.id, { perTarget: true })
                .map((r) => [r.skillId, r.damage]));
            expect(actual).toEqual(expected);
            compared += expected.size;
            npcRows += Object.keys(native.blocks.damage.by_entity[String(entity.id)]?.per_target ?? {})
                .filter((id) => roleOf.get(id) === 'npc').length;
        }
        expect(compared).toBe(383);
        expect(npcRows).toBe(298);
    });

    it('all-damage drilldown strike rows total EI targetDamageDist', () => {
        // The pre-native drilldown summed targetDamageDist minus indirect rows.
        // axilog's EI targetDamageDist rows carry no `indirectDamage` (the
        // same gap as native per_target), so the flag comes from the player's
        // totalDamageDist, as the native join takes it from `by_skill`.
        for (const player of data.fights[0].players) {
            const ei = eiPlayer(player.account);
            const indirect = new Set(ei.totalDamageDist[0].filter((r: any) => r.indirectDamage).map((r: any) => r.id));
            const expected = ei.targetDamageDist
                .flatMap((target: any) => target[0])
                .filter((r: any) => !indirect.has(r.id))
                .reduce((sum: number, r: any) => sum + r.totalDamage, 0);
            expect(player.skillRows.reduce((sum, r) => sum + r.damage, 0)).toBe(expected);
        }
    });

    it('spike damage reads the same enemy-player-only per-target data', () => {
        // Buckets come from the same curated per-target series as all-damage.
        const spike = computeSpikeDamageData([log]);
        for (const player of data.fights[0].players) {
            expect(spike.fights[0].values[player.key].buckets5s).toEqual(player.buckets5s);
        }
        // On a detailed WvW log the supplement is off, so spike skill rows
        // are exactly the curated per-target rows: no NPC damage, and no
        // fallback to by_skill for a member whose targets were all NPCs.
        const detailed = computeSpikeDamageData([{ ...log, details: { ...details, detailedWvW: true } }]);
        for (const player of data.fights[0].players) {
            const rows = detailed.fights[0].values[player.key].skillRows ?? [];
            expect(rows.length).toBeLessThan(50);
            // Spike keeps same-name ids (cast id, hit id) as separate rows;
            // all-damage folds them, so fold here too.
            const byName = new Map<string, number>();
            for (const r of rows) byName.set(r.skillName, (byName.get(r.skillName) ?? 0) + r.damage);
            expect(byName).toEqual(new Map(player.skillRows.map((r) => [r.skillName, r.damage])));
        }
    });

    it('reads no EI damage payload anywhere in the damage path', () => {
        // The only proof nothing fell back: strip EI's damage fields entirely
        // and every number must be unchanged.
        const stripped = {
            ...log,
            details: {
                ...details,
                players: ei.players.map((p: any) => ({
                    ...p,
                    damage1S: undefined,
                    targetDamage1S: undefined,
                    targetPowerDamage1S: undefined,
                    powerDamageTaken1S: undefined,
                    targetDamageDist: undefined,
                    totalDamageDist: undefined,
                    dpsAll: undefined,
                })),
                targets: undefined,
                skillMap: undefined,
                buffMap: undefined,
            },
        };
        expect(computeAllDamageData([stripped])).toEqual(data);
        expect(computeSpikeDamageData([stripped])).toEqual(computeSpikeDamageData([log]));
        expect(computeIncomingStrikeDamageData([stripped]))
            .toEqual(computeIncomingStrikeDamageData([log]));
    });

    it('keeps spike peaks bounded by the damage they came from', () => {
        const spike = computeSpikeDamageData([log]);
        expect(spike.players).toHaveLength(squad.length);
        for (const player of spike.players) {
            // A single hit cannot exceed a 1s window, which cannot exceed 5s.
            expect(player.peakHit).toBeLessThanOrEqual(player.peak1s || player.peakHit);
            expect(player.peak1s).toBeLessThanOrEqual(player.peak5s);
            expect(player.peak5s).toBeLessThanOrEqual(player.peak30s);
        }
        expect(spike.players[0].peakHit).toBeGreaterThan(0);
        expect(spike.players[0].peakSkillName).not.toBe('Unknown Skill');
    });

    it('buckets incoming strike damage by enemy elite spec', () => {
        const incoming = computeIncomingStrikeDamageData([log]);
        // Elite spec where there is one, base profession where there is not:
        // 13 of this fixture's 32 enemies carry an `elite_spec`, and the core
        // ones must land in their own bucket rather than share an empty-string
        // one, which is why this counts resolved labels and not raw specs.
        const enemies = native.entities.filter((e: any) => e.role === 'enemy_player');
        const labels = new Set(enemies.map((e: any) => e.elite_spec || e.profession));
        expect(labels.size).toBe(15);
        expect(incoming.players.length).toBeGreaterThan(0);
        expect(incoming.players.length).toBeLessThanOrEqual(labels.size);
        // Enemies carry no `outcomes` in native, so nothing is filtered from
        // their rows -- but the skill names must still resolve from the catalog.
        const names = incoming.fights[0].values[incoming.players[0].key].skillRows ?? [];
        expect(names.length).toBeGreaterThan(0);
        expect(names.every((r) => !/^Skill \d+$/.test(r.skillName))).toBe(true);
    });
});
