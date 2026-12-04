import { describe, it, expect } from 'vitest';
import { resolveFightCommander } from '../fightCommander';

/** A `squadCompByFight` entry, trimmed to the fields the resolver reads. */
const fight = (players: Array<{ characterName: string; isCommander?: boolean; party?: number }>) => ({
    id: 'f1',
    parties: players.map((p, i) => ({
        party: p.party ?? 1,
        players: [{ account: `acc.${i}`, characterName: p.characterName, profession: 'Guardian', isCommander: p.isCommander }],
    })),
});

describe('resolveFightCommander', () => {
    it('returns the character name of the single tagged player', () => {
        expect(resolveFightCommander(fight([
            { characterName: 'Pug One' },
            { characterName: 'Axi Vale', isCommander: true },
        ]))).toBe('Axi Vale');
    });

    it('returns undefined when nobody carried a tag', () => {
        expect(resolveFightCommander(fight([
            { characterName: 'Pug One' },
            { characterName: 'Pug Two' },
        ]))).toBeUndefined();
    });

    it('picks the alphabetically first name when several players tagged up', () => {
        // Matches computePrimaryCommanderIdentity's single-log behaviour: every
        // tagged player has exactly one vote, so the winner is the
        // alphabetically first display name. The tray must name the same
        // commander the report header does.
        expect(resolveFightCommander(fight([
            { characterName: 'Zephyr Wind', isCommander: true, party: 1 },
            { characterName: 'Axi Vale', isCommander: true, party: 3 },
        ]))).toBe('Axi Vale');
    });

    it('ignores a tagged player whose character name is blank', () => {
        expect(resolveFightCommander(fight([
            { characterName: '', isCommander: true },
            { characterName: 'Axi Vale', isCommander: true },
        ]))).toBe('Axi Vale');
    });

    it('returns undefined for a fight with no parties at all', () => {
        expect(resolveFightCommander({ id: 'f1', parties: [] })).toBeUndefined();
        expect(resolveFightCommander({ id: 'f1' })).toBeUndefined();
        expect(resolveFightCommander(null)).toBeUndefined();
    });
});

describe('resolveFightCommander — commander from squad roles', () => {
    const withRole = (players: Array<{ characterName: string; account: string; isCommander?: boolean }>, roleCommanderAccount?: string) => ({
        id: 'f1',
        ...(roleCommanderAccount !== undefined ? { roleCommanderAccount } : {}),
        parties: [{ party: 1, players: players.map((p) => ({ ...p, profession: 'Guardian' })) }],
    });

    it('keeps the tagged commander when one exists', () => {
        expect(resolveFightCommander(withRole([
            { characterName: 'Lead Char', account: 'Lead.1234' },
            { characterName: 'Other Char', account: 'Other.5678', isCommander: true },
        ], 'Lead.1234'))).toBe('Other Char');
    });

    it('uses the role commander, matched by account, when nobody tagged', () => {
        expect(resolveFightCommander(withRole([
            { characterName: 'Other Char', account: 'Other.5678' },
            { characterName: 'Lead Char', account: 'Lead.1234' },
        ], 'Lead.1234'))).toBe('Lead Char');
    });

    it('returns undefined without a tag and without a role commander', () => {
        expect(resolveFightCommander(withRole([
            { characterName: 'Lead Char', account: 'Lead.1234' },
        ]))).toBeUndefined();
    });

    it('returns undefined when the role commander is not in the fight roster', () => {
        expect(resolveFightCommander(withRole([
            { characterName: 'Other Char', account: 'Other.5678' },
        ], 'Lead.1234'))).toBeUndefined();
    });
});
