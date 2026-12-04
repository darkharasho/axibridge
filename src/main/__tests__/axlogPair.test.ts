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

    it('returns null when the pair is missing on disk', () => {
        expect(pairedAxlogPath(at('20261118-200601_axidps.zevtc'), () => false)).toBeNull();
    });
});
