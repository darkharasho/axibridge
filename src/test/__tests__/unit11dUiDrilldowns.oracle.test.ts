/**
 * Unit 11d oracle. The UI's data shaping built from the native report vs the
 * frozen pre-migration EI shaping, on the committed fixture parsed both ways:
 * the log card (`buildLogCardData`) and StatsView's Spike Damage / Incoming
 * Strike drill-down fallbacks (`statsViewDrilldowns.ts`). Both sides come from
 * src/test/unit11dDrilldowns.ts.
 *
 * The drill-down fallbacks only run when a stored result predates a field.
 * The EI ones were inline duplicates of the spike aggregator that had drifted
 * from it; the native ones ARE the aggregator (computeSpikeDamageData /
 * ingestLogIncomingStrikeDamage), so a fallback now shows what the stored
 * field would have held. The allowlist entries are that drift.
 */
import { describe, expect, it } from 'vitest';
import { type DivergenceAllowlist } from '../axilogOracle';
import { shimmedOracleFixture } from '../shimmedOracle';
import { computeCard, computeDrilldowns, members, LOG, CARD_OPTS } from '../unit11dDrilldowns';
import { computeSpikeDamageData } from '../../renderer/stats/computeSpikeDamageData';
import { buildLogCardData } from '../../renderer/logCardData';
import { buildFightLabelV2 } from '../../renderer/stats/utils/labelUtils';

export const ALLOWLIST: DivergenceAllowlist = {
    'card.topLists.Stability': {
        reason: 'Native is right; the unit 6 / unit 10 entry. EI rounded boon generation to 3 dp before the '
            + 'stability sum, and stability is an intensity buff, so the error scales with duration x squad size. '
            + 'The card shows the value as is, so values move in the decimals and near-equal rows can reorder. '
            + 'Asserted: same members, each within 1 of EI.',
    },
    'card.zone': {
        reason: 'Neither wrong, no visible change. EI\'s zone was its fightName ("Detailed WvW - <map>"); native\'s is '
            + 'the encounter label ("<map>"). The card only shows it through buildFightLabelV2, whose output is '
            + 'asserted equal.',
    },
    'spike.downContribution': {
        reason: 'Native is right. The EI fallback read each peak hit\'s down contribution from targetDamageDist rows, '
            + 'which carry none in axilog\'s EI output, so the fallback\'s down-contribution view was all zero (34 of '
            + '37 members on the fixture). The native fallback is the aggregator, whose down contribution (unit 4) '
            + 'is what the stored field holds. Asserted: the damage view is equal.',
    },
    'spike.peakSkillName': {
        reason: 'Neither wrong. Two skills tied for a member\'s highest hit; EI took the first in its rotation '
            + 'order, the aggregator the first in its own. The hit value is asserted equal.',
    },
    'spike.skillRows': {
        reason: 'Native is right. The EI fallback added totalDamageDist rows (conditions, food procs) on top of the '
            + 'strike rows; the stored rows every fresh aggregation writes are strike rows with their down '
            + 'contribution (units 4 and 8c). The native fallback returns those. Asserted: the native rows equal '
            + 'the aggregator\'s stored rows for the fight.',
    },
    'spike.playerKey': {
        reason: 'Not a value. The EI fallback keyed players `account|profession`; the aggregator (and the stored '
            + 'result every view reads) keys them by account. The fallback now uses the stored convention, so a '
            + 'player selected in the chart is found by every drill-down.',
    },
    'incoming.rowOrder': {
        reason: 'Neither wrong. Rows with equal damage are listed in the aggregator\'s order. The rows, damage and '
            + 'hits are asserted equal as a set.',
    },
};

const DAMAGE_FIELDS = ['hit', 'burst1s', 'burst5s', 'burst30s', 'buckets5s'] as const;

