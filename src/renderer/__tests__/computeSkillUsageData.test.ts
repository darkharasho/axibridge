import { describe, it, expect } from 'vitest';
import { GENERIC_SKILL_ICON } from '@axiapps/bridge-metrics';
import { computeSkillUsageData } from '../stats/computeSkillUsageData';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

/**
 * The cases below are written in the EI vocabulary they were born in
 * (`players[].rotation`, `skillMap`, `activeTimes`, `durationMS`); since
 * unit 7 the compute reads only `details.native`, so `toNative` restates each
 * fixture as the native container: squad / friendly_player entities,
 * `blocks.rotation.by_entity[id].casts` (one cast per old `skills[]` entry,
 * absent when the old player had no `rotation`), `blocks.replay` active_ms,
 * `encounter.duration_ms`, and `catalogs.skills` keyed by the UNSIGNED id with
 * native spellings (`auto_attack`, `is_*_proc`, omitted when false).
 */
const toNative = (ei: any) => {
    const players: any[] = ei.players ?? [];
    const skills: Record<string, any> = {};
    for (const [k, v] of Object.entries<any>(ei.skillMap ?? {})) {
        const id = Number(k.slice(1));
        const entry: any = { name: v.name };
        if (v.icon) entry.icon = v.icon;
        if (typeof v.autoAttack === 'boolean') entry.auto_attack = v.autoAttack;
        if (v.isTraitProc) entry.is_trait_proc = true;
        if (v.isGearProc) entry.is_gear_proc = true;
        if (v.isUnconditionalProc) entry.is_unconditional_proc = true;
        skills[String(id < 0 ? id + 2 ** 32 : id)] = entry;
    }
    const rotation: Record<string, any> = {};
    const replay: Record<string, any> = {};
    players.forEach((p, id) => {
        replay[id] = { active_ms: Array.isArray(p.activeTimes) ? p.activeTimes[0] : 0 };
        if (!p.rotation) return;
        rotation[id] = {
            casts: p.rotation.flatMap((r: any) => (r.skills ?? []).map((sk: any) => ({
                skill_id: r.id === undefined ? 0 : (r.id < 0 ? r.id + 2 ** 32 : r.id),
                cast_time_ms: sk.time ?? 0, duration_ms: 0, time_gained_ms: 0, quickness: 0,
            }))),
        };
    });
    return {
        fightName: ei.fightName,
        native: {
            axilog: { schema: '1.0' },
            encounter: ei.durationMS === undefined ? {} : { duration_ms: ei.durationMS },
            entities: players.map((p, id) => ({
                id, account: p.account, character: p.name, role: p.notInSquad ? 'friendly_player' : 'squad',
                elite_spec: p.profession,
            })),
            catalogs: { skills },
            blocks: { rotation: { by_entity: rotation }, replay: { by_entity: replay } },
            coverage: {},
        },
    };
};

const makeLog = (overrides: Record<string, any> = {}) => ({
    id: 'log-1',
    filePath: '/logs/log-1.zevtc',
    uploadTime: 1700000000,
    details: toNative({
        fightName: 'Test Fight',
        durationMS: 60000,
        skillMap: {
            s1001: { name: 'Sword Strike', icon: 'https://example.com/sword.png' },
            s1002: { name: 'Fireball' },
        },
        players: [
            {
                account: 'Alice.1234',
                name: 'Alice',
                profession: 'Guardian',
                notInSquad: false,
                activeTimes: [30000],
                rotation: [
                    { id: 1001, skills: [{ time: 100 }, { time: 200 }] },
                    { id: 1002, skills: [{ time: 300 }] },
                ],
            },
            {
                account: 'Bob.5678',
                name: 'Bob',
                profession: 'Warrior',
                notInSquad: false,
                activeTimes: [45000],
                rotation: [
                    { id: 1001, skills: [{ time: 100 }] },
                ],
            },
        ],
        ...overrides,
    }),
});

