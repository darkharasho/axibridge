import { describe, expect, it } from 'vitest';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { DEFAULT_PARSER_SETTINGS } from '../parserSettings';
import { buildNativeCarrySet, CARRIED_PATHS } from '../nativeCarrySet';
import { listConditionApplications, getEntityConditionDamageTakenRows } from '@axiapps/bridge-metrics/nativeConditions';
import { computeOutgoingConditions } from '@axiapps/bridge-metrics/conditionsMetrics';
import { AxilogManager } from '../axilogParser';
import {
    getEntitySkillRows,
    getEntityDamageTotal,
    getEntityDamageSeries,
    getEntityDamageTakenSeries,
    getEntityDownContribution,
    getEntityAbove90Hits,
} from '@axiapps/bridge-metrics/nativeDamage';
import { listBoonIds, getBuffMeta, getEntityBuffUptime } from '@axiapps/bridge-metrics/nativeBoons';
import { squadEntities } from '@axiapps/bridge-metrics/nativeRoster';
import { hasCcTakenEvents, readCcTakenEvents } from '@axiapps/bridge-metrics/nativeSeries';
import {
    getEntityCcApplied,
    getEntityStripsTaken,
    getEntityStrips,
    getEntityStripDownContribution,
} from '@axiapps/bridge-metrics/nativeSupport';
import { getEntityAllyOutput, getEntityHealingSkillRows, getEntityAllyRows } from '@axiapps/bridge-metrics/nativeHealing';
import { getEntityIncomingSkillRows } from '@axiapps/bridge-metrics/nativeDamage';
import { getEntityCasts } from '@axiapps/bridge-metrics/nativeSkills';
import { getEntityHealingBreakdown, getEntitySpecialBuffRows } from '@axiapps/bridge-metrics/nativeSkillBreakdown';
import {
    getEntityMinionDamageTaken,
    getEntityDefenseTotals,
    getEntitySupportTotals,
    getEntityTargetStats,
    getEntityDamageModTotals,
    getEntitySelfEffectRows,
    getDamageModCatalog,
    getPersonalDamageMods,
} from '@axiapps/bridge-metrics/nativePlayerTotals';

const report = () => ({
    axilog: { schema: '1.0', version: '0.3.5' },
    encounter: { map: 'Green Alpine Borderlands', duration_ms: 49285 },
    entities: [{ id: 0, role: 'squad' }],
    coverage: { damage: 'present' },
    catalogs: { skills: { 1: 'x' }, buffs: { 2: 'y' }, minions: { 3: 'z' } },
    blocks: { replay: { tracks: [1, 2, 3] }, damage: { big: true } },
    squad: { members: [], ready_checks: [] },
    revives: [],
});

describe('buildNativeCarrySet', () => {
    it('carries exactly the migrated paths and nothing else', () => {
        const out = buildNativeCarrySet(report())!;
        const topLevel = [...new Set(CARRIED_PATHS.map((p) => p.split('.')[0]))];
        expect(Object.keys(out).sort()).toEqual(topLevel.sort());
    });

    it('never carries a catalog no migrated reader needs', () => {
        // `catalogs.skills` (unit 4), `catalogs.buffs` (unit 5a),
        // `catalogs.minions` (unit 8a) and `catalogs.damage_mods` (unit 8b)
        // are whitelisted narrowly — any other catalog a future axilog adds
        // stays absent until a reader needs it.
        const out = buildNativeCarrySet({ ...report(), catalogs: { ...report().catalogs, damage_mods: { 4: 'w' }, future: { 5: 'v' } } }) as any;
        expect(Object.keys(out.catalogs).sort()).toEqual(['buffs', 'damage_mods', 'minions', 'skills']);
        expect(out.catalogs.future).toBeUndefined();
    });

    it('returns null for a non-report so the seam can attach nothing', () => {
        expect(buildNativeCarrySet(null)).toBeNull();
        expect(buildNativeCarrySet('nope')).toBeNull();
        expect(buildNativeCarrySet({})).toBeNull();
    });

    it('preserves an empty entities array rather than dropping the key', () => {
        // "ran, found nobody" must stay distinguishable from "never parsed".
        const out = buildNativeCarrySet({ ...report(), entities: [] })!;
        expect(out.entities).toEqual([]);
    });
});

