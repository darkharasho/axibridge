/**
 * Follow-up 18: "Allies Revived" counts revives. The Fight Breakdown column
 * and the fight-diff metric must equal the Revives page's own count for the
 * fight: hand plus revive-skill recoveries, as `deriveReviveLogSummary`
 * attributes them (the Revives page's accumulator is the reference side).
 */
import { ingestLogFightBreakdown } from '../../../src/renderer/stats/computeFightBreakdown';
import { ingestLogFightDiffMode } from '../../../src/renderer/stats/computeFightDiffMode';
import { createReviveDetailAccumulator, ingestLogReviveDetail } from '../../../src/renderer/stats/computeReviveDetail';
import type { Check } from '../types';

const log = (index: number, details: any) => ({ filePath: `fight-${index}`, status: 'success', details });

export const fu18Checks: Check[] = [
    {
        name: 'fu18.alliesRevived',
        unit: 'fu18',
        description: 'Allies Revived (breakdown column and fight-diff metric) vs the Revives page\'s hand + skill revives',
        run: (ctx) => {
            const acc = createReviveDetailAccumulator();
            ingestLogReviveDetail(log(ctx.index, ctx.details), acc);
            const reference = acc.squad.hand + acc.squad.utility;
            const breakdown: any = ingestLogFightBreakdown(log(ctx.index, ctx.details), 0);
            const diff: any = ingestLogFightDiffMode(log(ctx.index, ctx.details), 0);
            const metric = (diff?.squadMetrics ?? []).find((m: any) => m.metricId === 'alliesRevived')?.value ?? null;
            return [
                { key: 'fight', field: 'breakdown', ei: reference, native: breakdown?.alliesRevived ?? null },
                { key: 'fight', field: 'fightDiff', ei: reference, native: metric },
            ];
        },
    },
];
