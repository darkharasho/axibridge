/**
 * Unit 11d: both sides of every StatsView drill-down fallback and of the log
 * card's data, for one details object: native vs the frozen EI copies
 * (src/test/legacy/). Shared by the oracle
 * (src/test/__tests__/unit11dUiDrilldowns.oracle.test.ts) and the corpus check
 * (scripts/corpus-oracle/checks/unit11d.ts); kept free of vitest.
 *
 * EI keyed spike players `account|profession`; the aggregator (and so the
 * native fallbacks) key them by account. Both sides here are joined on the
 * squad entity: `eiKey` / `key` name the same person.
 */
import { squadEntities, getEntityProfession, curatedTargetEntities, resolveProfessionLabel } from '@axiapps/bridge-metrics';
import {
    deriveSpikeDamageFromLogs, spikeDrilldownReplay, spikeDrilldownBuckets, spikeSkillRows, incomingStrikeSkillRows, spikeKeyOf,
} from '../renderer/stats/statsViewDrilldowns';
import {
    deriveSpikeDamageEi, spikeDrilldownReplayEi, spikeDrilldownBucketsEi, spikeSkillRowsEi, incomingStrikeSkillRowsEi,
} from './legacy/statsViewDrilldownsEi';
import { buildLogCardData } from '../renderer/logCardData';
import { buildLogCardDataEi } from './legacy/logCardDataEi';

export const LOG = { filePath: 'fight-1.zevtc', id: 'log-1' };

/** Each squad member as both sides key it. */
export const members = (details: any) => squadEntities(details?.native ?? {}).map((entity: any) => {
    const account = String(entity?.account || entity?.character || 'Unknown');
    const profession = String(getEntityProfession(entity) || 'Unknown');
    return { entity, key: spikeKeyOf(entity), eiKey: `${account}|${profession}`, account, profession };
});

export const enemyClasses = (details: any): string[] =>
    [...new Set(curatedTargetEntities(details).map((e: any) => resolveProfessionLabel(getEntityProfession(e) || String(e.id)) || 'Unknown'))].sort();

export const computeDrilldowns = (details: any) => {
    const log = { ...LOG, details };
    const getDetails = (l: any) => l.details;
    const roster = members(details);
    return {
        spike: { next: deriveSpikeDamageFromLogs([log], getDetails), prev: deriveSpikeDamageEi([log], getDetails) },
        perMember: roster.map((m) => ({
            ...m,
            replay: { next: spikeDrilldownReplay(details, m.key), prev: spikeDrilldownReplayEi(details, m.account, m.profession, { account: m.account, displayName: m.account, characterName: m.entity?.character }) },
            buckets: {
                next: spikeDrilldownBuckets(log, details, m.key, 'damage'),
                prev: spikeDrilldownBucketsEi(details, m.account, m.profession, 'damage'),
                nextDown: spikeDrilldownBuckets(log, details, m.key, 'downContribution'),
                prevDown: spikeDrilldownBucketsEi(details, m.account, m.profession, 'downContribution'),
            },
            skillRows: { next: spikeSkillRows(log, details, m.key), prev: spikeSkillRowsEi(details, m.eiKey) },
        })),
        incoming: enemyClasses(details).map((cls) => ({
            cls, next: incomingStrikeSkillRows(log, details, cls), prev: incomingStrikeSkillRowsEi(details, cls),
        })),
    };
};

export const CARD_OPTS = { method: 'count' as const, showResurrects: true, compute: true };

/** The log card's data, both sides. The EI side mutates players (stability), so it gets a clone. */
export const computeCard = (details: any) => ({
    next: buildLogCardData(details, LOG, CARD_OPTS as any),
    prev: buildLogCardDataEi(structuredClone(details), LOG, CARD_OPTS as any),
});