describe('carry-set — squad (roster roles)', () => {
    const squad = {
        members: [{
            account: 'Lead.1234', character: 'Lead Char', entity: 0,
            spans: [{ start_ms: 0, end_ms: 1000 }],
            subgroups: [{ subgroup: 1, start_ms: 0, end_ms: 1000 }],
            roles: [{ role: 'commander', start_ms: 0, end_ms: 1000 }],
            ready: [],
        }],
        ready_checks: [],
    };

    it('carries the top-level squad block the commander fallback reads', () => {
        const out = buildNativeCarrySet({ axilog: { schema: '1.0' }, squad }) as any;
        expect(out.squad).toEqual(squad);
    });

    it('omits squad when axilog omitted it (no SQAD section)', () => {
        const out = buildNativeCarrySet({ axilog: { schema: '1.0' } }) as any;
        expect('squad' in out).toBe(false);
    });
});

describe('carry-set — revives (hand resurrect channels)', () => {
    const revives = [{ reviver: 0, target: 1, start_ms: 1000, end_ms: 3000, outcome: 'completed' }];

    it('carries the top-level revives list the exact hand attribution reads', () => {
        const out = buildNativeCarrySet({ axilog: { schema: '1.0' }, revives }) as any;
        expect(out.revives).toEqual(revives);
    });

    it('omits revives when axilog omitted it (no resurrect channel, or before 1.22.0)', () => {
        const out = buildNativeCarrySet({ axilog: { schema: '1.0' } }) as any;
        expect('revives' in out).toBe(false);
    });
});

describe('carry-set — blocks.focus (enemy attention)', () => {
    const focusReport = {
        axilog: { schema: '1.0' },
        encounter: { build: '20260816' },
        blocks: {
            focus: {
                squad_size: 10,
                total_casts: 100,
                total_minion_casts: 4,
                pre_down_window_ms: 3000,
                skills: [{ skill: 10219, casts_at_squad: 9, hits: 12, damage_total: 4200 }],
                by_entity: { '7': { casts_drawn: 30, focus_index: 3, downs: 1, pre_down_casts: 5 } },
            },
        },
    };

    it('carries the block the Enemy Attention section reads', () => {
        const out = buildNativeCarrySet(focusReport) as any;
        expect(out.blocks.focus.by_entity['7'].casts_drawn).toBe(30);
        expect(out.blocks.focus.total_minion_casts).toBe(4);
        // `skills[]` ids resolve through `catalogs.skills`, already carried.
        expect(out.blocks.focus.skills).toHaveLength(1);
    });

    it('carries `encounter`, which is what the era guard reads', () => {
        // `isFocusMeasurable` reads `encounter.build`, not `coverage.focus`:
        // axilog only began reporting `unsupported` for a pre-rework log in
        // 1.12.0. Losing `encounter` from the carry set would silently make
        // every fight read as unmeasurable.
        const out = buildNativeCarrySet(focusReport) as any;
        expect(out.encounter.build).toBe('20260816');
    });

    it('omits the block when axilog omitted it, rather than inventing an empty one', () => {
        const out = buildNativeCarrySet({ axilog: { schema: '1.0' }, blocks: {} }) as any;
        expect(out.blocks?.focus).toBeUndefined();
    });
});

describe('carry-set — blocks.cc.taken_events (attributed incoming CC)', () => {
    const ccReport = {
        axilog: { schema: '1.0' },
        blocks: {
            cc: {
                squad: { applied: 12 },
                by_entity: { '7': { applied: 3 } },
                taken_events: { '7': [{ time_ms: 1100, src: 91, skill_id: 23295, duration_ms: 0 }] },
            },
        },
    };

    it('carries the attributed rows the replay draws marks from', () => {
        const out = buildNativeCarrySet(ccReport) as any;
        expect(out.blocks.cc.taken_events['7']).toHaveLength(1);
    });

    it('carries cc.by_entity (unit 6) and still leaves cc.squad behind', () => {
        const out = buildNativeCarrySet(ccReport) as any;
        expect(Object.keys(out.blocks.cc).sort()).toEqual(['by_entity', 'taken_events']);
        expect(out.blocks.cc.squad).toBeUndefined();
    });

    it('omits the container entirely when axilog never ran the pass', () => {
        // Absence is the gate signal the replay reads, so a carry set must not
        // manufacture an empty object and claim the pass ran.
        const out = buildNativeCarrySet({ axilog: { schema: '1.0' }, blocks: { cc: { squad: {} } } }) as any;
        expect(out.blocks?.cc).toBeUndefined();
    });
});

