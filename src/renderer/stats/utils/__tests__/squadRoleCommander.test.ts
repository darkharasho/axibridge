import { describe, expect, it } from 'vitest';
import { resolveSquadRoleCommanderAccount } from '../squadRoleCommander';

const role = (r: string, start_ms: number, end_ms: number) => ({ role: r, start_ms, end_ms });
const member = (account: string, roles: Array<ReturnType<typeof role>>) => ({
    account, character: 'Char', entity: null, spans: [], subgroups: [], roles, ready: [],
});
const squad = (...members: any[]) => ({ members, ready_checks: [] });

describe('resolveSquadRoleCommanderAccount', () => {
    it('names the only member who held commander', () => {
        expect(resolveSquadRoleCommanderAccount(squad(
            member('Lead.1234', [role('commander', 0, 1000)]),
            member('Other.5678', [role('member', 0, 1000)]),
        ))).toBe('Lead.1234');
    });

    it('sums every commander interval and picks the longest total', () => {
        expect(resolveSquadRoleCommanderAccount(squad(
            member('Lead.1234', [role('commander', 0, 300), role('member', 300, 700), role('commander', 700, 1000)]),
            member('Other.5678', [role('commander', 300, 700)]),
        ))).toBe('Lead.1234');
    });

    it('returns null on a tie', () => {
        expect(resolveSquadRoleCommanderAccount(squad(
            member('Lead.1234', [role('commander', 0, 500)]),
            member('Other.5678', [role('commander', 500, 1000)]),
        ))).toBeNull();
    });

    it('returns null when nobody held commander', () => {
        expect(resolveSquadRoleCommanderAccount(squad(
            member('Lead.1234', [role('lieutenant', 0, 1000)]),
        ))).toBeNull();
        expect(resolveSquadRoleCommanderAccount(squad(
            member('Lead.1234', [role('commander', 500, 500)]),
        ))).toBeNull();
    });

    it('strips the leading colon from the account', () => {
        expect(resolveSquadRoleCommanderAccount(squad(
            member(':Lead.1234', [role('commander', 0, 1000)]),
        ))).toBe('Lead.1234');
    });

    it('returns null for a missing or malformed squad', () => {
        expect(resolveSquadRoleCommanderAccount(undefined)).toBeNull();
        expect(resolveSquadRoleCommanderAccount(null)).toBeNull();
        expect(resolveSquadRoleCommanderAccount({})).toBeNull();
        expect(resolveSquadRoleCommanderAccount({ members: [{ account: '', roles: [role('commander', 0, 1)] }] })).toBeNull();
    });
});
