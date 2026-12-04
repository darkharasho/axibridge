import { describe, it, expect, vi } from 'vitest';
import {
    resolveTimestampSeconds,
    resolveDetailsUploadTime,
    pruneDetailsForStats,
    collapseTargetDamage1S,
    compactPlayerTimeSeries,
    countBoonApplications,
    buildDashboardSummaryFromDetails,
    buildManifestEntry,
    hasUsableFightDetails,
    isDetailsPermalinkNotFound,
    extractSquadGuilds,
    attachConditionMetrics,
} from '../detailsProcessing';
import * as path from 'path';
import { parseFile } from '@axiapps/axilog';

const FIXTURE = path.resolve(__dirname, '../../../test-fixtures/axilog/wvw-small.anon.zevtc');

describe('attachConditionMetrics', () => {
    it('attaches metrics from a native container with no EI targets array', () => {
        const details: any = { native: parseFile(FIXTURE, { everything: true }) };
        attachConditionMetrics(details);
        expect(Object.keys(details.conditionMetrics.summary).length).toBeGreaterThan(0);
    });

    // Conditions live only in `blocks.conditions`. A pre-migration log has no
    // container, and half-filling the payload from the EI shape would leave a
    // result that looks computed but is not.
    it('leaves an EI-only payload alone rather than half-filling it', () => {
        const details: any = { players: [{ account: 'a' }], targets: [{ buffs: [] }] };
        attachConditionMetrics(details);
        expect(details.conditionMetrics).toBeUndefined();
    });

    it('does not recompute when metrics are already attached', () => {
        const sentinel = { summary: {}, playerConditions: {}, meta: {} };
        const details: any = { native: {}, conditionMetrics: sentinel };
        attachConditionMetrics(details);
        expect(details.conditionMetrics).toBe(sentinel);
    });
});

describe('extractSquadGuilds', () => {
    const ZERO = '00000000-0000-0000-0000-000000000000';

    it('returns squad guild ids by frequency, uppercased, capped at 3', () => {
        const players = [
            { account: 'a.1', guildID: 'aaa-1' },
            { account: 'b.1', guildID: 'AAA-1' },
            { account: 'c.1', guildID: 'BBB-2' },
            { account: 'd.1', guildID: 'BBB-2' },
            { account: 'e.1', guildID: 'BBB-2' },
            { account: 'f.1', guildID: 'CCC-3' },
            { account: 'g.1', guildID: 'DDD-4' },
            { account: 'h.1', guildID: ZERO },
            { account: 'i.1' },
            { account: 'pug.1', guildID: 'EEE-5', notInSquad: true },
        ];
        expect(extractSquadGuilds({ players })).toEqual(['BBB-2', 'AAA-1', 'CCC-3']);
    });

    it('returns undefined when no squad player has a real guild', () => {
        expect(extractSquadGuilds({ players: [{ account: 'a.1', guildID: ZERO }] })).toBeUndefined();
        expect(extractSquadGuilds({ players: [] })).toBeUndefined();
        expect(extractSquadGuilds({})).toBeUndefined();
    });
});

// ─── countBoonApplications ────────────────────────────────────────────────────

describe('countBoonApplications', () => {
    it('sums the positive deltas of a [time, activeBoons] timeline', () => {
        // boons go 0→3 (apply 3), 3→2 (one expires), 2→5 (apply 3) = 6 applications
        const states: Array<[number, number]> = [[0, 0], [100, 3], [200, 2], [300, 5]];
        expect(countBoonApplications(states)).toBe(6);
    });

    it('returns 0 for missing / empty / malformed input', () => {
        expect(countBoonApplications(undefined)).toBe(0);
        expect(countBoonApplications(null)).toBe(0);
        expect(countBoonApplications([])).toBe(0);
        expect(countBoonApplications([[0, 4]])).toBe(0); // single point, no delta
    });
});

// ─── resolveTimestampSeconds ──────────────────────────────────────────────────

