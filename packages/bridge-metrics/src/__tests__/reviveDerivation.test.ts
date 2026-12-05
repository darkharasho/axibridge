import { describe, it, expect } from 'vitest';
import { deriveRecoveries, hasReviveData, extractResurrectCasts, attributeRecovery } from '../reviveDerivation';
import { getEntityCasts } from '../nativeSkills';
import { withPlayerStatsNative } from '../../../../src/test/nativePlayerStubs';

// Unit 11a: the derivation reads native. Tests keep their EI-shaped players and
// restate them through `withPlayerStatsNative` (rotation -> blocks.rotation,
// combatReplayData -> blocks.replay, skillMap -> catalogs.skills).
const player = (down: number[][], dead: number[][]) => ({ down, dead });

describe('deriveRecoveries', () => {
    it('counts a down that ended without a death as a recovery', () => {
        const result = deriveRecoveries(player([[1000, 5000]], []), 'A|Guardian', 0);
        expect(result).toEqual([{ playerKey: 'A|Guardian', playerIndex: 0, downStart: 1000, standUpAt: 5000 }]);
    });

    it('does not count a down that ended in death', () => {
        expect(deriveRecoveries(player([[1000, 5000]], [[5000, 9000]]), 'A|Guardian', 0)).toEqual([]);
    });

    it('tolerates a small gap between the down ending and the death starting', () => {
        expect(deriveRecoveries(player([[1000, 5000]], [[5120, 9000]]), 'A|Guardian', 0)).toEqual([]);
    });

    it('counts a later, separate death as a death and not a recovery match', () => {
        const result = deriveRecoveries(player([[1000, 5000]], [[40000, 50000]]), 'A|Guardian', 0);
        expect(result).toHaveLength(1);
    });

    it('handles several downs in one fight independently', () => {
        const result = deriveRecoveries(
            player([[1000, 2000], [8000, 9000], [20000, 21000]], [[9000, 30000]]),
            'A|Guardian', 0
        );
        expect(result.map((r) => r.standUpAt)).toEqual([2000, 21000]);
    });

    it('returns nothing when replay data is absent', () => {
        expect(deriveRecoveries(null, 'A|Guardian', 0)).toEqual([]);
    });
});

describe('hasReviveData', () => {
    const one = (p: any) => withPlayerStatsNative({ players: [{ account: 'A', profession: 'Guardian', ...p }] });
    it('is false without replay data', () => {
        expect(hasReviveData(one({ rotation: [] }), 0)).toBe(false);
    });

    it('is false without rotation', () => {
        expect(hasReviveData(one({ combatReplayData: { down: [], dead: [] } }), 0)).toBe(false);
    });

    it('is true with both', () => {
        expect(hasReviveData(one({ combatReplayData: { down: [], dead: [] }, rotation: [] }), 0)).toBe(true);
    });
});

/** Native casts + details for one EI-shaped rotation. */
const castsOf = (rotation: any[], skillMap: any = {}) => {
    const details = withPlayerStatsNative({ skillMap, players: [{ account: 'A', profession: 'Guardian', rotation }] });
    return { details, casts: getEntityCasts(details, 0) };
};

const recovery = { playerKey: 'Downed|Scourge', playerIndex: 1, downStart: 1000, standUpAt: 5000 };

const cast = (over: Partial<any> = {}) => ({
    playerKey: 'Reviver|Firebrand', playerIndex: 0, skillId: 1066, skillName: 'Resurrect',
    kind: 'hand' as const, start: 3000, end: 6000, ...over,
});

describe('extractResurrectCasts', () => {
    it('emits one cast per entry in skills[], not one per rotation entry', () => {
        const { details, casts: native } = castsOf([{ id: 1066, skills: [
            { castTime: 1000, duration: 500 },
            { castTime: 4000, duration: 900 },
        ] }]);
        const casts = extractResurrectCasts(details, native, 'Reviver|Firebrand', 0);
        expect(casts).toHaveLength(2);
        expect(casts[1]).toMatchObject({ start: 4000, end: 4900, kind: 'hand' });
    });

    it('ignores skills that are not resurrects', () => {
        const { details, casts } = castsOf([{ id: 5491, skills: [{ castTime: 0, duration: 100 }] }], { s5491: { name: 'Fireball' } });
        expect(extractResurrectCasts(details, casts, 'A|Elementalist', 0)).toEqual([]);
    });

    it('extends a utility cast to its catalogued window', () => {
        const { details, casts: native } = castsOf([{ id: 14419, skills: [{ castTime: 1000, duration: 200 }] }]);
        const casts = extractResurrectCasts(details, native, 'A|Warrior', 0);
        expect(casts[0]).toMatchObject({ kind: 'utility', start: 1000, end: 46000 });
    });
});