describe('unit 11d oracle — log card', () => {
    const { ei } = shimmedOracleFixture();
    const { next, prev } = computeCard(ei);
    const withoutAllowlisted = (d: any) => ({ ...d, zone: undefined, topLists: { ...d.topLists, Stability: undefined } });

    it('is not vacuous', () => {
        expect(next.squadCount).toBeGreaterThan(30);
        expect(next.totals.squadDmg).toBeGreaterThan(0);
        expect(next.totals.totalCCTaken).toBeGreaterThan(0);
        expect(next.enemyTeamSummaryStats.length).toBeGreaterThan(0);
        expect(next.reviveHasData).toBe(true);
        expect(Object.keys(next.topLists).length).toBe(19);
    });

    it('equals the EI card everywhere except the allowlisted entries', () => {
        expect(withoutAllowlisted(next)).toEqual(withoutAllowlisted(prev));
    });

    it('allowlisted card.zone: the label the card shows is the same', () => {
        expect(ALLOWLIST['card.zone']).toBeDefined();
        expect(buildFightLabelV2({ zone: next.zone })).toBe(buildFightLabelV2({ zone: prev.zone }));
    });

    it('allowlisted card.topLists.Stability: same members, each within 1', () => {
        expect(ALLOWLIST['card.topLists.Stability']).toBeDefined();
        const byAccount = (rows: any[]) => new Map(rows.map((r) => [r.account, r.value]));
        const n = byAccount(next.topLists.Stability), e = byAccount(prev.topLists.Stability);
        expect([...n.keys()].sort()).toEqual([...e.keys()].sort());
        for (const [account, value] of n) expect(Math.abs(value - (e.get(account) ?? 0))).toBeLessThanOrEqual(1);
    });
});

describe('unit 11d oracle — StatsView drill-down fallbacks', () => {
    const { ei } = shimmedOracleFixture();
    const r = computeDrilldowns(ei);
    const nf: any = r.spike.next.fights[0], ef: any = r.spike.prev.fights[0];

    it('is not vacuous', () => {
        expect(r.perMember.length).toBeGreaterThan(30);
        expect(r.incoming.length).toBeGreaterThan(5);
        expect(r.perMember.some((m) => m.replay.next.downMsRaw.length > 0)).toBe(true);
    });

    it('spike damage: every member\'s damage view equals EI (hit, 1/5/30 s bursts, 5 s buckets)', () => {
        for (const m of r.perMember) {
            for (const f of DAMAGE_FIELDS) expect([m.account, f, nf.values[m.key]?.[f]]).toEqual([m.account, f, ef.values[m.eiKey]?.[f]]);
        }
        expect(r.spike.next.players.length).toBe(r.spike.prev.players.length);
        expect([nf.fullLabel, nf.timestamp, nf.maxHit, nf.max1s, nf.max5s, nf.max30s]).toEqual([ef.fullLabel, ef.timestamp, ef.maxHit, ef.max1s, ef.max5s, ef.max30s]);
    });

    it('drill-down: down/death markers and offset hints equal EI; damage buckets equal EI', () => {
        for (const m of r.perMember) {
            expect(m.replay.next).toEqual(m.replay.prev);
            expect(m.buckets.next).toEqual(m.buckets.prev);
        }
    });

    it('allowlisted spike.downContribution / peakSkillName: the EI fallback had no down contribution', () => {
        expect(ALLOWLIST['spike.downContribution']).toBeDefined();
        expect(ALLOWLIST['spike.peakSkillName']).toBeDefined();
        const eiZero = r.perMember.filter((m) => ef.values[m.eiKey].hitDown === 0 && nf.values[m.key].hitDown > 0).length;
        expect(eiZero).toBeGreaterThan(30);
        const tied = r.perMember.filter((m) => ef.values[m.eiKey].skillName !== nf.values[m.key].skillName);
        for (const m of tied) expect(nf.values[m.key].hit).toBe(ef.values[m.eiKey].hit);
        expect(tied.length).toBeLessThanOrEqual(1);
    });

    it('allowlisted spike.skillRows: the native rows are the aggregator\'s stored rows', () => {
        expect(ALLOWLIST['spike.skillRows']).toBeDefined();
        const stored: any = computeSpikeDamageData([{ ...LOG, details: ei }]).fights[0];
        for (const m of r.perMember) {
            const rows = (stored.values[m.key]?.skillRows ?? [])
                .filter((row: any) => row.damage > 0 || (row.downContribution ?? 0) > 0).slice(0, 30);
            expect(m.skillRows.next).toEqual(rows);
        }
    });

    it('allowlisted incoming.rowOrder: incoming rows equal EI as a set', () => {
        expect(ALLOWLIST['incoming.rowOrder']).toBeDefined();
        const set = (rows: any[]) => rows.map((row) => `${row.skillName}|${row.damage}|${row.hits}`).sort();
        for (const c of r.incoming) expect([c.cls, set(c.next)]).toEqual([c.cls, set(c.prev)]);
    });
});