describe('carry-set — unit 6 (defense, support, healing)', () => {
    const base = { axilog: { schema: '1.0' }, entities: [], coverage: {} };

    it('declares the four unit-6 paths', () => {
        for (const p of ['blocks.defenses', 'blocks.support', 'blocks.healing', 'blocks.cc.by_entity']) {
            expect(CARRIED_PATHS).toContain(p);
        }
    });

    it('omits blocks.healing when axilog omitted it (coverage unsupported), rather than inventing one', () => {
        const out = buildNativeCarrySet({
            ...base,
            coverage: { healing: 'unsupported' },
            blocks: { support: { by_entity: {} } },
        }) as any;
        expect(out.blocks.healing).toBeUndefined();
        expect(out.blocks.support).toEqual({ by_entity: {} });
    });
});

describe('carry-set — unit 7 (rotation & skills)', () => {
    const base = { axilog: { schema: '1.0' }, entities: [], coverage: {} };

    it('declares the two unit-7 paths', () => {
        expect(CARRIED_PATHS).toContain('blocks.rotation');
        expect(CARRIED_PATHS).toContain('blocks.squad_buffs');
    });

    it('carries a gate-off rotation row as-is (aftercast without casts), not an invented empty list', () => {
        const out = buildNativeCarrySet({
            ...base,
            blocks: { rotation: { by_entity: { 0: { aftercast: { saved_count: 1, saved_ms: 2, wasted_count: 0, wasted_ms: 0 } } } } },
        }) as any;
        expect(out.blocks.rotation.by_entity['0'].casts).toBeUndefined();
        expect(out.blocks.rotation.by_entity['0'].aftercast.saved_count).toBe(1);
    });
});

describe('carry-set — unit 8a (player aggregation)', () => {
    it('declares blocks.minions, catalogs.minions, damage_mods.by_entity and self_effects', () => {
        expect(CARRIED_PATHS).toContain('blocks.minions');
        expect(CARRIED_PATHS).toContain('catalogs.minions');
        expect(CARRIED_PATHS).toContain('blocks.damage_mods.by_entity');
        expect(CARRIED_PATHS).toContain('blocks.self_effects');
        expect(CARRIED_PATHS).not.toContain('blocks.damage_mods');
        expect(CARRIED_PATHS).toContain('blocks.damage_mods.personal');
        expect(CARRIED_PATHS).toContain('catalogs.damage_mods');
    });

    it('carries damage_mods.by_entity and (unit 8b) damage_mods.personal', () => {
        const out = buildNativeCarrySet({
            axilog: { schema: '1.0' }, entities: [], coverage: {},
            blocks: { damage_mods: { by_entity: { 0: { overall: { 10: { hit_count: 1 } } } }, personal: { Firebrand: [10] } } },
        }) as any;
        expect(out.blocks.damage_mods).toEqual({ by_entity: { 0: { overall: { 10: { hit_count: 1 } } } }, personal: { Firebrand: [10] } });
    });

    it('omits blocks.minions when axilog omitted it, rather than inventing one', () => {
        const out = buildNativeCarrySet({ axilog: { schema: '1.0' }, entities: [], coverage: {}, blocks: { support: { by_entity: {} } } }) as any;
        expect(out.blocks.minions).toBeUndefined();
    });
});