describe('resolveTimestampSeconds', () => {
    it('returns undefined for null / undefined / empty string', () => {
        expect(resolveTimestampSeconds(null)).toBeUndefined();
        expect(resolveTimestampSeconds(undefined)).toBeUndefined();
        expect(resolveTimestampSeconds('')).toBeUndefined();
    });

    it('returns undefined for non-finite numbers', () => {
        expect(resolveTimestampSeconds(NaN)).toBeUndefined();
        expect(resolveTimestampSeconds(Infinity)).toBeUndefined();
    });

    it('returns undefined for zero or negative numbers', () => {
        expect(resolveTimestampSeconds(0)).toBeUndefined();
        expect(resolveTimestampSeconds(-1)).toBeUndefined();
    });

    it('divides millisecond timestamps (>1e12) by 1000', () => {
        const ms = 1700000000000; // 2023-11-14T…
        const expected = Math.floor(ms / 1000);
        expect(resolveTimestampSeconds(ms)).toBe(expected);
    });

    it('returns seconds timestamps (<=1e12) unchanged', () => {
        const sec = 1700000000;
        expect(resolveTimestampSeconds(sec)).toBe(sec);
    });

    it('parses numeric string milliseconds', () => {
        const ms = 1700000000000;
        expect(resolveTimestampSeconds(String(ms))).toBe(Math.floor(ms / 1000));
    });

    it('parses numeric string seconds', () => {
        expect(resolveTimestampSeconds('1700000000')).toBe(1700000000);
    });

    it('parses ISO 8601 date string', () => {
        const iso = '2023-11-14T22:13:20.000Z';
        const expected = Math.floor(Date.parse(iso) / 1000);
        expect(resolveTimestampSeconds(iso)).toBe(expected);
    });

    it('parses ISO 8601 date string with numeric timezone offset (missing colon)', () => {
        // Some EI JSON uses "+0100" instead of "+01:00"
        const iso = '2023-11-14T23:13:20+0100';
        const result = resolveTimestampSeconds(iso);
        expect(result).toBeTruthy();
        expect(typeof result).toBe('number');
    });

    it('returns undefined for unparseable strings', () => {
        expect(resolveTimestampSeconds('not-a-date')).toBeUndefined();
    });

    it('floors fractional values', () => {
        expect(resolveTimestampSeconds(1700000000.9)).toBe(1700000000);
    });
});

// ─── resolveDetailsUploadTime ─────────────────────────────────────────────────

describe('resolveDetailsUploadTime', () => {
    it('uses details.uploadTime first', () => {
        const d = { uploadTime: 1700000000 };
        expect(resolveDetailsUploadTime(d)).toBe(1700000000);
    });

    it('falls back to fallback.uploadTime when details.uploadTime is absent', () => {
        const d = { timeStart: '2023-01-01T00:00:00.000Z' };
        const fallback = { uploadTime: 1700000000 };
        expect(resolveDetailsUploadTime(d, fallback)).toBe(1700000000);
    });

    it('falls back through the chain: timeStartStd → timeStart → timeEndStd → timeEnd', () => {
        expect(resolveDetailsUploadTime({ timeStartStd: 1700000001 })).toBe(1700000001);
        expect(resolveDetailsUploadTime({ timeStart: 1700000002 })).toBe(1700000002);
        expect(resolveDetailsUploadTime({ timeEndStd: 1700000003 })).toBe(1700000003);
        expect(resolveDetailsUploadTime({ timeEnd: 1700000004 })).toBe(1700000004);
    });

    it('returns undefined when all fields are absent', () => {
        expect(resolveDetailsUploadTime({})).toBeUndefined();
        expect(resolveDetailsUploadTime(null)).toBeUndefined();
    });
});

// ─── pruneDetailsForStats ─────────────────────────────────────────────────────

