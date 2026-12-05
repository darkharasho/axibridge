/**
 * The pre-migration `computePrimaryCommander`, preserved verbatim from `src/renderer/stats/utils/computePrimaryCommander.ts` at 391b90a9
 * (before unit 9), with only its relative imports re-rooted. Test-only: the
 * unit 9 oracle baseline, deleted at Step N. DO NOT "fix" anything in here.
 */
import { normalizeAccountName } from '@axiapps/bridge-metrics/playerIdentity';
import { resolveSquadRoleCommanderAccount } from '../../renderer/stats/utils/squadRoleCommander';

/**
 * A log's commanders: the squad players carrying the tag, as always. Only when
 * nobody carries it does the log's `native.squad` roster get a say: the one
 * member who held the `commander` role longest, matched to `players[]` by
 * account. Logs without `squad` get exactly the tagged players.
 */
const logCommanders = (details: any): any[] => {
    const players = ((details?.players || []) as any[]).filter((player) => player && !player.notInSquad);
    const tagged = players.filter((player) => player.hasCommanderTag);
    if (tagged.length > 0) return tagged;
    const account = resolveSquadRoleCommanderAccount(details?.native?.squad);
    if (!account) return [];
    return players.filter((player) => (
        typeof player.account === 'string' && normalizeAccountName(player.account.trim()) === account
    ));
};

/** Most-frequent commander across a session's logs: votes keyed by account (name fallback),
 *  one per log per account; ties broken alphabetically by first-seen display name.
 *  A log where nobody tagged falls back to its squad roster's longest-held commander role.
 *  Returns empty strings when nobody tagged and no roster names one. */
export const computePrimaryCommanderIdentity = (
    detailsList: any[]
): { name: string; account: string } => {
    const votes = new Map<string, number>(); // voteKey -> vote count
    const displayNames = new Map<string, string>(); // voteKey -> first-seen display name
    const accounts = new Map<string, string>(); // voteKey -> first-seen account name

    detailsList.forEach((details) => {
        const seenThisLog = new Set<string>(); // track vote keys seen in this log

        logCommanders(details).forEach((player) => {
            // Vote key is account first, then name; skip if neither
            const voteKey = player?.account || player?.name;
            if (!voteKey) return;

            // Track first-seen display name for this vote key
            if (!displayNames.has(voteKey)) {
                const displayName = player?.name || player?.account || 'Unknown';
                displayNames.set(voteKey, displayName);
            }
            if (!accounts.has(voteKey) && typeof player?.account === 'string' && player.account) {
                accounts.set(voteKey, player.account);
            }

            // One vote per key per log
            if (seenThisLog.has(voteKey)) return;
            seenThisLog.add(voteKey);
            votes.set(voteKey, (votes.get(voteKey) || 0) + 1);
        });
    });

    let bestKey = '';
    let bestCount = 0;

    Array.from(votes.entries())
        .sort((a, b) => {
            const displayA = displayNames.get(a[0]) || 'Unknown';
            const displayB = displayNames.get(b[0]) || 'Unknown';
            return displayA.localeCompare(displayB);
        })
        .forEach(([key, count]) => {
            if (count > bestCount) {
                bestKey = key;
                bestCount = count;
            }
        });

    if (!bestKey) return { name: '', account: '' };
    return {
        name: displayNames.get(bestKey) || 'Unknown',
        account: accounts.get(bestKey) || '',
    };
};

/** Back-compat name-only view of computePrimaryCommanderIdentity. */
export const computePrimaryCommander = (detailsList: any[]): string =>
    computePrimaryCommanderIdentity(detailsList).name;
