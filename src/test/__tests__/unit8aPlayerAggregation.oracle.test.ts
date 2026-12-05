/**
 * Unit 8a oracle. `computePlayerAggregation` (per-player totals now read from
 * native) vs the frozen pre-migration copy over SHIMMED EI, on the committed
 * fixture parsed both ways at one axilog version.
 */
import { describe, expect, it } from 'vitest';
import { type DivergenceAllowlist } from '../axilogOracle';
import { shimmedOracleFixture } from '../shimmedOracle';
import { computePlayerAggregation, NON_DAMAGING_CONDITIONS, getBuffMeta, normalizeConditionLabel } from '@axiapps/bridge-metrics';
import { computePlayerAggregation as computePlayerAggregationEi } from '../legacy/computePlayerAggregationEi';

const ALLOWLIST: DivergenceAllowlist = {
    'playerStats.stab': {
        reason: 'Native is right; same entry as unit 6. EI rounds boon generation to 3 dp and stability is an '
            + 'intensity buff, so the rounding is multiplied by duration x squad size: max |delta| 0.886 s '
            + 'on the fixture (9/37 exact). Bounded at exactly that, not an open tolerance.',
    },
    'playerStats.dps': {
        reason: 'Native is right. EI emits dpsAll[0].dps as an integer; native damage.dps is total / duration '
            + 'unrounded. Math.round(native) equals EI 37/37; |delta| < 0.5 per player per log.',
    },
    'strips.durationUnits': {
        reason: 'Native is right (cutover-report follow-up 8). getPlayerStrips passed EI support[0].boonStripsTime '
            + '(seconds) to resolveDisruptionValue as ms, so the duration method read strips 1000x low and tiered '
            + 'put every strip in the short tier. Native feeds strips_duration_ms. The default count method is '
            + 'unchanged; under duration, strips / supportTotals.boonStrips / offenseTotals.boonStrips are EI x 1000.',
    },
    'offense.criticalRate': {
        reason: 'Native is right. EI statsTargets carries no critableDirectDamageCount (0/37), so the rate guard '
            + 'substituted statsAll\'s whole-fight pair -- every hit including NPCs (224/226 on entity 17). Native '
            + 'per_target.detail carries critable_direct_count, so Critical Rate becomes the enemy-player rate like '
            + 'every other offense column (131/131). Numerator = sum of curated crit_count, weight = sum of curated '
            + 'critable_direct_count; asserted exactly.',
    },
    'incoming.nonDamagingUptime': {
        reason: 'Native is right (absent -> present). axilog\'s EI output never put a condition in squad players\' '
            + 'buffUptimes (0 of 1,343 rows), so incoming non-damaging conditions (Weakness, Cripple, Chill, '
            + 'Immobilize, Vulnerability, ...) had no applicationsFromUptime on any axilog parse, though EI-proper '
            + 'logs had them. blocks.self_effects carries them; the value is asserted exactly against the EI '
            + 'formula (avg stacks for intensity, else uptime %, times active time).',
    },
};

const STAB_BOUND = 0.886;

const opts = { method: 'count' as any, skillDamageSource: 'target', splitPlayersByClass: false };

/**
 * Incoming conditions minus what self_effects adds: the `applicationsFromUptime`
 * field, and entries that exist only because of it (no applications, no
 * damage, no skills — the damage rows unit 5c reads never touched them).
 */
const withoutNonDamaging = (conditions: Record<string, any>) => Object.fromEntries(Object.entries(conditions)
    .map(([name, v]) => [name, Object.fromEntries(Object.entries<any>(v).filter(([f]) => f !== 'applicationsFromUptime'))] as const)
    .filter(([, v]: any) => v.applications || v.damage || Object.keys(v.skills ?? {}).length));
const uptimeNames = (conditions: Record<string, any>) =>
    Object.entries<any>(conditions).filter(([, v]) => v.applicationsFromUptime !== undefined).map(([n]) => n);

/** playerStats keyed, Sets as sorted arrays, with the allowlisted scalars held out. */
const comparable = (stats: Map<string, any>, drop: string[] = []) => Object.fromEntries([...stats].map(([k, v]) => [k, Object.fromEntries(
    Object.entries(v)
        .filter(([f]) => !['stab', 'dps', ...drop].includes(f))
        .map(([f, x]) => [f, x instanceof Set ? [...x].sort() : x])
        .map(([f, x]) => [f, f === 'offenseTotals' || f === 'offenseRateWeights' ? { ...(x as any), criticalRate: undefined } : x])
        .map(([f, x]) => [f, f === 'incomingConditions' ? withoutNonDamaging(x as any) : x]),
)]));

