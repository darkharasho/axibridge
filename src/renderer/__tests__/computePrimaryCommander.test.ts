import { describe, expect, it } from 'vitest';
import {
    computePrimaryCommander as computePrimaryCommanderNative,
    computePrimaryCommanderIdentity as computePrimaryCommanderIdentityNative,
} from '../stats/utils/computePrimaryCommander';

/**
 * The vote reads the native squad since unit 9. These cases are written as
 * EI-shaped `players[]` rows for readability and restated mechanically: each
 * row is a native entity (`name` -> `character`, `notInSquad` -> a non-squad
 * role, `hasCommanderTag` -> `commander.segments`); a log's `native.squad`
 * roster is kept. Duplicate rows stay duplicate entities.
 */
const toNative = (log: any) => {
    if (!log || !Array.isArray(log.players)) return log ?? {};
    return {
        native: {
            ...(log.native ?? {}),
            entities: log.players.map((p: any, id: number) => ({
                id,
                account: p.account,
                character: p.name,
                role: p.notInSquad ? 'friendly_player' : 'squad',
                ...(p.hasCommanderTag ? { commander: { guid: 'g', segments: [[0, 1]], variant: 'v' } } : {}),
            })),
        },
    };
};
const computePrimaryCommander = (logs: any[]) => computePrimaryCommanderNative(logs.map(toNative));
const computePrimaryCommanderIdentity = (logs: any[]) => computePrimaryCommanderIdentityNative(logs.map(toNative));

const log = (...commanders: string[]) => ({
    players: commanders.map((name) => ({ name, hasCommanderTag: true })),
});

describe('computePrimaryCommander', () => {
    it('picks the commander who tagged the most logs', () => {
        expect(computePrimaryCommander([log('Axi'), log('Axi'), log('Red')])).toBe('Axi');
    });

    it('breaks ties alphabetically', () => {
        expect(computePrimaryCommander([log('Zed'), log('Axi')])).toBe('Axi');
    });

    it('returns empty string when nobody tagged', () => {
        expect(computePrimaryCommander([{ players: [{ name: 'A' }] }, {}])).toBe('');
        expect(computePrimaryCommander([])).toBe('');
    });

    it('ignores players not in squad', () => {
        const details = { players: [{ name: 'Spy', hasCommanderTag: true, notInSquad: true }] };
        expect(computePrimaryCommander([details])).toBe('');
    });

    it('counts a commander once per log despite duplicate agent entries', () => {
        // EI emits one players[] entry per agent instance (relog/build swap).
        const dupes = { players: [{ name: 'Axi', hasCommanderTag: true }, { name: 'Axi', hasCommanderTag: true }] };
        expect(computePrimaryCommander([dupes, log('Red'), log('Red')])).toBe('Red');
    });

    it('falls back to account when name is missing', () => {
        expect(computePrimaryCommander([{ players: [{ account: 'Axi.1234', hasCommanderTag: true }] }])).toBe('Axi.1234');
    });

    it('combines votes by account across logs with different character names', () => {
        // Same account (X.1) under two different names: Axi Vale and Axi Alt.
        // Should combine votes and return the first-seen name (Axi Vale).
        const logs = [
            { players: [{ name: 'Axi Vale', account: 'X.1', hasCommanderTag: true }] },
            { players: [{ name: 'Axi Alt', account: 'X.1', hasCommanderTag: true }] },
            { players: [{ name: 'Red', account: 'Y.2', hasCommanderTag: true }] },
        ];
        expect(computePrimaryCommander(logs)).toBe('Axi Vale');
    });

    it('counts same account once per log despite different names in that log', () => {
        // One log with same account (X.1) under two different names.
        // Should count as one vote for that log, not two.
        const dupesWithDiffNames = {
            players: [
                { name: 'Axi Vale', account: 'X.1', hasCommanderTag: true },
                { name: 'Axi Alt', account: 'X.1', hasCommanderTag: true },
            ],
        };
        const logs = [
            dupesWithDiffNames,
            log('Red'),
            log('Red'),
        ];
        expect(computePrimaryCommander(logs)).toBe('Red');
    });
});

