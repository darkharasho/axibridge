import { resolveFightLinks } from '../computeFightBreakdown';

/**
 * Log-level fields that change between when a frame is built and when it is
 * merged (the log gets uploaded, shared, renamed). A cached frame carries the
 * ingredients and `patchFrameLogFields` re-derives the affected strings from the
 * current log record, so a stale frame still produces ingest-identical output.
 */

/** The `details` fields `resolveFightLinks` reads. */
export interface FrameLinkSeed {
    shareUrl: string;
    permalink: string;
    uploadLinks: unknown[];
}

export function pickFrameLinkSeed(details: any): FrameLinkSeed {
    return {
        shareUrl: typeof details?.shareUrl === 'string' ? details.shareUrl : '',
        permalink: typeof details?.permalink === 'string' ? details.permalink : '',
        uploadLinks: Array.isArray(details?.uploadLinks) ? details.uploadLinks : [],
    };
}

/**
 * Mutates `state`. Throws, before touching anything, when the frame was built
 * for a different file.
 */
export function patchFrameLogFields(state: any, log: any): void {
    const seed = state?.labelSeed;
    if (!seed || typeof seed !== 'object') {
        throw new Error('patchFrameLogFields: frame carries no labelSeed');
    }
    if (!state.linkSeed || typeof state.linkSeed !== 'object') {
        throw new Error('patchFrameLogFields: frame carries no linkSeed');
    }
    if (String(log?.filePath || '') !== seed.filePath) {
        throw new Error('frame was built for a different filePath');
    }
    seed.logId = String(log?.id || '');
    seed.logFightName = String(log?.fightName || '');
    seed.encounterName = String(log?.encounterName || '');

    const links = resolveFightLinks(state.linkSeed, log);
    (state.fightBreakdowns || []).forEach((stored: any) => {
        const result = stored?.result;
        if (!result) return;
        result.permalink = links.permalink;
        result.dpsReportUrl = links.dpsReportUrl;
        if (log?.encounterName) result.label = log.encounterName;
    });
}
