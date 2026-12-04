import type { FightIdentity } from './fightIdentity';

/**
 * One fight can reach AxiBridge as several logs: a player running both arcdps
 * and axidps saves arcdps's `.zevtc` and axidps's `_axidps.zevtc`, and squad
 * members or a multiboxer each record their own. They differ byte for byte,
 * so the file-hash cache cannot tell them apart; {@link FightDedupe} does, from
 * the fight's identity, so the fight is counted, uploaded and posted once.
 */

/** How far apart two copies' `LOG_START`s may be and still be one fight. */
export const SAME_FIGHT_START_TOLERANCE_S = 15;

/**
 * On live watching, how long a non-axidps log waits before it is processed so
 * axidps's copy of the same fight (complete the moment it appears) claims first.
 */
export const AXIDPS_GRACE_MS = 15000;

const DEFAULT_MAX_CLAIMS = 2000;

const baseName = (filePath: string) => filePath.split(/[\\/]/).pop() ?? filePath;

/** axidps's own names: `<stem>_axidps.zevtc` or `<stem>_axidps_<n>.zevtc`. */
export const isAxidpsLog = (filePath: string): boolean =>
    /_axidps(?:_\d+)?\.z?evtc$/i.test(baseName(filePath));

/** The delay before a live-detected log is processed. */
export const liveGraceMs = (filePath: string, axidpsFolderWatched: boolean): number =>
    axidpsFolderWatched && !isAxidpsLog(filePath) ? AXIDPS_GRACE_MS : 0;

const samePlaceAndTime = (a: FightIdentity, b: FightIdentity): boolean => {
    const samePlace = a.mapId !== null && b.mapId !== null ? a.mapId === b.mapId : a.bossId === b.bossId;
    if (!samePlace) return false;
    if (a.startUnix === null || b.startUnix === null) return false;
    return Math.abs(a.startUnix - b.startUnix) <= SAME_FIGHT_START_TOLERANCE_S;
};

const hasPlayer = (identity: FightIdentity, account: string): boolean =>
    identity.players.some((player) => player.toLowerCase() === account);

/**
 * Whether two logs are one fight. From one recorder, only an arcdps/axidps
 * pair can be (two logs from the same logger never are). From two recorders,
 * any loggers can be, when each recorder is a player in the other's log.
 */
const sameFight = (
    a: { path: string; identity: FightIdentity },
    b: { path: string; identity: FightIdentity },
): boolean => {
    const povA = a.identity.pov?.toLowerCase();
    const povB = b.identity.pov?.toLowerCase();
    if (!povA || !povB || !samePlaceAndTime(a.identity, b.identity)) return false;
    if (povA === povB) return isAxidpsLog(a.path) !== isAxidpsLog(b.path);
    return hasPlayer(a.identity, povB) && hasPlayer(b.identity, povA);
};

export class FightDedupe {
    /** Insertion-ordered, so the first key is the oldest claim. */
    private readonly claims = new Map<string, FightIdentity>();

    constructor(private readonly maxClaims = DEFAULT_MAX_CLAIMS) {}

    /** Forget `filePath`'s claim, e.g. because its run failed and may be retried. */
    release(filePath: string): void {
        this.claims.delete(filePath);
    }

    /**
     * Claim `filePath`'s fight. Returns the log that already claimed it when
     * this one is another copy of the same fight: the other logger's copy from
     * the same recorder, or another recorder's log (see {@link sameFight}).
     * Such a duplicate is not recorded, so it stays a duplicate if it comes back.
     */
    claim(filePath: string, identity: FightIdentity): { duplicateOf: string | null } {
        if (this.claims.has(filePath)) return { duplicateOf: null };
        for (const [claimedPath, claimed] of this.claims) {
            if (sameFight({ path: claimedPath, identity: claimed }, { path: filePath, identity })) {
                return { duplicateOf: claimedPath };
            }
        }
        this.claims.set(filePath, identity);
        while (this.claims.size > this.maxClaims) {
            const oldest = this.claims.keys().next().value;
            if (oldest === undefined) break;
            this.claims.delete(oldest);
        }
        return { duplicateOf: null };
    }
}

/**
 * The `upload-complete` payload that finishes a skipped duplicate's row, or
 * null when the renderer was never told about the file (a live-watched log
 * has no row until processing reports on it, so it simply never appears).
 * Batch imports and retries create the row up front; finishing it keeps the
 * row from sitting in "pending" and lets a bulk import count it as done.
 */
export const duplicateRowUpdate = (
    filePath: string,
    duplicateOf: string,
    { rowShown }: { rowShown: boolean },
): { id: string; filePath: string; status: 'error'; error: string } | null => {
    if (!rowShown) return null;
    return {
        id: baseName(filePath),
        filePath,
        status: 'error',
        error: `Same fight as ${baseName(duplicateOf)}, skipped so it is only counted once.`,
    };
};
