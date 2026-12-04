import type { NativeSquad } from '@axiapps/bridge-metrics/nativeRoster';
import { normalizeAccountName } from '@axiapps/bridge-metrics/playerIdentity';

/**
 * The account of the member who held the squad `commander` role for the
 * longest total time in axilog's `squad` block, or null.
 *
 * This is the fallback for a fight where no squad player carries the
 * commander tag: the roster still says who led. It answers only when exactly
 * one account holds the longest total; a tie, no commander time at all, or no
 * `squad` block (every `.zevtc`, every `.axlog` without `SQAD`) gives null so
 * the caller behaves exactly as before.
 *
 * The account loses arcdps's leading colon so it compares with EI's
 * `players[].account`.
 */
export const resolveSquadRoleCommanderAccount = (squad: NativeSquad | null | undefined | unknown): string | null => {
    const members = (squad as NativeSquad | null | undefined)?.members;
    if (!Array.isArray(members)) return null;

    const totals = new Map<string, number>();
    members.forEach((member) => {
        const raw = typeof member?.account === 'string' ? member.account.trim() : '';
        const account = raw ? normalizeAccountName(raw) : '';
        if (!account || account === ':') return;
        const roles = Array.isArray(member?.roles) ? member.roles : [];
        let held = 0;
        roles.forEach((entry) => {
            if (entry?.role !== 'commander') return;
            const span = Number(entry.end_ms) - Number(entry.start_ms);
            if (Number.isFinite(span) && span > 0) held += span;
        });
        if (held > 0) totals.set(account, (totals.get(account) || 0) + held);
    });

    let best: string | null = null;
    let bestHeld = 0;
    let tied = false;
    totals.forEach((held, account) => {
        if (held > bestHeld) {
            best = account;
            bestHeld = held;
            tied = false;
        } else if (held === bestHeld) {
            tied = true;
        }
    });
    return tied ? null : best;
};
