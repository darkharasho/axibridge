import { normalizeAccountName } from '@axiapps/bridge-metrics/playerIdentity';
import { squadEntities, hasEntityCommanderTag } from '@axiapps/bridge-metrics/nativeRoster';
import { resolveSquadRoleCommanderAccount } from './squadRoleCommander';

/** The two fields the vote reads: account and the character name (EI's `name`). */
type CommanderCandidate = { account?: string; name?: string };

/**
 * A log's commanders, from the native squad (unit 9): the members carrying
 * the tag (`commander.segments`). Only when nobody carries it does the log's
 * `native.squad` roster get a say: the member who held the `commander` role
 * longest, matched by account. A log without native data has no commanders.
 */
const logCommanders = (details: any): CommanderCandidate[] => {
    const members = squadEntities(details?.native ?? {});
    const asCandidate = (entity: any): CommanderCandidate => ({ account: entity?.account, name: entity?.character });
    const tagged = members.filter((entity) => hasEntityCommanderTag(entity));
    if (tagged.length > 0) return tagged.map(asCandidate);
    const account = resolveSquadRoleCommanderAccount(details?.native?.squad);
    if (!account) return [];
    return members
        .filter((entity) => typeof entity.account === 'string' && normalizeAccountName(entity.account.trim()) === account)
        .map(asCandidate);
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
