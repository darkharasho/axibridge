/**
 * Oracle + sentinels for nativeSupport. The load-bearing rule: EI reports
 * strip durations in SECONDS, native in ms, and EI's value is exactly
 * native / 1000 on 37/37 players for both directions.
 */
import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { parseFile, parseFileEi } from '@axiapps/axilog';
import { squadEntities } from '../nativeRoster';
import {
    getEntityCcApplied, getEntityCcReceived, getEntityStripsTaken,
    getEntityStrips, getEntityStripDownContribution, getEntityBarrierAbsorbed,
} from '../nativeSupport';

const FIXTURE = path.resolve(__dirname, '../../../../test-fixtures/axilog/wvw-small.anon.zevtc');
const native: any = parseFile(FIXTURE, { everything: true } as any);
const ei: any = parseFileEi(FIXTURE, { everything: true } as any);
const details = { native };
const pairs = ei.players
    .filter((p: any) => !p.notInSquad)
    .map((p: any) => [p, native.entities.find((e: any) => e.instid === p.instanceID)] as const);

describe('nativeSupport oracle', () => {
    it('joins every squad player by instid', () => {
        expect(pairs).toHaveLength(37);
        expect(pairs.every(([, e]: any) => e?.role === 'squad')).toBe(true);
        expect(squadEntities(native)).toHaveLength(37);
    });

    it('matches EI on CC applied/received, strips taken, strips out and strip down-contribution', () => {
        for (const [p, e] of pairs as any) {
            const s = p.statsAll[0]; const d = p.defenses[0]; const sup = p.support[0];
            expect(getEntityCcApplied(details, e.id)).toEqual({ count: s.appliedCrowdControl, durationMs: s.appliedCrowdControlDuration });
            expect(getEntityCcReceived(details, e.id)).toEqual({ count: d.receivedCrowdControl, durationMs: d.receivedCrowdControlDuration });
            const taken = getEntityStripsTaken(details, e.id)!;
            expect([taken.count, taken.durationMs / 1000]).toEqual([d.boonStrips, d.boonStripsTime]);
            const out = getEntityStrips(details, e.id)!;
            expect([out.count, out.durationMs / 1000]).toEqual([sup.boonStrips, sup.boonStripsTime]);
            const down = getEntityStripDownContribution(details, e.id)!;
            expect([down.count, down.durationMs / 1000]).toEqual([sup.boonStripDownContribution, sup.boonStripDownContributionTime]);
            expect(getEntityBarrierAbsorbed(details, e.id)).toBe(d.damageBarrier);
        }
    });

    it('pins the reference rows', () => {
        expect(getEntityStrips(details, 3)).toEqual({ count: 75, durationMs: 2151338490 });
        expect(getEntityStripDownContribution(details, 3)).toEqual({ count: 9, durationMs: 238151 });
        expect(getEntityStripsTaken(details, 29)).toEqual({ count: 27, durationMs: 867895 });
        expect(getEntityCcReceived(details, 29)).toEqual({ count: 3, durationMs: 4000 });
        expect(getEntityCcApplied(details, 0)).toEqual({ count: 4, durationMs: 7960 });
    });
});

describe('nativeSupport sentinels', () => {
    it('returns null — not zero — when the block was never computed or carried', () => {
        const bare = { native: { ...native, blocks: {}, coverage: { ...native.coverage, support: 'not_computed' } } };
        expect(getEntityStrips(bare, 3)).toBeNull();
        expect(getEntityStripsTaken(bare, 29)).toBeNull();
        expect(getEntityCcApplied(bare, 0)).toBeNull();
        expect(getEntityStripDownContribution(bare, 3)).toBeNull();
        expect(getEntityStrips({}, 3)).toBeNull();
    });

    it('returns a zero row when the block is present and the entity simply has none', () => {
        expect(getEntityStrips(details, 999_999)).toEqual({ count: 0, durationMs: 0 });
    });

    it('reads cc.by_entity even when only taken_events rode along beside it', () => {
        const narrow = { native: { blocks: { cc: { taken_events: {} } } } };
        expect(getEntityCcApplied(narrow, 0)).toBeNull();
    });
});