// ─── Basic structure ───────────────────────────────────────────────────────────

describe('computeSkillUsageData — basic structure', () => {
    it('returns empty results for empty validLogs', () => {
        const result = computeSkillUsageData([]);
        expect(result.logRecords).toHaveLength(0);
        expect(result.players).toHaveLength(0);
        expect(result.skillOptions).toHaveLength(0);
        expect(result.resUtilitySkills).toEqual([]);
    });

    it('produces one logRecord per input log', () => {
        const result = computeSkillUsageData([makeLog()]);
        expect(result.logRecords).toHaveLength(1);
    });

    it('produces multiple logRecords for multiple logs', () => {
        const log2 = { ...makeLog(), id: 'log-2', filePath: '/logs/log-2.zevtc' };
        const result = computeSkillUsageData([makeLog(), log2]);
        expect(result.logRecords).toHaveLength(2);
    });
});

// ─── skillOptions ──────────────────────────────────────────────────────────────

describe('skillOptions', () => {
    it('aggregates skill totals across all players and logs', () => {
        const result = computeSkillUsageData([makeLog()]);
        const sword = result.skillOptions.find((s) => s.id === 's1001');
        const fire = result.skillOptions.find((s) => s.id === 's1002');
        // Alice used Sword Strike 2x, Bob 1x → total 3
        expect(sword?.total).toBe(3);
        // Alice used Fireball 1x
        expect(fire?.total).toBe(1);
    });

    it('sorts skillOptions by total descending', () => {
        const result = computeSkillUsageData([makeLog()]);
        const totals = result.skillOptions.map((s) => s.total);
        expect(totals).toEqual([...totals].sort((a, b) => b - a));
    });

    it('resolves skill name from skillMap', () => {
        const result = computeSkillUsageData([makeLog()]);
        const sword = result.skillOptions.find((s) => s.id === 's1001');
        expect(sword?.name).toBe('Sword Strike');
    });

    it('falls back to "Skill <id>" when skill is not in skillMap', () => {
        const log = makeLog({ skillMap: {} }); // empty skill map
        const result = computeSkillUsageData([log]);
        const skill = result.skillOptions.find((s) => s.id === 's1001');
        expect(skill?.name).toBe('Skill 1001');
    });

    it('labels the default dodge action when the skill map has no name', () => {
        const log = makeLog({
            skillMap: {},
            players: [{
                account: 'Alice.1234',
                profession: 'Guardian',
                activeTimes: [30000],
                rotation: [{ id: 23275, skills: [{ time: 100 }] }],
            }],
        });
        const result = computeSkillUsageData([log]);
        const dodge = result.skillOptions.find((s) => s.id === 's23275');
        expect(dodge?.name).toBe('Dodge');
    });

    it('labels the default dodge when the skill map holds the "Skill <id>" placeholder', () => {
        // axilog names a skill from the arcdps log's own skill table and
        // synthesizes `Skill <id>` when that table named nothing — a truthy
        // string, so a plain `skillMap[id]?.name || …` chain takes it and the
        // override never fires. Every log parsed before axilog learned the
        // dodge name is persisted in exactly this shape.
        const log = makeLog({
            skillMap: { s23275: { name: 'Skill 23275', icon: 'dodge.png' } },
            players: [{
                account: 'Alice.1234',
                profession: 'Berserker',
                activeTimes: [30000],
                rotation: [{ id: 23275, skills: [{ time: 100 }] }],
            }],
        });
        const result = computeSkillUsageData([log]);
        const dodge = result.skillOptions.find((s) => s.id === 's23275');
        expect(dodge?.name).toBe('Dodge');
        expect(dodge?.icon).toBe('dodge.png');
    });

    it('keeps the "Skill <id>" placeholder for an id with no override', () => {
        // The GW2-API naming gap is axilog's to close; here the placeholder is
        // still the honest answer, and must not be mistaken for a real name.
        const log = makeLog({
            skillMap: { s14404: { name: 'Skill 14404' } },
            players: [{
                account: 'Alice.1234',
                profession: 'Berserker',
                activeTimes: [30000],
                rotation: [{ id: 14404, skills: [{ time: 100 }] }],
            }],
        });
        const result = computeSkillUsageData([log]);
        expect(result.skillOptions.find((s) => s.id === 's14404')?.name).toBe('Skill 14404');
    });

    it('does not mistake a real name that merely starts with "Skill" for a placeholder', () => {
        const log = makeLog({
            skillMap: { s23275: { name: 'Skill 999' } },
            players: [{
                account: 'Alice.1234',
                profession: 'Berserker',
                activeTimes: [30000],
                rotation: [{ id: 23275, skills: [{ time: 100 }] }],
            }],
        });
        const result = computeSkillUsageData([log]);
        expect(result.skillOptions.find((s) => s.id === 's23275')?.name).toBe('Skill 999');
    });

    it('includes icon from skillMap when present', () => {
        const result = computeSkillUsageData([makeLog()]);
        const sword = result.skillOptions.find((s) => s.id === 's1001');
        expect(sword?.icon).toBe('https://example.com/sword.png');
    });

    it('icon falls back to the generic skill icon when the catalog has none', () => {
        // Unit 7: the parse shim used to backfill this; the native reader does it.
        const result = computeSkillUsageData([makeLog()]);
        const fire = result.skillOptions.find((s) => s.id === 's1002');
        expect(fire?.icon).toBe(GENERIC_SKILL_ICON);
    });

    it('accumulates totals across multiple logs', () => {
        const log2 = { ...makeLog(), id: 'log-2', filePath: '/logs/log-2.zevtc' };
        const result = computeSkillUsageData([makeLog(), log2]);
        const sword = result.skillOptions.find((s) => s.id === 's1001');
        // 3 per log × 2 logs = 6
        expect(sword?.total).toBe(6);
    });
});

