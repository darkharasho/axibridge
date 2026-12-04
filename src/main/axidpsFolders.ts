import fs from 'node:fs';

/**
 * axidps saves its fights to `<Documents>/Guild Wars 2/axidps/logs` rather
 * than into arcdps's folder. AxiBridge watches that folder automatically,
 * next to the user's `logDirectory`, without a setting of its own.
 */
const ARCDPS_TAIL = /^(.*?)([\\/])guild wars 2[\\/]addons[\\/]arcdps[\\/]arcdps\.cbtlogs[\\/]*$/i;

const isWindowsShaped = (p: string) => p.includes('\\') || /^[a-z]:/i.test(p);

const joinLike = (base: string, ...parts: string[]) => {
    const sep = isWindowsShaped(base) ? '\\' : '/';
    return [base.replace(/[\\/]+$/, ''), ...parts].join(sep);
};

/** Comparison key: one separator, no trailing slash, case folded on Windows. */
const pathKey = (p: string) => {
    const key = p.replace(/[\\/]+/g, '/').replace(/\/+$/, '');
    return isWindowsShaped(p) ? key.toLowerCase() : key;
};

/**
 * The axidps log folders to watch alongside `logDirectory`:
 *  - the `Guild Wars 2/axidps/logs` sibling when `logDirectory` is arcdps's
 *    default `Guild Wars 2/addons/arcdps/arcdps.cbtlogs`;
 *  - `<documentsDir>/Guild Wars 2/axidps/logs`.
 * Only folders that exist, each once, and none equal to, inside or containing
 * `logDirectory` (its recursive watch already covers those).
 */
export const axidpsLogFolders = (
    logDirectory: string | null | undefined,
    documentsDir: string | null | undefined,
    exists: (p: string) => boolean = fs.existsSync,
): string[] => {
    const candidates: string[] = [];
    const arcdps = logDirectory ? ARCDPS_TAIL.exec(logDirectory) : null;
    if (arcdps) {
        const [, prefix, sep] = arcdps;
        const gw2 = logDirectory!.slice(prefix.length + 1).split(/[\\/]/)[0];
        candidates.push([prefix, gw2, 'axidps', 'logs'].join(sep));
    }
    if (documentsDir) candidates.push(joinLike(documentsDir, 'Guild Wars 2', 'axidps', 'logs'));

    const dirKey = logDirectory ? pathKey(logDirectory) : null;
    const seen = new Set<string>();
    const folders: string[] = [];
    for (const candidate of candidates) {
        const key = pathKey(candidate);
        if (seen.has(key)) continue;
        seen.add(key);
        if (dirKey && (key === dirKey || key.startsWith(`${dirKey}/`) || dirKey.startsWith(`${key}/`))) continue;
        if (!exists(candidate)) continue;
        folders.push(candidate);
    }
    return folders;
};