/** `revivesCompleted` is written by the revive derivation (Task 9), not the support row. */
const supportKeys = (s: any) => Object.keys(s.supportTotals).filter((k) => k !== 'revivesCompleted');

const run = (details: any, method = 'count') => computePlayerAggregation({ validLogs: [{ details }], ...opts, method: method as any });
const runEi = (details: any, method = 'count') => computePlayerAggregationEi({ validLogs: [{ details }], ...opts, method: method as any });

describe('unit 8a oracle — per-player totals', () => {
    const { ei, native } = shimmedOracleFixture();
    const next = run({ ...ei, native });
    const prev = runEi(ei);

    it('aggregates the same 37 players', () => {
        expect([...next.playerStats.keys()].sort()).toEqual([...prev.playerStats.keys()].sort());
        expect(next.playerStats.size).toBe(37);
    });

    it('matches EI on every playerStats field except the allowlisted scalars', () => {
        expect(comparable(next.playerStats)).toEqual(comparable(prev.playerStats));
    });

    it('leaves everything outside playerStats and incomingCondiTotals as it was', () => {
        // The unit-7 slices carry their own allowlisted icon differences (unit 7 oracle).
        const strip = ({ playerStats: _a, incomingCondiTotals: _b, playerSkillBreakdownMap: _c, healingBreakdownMap: _d,
            specialBuffAgg: _e, specialBuffMeta: _f, ...rest }: any) => rest;
        expect(strip(next)).toEqual(strip(prev));
    });

    it('is not vacuous: the moved totals are populated', () => {
        const all = [...next.playerStats.values()];
        expect(all.reduce((s, p) => s + p.damage, 0)).toBeGreaterThan(0);
        expect(all.reduce((s, p) => s + p.cleanses, 0)).toBeGreaterThan(0);
        expect(all.reduce((s, p) => s + p.dodges, 0)).toBeGreaterThan(0);
        expect(all.reduce((s, p) => s + p.kills, 0)).toBe(6);
        expect(all.reduce((s, p) => s + p.downs, 0)).toBe(13);
        expect(all.reduce((s, p) => s + Object.keys(p.defenseMinionDamageTaken).length, 0)).toBeGreaterThan(0);
        expect(all.reduce((s, p) => s + Object.keys(p.damageModTotals).length + Object.keys(p.incomingDamageModTotals).length, 0)).toBe(728);
        expect(all.every((p) => Object.keys(p.defenseTotals).length > 0 && Object.keys(p.supportTotals).length > 0)).toBe(true);
    });

    it('stab differs from EI only by the bounded 3-dp rounding (allowlisted)', () => {
        expect(ALLOWLIST['playerStats.stab']).toBeDefined();
        let maxDelta = 0;
        next.playerStats.forEach((s, k) => { maxDelta = Math.max(maxDelta, Math.abs(s.stab - prev.playerStats.get(k)!.stab)); });
        expect(maxDelta).toBeGreaterThan(0);
        expect(maxDelta).toBeLessThanOrEqual(STAB_BOUND);
    });

    it('dps is unrounded: within 0.5 of EI per player, equal after rounding (allowlisted)', () => {
        expect(ALLOWLIST['playerStats.dps']).toBeDefined();
        next.playerStats.forEach((s, k) => {
            const e = prev.playerStats.get(k)!.dps;
            expect(Math.abs(s.dps - e)).toBeLessThan(0.5);
            expect(Math.round(s.dps)).toBe(e);
        });
    });

    it('Critical Rate is the per-target enemy rate (allowlisted)', () => {
        expect(ALLOWLIST['offense.criticalRate']).toBeDefined();
        const ent = new Map(native.entities.map((e: any) => [e.id, e]));
        let differs = 0;
        for (const p of ei.players.filter((x: any) => !x.notInSquad)) {
            const e: any = native.entities.find((x: any) => x.instid === p.instanceID);
            let crit = 0; let critable = 0;
            for (const [t, row] of Object.entries<any>(native.blocks.damage.by_entity[String(e.id)].per_target ?? {})) {
                if ((ent.get(Number(t)) as any)?.role !== 'enemy_player') continue;
                crit += row.detail?.crit_count ?? 0;
                critable += row.detail?.critable_direct_count ?? 0;
            }
            const s = next.playerStats.get(p.account)!;
            expect(s.offenseTotals.criticalRate).toBe(crit);
            expect(s.offenseRateWeights.criticalRate ?? 0).toBe(critable);
            const prevS = prev.playerStats.get(p.account)!;
            expect(prevS.offenseTotals.criticalRate).toBe(p.statsAll[0].criticalRate);
            if (prevS.offenseRateWeights.criticalRate !== s.offenseRateWeights.criticalRate) differs += 1;
        }
        expect(differs).toBeGreaterThan(0);
    });

    it('healing totals are populated by category and res-utility casts', () => {
        const all = [...next.playerStats.values()];
        for (const k of ['healing', 'squadHealing', 'groupHealing', 'selfHealing', 'offSquadHealing', 'barrier', 'squadBarrier', 'downedHealing']) {
            expect([k, all.some((s) => (s.healingTotals[k] ?? 0) > 0)]).toEqual([k, true]);
        }
        expect(all.reduce((n, s) => n + (s.healingTotals.resUtility ?? 0), 0)).toBeGreaterThan(0);
    });

    it('incoming non-damaging conditions gain uptime seconds from self_effects (allowlisted)', () => {
        expect(ALLOWLIST['incoming.nonDamagingUptime']).toBeDefined();
        prev.playerStats.forEach((s) => expect(uptimeNames(s.incomingConditions)).toEqual([]));
        expect(uptimeNames(prev.incomingCondiTotals)).toEqual([]);
        const expected = new Map<string, Record<string, number>>();
        const squadTotals: Record<string, number> = {};
        for (const p of ei.players.filter((x: any) => !x.notInSquad)) {
            const e: any = native.entities.find((x: any) => x.instid === p.instanceID);
            const active = native.blocks.replay.by_entity[String(e.id)].active_ms;
            const out: Record<string, number> = {};
            for (const [id, row] of Object.entries<any>(native.blocks.self_effects.by_entity[String(e.id)] ?? {})) {
                const meta = getBuffMeta({ native }, id)!;
                const name = normalizeConditionLabel(meta.name);
                if (meta.kind !== 'condition' || !NON_DAMAGING_CONDITIONS.has(name) || !(row.uptime_pct > 0)) continue;
                const seconds = ((meta.stacking ? row.avg_stacks : row.uptime_pct / 100) * active) / 1000;
                out[name] = (out[name] ?? 0) + seconds;
                squadTotals[name] = (squadTotals[name] ?? 0) + seconds;
            }
            expected.set(p.account, out);
        }
        let cells = 0;
        next.playerStats.forEach((s, k) => {
            const got = Object.fromEntries(Object.entries<any>(s.incomingConditions)
                .filter(([, v]) => v.applicationsFromUptime !== undefined).map(([n, v]) => [n, v.applicationsFromUptime]));
            expect(Object.keys(got).sort()).toEqual(Object.keys(expected.get(k)!).sort());
            for (const [n, v] of Object.entries(expected.get(k)!)) expect(got[n]).toBeCloseTo(v, 6);
            cells += Object.keys(got).length;
        });
        expect(cells).toBeGreaterThan(0);
        for (const [n, v] of Object.entries(squadTotals)) expect(next.incomingCondiTotals[n].applicationsFromUptime).toBeCloseTo(v, 6);
        expect(withoutNonDamaging(next.incomingCondiTotals)).toEqual(withoutNonDamaging(prev.incomingCondiTotals));
    });

    it('under the duration method, strips are EI x 1000 and nothing else moves (allowlisted)', () => {
        expect(ALLOWLIST['strips.durationUnits']).toBeDefined();
        const n = run({ ...ei, native }, 'duration');
        const p = runEi(ei, 'duration');
        let nonZero = 0;
        n.playerStats.forEach((s, k) => {
            const e = p.playerStats.get(k)!;
            expect(s.strips).toBeCloseTo(e.strips * 1000, 6);
            expect(s.supportTotals.boonStrips).toBeCloseTo(e.supportTotals.boonStrips * 1000, 6);
            expect(s.offenseTotals.boonStrips).toBeCloseTo(e.offenseTotals.boonStrips * 1000, 6);
            if (s.strips > 0) nonZero += 1;
        });
        expect(nonZero).toBeGreaterThan(0);
        const stripless = (stats: Map<string, any>) => {
            const c = comparable(stats, ['strips']);
            for (const v of Object.values<any>(c)) {
                v.supportTotals = { ...v.supportTotals, boonStrips: undefined };
                v.offenseTotals = { ...v.offenseTotals, boonStrips: undefined };
            }
            return c;
        };
        expect(stripless(n.playerStats)).toEqual(stripless(p.playerStats));
    });
});