// ─── players ──────────────────────────────────────────────────────────────────

describe('players', () => {
    it('creates one player entry per unique account+profession', () => {
        const result = computeSkillUsageData([makeLog()]);
        expect(result.players).toHaveLength(2);
    });

    it('excludes notInSquad players', () => {
        const log = makeLog({
            players: [
                {
                    account: 'Ghost.9999',
                    profession: 'Thief',
                    notInSquad: true,
                    activeTimes: [10000],
                    rotation: [{ id: 1001, skills: [{}] }],
                },
            ],
        });
        const result = computeSkillUsageData([log]);
        expect(result.players).toHaveLength(0);
    });

    it('accumulates skillTotals per player', () => {
        const result = computeSkillUsageData([makeLog()]);
        const alice = result.players.find((p) => p.account === 'Alice.1234');
        expect(alice?.skillTotals['s1001']).toBe(2);
        expect(alice?.skillTotals['s1002']).toBe(1);
    });

    it('accumulates log count across multiple logs', () => {
        const log2 = { ...makeLog(), id: 'log-2', filePath: '/logs/log-2.zevtc' };
        const result = computeSkillUsageData([makeLog(), log2]);
        const alice = result.players.find((p) => p.account === 'Alice.1234');
        expect(alice?.logs).toBe(2);
    });

    it('accumulates totalActiveSeconds across multiple logs', () => {
        const log2 = { ...makeLog(), id: 'log-2', filePath: '/logs/log-2.zevtc' };
        const result = computeSkillUsageData([makeLog(), log2]);
        const alice = result.players.find((p) => p.account === 'Alice.1234');
        // activeTimes[0] = 30000ms = 30s per log, 2 logs → 60s
        expect(alice?.totalActiveSeconds).toBeCloseTo(60);
    });

    it('deduplicates players across logs (same account + profession = same entry)', () => {
        const log2 = { ...makeLog(), id: 'log-2', filePath: '/logs/log-2.zevtc' };
        const result = computeSkillUsageData([makeLog(), log2]);
        // 2 unique players (Alice + Bob), not 4
        expect(result.players).toHaveLength(2);
    });

    it('uses account as displayName', () => {
        const result = computeSkillUsageData([makeLog()]);
        const alice = result.players.find((p) => p.account === 'Alice.1234');
        expect(alice?.displayName).toBe('Alice.1234');
    });
});