describe('computePrimaryCommanderIdentity', () => {
    it('returns the winning commander name and account', () => {
        const logs = [
            { players: [{ name: 'Axi Vale', account: 'X.1', hasCommanderTag: true }] },
            { players: [{ name: 'Axi Vale', account: 'X.1', hasCommanderTag: true }] },
            { players: [{ name: 'Red', account: 'Y.2', hasCommanderTag: true }] },
        ];
        expect(computePrimaryCommanderIdentity(logs)).toEqual({ name: 'Axi Vale', account: 'X.1' });
    });

    it('returns empty strings when nobody tagged', () => {
        expect(computePrimaryCommanderIdentity([])).toEqual({ name: '', account: '' });
        expect(computePrimaryCommanderIdentity([{ players: [{ name: 'A' }] }])).toEqual({ name: '', account: '' });
    });

    it('returns an empty account when the winner has no account field', () => {
        expect(computePrimaryCommanderIdentity([log('Axi')])).toEqual({ name: 'Axi', account: '' });
    });

    it('matches computePrimaryCommander for the name', () => {
        const logs = [log('Zed'), log('Axi')];
        expect(computePrimaryCommanderIdentity(logs).name).toBe(computePrimaryCommander(logs));
    });
});

describe('computePrimaryCommanderIdentity — commander from squad roles', () => {
    const role = (r: string, start_ms: number, end_ms: number) => ({ role: r, start_ms, end_ms });
    const member = (account: string, roles: Array<ReturnType<typeof role>>) => ({
        account, character: `${account} Char`, entity: null, spans: [], subgroups: [], roles, ready: [],
    });
    const squadLog = (players: any[], members?: any[]) => ({
        players,
        ...(members ? { native: { squad: { members, ready_checks: [] } } } : {}),
    });
    const lead = { name: 'Lead Char', account: 'Lead.1234' };
    const other = { name: 'Other Char', account: 'Other.5678' };

    it('keeps the tagged commander even when squad roles name someone else', () => {
        const details = squadLog(
            [{ ...lead }, { ...other, hasCommanderTag: true }],
            [member('Lead.1234', [role('commander', 0, 60_000)])],
        );
        expect(computePrimaryCommanderIdentity([details])).toEqual({ name: 'Other Char', account: 'Other.5678' });
    });

    it('uses the one longest-held commander when nobody carries the tag', () => {
        const details = squadLog(
            [{ ...lead }, { ...other }],
            [
                member('Lead.1234', [role('commander', 0, 40_000), role('member', 40_000, 50_000), role('commander', 50_000, 60_000)]),
                member('Other.5678', [role('commander', 40_000, 50_000), role('lieutenant', 0, 40_000)]),
            ],
        );
        expect(computePrimaryCommanderIdentity([details])).toEqual({ name: 'Lead Char', account: 'Lead.1234' });
    });

    it('matches the squad account to the player list by account', () => {
        // The roster member's account may carry the leading colon arcdps uses.
        const details = squadLog([{ ...other }, { ...lead }], [member(':Lead.1234', [role('commander', 0, 1000)])]);
        expect(computePrimaryCommanderIdentity([details])).toEqual({ name: 'Lead Char', account: 'Lead.1234' });
    });

    it('stays empty without a tag and without squad', () => {
        expect(computePrimaryCommanderIdentity([squadLog([{ ...lead }, { ...other }])])).toEqual({ name: '', account: '' });
    });

    it('stays empty when two members tie on commander time', () => {
        const details = squadLog(
            [{ ...lead }, { ...other }],
            [
                member('Lead.1234', [role('commander', 0, 30_000)]),
                member('Other.5678', [role('commander', 30_000, 60_000)]),
            ],
        );
        expect(computePrimaryCommanderIdentity([details])).toEqual({ name: '', account: '' });
    });

    it('ignores a role commander who is not a squad player in the log', () => {
        const details = squadLog(
            [{ ...lead, notInSquad: true }, { ...other }],
            [member('Lead.1234', [role('commander', 0, 1000)])],
        );
        expect(computePrimaryCommanderIdentity([details])).toEqual({ name: '', account: '' });
    });
});
