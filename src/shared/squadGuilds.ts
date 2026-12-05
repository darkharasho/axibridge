import { partitionSquadPlayers } from './playerIdentity';
import { squadEntities } from '@axiapps/bridge-metrics/nativeRoster';

const ZERO_GUILD_ID = '00000000-0000-0000-0000-000000000000';

/** Count guild ids, most common first, up to 3. */
const topGuilds = (guildIds: unknown[]): string[] | undefined => {
    const counts = new Map<string, number>();
    for (const raw of guildIds) {
        const guildId = typeof raw === 'string' ? raw.toUpperCase() : '';
        if (!guildId || guildId === ZERO_GUILD_ID) continue;
        counts.set(guildId, (counts.get(guildId) ?? 0) + 1);
    }
    if (!counts.size) return undefined;
    // Equal counts break on the guild id: the order members happen to be
    // listed in (EI's arcdps agent order) is not something native carries.
    return [...counts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 3)
        .map(([guildId]) => guildId);
};

/**
 * The squad's most common guild ids (uppercased, up to 3, by member count).
 * Used to auto-detect the WvW match via the GW2 guild→team mapping — squad
 * members' guilds identify the team far more reliably than anything else the
 * log contains (arcdps records no world/team identity beyond map colour).
 * Shared between the main process (parse-time extraction) and the renderer
 * (backfill from cached details for logs parsed before extraction existed).
 * Pure — no I/O.
 *
 * Unit 11c: read from the native squad — every squad entity's `guild_id`, one
 * per person (account, else entity). Roster semantics, not fighting strength:
 * a squadmate who sat the fight out still flies the guild's tag, so idle
 * members count. Details with no native report — a cache entry written before
 * the native carry set existed, which is exactly what the renderer backfill
 * reads — still fall back to EI `players[]` (`guildID`); that fallback goes
 * with the EI JSON at Step N.
 */
export const extractSquadGuilds = (details: any): string[] | undefined => {
    const squad = squadEntities(details?.native ?? {});
    if (squad.length > 0) {
        const seen = new Set<string>();
        const guilds: unknown[] = [];
        for (const entity of squad) {
            const key = entity?.account ? `acct:${entity.account}` : `id:${entity.id}`;
            if (seen.has(key)) continue;
            seen.add(key);
            guilds.push(entity?.guild_id);
        }
        return topGuilds(guilds);
    }
    const players: any[] = Array.isArray(details?.players) ? details.players : [];
    const { squadPrimaries, idleSquadPrimaries } = partitionSquadPlayers(players);
    return topGuilds([...squadPrimaries, ...idleSquadPrimaries].map((player) => player?.guildID));
};