describe('pruneDetailsForStats', () => {
    it('returns non-object inputs unchanged', () => {
        expect(pruneDetailsForStats(null)).toBeNull();
        expect(pruneDetailsForStats('string')).toBe('string');
        expect(pruneDetailsForStats(42)).toBe(42);
    });

    it('passes through all fields except denied ones', () => {
        const details = {
            players: [],
            targets: [],
            fightName: 'Eternal Coliseum',
            durationMS: 60000,
            success: true,
            permalink: 'https://dps.report/abc',
            mechanics: [{ name: 'Stomp', data: [] }],
            __unknown__: 'should survive'
        };
        const pruned = pruneDetailsForStats(details);
        expect(pruned.fightName).toBe('Eternal Coliseum');
        expect(pruned.durationMS).toBe(60000);
        expect(pruned.success).toBe(true);
        expect(pruned.permalink).toBe('https://dps.report/abc');
        expect(pruned.__unknown__).toBe('should survive');
        expect(pruned.mechanics).toBeUndefined();
    });

    it('passes through all player fields', () => {
        const player = {
            name: 'Alice',
            profession: 'Guardian',
            __secret__: 'keep me',
            dpsAll: [{ dps: 10000 }]
        };
        const pruned = pruneDetailsForStats({ players: [player], targets: [] });
        const p = pruned.players[0];
        expect(p.name).toBe('Alice');
        expect(p.profession).toBe('Guardian');
        expect(p.dpsAll).toBeDefined();
        expect(p.__secret__).toBe('keep me');
    });

    it('keeps guildID on pruned players (feeds report guild detection)', () => {
        const pruned = pruneDetailsForStats({
            players: [{ name: 'A', guildID: 'g-1', dpsAll: [{ dps: 1 }] }],
            targets: []
        });
        expect(pruned.players[0].guildID).toBe('g-1');
    });

    it('attaches boonsAppliedCount from boonsStates and still strips the heavy timeline', () => {
        const player = {
            name: 'Booner',
            notInSquad: false,
            // 0→3 (apply 3), 3→5 (apply 2) = 5 applications
            boonsStates: [[0, 0], [100, 3], [200, 5]],
        };
        const pruned = pruneDetailsForStats({ players: [player], targets: [] });
        const p = pruned.players[0];
        expect(p.boonsAppliedCount).toBe(5);
        expect(p.boonsStates).toBeUndefined(); // heavy timeline still pruned
    });

    it('passes through all target fields', () => {
        const target = {
            id: 1,
            name: 'Enemy',
            isFake: false,
            __extra__: 'keep me'
        };
        const pruned = pruneDetailsForStats({ players: [], targets: [target] });
        const t = pruned.targets[0];
        expect(t.id).toBe(1);
        expect(t.name).toBe('Enemy');
        expect(t.__extra__).toBe('keep me');
    });

    it('prunes combatReplayData on targets to only start/down/dead', () => {
        const target = {
            id: 1,
            combatReplayData: [
                { start: 0, down: 1000, dead: 2000, secret: 'nope' }
            ]
        };
        const pruned = pruneDetailsForStats({ targets: [target], players: [] });
        const entry = pruned.targets[0].combatReplayData[0];
        expect(entry.start).toBe(0);
        expect(entry.down).toBe(1000);
        expect(entry.dead).toBe(2000);
        expect(entry.secret).toBeUndefined();
    });

    it('handles combatReplayData as object (not array)', () => {
        const target = {
            id: 1,
            combatReplayData: { start: 100, down: 200, dead: 300, extra: 'drop' }
        };
        const pruned = pruneDetailsForStats({ targets: [target], players: [] });
        const crd = pruned.targets[0].combatReplayData;
        expect(crd.start).toBe(100);
        expect(crd.extra).toBeUndefined();
    });

    // EI v3.24 requires combat-replay parsing to emit distToCom/stackDist, so we
    // always parse replay — but the `parseCombatReplay` setting controls whether
    // the heavy position arrays are kept. keepReplayPositions=false retains the
    // coarse statsAll scalars (and combatReplayMetaData as a "has-scalars" marker)
    // while dropping per-actor positions, matching the old low-cost behavior.
    describe('combat replay position retention', () => {
        const makeDetails = () => ({
            combatReplayMetaData: { inchToPixel: 0.01, pollingRate: 150 },
            players: [{
                name: 'Alice',
                statsAll: [{ distToCom: 188, stackDist: 1266 }],
                combatReplayData: { start: 0, down: [], dead: [], positions: [[1, 2], [3, 4]] },
            }],
            targets: [{
                id: 1,
                combatReplayData: [{ start: 0, down: 100, dead: 200, positions: [[5, 6]] }],
            }],
        });

        it('keeps positions and metadata by default', () => {
            const pruned = pruneDetailsForStats(makeDetails());
            expect(pruned.combatReplayMetaData).toBeDefined();
            expect(pruned.players[0].combatReplayData.positions).toEqual([[1, 2], [3, 4]]);
            expect(pruned.targets[0].combatReplayData[0].positions).toEqual([[5, 6]]);
        });

        it('keeps positions when keepReplayPositions=true', () => {
            const pruned = pruneDetailsForStats(makeDetails(), { keepReplayPositions: true });
            expect(pruned.players[0].combatReplayData.positions).toEqual([[1, 2], [3, 4]]);
        });

        it('drops positions but keeps statsAll scalars and metadata when keepReplayPositions=false', () => {
            const pruned = pruneDetailsForStats(makeDetails(), { keepReplayPositions: false });
            // Coarse distance scalars survive — Closest to Tag still works.
            expect(pruned.players[0].statsAll[0].distToCom).toBe(188);
            expect(pruned.players[0].statsAll[0].stackDist).toBe(1266);
            // Marker that the log was parsed with replay (so cache isn't treated stale).
            expect(pruned.combatReplayMetaData).toBeDefined();
            // Heavy position arrays are gone.
            expect(pruned.players[0].combatReplayData?.positions).toBeUndefined();
            expect(pruned.targets[0].combatReplayData?.[0]?.positions).toBeUndefined();
        });

        // parseCombatReplay defaults to false, and revive tracking needs the
        // players' down/dead intervals. Dropping the whole object made every
        // default-settings log read as "predates revive tracking".
        it('keeps player down/dead intervals when keepReplayPositions=false', () => {
            const details: any = makeDetails();
            details.players[0].combatReplayData = { start: 0, down: [[1000, 4000]], dead: [], positions: [[1, 2]] };
            const pruned = pruneDetailsForStats(details, { keepReplayPositions: false });
            expect(pruned.players[0].combatReplayData).toEqual({ start: 0, down: [[1000, 4000]], dead: [] });
        });
    });

    it('handles missing players / targets arrays gracefully', () => {
        const pruned = pruneDetailsForStats({ fightName: 'Test' });
        expect(pruned.players).toBeUndefined();
        expect(pruned.targets).toBeUndefined();
        expect(pruned.fightName).toBe('Test');
    });
});

