/**
 * Unit 11b: both sides of every fight-level renderer stat for one details
 * object, native vs the frozen EI copies. Shared by the oracle
 * (src/test/__tests__/unit11bFightStats.oracle.test.ts) and the corpus check
 * (scripts/corpus-oracle/checks/unit11b.ts); kept free of vitest so the corpus
 * runner can bundle it.
 *
 * The EI fight breakdown read `boonsAppliedCount`, which pruneDetailsForStats
 * derives from each EI player's `boonsStates`; the EI side gets it the same
 * way (`countBoonApplications`), as the app path did.
 */
import { countBoonApplications } from '../main/detailsProcessing';
import { ingestLogIncomingSkillsByPlayer, finalizeIncomingSkillsByPlayer } from '../renderer/stats/computeIncomingSkillsByPlayer';
import { ingestLogIncomingSkillsByPlayer as ingestIncomingEi, finalizeIncomingSkillsByPlayer as finalizeIncomingEi } from './legacy/computeIncomingSkillsByPlayerEi';
import { createControlTimelineAccumulator, ingestLogControlTimeline, finalizeControlTimeline } from '../renderer/stats/computeControlTimeline';
import {
    createControlTimelineAccumulator as createControlEi, ingestLogControlTimeline as ingestControlEi, finalizeControlTimeline as finalizeControlEi,
} from './legacy/computeControlTimelineEi';
import { createStabPerformanceAccumulator, ingestLogStabPerformance } from '../renderer/stats/computeStabPerformance';
import { createStabPerformanceAccumulator as createStabEi, ingestLogStabPerformance as ingestStabEi } from './legacy/computeStabPerformanceEi';
import { ingestLogTagDistanceDeaths } from '../renderer/stats/computeTagDistanceDeaths';
import { ingestLogTagDistanceDeaths as ingestTagDeathsEi } from './legacy/computeTagDistanceDeathsEi';
import { ingestLogFightBreakdown } from '../renderer/stats/computeFightBreakdown';
import { ingestLogFightBreakdown as ingestBreakdownEi } from './legacy/computeFightBreakdownEi';

/** The details as the app's stats pipeline held them: EI players carry the pruned `boonsAppliedCount`. */
export const withBoonsApplied = (details: any) => ({
    ...details,
    players: (details?.players ?? []).map((p: any) => ({ ...p, boonsAppliedCount: countBoonApplications(p?.boonsStates) })),
});

export const LOG = (details: any) => ({ filePath: 'fight-1.zevtc', id: 'log-1', details });

export const computeAll = (details: any) => {
    const log = LOG(details);
    const control = createControlTimelineAccumulator(); ingestLogControlTimeline(log, control);
    const controlEi = createControlEi(); ingestControlEi(log, controlEi);
    const stab = createStabPerformanceAccumulator(); ingestLogStabPerformance(log, stab);
    const stabEi = createStabEi(); ingestStabEi(log, stabEi);
    const incoming = ingestLogIncomingSkillsByPlayer(log);
    const incomingEi = ingestIncomingEi(log);
    return {
        incoming: { next: incoming, prev: incomingEi },
        incomingFinal: { next: finalizeIncomingSkillsByPlayer([incoming]), prev: finalizeIncomingEi([incomingEi]) },
        control: { next: finalizeControlTimeline(control), prev: finalizeControlEi(controlEi) },
        stab: { next: stab.fights, prev: stabEi.fights },
        tagDeaths: { next: ingestLogTagDistanceDeaths(log, 0), prev: ingestTagDeathsEi(log, 0) },
        breakdown: { next: ingestLogFightBreakdown(log, 0), prev: ingestBreakdownEi(LOG(withBoonsApplied(details)), 0) },
    };
};
