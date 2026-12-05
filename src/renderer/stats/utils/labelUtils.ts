import { getEncounterZone } from '@axiapps/bridge-metrics';

import { sanitizeWvwLabel } from '../../../shared/mapUtils';

export { buildFightLabelV2, computeFightAvgPosition, sanitizeWvwLabel } from '../../../shared/mapUtils';
export type { FightLabelInputs } from '../../../shared/mapUtils';

export const normalizeMapLabel = (value: any): string => {
    if (!value) return 'Unknown';
    const cleaned = sanitizeWvwLabel(value);
    const borderlandsMatch = cleaned.match(/^(Red|Blue|Green)\s+(?:Alpine|Desert)?\s*Borderlands$/i);
    if (borderlandsMatch) {
        return `${borderlandsMatch[1]} Borderlands`;
    }
    return cleaned || 'Unknown';
};

export const tokenizeLabel = (value: string): string[] =>
    sanitizeWvwLabel(value)
        .toLowerCase()
        .split(/[^a-z0-9]+/i)
        .map((token) => token.trim())
        .filter(Boolean)
        .map((token) => (token.length > 3 && token.endsWith('s') ? token.slice(0, -1) : token));

export const resolveMapName = (details: any, log: any): string =>
    normalizeMapLabel(
        // Native carries the map name as its own field. Everything below it is
        // either a shim-derived `zone` or a `fightName` the prefix-stripping
        // above has to undo.
        getEncounterZone(details)
        || details?.zone
        || details?.mapName
        || details?.map
        || details?.location
        || details?.fightName
        || log?.fightName
        || log?.encounterName
        || 'Unknown'
    );