describe('attributeRecovery', () => {
    it('credits a hand channel that covers the stand-up', () => {
        const result = attributeRecovery(recovery, [cast()]);
        expect(result).toMatchObject({ kind: 'hand', primaryKey: 'Reviver|Firebrand', skillId: 1066, assistKeys: [] });
    });

    it('does NOT credit a channel that ended before the stand-up', () => {
        const result = attributeRecovery(recovery, [cast({ start: 1500, end: 2500 })]);
        expect(result.kind).toBe('unattributed');
        expect(result.primaryKey).toBeNull();
    });

    it('gives primary credit to the largest overlap and records the other as an assist', () => {
        const long = cast({ playerKey: 'Long|Guardian', playerIndex: 2, start: 1200, end: 6000 });
        const short = cast({ playerKey: 'Short|Druid', playerIndex: 3, start: 4800, end: 6000 });
        const result = attributeRecovery(recovery, [short, long]);
        expect(result.primaryKey).toBe('Long|Guardian');
        expect(result.assistKeys).toEqual(['Short|Druid']);
    });

    it('ignores a hand channel cast by the downed player themselves', () => {
        const self = cast({ playerKey: 'Downed|Scourge', playerIndex: 1 });
        expect(attributeRecovery(recovery, [self]).kind).toBe('unattributed');
    });

    it('falls through to a utility when no hand channel covers the stand-up', () => {
        const utility = cast({ playerKey: 'Mesmer|Chronomancer', playerIndex: 4, skillId: 10244,
            skillName: 'Illusion of Life', kind: 'utility', start: 4000, end: 9000 });
        const result = attributeRecovery(recovery, [utility]);
        expect(result).toMatchObject({ kind: 'utility', primaryKey: 'Mesmer|Chronomancer', skillId: 10244 });
    });

    it('prefers a hand channel over a utility when both cover the stand-up', () => {
        const utility = cast({ playerKey: 'Mesmer|Chronomancer', playerIndex: 4, skillId: 10244,
            kind: 'utility', start: 4000, end: 9000 });
        expect(attributeRecovery(recovery, [utility, cast()]).kind).toBe('hand');
    });

    it('rejects a utility whose caster was out of range', () => {
        const utility = cast({ playerKey: 'Far|Warrior', playerIndex: 5, skillId: 14419,
            kind: 'utility', start: 1000, end: 46000 });
        const result = attributeRecovery(recovery, [utility], { isWithinRadius: () => false });
        expect(result.kind).toBe('unattributed');
    });

    it('credits a self resurrect to the downed player', () => {
        const bandage = cast({ playerKey: 'Downed|Scourge', playerIndex: 1, skillId: 1175,
            skillName: 'Bandage', kind: 'self', start: 3000, end: 6000 });
        expect(attributeRecovery(recovery, [bandage])).toMatchObject({ kind: 'self', primaryKey: 'Downed|Scourge' });
    });

    it('reports unattributed rather than dropping the recovery', () => {
        expect(attributeRecovery(recovery, [])).toMatchObject({ kind: 'unattributed', primaryKey: null, assistKeys: [] });
    });
});

import { deriveReviveLogSummary, reviveePlayerKey } from '../reviveDerivation';

const details = (players: any[], skillMap: any = {}) => withPlayerStatsNative({ players, skillMap });

const squadPlayer = (over: any) => ({
    account: over.account, profession: over.profession || 'Guardian',
    combatReplayData: { down: over.down || [], dead: over.dead || [] },
    rotation: over.rotation || [],
});

describe('reviveePlayerKey', () => {
    it('builds a key from account and profession', () => {
        expect(reviveePlayerKey({ account: 'A', profession: 'Guardian' })).toBe('A|Guardian');
    });

    it('falls back to name when account is absent', () => {
        expect(reviveePlayerKey({ name: 'Charname', profession: 'Guardian' })).toBe('Charname|Guardian');
    });

    it('falls back to Unknown for both account and profession when absent', () => {
        expect(reviveePlayerKey({})).toBe('Unknown|Unknown');
    });
});