// ─── buildDashboardSummaryFromDetails ─────────────────────────────────────────

describe('buildDashboardSummaryFromDetails', () => {
    it('returns zeroed summary for empty payload', () => {
        const summary = buildDashboardSummaryFromDetails({});
        expect(summary.hasPlayers).toBe(false);
        expect(summary.hasTargets).toBe(false);
        expect(summary.squadCount).toBe(0);
        expect(summary.enemyCount).toBe(0);
        expect(summary.isWin).toBeNull();
        expect(summary.squadDeaths).toBe(0);
        expect(summary.enemyDeaths).toBe(0);
    });

    it('excludes notInSquad players from squadCount', () => {
        // dpsAll marks both as combat-active; squadCount excludes players
        // who did nothing at all, which is not what this test is about.
        const players = [
            { notInSquad: false, defenses: [{}], dpsAll: [{ damage: 10 }] },
            { notInSquad: true, defenses: [{}], dpsAll: [{ damage: 10 }] },
        ];
        const summary = buildDashboardSummaryFromDetails({ players, targets: [] });
        expect(summary.squadCount).toBe(1);
    });

    it('counts squad deaths from defenses[0].deadCount', () => {
        const players = [
            { defenses: [{ downCount: 2, deadCount: 1 }] },
        ];
        const summary = buildDashboardSummaryFromDetails({ players, targets: [] });
        expect(summary.squadDeaths).toBe(1);
    });

    it('accumulates enemy downs/deaths from statsTargets', () => {
        const players = [
            {
                statsTargets: [[{ downed: 3, killed: 2 }]],
                defenses: [{}]
            },
        ];
        const summary = buildDashboardSummaryFromDetails({ players, targets: [] });
        expect(summary.enemyDeaths).toBe(2);
    });

    // ─── Enemy downs/kills: per-target split (EI) vs whole-fight (axilog) ─────
    // EI emits `downed`/`killed` on every statsTargets entry; axilog emits one
    // `{ totalDmg }` entry per target (~80) and no split at all. Substitution
    // therefore requires a POPULATED but splitless roster — the axilog shape.
    //
    // statsAll[0] is NOT equal to the per-target sum (it also counts non-target
    // foes: 63 vs 136 on test-fixtures/boon/20260128-190427.json, 18/55 players
    // disagreeing), so these tests pin that EI never reaches the fallback —
    // neither via a present split nor via an empty roster — while axilog does.

    it('prefers the per-target statsTargets split when present (Elite Insights shape)', () => {
        const players = [
            {
                // statsAll disagrees on purpose: the per-target split must win.
                statsAll: [{ downed: 99, killed: 99 }],
                statsTargets: [[{ downed: 2, killed: 1 }], [{ downed: 1, killed: 1 }]],
                defenses: [{}],
            },
        ];
        const summary = buildDashboardSummaryFromDetails({ players, targets: [] });
        expect(summary.enemyDeaths).toBe(2);
    });

    it('honours an explicit per-target zero rather than falling back (Elite Insights shape)', () => {
        // A genuine 0/0 split is data, not absence — statsAll must NOT be used.
        const players = [
            {
                statsAll: [{ downed: 7, killed: 7 }],
                statsTargets: [[{ downed: 0, killed: 0 }]],
                defenses: [{ downCount: 1, deadCount: 0 }],
            },
        ];
        const summary = buildDashboardSummaryFromDetails({ players, targets: [] });
        expect(summary.enemyDeaths).toBe(0);
        expect(summary.isWin).toBe(false);
    });

    it('stays at zero when neither statsTargets nor statsAll carry downs/kills', () => {
        const players = [{ statsTargets: [[{ totalDmg: 10 }]], defenses: [{}] }];
        const summary = buildDashboardSummaryFromDetails({ players, targets: [] });
        expect(summary.enemyDeaths).toBe(0);
    });

    it('determines win when enemy downs > squad downs', () => {
        const players = [
            {
                statsTargets: [[{ downed: 5, killed: 3 }]],
                defenses: [{ downCount: 1, deadCount: 0 }]
            },
        ];
        const summary = buildDashboardSummaryFromDetails({ players, targets: [] });
        expect(summary.isWin).toBe(true);
    });

    it('determines loss when squad downs > enemy downs', () => {
        const players = [
            {
                statsTargets: [[{ downed: 0, killed: 0 }]],
                defenses: [{ downCount: 5, deadCount: 3 }]
            },
        ];
        const summary = buildDashboardSummaryFromDetails({ players, targets: [] });
        expect(summary.isWin).toBe(false);
    });

    it('falls back to details.success when no downs recorded', () => {
        const players = [{ defenses: [{}], statsTargets: [] }];
        const summary = buildDashboardSummaryFromDetails({ players, targets: [], success: true });
        expect(summary.isWin).toBe(true);
    });

    it('defaults isWin to false when no downs and no success field', () => {
        const players = [{ defenses: [{}], statsTargets: [] }];
        const summary = buildDashboardSummaryFromDetails({ players, targets: [] });
        expect(summary.isWin).toBe(false);
    });

    it('counts non-fake targets', () => {
        const targets = [
            { isFake: false },
            { isFake: true },
            { isFake: false },
        ];
        const summary = buildDashboardSummaryFromDetails({ players: [], targets });
        expect(summary.enemyCount).toBe(2);
    });

    it('sets hasTargets based on targets array presence', () => {
        expect(buildDashboardSummaryFromDetails({ players: [], targets: [{ isFake: false }] }).hasTargets).toBe(true);
        expect(buildDashboardSummaryFromDetails({ players: [], targets: [] }).hasTargets).toBe(false);
    });

    it('counts duplicate squad entries for one account as one person', () => {
        const summary = buildDashboardSummaryFromDetails({
            players: [
                { account: 'Dup.1234', name: 'Char A', profession: 'Specter', notInSquad: false, activeTimes: [45000], defenses: [{ downCount: 1, deadCount: 1 }] },
                { account: 'Dup.1234', name: 'Char A', profession: 'Daredevil', notInSquad: false, activeTimes: [15000], defenses: [{ downCount: 0, deadCount: 1 }] },
                { account: 'Solo.5678', name: 'Char B', profession: 'Guardian', notInSquad: false, activeTimes: [60000], defenses: [{ downCount: 0, deadCount: 0 }], dpsAll: [{ damage: 500 }] }
            ],
            targets: []
        });
        expect(summary.squadCount).toBe(2);
        // deaths keep summing every entry — each is a real time-slice
        expect(summary.squadDeaths).toBe(2);
    });

    it('reports 43 (+4) for a Log-21-shaped roster (43 people across 51 squad entries)', () => {
        const players: any[] = [];
        for (let i = 0; i < 40; i++) {
            players.push({ account: `Member.${1000 + i}`, name: `Squaddie ${i}`, profession: 'Guardian', notInSquad: false, activeTimes: [60000], defenses: [{ downCount: 0, deadCount: 0 }], dpsAll: [{ damage: 500 }] });
        }
        for (let i = 0; i < 5; i++) {
            players.push({ account: 'Dash.8715', name: 'Celeana S', profession: 'Thief', notInSquad: false, activeTimes: [5000 + i], defenses: [{ downCount: 0, deadCount: 0 }], dpsAll: [{ damage: 500 }] });
        }
        for (let i = 0; i < 3; i++) {
            players.push({ account: 'Tangella.4031', name: 'Tanggella', profession: 'Ranger', notInSquad: false, activeTimes: [10000 + i], defenses: [{ downCount: 0, deadCount: 0 }], dpsAll: [{ damage: 500 }] });
        }
        for (let i = 0; i < 3; i++) {
            players.push({ account: 'Ayumi Anime.1426', name: 'Bàe Suzy', profession: 'Ranger', notInSquad: false, activeTimes: [12000 + i], defenses: [{ downCount: 0, deadCount: 0 }], dpsAll: [{ damage: 500 }] });
        }
        for (let i = 0; i < 4; i++) {
            players.push({ account: `Pug.${2000 + i}`, name: `Pug ${i}`, profession: 'Necromancer', notInSquad: true, activeTimes: [60000], defenses: [{ downCount: 0, deadCount: 0 }], dpsAll: [{ damage: 500 }] });
        }
        const summary = buildDashboardSummaryFromDetails({ players, targets: [] });
        expect(summary.squadCount).toBe(43);
    });
});

