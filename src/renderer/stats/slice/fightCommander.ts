import { normalizeAccountName } from '@axiapps/bridge-metrics/playerIdentity';

/**
 * The commander who led one fight, for the slicer's commander filter.
 *
 * Reads the per-fight squad composition the aggregator already emits
 * (`squadCompByFight[].parties[].players[].isCommander`, written by
 * `IncrementalAggregator.processSquadComp`), so this adds no new computation
 * and no new pass over log details.
 *
 * The tie-break when several players tagged up is alphabetical by character
 * name. That is not arbitrary: for a single log every tagged player gets
 * exactly one vote in `computePrimaryCommanderIdentity`, whose ties resolve
 * alphabetically by display name — so a fight's commander in the slicer tray
 * is the same one the report header names.
 *
 * When nobody tagged, `roleCommanderAccount` (set by `processSquadComp` from
 * the log's `native.squad` roster, the member who held the commander role
 * longest) names the commander, matched to the fight's players by account.
 * The header does the same in `computePrimaryCommanderIdentity`.
 */
export const resolveFightCommander = (fight: any): string | undefined => {
    const parties = Array.isArray(fight?.parties) ? fight.parties : [];
    let best: string | undefined;
    parties.forEach((party: any) => {
        const players = Array.isArray(party?.players) ? party.players : [];
        players.forEach((player: any) => {
            if (!player?.isCommander) return;
            const name = String(player?.characterName || '');
            if (!name) return;
            if (best === undefined || name.localeCompare(best) < 0) best = name;
        });
    });
    if (best !== undefined) return best;

    const roleAccount = typeof fight?.roleCommanderAccount === 'string' ? fight.roleCommanderAccount : '';
    if (!roleAccount) return undefined;
    parties.forEach((party: any) => {
        const players = Array.isArray(party?.players) ? party.players : [];
        players.forEach((player: any) => {
            if (normalizeAccountName(String(player?.account || '').trim()) !== roleAccount) return;
            const name = String(player?.characterName || '');
            if (!name) return;
            if (best === undefined || name.localeCompare(best) < 0) best = name;
        });
    });
    return best;
};
