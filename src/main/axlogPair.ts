import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * axidps writes each fight as a `.zevtc` plus a paired `.axlog` that carries
 * the stored parse results. The naming rule is axidps's own:
 *   `<stem>_axidps.zevtc`      pairs with `<stem>.axlog`
 *   `<stem>_axidps_<n>.zevtc`  pairs with `<stem>_axidps_<n>.axlog`
 * Any other `.zevtc` (arcdps and friends) has no pair.
 *
 * axidps 1.2.2+ writes the `.zevtc` to arcdps's folder
 * (`Guild Wars 2/addons/arcdps/arcdps.cbtlogs`) and the `.axlog` to its own
 * (`Guild Wars 2/axidps/logs`); older versions kept both in one folder.
 *
 * Returns the `.axlog` path (axidps's folder first, then the same folder) when
 * `exists` says it is there, otherwise `null`.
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
    const name = `${axlogStem}.axlog`;
    const own = axidpsDirBeside(dir);
    if (own && exists(path.join(own, name))) return path.join(own, name);
    const candidate = path.join(dir, name);
    return exists(candidate) ? candidate : null;
};

/** `<docs>/Guild Wars 2/axidps/logs` for `<docs>/Guild Wars 2/addons/arcdps/arcdps.cbtlogs`, else null. */
const axidpsDirBeside = (dir: string): string | null => {
    const arcdps = path.dirname(dir);
    const addons = path.dirname(arcdps);
    const gw2 = path.dirname(addons);
    if (
        path.basename(dir) !== 'arcdps.cbtlogs' ||
        path.basename(arcdps) !== 'arcdps' ||
        path.basename(addons) !== 'addons' ||
        path.basename(gw2) !== 'Guild Wars 2'
    ) {
        return null;
    }
    return path.join(gw2, 'axidps', 'logs');
};