// ─── buildManifestEntry ───────────────────────────────────────────────────────

describe('buildManifestEntry', () => {
    it('uses details.id when present', () => {
        const entry = buildManifestEntry({ id: 'custom-id', players: [] }, '/a.zevtc', 0);
        expect(entry.id).toBe('custom-id');
    });

    it('generates fallback id from index when details.id is absent', () => {
        const entry = buildManifestEntry({ players: [] }, '/a.zevtc', 4);
        expect(entry.id).toBe('dev-log-5');
    });

    it('stores filePath correctly', () => {
        const entry = buildManifestEntry({}, '/path/to/file.zevtc', 0);
        expect(entry.filePath).toBe('/path/to/file.zevtc');
    });

    it('counts squad vs non-squad players', () => {
        const players = [
            { notInSquad: false },
            { notInSquad: false },
            { notInSquad: true },
        ];
        const entry = buildManifestEntry({ players }, '/f', 0);
        expect(entry.playerCount).toBe(3);
        expect(entry.squadCount).toBe(2);
        expect(entry.nonSquadCount).toBe(1);
    });

    it('handles absent players array', () => {
        const entry = buildManifestEntry({}, '/f', 0);
        expect(entry.playerCount).toBe(0);
        expect(entry.squadCount).toBe(0);
    });

    it('resolves uploadTime via resolveDetailsUploadTime', () => {
        const entry = buildManifestEntry({ uploadTime: 1700000000 }, '/f', 0);
        expect(entry.uploadTime).toBe(1700000000);
    });

    it('dedupes manifest squad/non-squad counts but keeps raw playerCount', () => {
        const entry = buildManifestEntry({
            players: [
                { account: 'Dup.1234', name: 'Char A', notInSquad: false },
                { account: 'Dup.1234', name: 'Char A', notInSquad: false },
                { account: 'Pug.9999', name: 'Char C', notInSquad: true }
            ]
        }, '/tmp/log.zevtc', 0);
        expect(entry.playerCount).toBe(3);
        expect(entry.squadCount).toBe(1);
        expect(entry.nonSquadCount).toBe(1);
    });
});

