/**
 * Unit 11b oracle. The fight-level renderer stats built from the native report
 * vs their frozen pre-migration EI copies (src/test/legacy/), on the committed
 * fixture parsed both ways (shimmed EI, as the app displays it):
 * incoming skills by player, the CC/strip timeline, stab performance,
 * tag-distance deaths and the fight breakdown row.
 *
 * Both sides are computed by src/test/unit11bFightStats.ts.
 */
import { describe, expect, it } from 'vitest';
import { type DivergenceAllowlist } from '../axilogOracle';
import { shimmedOracleFixture } from '../shimmedOracle';
import { computeAll } from '../unit11bFightStats';
import { countAllyRevives } from '@axiapps/bridge-metrics';

export const ALLOWLIST: DivergenceAllowlist = {
    'breakdown.alliesRevived': {
        reason: 'Owner decision (follow-up 18): Allies Revived counts revives, downed squad members picked back up by '
            + 'another player (hand or revive skill) as the Revives page attributes them. EI\'s value was '
            + '`statsAll[0].saved`, the aftercast-save count (37 members on the fixture), not a revive count. '
            + 'Asserted: equals countAllyRevives (1 on the fixture).',
    },
};

describe('unit 11b oracle — fight-level renderer stats', () => {
    const { ei } = shimmedOracleFixture();
    const r = computeAll(ei);

    it('is not vacuous', () => {
        expect(r.incoming.next.players.length).toBeGreaterThan(30);
        expect(Object.values(r.incoming.next.players[0].skills).length).toBeGreaterThan(0);
        expect(Object.keys(r.control.next.fights[0].players).length).toBeGreaterThan(0);
        expect(Object.keys(r.stab.next[0].players).length).toBeGreaterThan(30);
        expect(r.breakdown.next.totalBoonsApplied).toBeGreaterThan(0);
        expect(r.breakdown.next.teamBreakdown.length).toBeGreaterThan(0);
    });

    it('incoming skills by player: ingest (players in any order) and finalized result equal EI', () => {
        // The ingest lists players in roster order (EI agent order vs native
        // entity order); nothing reads that order — finalize sorts.
        const byAccount = (i: any) => ({ ...i, players: [...i.players].sort((a: any, b: any) => a.account.localeCompare(b.account)) });
        expect(byAccount(r.incoming.next)).toEqual(byAccount(r.incoming.prev));
        expect(r.incomingFinal.next).toEqual(r.incomingFinal.prev);
    });

    it('CC/strip timeline equals EI', () => {
        expect(r.control.next).toEqual(r.control.prev);
    });

    it('stab performance equals EI', () => {
        expect(r.stab.next).toEqual(r.stab.prev);
    });

    it('tag-distance deaths equal EI', () => {
        expect(r.tagDeaths.next).toEqual(r.tagDeaths.prev);
    });

    it('the fight breakdown row equals EI', () => {
        const { alliesRevived, ...next } = r.breakdown.next as any;
        const { alliesRevived: _eiSaved, ...prev } = r.breakdown.prev as any;
        expect(next).toEqual(prev);
        expect(ALLOWLIST['breakdown.alliesRevived']).toBeDefined();
        expect(alliesRevived).toBe(countAllyRevives(ei));
    });
});

describe('unit 11b sentinels — fight-level renderer stats', () => {
    const { ei, native } = shimmedOracleFixture();
    const withoutBlock = (block: string) => {
        const { [block]: _omitted, ...blocks } = native.blocks;
        return { ...ei, native: { ...native, blocks } };
    };

    it('an EI-only details object (no native) yields no rows, though EI players are there', () => {
        const { native: _n, ...eiOnly } = ei;
        const r = computeAll(eiOnly);
        expect(r.incoming.next.players).toEqual([]);
        expect(r.control.next.fights).toEqual([]);
        expect(r.stab.next).toEqual([]);
        expect(r.breakdown.next.totalOutgoingDamage).toBe(0);
        expect(r.breakdown.next.squadCount).toBe(0);
        // The EI copies still read the EI rows.
        expect(r.incoming.prev.players.length).toBeGreaterThan(0);
        expect(r.breakdown.prev.totalOutgoingDamage).toBeGreaterThan(0);
    });

    it('no blocks.damage: no incoming skill damage and no breakdown damage totals, though EI totalDamageTaken is there', () => {
        const r = computeAll(withoutBlock('damage'));
        expect(r.incoming.next.players.every((p: any) => Object.keys(p.skills).length === 0)).toBe(true);
        expect(r.breakdown.next.totalOutgoingDamage).toBe(0);
        expect(r.breakdown.next.totalIncomingDamage).toBe(0);
    });

    it('no blocks.series: stab performance incoming damage is all zero, though EI damageTaken1S is there', () => {
        const r = computeAll(withoutBlock('series'));
        expect(r.stab.next[0].incomingDamage.every((v: number) => v === 0)).toBe(true);
        expect(r.stab.prev[0].incomingDamage.some((v: number) => v > 0)).toBe(true);
    });

    it('no blocks.boons: no boon applications, though EI boonsStates is there', () => {
        const r = computeAll(withoutBlock('boons'));
        expect(r.breakdown.next.totalBoonsApplied).toBe(0);
        expect(r.breakdown.prev.totalBoonsApplied).toBeGreaterThan(0);
    });

    it('profession trap: professions are elite specs, never base professions', () => {
        const r = computeAll(ei);
        const bases = new Set(['Guardian', 'Warrior', 'Engineer', 'Ranger', 'Thief', 'Elementalist', 'Mesmer', 'Necromancer', 'Revenant']);
        const controlProfessions = Object.values<any>(r.control.next.fights[0].players).map((p) => p.profession);
        expect(controlProfessions.length).toBeGreaterThan(0);
        expect(controlProfessions.some((p) => bases.has(p))).toBe(false);
        expect(r.incoming.next.players.some((p: any) => bases.has(p.profession))).toBe(false);
        expect(Object.keys(r.breakdown.next.squadClassCountsFight).some((p) => bases.has(p))).toBe(false);
    });

    it('labels come from the native encounter: dropping EI fightName changes nothing', () => {
        const { fightName: _f, ...noFightName } = ei;
        const r = computeAll(noFightName);
        const base = computeAll(ei);
        expect(r.control.next.fights[0].label).toBe(base.control.next.fights[0].label);
        expect(r.breakdown.next.fullLabel).toBe(base.breakdown.next.fullLabel);
        expect(r.tagDeaths.next.fullLabel).toBe(base.tagDeaths.next.fullLabel);
    });
});
