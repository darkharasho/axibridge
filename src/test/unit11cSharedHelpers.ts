/**
 * Unit 11c: both sides of every shared helper for one details object, native
 * vs the frozen EI copies (src/test/legacy/). Shared by the oracle
 * (src/test/__tests__/unit11cSharedHelpers.oracle.test.ts) and the corpus
 * check (scripts/corpus-oracle/checks/unit11c.ts); kept free of vitest so the
 * corpus runner can bundle it.
 *
 * The commander view takes an optional `classifyRole`; both sides get the
 * same deterministic one (by account) so the support-death path runs.
 */
import { computeCommanderFightData } from '../shared/commanderMetrics';
import { computeCommanderFightData as computeCommanderFightDataEi } from './legacy/commanderMetricsEi';
import { buildMovementData } from '../shared/movementData';
import { buildMovementData as buildMovementDataEi } from './legacy/movementDataEi';
import { extractSquadGuilds } from '../shared/squadGuilds';
import { extractSquadGuilds as extractSquadGuildsEi } from './legacy/squadGuildsEi';
import { collectBoonSourceSkills } from '../../packages/bridge-metrics/src/nativeBoons';
import { collectBoonSourceSkills as collectBoonSourceSkillsEi } from './legacy/boonSourceSkillEi';
import { TRACKED_REPLAY_STATE_IDS } from '../shared/replayBuffs';
import type { PlayerRole } from '../shared/commanderTypes';

/** Deterministic, name-free role split: by the account's character codes. */
export const classifyRole = (account: string): PlayerRole => {
    let sum = 0;
    for (let i = 0; i < String(account ?? '').length; i++) sum += String(account).charCodeAt(i);
    return sum % 3 === 0 ? 'support' : 'damage';
};

export const computeAll = (details: any, opts: { precise?: boolean } = {}) => {
    const movementOpts = { trackedBuffIds: TRACKED_REPLAY_STATE_IDS, precisePositions: !!opts.precise };
    return {
        commander: {
            next: computeCommanderFightData(details, { classifyRole }),
            prev: computeCommanderFightDataEi(details, { classifyRole }),
        },
        movement: { next: buildMovementData(details, movementOpts), prev: buildMovementDataEi(details, movementOpts) },
        guilds: { next: extractSquadGuilds(details), prev: extractSquadGuildsEi(details) },
        boonSources: { next: collectBoonSourceSkills(details), prev: collectBoonSourceSkillsEi(details) },
    };
};