// ─── hasUsableFightDetails ────────────────────────────────────────────────────

describe('hasUsableFightDetails', () => {
    it('returns false for null / undefined', () => {
        expect(hasUsableFightDetails(null)).toBe(false);
        expect(hasUsableFightDetails(undefined)).toBe(false);
    });

    it('returns false when players array is empty', () => {
        expect(hasUsableFightDetails({ players: [] })).toBe(false);
    });

    it('returns false when players is not an array', () => {
        expect(hasUsableFightDetails({ players: null })).toBe(false);
    });

    it('returns true when at least one player is present', () => {
        expect(hasUsableFightDetails({ players: [{ name: 'Alice' }] })).toBe(true);
    });
});

// ─── isDetailsPermalinkNotFound ───────────────────────────────────────────────

describe('isDetailsPermalinkNotFound', () => {
    it('returns true for a 404 details-http-error', () => {
        expect(isDetailsPermalinkNotFound({ error: 'details-http-error', statusCode: 404 })).toBe(true);
    });

    it('returns false when statusCode is not 404', () => {
        expect(isDetailsPermalinkNotFound({ error: 'details-http-error', statusCode: 403 })).toBe(false);
    });

    it('returns false when error code does not match', () => {
        expect(isDetailsPermalinkNotFound({ error: 'other-error', statusCode: 404 })).toBe(false);
    });

    it('returns false for null', () => {
        expect(isDetailsPermalinkNotFound(null)).toBe(false);
    });

    it('is case-insensitive for the error string', () => {
        expect(isDetailsPermalinkNotFound({ error: 'DETAILS-HTTP-ERROR', statusCode: 404 })).toBe(true);
    });
});

