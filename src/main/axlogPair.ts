import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * axidps writes each fight as a `.zevtc` plus a paired `.axlog` that carries
 * the stored parse results. The naming rule is axidps's own:
 *   `<stem>_axidps.zevtc`      pairs with `<stem>.axlog`
 *   `<stem>_axidps_<n>.zevtc`  pairs with `<stem>_axidps_<n>.axlog`
 * Any other `.zevtc` (arcdps and friends) has no pair.
 *
 * Returns the `.axlog` path in the same folder when `exists` says it is there,
 * otherwise `null`.
 */
export const pairedAxlogPath = (
    zevtcPath: string,
    exists: (p: string) => boolean = fs.existsSync
): string | null => {
    const dir = path.dirname(zevtcPath);
    const base = path.basename(zevtcPath);
    const match = /^(.+)\.zevtc$/i.exec(base);
    if (!match) return null;
    const stem = match[1];
    let axlogStem: string | null = null;
    if (/_axidps_\d+$/.test(stem)) {
        axlogStem = stem;
    } else if (stem.endsWith('_axidps')) {
        axlogStem = stem.slice(0, -'_axidps'.length);
    }
    if (!axlogStem) return null;
    const candidate = path.join(dir, `${axlogStem}.axlog`);
    return exists(candidate) ? candidate : null;
};