describe('carry-set — blocks.replay (unit 3)', () => {
    const unit3Report = {
        axilog: { schema: '1.0' },
        encounter: { map_id: 95 },
        entities: [],
        coverage: { replay: 'present' },
        blocks: {
            replay: { by_entity: { 3: { dist_to_com: 0 } }, tracks: { poll_ms: 300 } },
            damage: { by_entity: { 3: { total: 999 } } },
            boons: { by_entity: {} },
        },
    };

    it('carries blocks.replay', () => {
        const set: any = buildNativeCarrySet(unit3Report);
        expect(set.blocks.replay.tracks.poll_ms).toBe(300);
        expect(set.blocks.replay.by_entity['3'].dist_to_com).toBe(0);
    });

    it('carries no unmigrated block', () => {
        // The whole point of the whitelist: `blocks` is 2.4 MB and
        // `replay.tracks` alone is the payload that dominates report.json.
        // A wholesale carry would be a silent 100x regression. `damage` (unit
        // 4) is expected here because `unit3Report` supplies it; `boons`
        // (unit 5a) supplies only `by_entity: {}`, which is `{}` not
        // `undefined`, so it is carried too — `cc`/`conditions`/etc. are not.
        const set: any = buildNativeCarrySet(unit3Report);
        expect(Object.keys(set.blocks).sort()).toEqual(['boons', 'damage', 'replay']);
    });

    it('omits blocks entirely when the report has no carried block', () => {
        const set: any = buildNativeCarrySet({ ...unit3Report, blocks: { cc: {} } });
        expect(set.blocks).toBeUndefined();
    });

    it('still returns null for a non-native object', () => {
        expect(buildNativeCarrySet({ encounter: {} })).toBeNull();
    });

    it('declares blocks.replay in CARRIED_PATHS', () => {
        expect(CARRIED_PATHS).toContain('blocks.replay');
    });
});

// ─── Regression guard: every migrated reader must get non-empty output ───────
//
// Every existing bridge-metrics reader test calls `parseFile(..., {everything:
// true})` directly, bypassing `buildNativeCarrySet` entirely — that is
// structurally blind to the whitelist production actually applies. This block
// drives the REAL `AxilogManager.parseLog` seam (the one `axilogParser.ts`
// uses in production, which builds `details.native` via `buildNativeCarrySet`
// under the hood) against the committed anonymized fixture, then runs the
// real migrated readers against the result. It catches "reader migrated but
// its path never added to CARRIED_PATHS" the way nothing else in the suite
// does — this is what should have caught unit 4 and unit 5a.
//
// What it DOES catch: any migrated reader (nativeDamage, nativeBoons, and
// future native* readers exercised here) silently returning empty/zero
// because its native path was dropped by the whitelist.
// What it does NOT catch: a reader that was migrated but never added to this
// test, or a path that's carried but wrong/stale in a way that still yields
// non-empty (non-zero) output. It is a non-emptiness smoke test, not a
// value-correctness test — value correctness is covered by the
// `parseFile(..., {everything:true})`-based unit tests elsewhere.
const COMMITTED_FIXTURE = path.resolve(__dirname, '../../../test-fixtures/axilog/wvw-small.anon.zevtc');
let binding: any = null;
try {
    binding = require('@axiapps/axilog');
} catch {
    binding = null;
}