describe('unit 8a sentinels — per-player totals', () => {
    const { ei, native } = shimmedOracleFixture();
    const withoutBlock = (block: string) => {
        const { [block]: _omitted, ...blocks } = native.blocks;
        return { ...ei, native: { ...native, blocks } };
    };

    it('no defense totals and no defensive counts when blocks.defenses is absent, though EI defenses[0] is still there', () => {
        expect(ei.players.every((p: any) => p.notInSquad || p.defenses?.[0])).toBe(true);
        const r = run(withoutBlock('defenses'));
        r.playerStats.forEach((s) => {
            expect(s.defenseTotals).toEqual({});
            expect([s.dodges, s.downs, s.deaths, s.blocks, s.evades, s.misses, s.invulns]).toEqual([0, 0, 0, 0, 0, 0, 0]);
        });
        // Damage taken is blocks.damage's, not the defenses row's.
        expect([...r.playerStats.values()].some((s) => s.damageTaken > 0)).toBe(true);
    });

    it('no support totals, cleanses, strips or revives when blocks.support is absent', () => {
        const r = run(withoutBlock('support'));
        r.playerStats.forEach((s) => {
            expect(supportKeys(s)).toEqual([]);
            expect([s.cleanses, s.strips, s.revives]).toEqual([0, 0, 0]);
        });
    });

    it('minion damage taken is absent (not zero) when blocks.minions was not carried', () => {
        const r = run(withoutBlock('minions'));
        r.playerStats.forEach((s) => {
            expect(s.defenseMinionDamageTaken).toEqual({});
            expect(s.defenseTotals.minionDamageTaken).toBe(0);
        });
    });

    it('no healing categories when coverage.healing is unsupported, but res-utility casts still count', () => {
        const { healing: _omitted, ...blocks } = native.blocks;
        const r = run({ ...ei, native: { ...native, blocks, coverage: { ...native.coverage, healing: 'unsupported' } } });
        let res = 0;
        r.playerStats.forEach((s) => {
            expect(Object.keys(s.healingTotals).filter((k) => !k.startsWith('resUtility'))).toEqual([]);
            res += s.healingTotals.resUtility ?? 0;
        });
        expect(res).toBeGreaterThan(0);
    });

    it('no res-utility counts when the cast gate never ran', () => {
        const rotation = Object.fromEntries(Object.entries<any>(native.blocks.rotation.by_entity).map(([id, row]) => [id, { aftercast: row.aftercast }]));
        const r = run({ ...ei, native: { ...native, blocks: { ...native.blocks, rotation: { by_entity: rotation } } } });
        r.playerStats.forEach((s) => expect(Object.keys(s.healingTotals).filter((k) => k.startsWith('resUtility'))).toEqual([]));
    });

    it('no per-target offense columns and no damage when blocks.damage is absent', () => {
        const r = run(withoutBlock('damage'));
        r.playerStats.forEach((s) => {
            expect(Object.keys(s.offenseTotals).sort()).toEqual(['boonStrips', 'downContribution']);
            expect(s.offenseRateWeights).toEqual({});
            expect(s.damage).toBe(0);
        });
    });

    it('no damage-modifier totals when blocks.damage_mods was not carried, though EI damageModifiers are present', () => {
        expect(ei.players.some((p: any) => !p.notInSquad && p.damageModifiers?.length)).toBe(true);
        const r = run(withoutBlock('damage_mods'));
        r.playerStats.forEach((s) => {
            expect(s.damageModTotals).toEqual({});
            expect(s.incomingDamageModTotals).toEqual({});
        });
    });

    it('no incoming non-damaging condition rows when blocks.self_effects was not computed', () => {
        const r = run(withoutBlock('self_effects'));
        r.playerStats.forEach((s) => expect(uptimeNames(s.incomingConditions)).toEqual([]));
        expect(uptimeNames(r.incomingCondiTotals)).toEqual([]);
    });

    it('a squad player with no native entity contributes no native-derived totals', () => {
        const victim = ei.players.find((p: any) => !p.notInSquad && p.dpsAll?.[0]?.damage > 0);
        const entities = native.entities.filter((e: any) => e.instid !== victim.instanceID);
        const r = run({ ...ei, native: { ...native, entities } });
        const key = [...r.playerStats.keys()].find((k) => k === victim.account)!;
        const s = r.playerStats.get(key)!;
        expect(s.logsJoined).toBe(1);
        expect([s.damage, s.dps, s.cleanses, s.dodges, s.squadActiveMs, s.healing]).toEqual([0, 0, 0, 0, 0, 0]);
        expect(s.defenseTotals).toEqual({});
        expect(supportKeys(s)).toEqual([]);
    });
});