// ─── logRecords ───────────────────────────────────────────────────────────────

describe('logRecords', () => {
    it('uses filePath as record id when present', () => {
        const result = computeSkillUsageData([makeLog()]);
        expect(result.logRecords[0].id).toBe('/logs/log-1.zevtc');
    });

    it('uses log.id as record id when filePath is absent', () => {
        const log = { id: 'my-log', details: toNative({ fightName: 'Test', players: [] }) };
        const result = computeSkillUsageData([log]);
        expect(result.logRecords[0].id).toBe('my-log');
    });

    it('resolves durationSeconds from durationMS', () => {
        const result = computeSkillUsageData([makeLog()]);
        expect(result.logRecords[0].durationSeconds).toBeCloseTo(60);
    });

    it('records per-player active seconds in playerActiveSeconds map', () => {
        const result = computeSkillUsageData([makeLog()]);
        const record = result.logRecords[0];
        const aliceKey = 'Alice.1234|Guardian';
        expect(record.playerActiveSeconds![aliceKey]).toBeCloseTo(30);
    });

    it('builds skillEntries with per-player counts', () => {
        const result = computeSkillUsageData([makeLog()]);
        const record = result.logRecords[0];
        expect(record.skillEntries['s1001'].players['Alice.1234|Guardian']).toBe(2);
        expect(record.skillEntries['s1001'].players['Bob.5678|Warrior']).toBe(1);
    });

    it('skips rotation entries with no skills', () => {
        const log = makeLog({
            players: [{
                account: 'Alice.1234',
                profession: 'Guardian',
                notInSquad: false,
                activeTimes: [0],
                rotation: [{ id: 9999, skills: [] }],
            }],
        });
        const result = computeSkillUsageData([log]);
        expect(result.skillOptions).toHaveLength(0);
    });

    it('skips rotation entries with no id', () => {
        const log = makeLog({
            players: [{
                account: 'Alice.1234',
                profession: 'Guardian',
                notInSquad: false,
                activeTimes: [0],
                rotation: [{ skills: [{}] }],
            }],
        });
        const result = computeSkillUsageData([log]);
        expect(result.skillOptions).toHaveLength(0);
    });
});

// ─── edge cases ───────────────────────────────────────────────────────────────