describe.runIf(binding && fs.existsSync(COMMITTED_FIXTURE))(
    'carry-set regression guard — real readers through the real production seam',
    () => {
        it('produces non-empty damage and boon output through AxilogManager.parseLog', async () => {
            const mgr = new AxilogManager();
            mgr.setSettings(DEFAULT_PARSER_SETTINGS);
            const details: any = await mgr.parseLog(COMMITTED_FIXTURE, 'carry-set-guard');
            expect(details.native).toBeTruthy();

            const squadId = squadEntities(details.native)[0]?.id;
            expect(squadId).toBeDefined();

            // Unit 4 (damage) — blocks.damage / blocks.series / catalogs.skills.
            const skillRows = getEntitySkillRows(details, squadId, { perTarget: true });
            expect(skillRows.length).toBeGreaterThan(0);
            expect(getEntityDamageTotal(details, squadId)).toBeGreaterThan(0);
            // `catalogs.skills` — the shape-mirror test only proves the row
            // count survives; without the catalog `resolveSkillMeta` falls
            // back to the placeholder `Skill ${id}` name, which would still
            // satisfy a bare non-empty-string check. Require at least one
            // row with a real, catalog-resolved name.
            expect(skillRows.some((row) => row.skillName.length > 0 && !/^Skill \d+$/.test(row.skillName))).toBe(
                true,
            );

            // `blocks.series` — no reader above touches it; drive the series
            // readers directly across the squad so dropping the path fails.
            const squad = squadEntities(details.native);
            const anyDamageSeries = squad.some((e: any) => getEntityDamageSeries(details, e.id).some((v) => v > 0));
            expect(anyDamageSeries).toBe(true);
            const anyDamageTakenSeries = squad.some((e: any) =>
                getEntityDamageTakenSeries(details, e.id).some((v) => v > 0));
            expect(anyDamageTakenSeries).toBe(true);

            // `blocks.contribution` — down contribution is sparse per entity,
            // so scan the squad rather than assuming `squadId` has any.
            const anyDownContribution = squad.some((e: any) => getEntityDownContribution(details, e.id) > 0);
            expect(anyDownContribution).toBe(true);

            // Unit 5a (boons) — blocks.boons / catalogs.buffs.
            const boonIds = listBoonIds(details);
            expect(boonIds.length).toBeGreaterThan(0);
            const meta = getBuffMeta(details, boonIds[0]);
            expect(meta).not.toBeNull();
            // At least one squad member must show non-zero uptime/stacks for
            // at least one boon, or `blocks.boons` is present but empty.
            const anyUptime = squadEntities(details.native).some((e: any) =>
                boonIds.some((id) => getEntityBuffUptime(details, e.id, id) > 0));
            expect(anyUptime).toBe(true);

            // Unit 5b (conditions) — blocks.conditions. This path was NOT in
            // CARRIED_PATHS when 5b landed, so outgoing condition applications
            // and uptime were empty in the app while 5b's oracle passed: the
            // oracle parses the FULL report, which the carry set is a subset
            // of. That is the exact gap this guard exists to close.
            expect(listConditionApplications(details).length).toBeGreaterThan(0);
            const conditionResult = computeOutgoingConditions({ details });
            expect(Object.keys(conditionResult.summary).length).toBeGreaterThan(0);
            expect(conditionResult.meta.buffStateSourcesSeen).toBeGreaterThan(0);

            // Unit 5c (incoming conditions) — blocks.damage's by_skill_taken.
            // Carried already, but no reader above touches that sub-object, so
            // narrowing `blocks.damage` later would go unnoticed without this.
            const anyIncoming = squad.some((e: any) =>
                getEntityConditionDamageTakenRows(details, e.id).length > 0);
            expect(anyIncoming).toBe(true);

            // Icons — `catalogs.skills[].icon` and `catalogs.buffs[].icon`
            // back the replay squad panel. Both were EMPTY through
            // `details.skillMap`/`buffMap`, which is what sent them here.
            const skillCatalog: any = (details.native as any)?.catalogs?.skills ?? {};
            expect(Object.values(skillCatalog).some((v: any) => v?.icon)).toBe(true);
            const buffCatalog: any = (details.native as any)?.catalogs?.buffs ?? {};
            expect(Object.values(buffCatalog).some((v: any) => v?.icon)).toBe(true);

            // Attributed incoming CC — blocks.cc.taken_events. Gated on the
            // `timeseries` option alone, so on a real parse it must be here,
            // and every row must classify through catalogs.skills: the
            // control kind is the whole point, and the ids arcdps emits are
            // generic effect ids that only the catalog can name.
            expect(hasCcTakenEvents(details.native)).toBe(true);
            const ccRows = squad.flatMap((e: any) => readCcTakenEvents(details.native, String(e.id)));
            expect(ccRows.length).toBeGreaterThan(0);
            expect(ccRows.every((r: any) => r.controlKind)).toBe(true);

            // Unit 6 — blocks.defenses / support / healing / cc.by_entity. Equality, not
            // just non-emptiness: every reader must give the same answer on the carry
            // set as on the full report the oracle uses.
            const full: any = { native: binding.parseFile(COMMITTED_FIXTURE, { everything: true }) };
            // Above 90% Health — blocks.hit_stats.
            expect(squad.some((e: any) => (getEntityAbove90Hits(details, e.id)?.hitsAbove90 ?? 0) > 0)).toBe(true);
            for (const e of squad) expect(getEntityAbove90Hits(details, e.id)).toEqual(getEntityAbove90Hits(full, e.id));
            for (const e of squad) {
                expect(getEntityCcApplied(details, e.id)).toEqual(getEntityCcApplied(full, e.id));
                expect(getEntityStripsTaken(details, e.id)).toEqual(getEntityStripsTaken(full, e.id));
                expect(getEntityStrips(details, e.id)).toEqual(getEntityStrips(full, e.id));
                expect(getEntityStripDownContribution(details, e.id)).toEqual(getEntityStripDownContribution(full, e.id));
                expect(getEntityAllyOutput(details, e.id)).toEqual(getEntityAllyOutput(full, e.id));
                expect(getEntityHealingSkillRows(details, e.id)).toEqual(getEntityHealingSkillRows(full, e.id));
                expect(getEntityIncomingSkillRows(details, e.id)).toEqual(getEntityIncomingSkillRows(full, e.id));
            }
            expect(squad.some((e: any) => (getEntityStrips(details, e.id)?.count ?? 0) > 0)).toBe(true);
            expect(squad.some((e: any) => (getEntityAllyOutput(details, e.id)?.barrier ?? 0) > 0)).toBe(true);

            // Unit 7 — blocks.rotation / squad_buffs. Equality against a full parse.
            for (const e of squad) {
                expect(getEntityCasts(details, e.id)).toEqual(getEntityCasts(full, e.id));
                expect(getEntitySpecialBuffRows(details, e.id)).toEqual(getEntitySpecialBuffRows(full, e.id));
                expect(getEntityHealingBreakdown(details, e.id)).toEqual(getEntityHealingBreakdown(full, e.id));
            }
            expect(squad.reduce((s: number, e: any) => s + (getEntityCasts(details, e.id)?.length ?? 0), 0)).toBe(1715);

            // Unit 8a — blocks.minions + catalogs.minions (names). Equality against a full parse.
            for (const e of squad) {
                expect(getEntityMinionDamageTaken(details, e.id)).toEqual(getEntityMinionDamageTaken(full, e.id));
                expect(getEntityDefenseTotals(details, e.id)).toEqual(getEntityDefenseTotals(full, e.id));
                expect(getEntitySupportTotals(details, e.id)).toEqual(getEntitySupportTotals(full, e.id));
                expect(getEntityTargetStats(details, e.id)).toEqual(getEntityTargetStats(full, e.id));
                expect(getEntityAllyRows(details, e.id)).toEqual(getEntityAllyRows(full, e.id));
                expect(getEntityDamageModTotals(details, e.id)).toEqual(getEntityDamageModTotals(full, e.id));
                expect(getEntitySelfEffectRows(details, e.id)).toEqual(getEntitySelfEffectRows(full, e.id));
            }
            expect(squad.some((e: any) => Object.keys(getEntityDamageModTotals(details, e.id)?.outgoing ?? {}).length > 0)).toBe(true);
            expect(squad.some((e: any) => (getEntitySelfEffectRows(details, e.id)?.length ?? 0) > 0)).toBe(true);

            // Unit 8b — catalogs.damage_mods + damage_mods.personal.
            expect(getDamageModCatalog(details)).toEqual(getDamageModCatalog(full));
            expect(Object.keys(getDamageModCatalog(details)).length).toBeGreaterThan(0);
            expect(getPersonalDamageMods(details)).toEqual(getPersonalDamageMods(full));
            expect(getPersonalDamageMods(details)).not.toBeNull();
            const minionNames = squad.flatMap((e: any) => Object.keys(getEntityMinionDamageTaken(details, e.id) ?? {}));
            expect(minionNames.length).toBeGreaterThan(0);
            expect(minionNames.every((n: string) => n !== 'Unknown')).toBe(true);
            expect(squad.reduce((s: number, e: any) => s + (getEntitySpecialBuffRows(details, e.id)?.length ?? 0), 0)).toBeGreaterThan(0);
        }, 120_000);
    },
);
