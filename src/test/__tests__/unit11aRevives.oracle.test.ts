/**
 * Unit 11a oracle. The revive derivation (`deriveReviveLogSummary`) and the
 * Revives section accumulator (`computeReviveDetail`) built from the native
 * report vs their frozen pre-migration EI copies, on the committed fixture
 * parsed both ways (shimmed EI, as the app displays it).
 *
 * The roster index (`playerIndex`) is not compared: EI indexed `players[]`
 * (pugs included, arcdps agent order), native indexes the squad. Nothing
 * displays it; it only locates the revived player's later downs, which both
 * sides then read (compared through the IoL outcome counts).
 */
import { describe, expect, it } from 'vitest';
import { type DivergenceAllowlist } from '../axilogOracle';
import { shimmedOracleFixture } from '../shimmedOracle';
import { deriveReviveLogSummary, reviveeEntityKey } from '../../../packages/bridge-metrics/src/reviveDerivation';
import { deriveReviveLogSummary as deriveReviveLogSummaryEi } from '../legacy/reviveDerivationEi';
import {
    createReviveDetailAccumulator, ingestLogReviveDetail, finalizeReviveDetail,
} from '../../renderer/stats/computeReviveDetail';
import {
    createReviveDetailAccumulator as createEi, ingestLogReviveDetail as ingestEi, finalizeReviveDetail as finalizeEi,
} from '../legacy/computeReviveDetailEi';

/**
 * No divergences on the fixture. Tie order in the Revives section (EI: roster
 * = arcdps agent order; native: player key / skill id) can differ on real
 * logs; the anonymized fixture's names were numbered in EI order, so the two
 * coincide here. The corpus check routes exact order to an excluded twin.
 */
export const ALLOWLIST: DivergenceAllowlist = {};

/** The finalized section with tie-order removed: rows sorted by key, top caster as the set of tied leaders. */
export const detailUnordered = (d: any) => d && ({
    ...d,
    players: [...d.players].sort((a: any, b: any) => a.key.localeCompare(b.key)),
    utilities: [...d.utilities].sort((a: any, b: any) => a.skillId - b.skillId).map((u: any) => {
        const top = Math.max(0, ...u.casters.map((c: any) => c.revives));
        return {
            ...u,
            topCasterKey: top > 0 ? u.casters.filter((c: any) => c.revives === top).map((c: any) => c.key).sort() : null,
            casters: [...u.casters].sort((a: any, b: any) => a.key.localeCompare(b.key)),
        };
    }),
});

/** A summary as plain, order-independent data. */
export const summaryShape = (s: any) => ({
    hasData: s.hasData,
    downs: s.downs,
    recovered: s.recovered,
    died: s.died,
    byKind: s.byKind,
    players: [...s.players.entries()].sort(([a], [b]) => a.localeCompare(b)),
    utilities: [...s.utilities.entries()].sort(([a], [b]) => a - b).map(([id, u]: [number, any]) => [id, {
        name: u.name, icon: u.icon, casts: u.casts, revives: u.revives,
        byCaster: [...u.byCaster.entries()].sort(([a], [b]) => a.localeCompare(b)),
    }]),
    iolRevives: s.iolRevives.map((r: any) => ({ playerKey: r.playerKey, at: r.at }))
        .sort((a: any, b: any) => a.at - b.at || a.playerKey.localeCompare(b.playerKey)),
});

export const reviveDetailOf = (ingest: any, create: any, finalize: any, details: any) => {
    const acc = create();
    ingest({ details }, acc);
    return finalize(acc);
};