describe('edge cases', () => {
    it('handles logs with no details gracefully', () => {
        const result = computeSkillUsageData([{ id: 'no-details' }]);
        expect(result.logRecords).toHaveLength(0);
        expect(result.players).toHaveLength(0);
    });

    it('handles players with empty rotation array', () => {
        const log = makeLog({
            players: [{
                account: 'Alice.1234',
                profession: 'Guardian',
                notInSquad: false,
                activeTimes: [10000],
                rotation: [],
            }],
        });
        const result = computeSkillUsageData([log]);
        expect(result.players).toHaveLength(1);
        expect(result.skillOptions).toHaveLength(0);
    });

    it('drops a player whose casts were never collected (casts absent), but keeps the log', () => {
        // Unit 7 sentinel rule: absent `casts` means the cast gate never ran,
        // so the player must not add a log or active seconds to APM
        // denominators. (EI's undefined `rotation` used to count as a player.)
        const log = makeLog({
            players: [{
                account: 'Alice.1234',
                profession: 'Guardian',
                notInSquad: false,
                activeTimes: [10000],
            }],
        });
        const result = computeSkillUsageData([log]);
        expect(result.players).toHaveLength(0);
        expect(result.logRecords).toHaveLength(1);
    });

    it('lists resurrect utilities that were actually cast', () => {
        const log = makeLog({
            skillMap: {
                s10244: { name: 'Illusion of Life' },
                s5491: { name: 'Fireball' },
            },
            players: [
                {
                    account: 'Alice.1234',
                    name: 'Alice',
                    profession: 'Guardian',
                    notInSquad: false,
                    activeTimes: [30000],
                    rotation: [
                        { id: 10244, skills: [{ time: 100 }, { time: 200 }] },
                        { id: 5491, skills: Array.from({ length: 9 }, (_, i) => ({ time: i * 100 })) },
                    ],
                },
            ],
        });
        const result = computeSkillUsageData([log]);
        const resUtilitySkills = result.resUtilitySkills ?? [];
        expect(resUtilitySkills.map((s) => s.id)).toEqual(['s10244']);
        expect(resUtilitySkills[0].name).toBe('Illusion of Life');
    });

    it('excludes the hand resurrect channel from resurrect utilities', () => {
        const log = makeLog({
            skillMap: { s1066: { name: 'Resurrect' } },
            players: [
                {
                    account: 'Alice.1234',
                    name: 'Alice',
                    profession: 'Guardian',
                    notInSquad: false,
                    activeTimes: [30000],
                    rotation: [
                        { id: 1066, skills: [{ time: 100 }, { time: 200 }, { time: 300 }, { time: 400 }] },
                    ],
                },
            ],
        });
        expect(computeSkillUsageData([log]).resUtilitySkills).toEqual([]);
    });
});

// ─── proc flag passthrough ───────────────────────────────────────────────────

describe('computeSkillUsageData — proc flag passthrough', () => {
    it('passes isTraitProc, isGearProc, and isUnconditionalProc from skillMap to skillOptions', () => {
        const log = makeLog({
            skillMap: {
                s1001: { name: 'Windborne Notes', icon: 'https://example.com/wn.png', autoAttack: false, isTraitProc: true, isGearProc: false, isUnconditionalProc: false },
                s1002: { name: 'Sigil of Fire', icon: 'https://example.com/fire.png', autoAttack: false, isTraitProc: false, isGearProc: true, isUnconditionalProc: false },
            },
        });
        const result = computeSkillUsageData([log]);
        const wnOption = result.skillOptions.find((o) => o.id === 's1001');
        const sigOption = result.skillOptions.find((o) => o.id === 's1002');
        expect(wnOption?.isTraitProc).toBe(true);
        expect(wnOption?.isGearProc).toBe(false);
        expect(sigOption?.isGearProc).toBe(true);
        expect(sigOption?.isTraitProc).toBe(false);
    });

    it('materializes false proc flags when the catalog omits them (absence means false)', () => {
        const result = computeSkillUsageData([makeLog()]);
        const option = result.skillOptions.find((o) => o.id === 's1001');
        expect(option?.isTraitProc).toBe(false);
        expect(option?.isGearProc).toBe(false);
        expect(option?.isUnconditionalProc).toBe(false);
    });

    it('leaves autoAttack undefined when the catalog does not state it (unknown, not false)', () => {
        const result = computeSkillUsageData([makeLog()]);
        expect(result.skillOptions.find((o) => o.id === 's1001')?.autoAttack).toBeUndefined();
    });

    it('keys a negative arcdps id (u32 in native) by its signed spelling', () => {
        const log = makeLog({
            skillMap: { 's-2': { name: 'Weapon Swap' } },
            players: [{ account: 'Alice.1234', profession: 'Guardian', activeTimes: [1000], rotation: [{ id: -2, skills: [{ time: 1 }, { time: 2 }] }] }],
        });
        const result = computeSkillUsageData([log]);
        expect(result.skillOptions).toEqual([expect.objectContaining({ id: 's-2', name: 'Weapon Swap', total: 2 })]);
    });
});
