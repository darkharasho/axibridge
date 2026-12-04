import { describe, expect, it, vi } from 'vitest';
import { createManifestUpdater } from '../manifestWriter';

describe('createManifestUpdater', () => {
    it('serializes writes and keeps every concurrent update', async () => {
        let inFlight = 0;
        let overlapped = false;
        const snapshots: string[][] = [];
        const update = createManifestUpdater({
            buildEntry: (_d, filePath) => ({ filePath }),
            write: async (entries) => {
                inFlight++;
                if (inFlight > 1) overlapped = true;
                await new Promise((r) => setTimeout(r, 5));
                snapshots.push(entries.map((e) => e.filePath));
                inFlight--;
            },
        });
        await Promise.all(['a', 'b', 'c', 'd'].map((p) => update({}, p)));
        expect(overlapped).toBe(false);
        expect(snapshots).toHaveLength(4);
        expect(snapshots[3]).toEqual(['a', 'b', 'c', 'd']);
    });

    it('merges a repeat path and survives a failed write', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        let fail = true;
        let last: any[] = [];
        const update = createManifestUpdater<{ filePath: string; n: number }>({
            buildEntry: (d, filePath) => ({ filePath, n: d.n }),
            write: async (entries) => {
                if (fail) { fail = false; throw new Error('disk'); }
                last = entries.map((e) => ({ ...e }));
            },
        });
        await update({ n: 1 }, 'a');
        await update({ n: 2 }, 'a');
        expect(last).toEqual([{ filePath: 'a', n: 2 }]);
        warn.mockRestore();
    });
});
