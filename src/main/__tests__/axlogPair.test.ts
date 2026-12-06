import { describe, expect, it } from 'vitest';
import * as path from 'node:path';
import { pairedAxlogPath } from '../axlogPair';

const always = () => true;
const dir = path.join('some', 'logs');
const at = (name: string) => path.join(dir, name);

describe('pairedAxlogPath', () => {
    it('pairs `_axidps` with the stem minus the suffix', () => {
        expect(pairedAxlogPath(at('20261118-200601_axidps.zevtc'), always)).toBe(at('20261118-200601.axlog'));
    });

    it('pairs `_axidps_<n>` with the same stem', () => {
        expect(pairedAxlogPath(at('20261118-200601_axidps_2.zevtc'), always)).toBe(at('20261118-200601_axidps_2.axlog'));
    });

    it('does not pair arcdps logs or other extensions', () => {
        expect(pairedAxlogPath(at('20261118-200601.zevtc'), always)).toBeNull();
        expect(pairedAxlogPath(at('x_axidps.evtc'), always)).toBeNull();
    });

    it("finds the `.axlog` in axidps's folder for a log in arcdps's folder", () => {
        const gw2 = path.join('docs', 'Guild Wars 2');
        const arc = path.join(gw2, 'addons', 'arcdps', 'arcdps.cbtlogs');
        const own = path.join(gw2, 'axidps', 'logs', '20261118-200601.axlog');
        const zevtc = path.join(arc, '20261118-200601_axidps.zevtc');
        expect(pairedAxlogPath(zevtc, (p) => p === own)).toBe(own);
        // A log saved before the move keeps its `.axlog` beside it.
        const beside = path.join(arc, '20261118-200601.axlog');
        expect(pairedAxlogPath(zevtc, (p) => p === beside)).toBe(beside);
        // arcdps's own log never pairs.
        expect(pairedAxlogPath(path.join(arc, '20261118-200601.zevtc'), always)).toBeNull();
    });

    it('finds the `.axlog` in the `axlog` folder beside `zevtc` (axidps 1.2.5+)', () => {
        const logs = path.join('docs', 'Guild Wars 2', 'axidps', 'logs');
        const zevtc = path.join(logs, 'zevtc', '20261118-200601_axidps.zevtc');
        const own = path.join(logs, 'axlog', '20261118-200601.axlog');
        expect(pairedAxlogPath(zevtc, (p) => p === own)).toBe(own);
        const second = path.join(logs, 'zevtc', '20261118-200601_axidps_2.zevtc');
        const secondOwn = path.join(logs, 'axlog', '20261118-200601_axidps_2.axlog');
        expect(pairedAxlogPath(second, (p) => p === secondOwn)).toBe(secondOwn);
        // Beside the `.zevtc` still counts; arcdps's own logs still never pair.
        const beside = path.join(logs, 'zevtc', '20261118-200601.axlog');
        expect(pairedAxlogPath(zevtc, (p) => p === beside)).toBe(beside);
        expect(pairedAxlogPath(path.join(logs, 'zevtc', '20261118-200601.zevtc'), always)).toBeNull();
    });

    it('returns null when the pair is missing on disk', () => {
        expect(pairedAxlogPath(at('20261118-200601_axidps.zevtc'), () => false)).toBeNull();
    });
});