describe('unit 11d sentinels', () => {
    const { ei, native } = shimmedOracleFixture();

    it('details with no native report: the card shows only the log record\'s count and duration', () => {
        const { native: _n, ...eiOnly } = ei;
        const card = buildLogCardData(eiOnly, { playerCount: 12, encounterDuration: '1m 5s 200ms' }, CARD_OPTS as any);
        expect(card.playerCount).toBe(12);
        expect(card.durationLabel).toBe('01:05');
        expect(card.squadCount).toBe(0);
        expect(card.totals.squadDmg).toBe(0);
        const drill = computeDrilldowns(eiOnly);
        expect(drill.spike.next.fights).toEqual([]);
        expect(drill.spike.prev.fights.length).toBe(1);
    });

    it('a parse with native but no EI fields: the card and fallbacks do not need EI', () => {
        const nativeOnly = { native };
        expect(buildLogCardData(nativeOnly, LOG, CARD_OPTS as any)).toEqual(buildLogCardData(ei, LOG, CARD_OPTS as any));
        const a = computeDrilldowns(nativeOnly), b = computeDrilldowns(ei);
        expect(a.perMember.map((m) => [m.replay.next, m.buckets.next, m.skillRows.next])).toEqual(b.perMember.map((m) => [m.replay.next, m.buckets.next, m.skillRows.next]));
    });

    it('no blocks.replay rows: no down/death markers, though EI combatReplayData is there', () => {
        const replay = { ...native.blocks.replay, by_entity: {} };
        const d = { ...ei, native: { ...native, blocks: { ...native.blocks, replay } } };
        const r = computeDrilldowns(d);
        expect(r.perMember.every((m) => m.replay.next.downMsRaw.length === 0)).toBe(true);
        expect(r.perMember.some((m) => m.replay.prev.downMsRaw.length > 0)).toBe(true);
    });

    it('no blocks.damage: no card damage, though EI dpsAll is there', () => {
        const { damage: _d, ...blocks } = native.blocks;
        const { next, prev } = computeCard({ ...ei, native: { ...native, blocks } });
        expect(next.totals.squadDmg).toBe(0);
        expect(prev.totals.squadDmg).toBeGreaterThan(0);
    });

    it('profession trap: card classes and rows carry the elite spec', () => {
        const { next } = computeCard(ei);
        const specs = new Set(members(ei).map((m) => m.profession));
        expect(next.squadClassCounts.every((c) => specs.has(c.profession))).toBe(true);
        expect(next.topLists.Damage.every((row) => specs.has(row.profession))).toBe(true);
        expect(members(ei).every((m) => m.profession === m.entity.elite_spec || !m.entity.elite_spec)).toBe(true);
    });

    it('top-list ties break on the display name', () => {
        const { next } = computeCard(ei);
        for (const rows of Object.values(next.topLists)) {
            for (let i = 1; i < rows.length; i++) {
                if (rows[i].value === rows[i - 1].value) expect(rows[i - 1].name.localeCompare(rows[i].name)).toBeLessThanOrEqual(0);
            }
        }
    });
});