describe('deriveReviveLogSummary', () => {
    it('summarises a hand revive across two players', () => {
        const summary = deriveReviveLogSummary(details([
            squadPlayer({ account: 'Reviver', rotation: [{ id: 1066, skills: [{ castTime: 3000, duration: 3000 }] }] }),
            squadPlayer({ account: 'Downed', down: [[1000, 5000]] }),
        ]));

        expect(summary.hasData).toBe(true);
        expect(summary.downs).toBe(1);
        expect(summary.recovered).toBe(1);
        expect(summary.died).toBe(0);
        expect(summary.byKind.hand).toBe(1);
        expect(summary.players.get('Reviver|Guardian')).toMatchObject({
            attempts: 1, attemptTimeMs: 3000, handRevives: 1,
        });
    });

    it('counts an attempt that did not land as an attempt only', () => {
        const summary = deriveReviveLogSummary(details([
            squadPlayer({ account: 'Reviver', rotation: [{ id: 1066, skills: [{ castTime: 1000, duration: 500 }] }] }),
            squadPlayer({ account: 'Downed', down: [[1000, 5000]], dead: [[5000, 9000]] }),
        ]));

        expect(summary.recovered).toBe(0);
        expect(summary.died).toBe(1);
        expect(summary.players.get('Reviver|Guardian')).toMatchObject({ attempts: 1, handRevives: 0 });
    });

    it('reports hasData false when a log has no rotation', () => {
        const summary = deriveReviveLogSummary(withPlayerStatsNative({
            players: [{ account: 'A', profession: 'Guardian', combatReplayData: { down: [[1, 2]], dead: [] } }],
            skillMap: {},
        }));
        expect(summary.hasData).toBe(false);
    });

    it('tallies utility casts and revives per utility with a top caster', () => {
        const summary = deriveReviveLogSummary(details([
            squadPlayer({ account: 'Mes', profession: 'Chronomancer',
                rotation: [{ id: 10244, skills: [{ castTime: 4000, duration: 0 }] }] }),
            squadPlayer({ account: 'Downed', down: [[1000, 5000]] }),
        ]));

        const iol = summary.utilities.get(10244);
        expect(iol).toMatchObject({ casts: 1, revives: 1 });
        expect(iol!.byCaster.get('Mes|Chronomancer')).toEqual({ casts: 1, revives: 1 });
        expect(summary.iolRevives).toEqual([{ playerKey: 'Downed|Guardian', playerIndex: 1, entityId: 1, at: 5000 }]);
    });

    it('counts a caster who cast but never landed a revive, with zero revives', () => {
        // Two chronomancers cast Illusion of Life; only one of them is credited.
        // The other must still appear in byCaster — a per-caster breakdown that
        // silently omits unsuccessful casters cannot compute revives per cast.
        const summary = deriveReviveLogSummary(details([
            squadPlayer({ account: 'Hit', profession: 'Chronomancer',
                rotation: [{ id: 10244, skills: [{ castTime: 4000, duration: 0 }] }] }),
            squadPlayer({ account: 'Miss', profession: 'Chronomancer',
                rotation: [{ id: 10244, skills: [{ castTime: 100, duration: 0 }] }] }),
            squadPlayer({ account: 'Downed', down: [[1000, 5000]] }),
        ]));

        const iol = summary.utilities.get(10244)!;
        expect(iol.casts).toBe(2);
        expect(iol.revives).toBe(1);
        expect(iol.byCaster.get('Hit|Chronomancer')).toEqual({ casts: 1, revives: 1 });
        expect(iol.byCaster.get('Miss|Chronomancer')).toEqual({ casts: 1, revives: 0 });
    });

    it('carries the skill icon from the skill map onto the utility row', () => {
        const summary = deriveReviveLogSummary(details([
            squadPlayer({ account: 'Mes', profession: 'Chronomancer',
                rotation: [{ id: 10244, skills: [{ castTime: 4000, duration: 0 }] }] }),
            squadPlayer({ account: 'Downed', down: [[1000, 5000]] }),
        ], { s10244: { name: 'Illusion of Life', icon: 'https://example.test/iol.png' } }));

        expect(summary.utilities.get(10244)!.icon).toBe('https://example.test/iol.png');
    });

    it('leaves the icon null when the skill map carries none', () => {
        const summary = deriveReviveLogSummary(details([
            squadPlayer({ account: 'Mes', profession: 'Chronomancer',
                rotation: [{ id: 10244, skills: [{ castTime: 4000, duration: 0 }] }] }),
            squadPlayer({ account: 'Downed', down: [[1000, 5000]] }),
        ]));

        expect(summary.utilities.get(10244)!.icon).toBeNull();
    });

    it('excludes non-squad players', () => {
        const pug = { ...squadPlayer({ account: 'Pug', down: [[1000, 5000]] }), notInSquad: true };
        expect(deriveReviveLogSummary(details([pug])).downs).toBe(0);
    });
});