describe('targetDamage1S collapse', () => {
    it('sums every target\'s phase 0 into one [[series]] (axilog [target][phase][second])', () => {
        const t1 = [0, 10, 20, 30];
        const t2 = [0, 5, 5];
        expect(collapseTargetDamage1S([[t1, [9, 9]], [t2]])).toEqual([[[0, 15, 25, 30]]]);
    });

    it('returns undefined where readers would fall back to damage1S anyway', () => {
        expect(collapseTargetDamage1S(undefined)).toBeUndefined();
        expect(collapseTargetDamage1S([])).toBeUndefined();
        expect(collapseTargetDamage1S([[[]]])).toBeUndefined();
    });

    it('is applied by pruneDetailsForStats, which also drops targetPowerDamage1S', () => {
        const details = {
            players: [{
                name: 'a',
                targetDamage1S: [[[0, 1, 2]], [[0, 2, 4]]],
                targetPowerDamage1S: [[[0, 1, 2]], [[0, 2, 4]]],
            }],
        };
        const pruned = pruneDetailsForStats(details);
        expect(pruned.players[0].targetDamage1S).toEqual([[[0, 3, 6]]]);
        expect(pruned.players[0]).not.toHaveProperty('targetPowerDamage1S');
        // The caller's copy is untouched.
        expect(details.players[0].targetDamage1S).toHaveLength(2);
    });
});

describe('compactPlayerTimeSeries (disk-cache read)', () => {
    it('compacts details pruned before the collapse existed, keeping derived fields', () => {
        const details = {
            players: [{
                name: 'a',
                boonsAppliedCount: 7,
                targetDamage1S: [[[0, 1, 2]], [[0, 2, 4]]],
                targetPowerDamage1S: [[[0, 1, 2]]],
            }],
        };
        const out = compactPlayerTimeSeries(details);
        expect(out.players[0]).toEqual({ name: 'a', boonsAppliedCount: 7, targetDamage1S: [[[0, 3, 6]]] });
    });

    it('returns the same object when already compact (idempotent)', () => {
        const details = { players: [{ name: 'a', targetDamage1S: [[[0, 3, 6]]] }, { name: 'b' }] };
        expect(compactPlayerTimeSeries(details)).toBe(details);
        const once = compactPlayerTimeSeries({ players: [{ targetDamage1S: [[[0, 1]], [[0, 1]]] }] });
        expect(compactPlayerTimeSeries(once)).toBe(once);
    });
});