describe('unit 11a oracle — revive derivation', () => {
    const { ei } = shimmedOracleFixture();
    const native = deriveReviveLogSummary(ei);
    const legacy = deriveReviveLogSummaryEi(ei);

    it('is not vacuous: the fixture has downs, recoveries, hand revives and attempts', () => {
        expect(native.hasData).toBe(true);
        expect(native.downs).toBeGreaterThan(0);
        expect(native.recovered).toBeGreaterThan(0);
        expect(native.byKind.hand).toBeGreaterThan(0);
        expect([...native.players.values()].some((p) => p.attempts > 0)).toBe(true);
    });

    it('equals the EI derivation: counts, per-player rows, utilities, IoL revives', () => {
        expect(summaryShape(native)).toEqual(summaryShape(legacy));
    });

    it('keys players by the elite spec, as EI keyed by its profession (profession trap)', () => {
        const keys = [...native.players.keys()];
        const professions = new Set(keys.map((k) => k.split('|')[1]));
        for (const base of ['Guardian', 'Warrior', 'Engineer', 'Ranger', 'Thief', 'Elementalist', 'Mesmer', 'Necromancer', 'Revenant']) {
            // Every fixture player runs an elite spec; a base name would mean the reader took the base profession.
            expect(professions.has(base)).toBe(false);
        }
        expect(keys).toEqual(expect.arrayContaining([...legacy.players.keys()]));
    });

    const nextDetail = reviveDetailOf(ingestLogReviveDetail, createReviveDetailAccumulator, finalizeReviveDetail, ei);
    const prevDetail = reviveDetailOf(ingestEi, createEi, finalizeEi, ei);

    it('the Revives section (computeReviveDetail) equals the EI accumulator after finalize, ignoring tie order', () => {
        expect(detailUnordered(nextDetail)).toEqual(detailUnordered(prevDetail));
    });

    it('and in exact order too on the fixture (its anonymized names follow EI order)', () => {
        expect(nextDetail).toEqual(prevDetail);
    });
});

describe('unit 11a sentinels — revive derivation', () => {
    const { ei, native } = shimmedOracleFixture();
    const withBlocks = (blocks: any) => ({ ...ei, native: { ...native, blocks } });

    it('no rotation casts: no data (null, not zero), though EI rotation is still there', () => {
        const { rotation: _r, ...blocks } = native.blocks;
        const summary = deriveReviveLogSummary(withBlocks(blocks));
        expect(summary.hasData).toBe(false);
        expect(summary.downs).toBe(0);
        expect(deriveReviveLogSummaryEi(withBlocks(blocks)).hasData).toBe(true);
    });

    it('no replay rows: no data, though EI combatReplayData is still there', () => {
        const { replay: _r, ...blocks } = native.blocks;
        expect(deriveReviveLogSummary(withBlocks(blocks)).hasData).toBe(false);
    });

    it('an EI-only details object (no native) has no data, and the section counts it as uncovered', () => {
        const { native: _n, ...eiOnly } = ei;
        expect(deriveReviveLogSummary(eiOnly).hasData).toBe(false);
        const detail = reviveDetailOf(ingestLogReviveDetail, createReviveDetailAccumulator, finalizeReviveDetail, eiOnly);
        expect(detail?.coverage).toEqual({ logsWithData: 0, logsWithoutData: 1 });
    });

    it('reads down intervals from blocks.replay: removing one squad member\'s downs removes them natively only', () => {
        const downed = native.entities.find((e: any) => e.role === 'squad'
            && Array.isArray(native.blocks.replay.by_entity[String(e.id)]?.down)
            && native.blocks.replay.by_entity[String(e.id)].down.length > 0);
        expect(downed).toBeTruthy();
        const byEntity = { ...native.blocks.replay.by_entity, [downed.id]: { ...native.blocks.replay.by_entity[downed.id], down: [] } };
        const summary = deriveReviveLogSummary(withBlocks({ ...native.blocks, replay: { ...native.blocks.replay, by_entity: byEntity } }));
        const before = deriveReviveLogSummary(ei);
        expect(summary.downs).toBe(before.downs - native.blocks.replay.by_entity[downed.id].down.length);
        expect(reviveeEntityKey(downed).split('|')[1]).toBe(downed.elite_spec);
    });
});