// ─── Exact hand pairing from axilog's native `revives` list (1.22.0+) ────────

describe('attributeRecovery with exact hand channels', () => {
    const channel = (over: Partial<any> = {}) => ({
        reviverKey: 'Reviver|Firebrand', reviverIndex: 0, targetKey: 'Downed|Scourge',
        start: 3000, end: 5000, ...over,
    });

    it('no longer credits a rotation channel that was on someone else', () => {
        // The rotation cast covers the stand-up, but axilog says it targeted Other.
        const result = attributeRecovery(recovery, [cast()], {
            handChannels: [channel({ targetKey: 'Other|Guardian' })],
        });
        expect(result.kind).toBe('unattributed');
        expect(result.primaryKey).toBeNull();
    });

    it('falls through to a utility when the only covering channel was on someone else', () => {
        const utility = cast({ playerKey: 'Mesmer|Chronomancer', playerIndex: 4, skillId: 10244,
            kind: 'utility', start: 4000, end: 9000 });
        const result = attributeRecovery(recovery, [cast(), utility], {
            handChannels: [channel({ targetKey: 'Other|Guardian' })],
        });
        expect(result).toMatchObject({ kind: 'utility', primaryKey: 'Mesmer|Chronomancer' });
    });

    it('gives two channels on the target a primary and an assist by overlap', () => {
        const result = attributeRecovery(recovery, [], {
            handChannels: [
                channel({ reviverKey: 'Short|Druid', reviverIndex: 3, start: 4500, end: 5000 }),
                channel({ reviverKey: 'Long|Guardian', reviverIndex: 2, start: 1200, end: 5000 }),
            ],
        });
        expect(result).toMatchObject({
            kind: 'hand', primaryKey: 'Long|Guardian', skillId: 1066, assistKeys: ['Short|Druid'],
        });
    });

    it('breaks an overlap tie by the earlier start', () => {
        // Both overlap the down (1000..5000) for its full 4000 ms.
        const result = attributeRecovery(recovery, [], {
            handChannels: [
                channel({ reviverKey: 'Late|Druid', start: 1000, end: 5000 }),
                channel({ reviverKey: 'Early|Guardian', start: 500, end: 5000 }),
            ],
        });
        expect(result).toMatchObject({ kind: 'hand', primaryKey: 'Early|Guardian', assistKeys: ['Late|Druid'] });
    });

    it('accepts a channel that ends up to 250 ms before the stand-up', () => {
        const result = attributeRecovery(recovery, [], { handChannels: [channel({ end: 4800 })] });
        expect(result).toMatchObject({ kind: 'hand', primaryKey: 'Reviver|Firebrand' });
    });

    it('rejects a channel that ended more than 250 ms before the stand-up', () => {
        const result = attributeRecovery(recovery, [], { handChannels: [channel({ end: 4700 })] });
        expect(result.kind).toBe('unattributed');
    });

    it('ignores a channel whose reviver is the recovered player', () => {
        const result = attributeRecovery(recovery, [], {
            handChannels: [channel({ reviverKey: 'Downed|Scourge', reviverIndex: 1 })],
        });
        expect(result.kind).toBe('unattributed');
    });

    it('is exactly the heuristic when no channels are given', () => {
        expect(attributeRecovery(recovery, [cast()], {})).toEqual(attributeRecovery(recovery, [cast()]));
        expect(attributeRecovery(recovery, [cast()], { handChannels: null })).toMatchObject({
            kind: 'hand', primaryKey: 'Reviver|Firebrand',
        });
    });
});

