import { describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }));

import { reparseLogDetails } from '../reparseHandlers';
import { readDetailsParseKey } from '../../../shared/detailsParseKey';

const makeOpts = (extra: Record<string, unknown> = {}) => {
    const setBulkLogDetails = vi.fn();
    return {
        setBulkLogDetails,
        opts: {
            getAxilogManager: () => ({
                isInstalled: () => true,
                parseLog: async () => ({
                    fightName: 'Eternal Battlegrounds',
                    players: [{ account: 'a.1234', name: 'A', group: 1, profession: 'Guardian' }],
                    targets: [{ name: 'T', isFake: false }],
                    durationMS: 10000,
                    success: true,
                }),
            }) as any,
            getPruneOptions: () => ({ keepReplayPositions: true }),
            setBulkLogDetails,
            ...extra,
        },
    };
};

describe('reparseLogDetails parse key', () => {
    it('stamps re-parsed details with getParseKey()', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'axibridge-reparse-'));
        const filePath = path.join(dir, 'log.zevtc');
        fs.writeFileSync(filePath, 'x');
        try {
            const { opts, setBulkLogDetails } = makeOpts({ getParseKey: () => 'K2' });
            const result = await reparseLogDetails(opts as any, filePath);
            expect(result.success).toBe(true);
            expect(readDetailsParseKey(result.details)).toBe('K2');
            expect(readDetailsParseKey(setBulkLogDetails.mock.calls[0][1])).toBe('K2');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