describe('deriveReviveLogSummary with native revives', () => {
    const LOG_START = 1_000_000;
    // A: reviver, B: downed and channelled by A, C: downed at the same time, stood up on their own.
    const roster = () => [
        { ...squadPlayer({ account: 'A.1', rotation: [{ id: 1066, skills: [{ castTime: 3000, duration: 3000 }] }] }), instanceID: 11 },
        { ...squadPlayer({ account: 'B.2', down: [[1000, 5000]] }), instanceID: 12 },
        { ...squadPlayer({ account: 'C.3', down: [[2000, 5500]] }), instanceID: 13 },
    ];
    const entities = [
        { id: 0, role: 'squad', account: 'A.1', instid: 11, elite_spec: 'Guardian' },
        { id: 1, role: 'squad', account: 'B.2', instid: 12, elite_spec: 'Guardian' },
        { id: 2, role: 'squad', account: 'C.3', instid: 13, elite_spec: 'Guardian' },
        { id: 3, role: 'enemy_player', account: 'E.4', instid: 14 },
    ];
    const withRevives = (revives: any[] | undefined, players = roster()) => withPlayerStatsNative({
        players,
        skillMap: {},
        native: { encounter: { log_start_ms: LOG_START }, entities: structuredClone(entities), ...(revives ? { revives } : {}) },
    });
    const abs = (ms: number) => LOG_START + ms;

    it('heuristic baseline: one channel covering two stand-ups credits both', () => {
        const summary = deriveReviveLogSummary(withRevives(undefined));
        expect(summary.players.get('A.1|Guardian')).toMatchObject({ attempts: 1, handRevives: 2 });
    });

    it('credits only the channel target, with times rebased from log_start_ms', () => {
        const summary = deriveReviveLogSummary(withRevives([
            { reviver: 0, target: 1, start_ms: abs(3000), end_ms: abs(5000), outcome: 'completed' },
        ]));
        expect(summary.players.get('A.1|Guardian')).toMatchObject({ attempts: 1, handRevives: 1 });
        expect(summary.byKind).toMatchObject({ hand: 1, unattributed: 1 });
    });

    it('gives two channels on one target a primary and an assist', () => {
        const players = roster();
        players[2] = { ...squadPlayer({ account: 'C.3', rotation: [{ id: 1066, skills: [{ castTime: 4500, duration: 500 }] }] }), instanceID: 13 };
        const summary = deriveReviveLogSummary(withRevives([
            { reviver: 0, target: 1, start_ms: abs(3000), end_ms: abs(5000), outcome: 'completed' },
            { reviver: 2, target: 1, start_ms: abs(4500), end_ms: abs(5000), outcome: 'completed' },
        ], players));
        expect(summary.players.get('A.1|Guardian')).toMatchObject({ handRevives: 1, assists: 0 });
        expect(summary.players.get('C.3|Guardian')).toMatchObject({ handRevives: 0, assists: 1, attempts: 1 });
    });

    it('joins a channel entity that is not on the roster by account, through the caller key', () => {
        // Entity 4 is a second (non-squad) entity of account A.1 with no instid of its own.
        const details = withRevives([
            { reviver: 4, target: 1, start_ms: abs(3000), end_ms: abs(5000), outcome: 'completed' },
        ]);
        details.native.entities.push({ id: 4, role: 'friendly_player', account: 'A.1' });
        const summary = deriveReviveLogSummary(details, { playerKey: (e: any) => `k:${e.account}` });
        expect(summary.players.get('k:A.1')).toMatchObject({ handRevives: 1 });
    });

    it('falls back to the heuristic when every entry involves an enemy player', () => {
        const summary = deriveReviveLogSummary(withRevives([
            { reviver: 3, target: 1, start_ms: abs(3000), end_ms: abs(5000), outcome: 'completed' },
        ]));
        expect(summary.players.get('A.1|Guardian')).toMatchObject({ handRevives: 2 });
    });

    it('falls back to the heuristic when no entry has a target (older arcdps)', () => {
        const summary = deriveReviveLogSummary(withRevives([
            { reviver: 0, target: null, start_ms: abs(3000), end_ms: abs(6000), outcome: 'cancelled' },
        ]));
        expect(summary.players.get('A.1|Guardian')).toMatchObject({ handRevives: 2 });
    });

    it('has no data without a native report (an EI-only cache entry), never zeros', () => {
        const { native: _n, ...plain } = withRevives(undefined) as any;
        const summary = deriveReviveLogSummary(plain);
        expect(summary.hasData).toBe(false);
        expect(summary.downs).toBe(0);
        expect(summary.players.size).toBe(0);
    });
});
