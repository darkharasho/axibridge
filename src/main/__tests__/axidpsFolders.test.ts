import { describe, expect, it } from 'vitest';
import { axidpsArcdpsFolders, axidpsLogFolders, isAxidpsZevtc } from '../axidpsFolders';

const existsOnly = (...paths: string[]) => {
    const set = new Set(paths);
    return (p: string) => set.has(p);
};

describe('axidpsLogFolders', () => {
    it('derives the sibling axidps folder from a Windows arcdps folder', () => {
        const logDir = 'C:\\Users\\player\\Documents\\Guild Wars 2\\addons\\arcdps\\arcdps.cbtlogs';
        const sibling = 'C:\\Users\\player\\Documents\\Guild Wars 2\\axidps\\logs';
        expect(axidpsLogFolders(logDir, 'D:\\Docs', existsOnly(sibling))).toEqual([sibling]);
    });

    it('derives the sibling from a Linux arcdps folder, trailing slash and case ignored', () => {
        const logDir = '/games/gw2/Documents/guild wars 2/Addons/ArcDPS/arcdps.cbtlogs/';
        const sibling = '/games/gw2/Documents/guild wars 2/axidps/logs';
        expect(axidpsLogFolders(logDir, '/docs', existsOnly(sibling))).toEqual([sibling]);
    });

    it('adds the Documents folder candidate', () => {
        const docs = '/docs/Guild Wars 2/axidps/logs';
        expect(axidpsLogFolders('/somewhere/else', '/docs', existsOnly(docs))).toEqual([docs]);
    });

    it('builds the Documents candidate with Windows separators for a Windows Documents path', () => {
        const docs = 'C:\\Users\\player\\Documents\\Guild Wars 2\\axidps\\logs';
        expect(axidpsLogFolders('D:\\logs', 'C:\\Users\\player\\Documents', existsOnly(docs))).toEqual([docs]);
    });

    it('drops folders that do not exist', () => {
        const logDir = '/docs/Guild Wars 2/addons/arcdps/arcdps.cbtlogs';
        expect(axidpsLogFolders(logDir, '/docs', () => false)).toEqual([]);
    });

    it('de-duplicates the sibling and the Documents candidate when they are the same folder', () => {
        const logDir = 'C:\\Docs\\Guild Wars 2\\addons\\arcdps\\arcdps.cbtlogs';
        const result = axidpsLogFolders(logDir, 'c:\\docs', () => true);
        expect(result).toEqual(['C:\\Docs\\Guild Wars 2\\axidps\\logs']);
    });

    it('drops a folder equal to or inside logDirectory', () => {
        expect(axidpsLogFolders('/docs', '/docs', () => true)).toEqual([]);
        expect(axidpsLogFolders('/docs/Guild Wars 2/axidps/logs', '/docs', () => true)).toEqual([]);
    });

    it('keeps a folder that only shares a name prefix with logDirectory', () => {
        const docs = '/docs/Guild Wars 2/axidps/logs';
        expect(axidpsLogFolders('/docs/Guild Wars 2/axi', '/docs', existsOnly(docs))).toEqual([docs]);
    });

    it('handles a missing logDirectory', () => {
        const docs = '/docs/Guild Wars 2/axidps/logs';
        expect(axidpsLogFolders(null, '/docs', existsOnly(docs))).toEqual([docs]);
        expect(axidpsLogFolders('', '', () => true)).toEqual([]);
    });

    it('drops an axidps folder that contains logDirectory', () => {
        const docs = '/docs/Guild Wars 2/axidps/logs';
        const logDir = '/docs/Guild Wars 2/axidps/logs/sub';
        expect(axidpsLogFolders(logDir, '/docs', existsOnly(docs))).toEqual([]);
    });
});

describe('axidpsArcdpsFolders', () => {
    it('watches the arcdps sibling of a Windows axidps folder', () => {
        const logDir = 'C:\\Users\\player\\Documents\\Guild Wars 2\\axidps\\logs\\';
        const arcdps = 'C:\\Users\\player\\Documents\\Guild Wars 2\\addons\\arcdps\\arcdps.cbtlogs';
        expect(axidpsArcdpsFolders(logDir, 'D:\\Docs', existsOnly(arcdps))).toEqual([arcdps]);
    });

    it('watches the arcdps sibling of a Linux axidps folder, case ignored', () => {
        const logDir = '/pfx/Documents/Guild Wars 2/AxiDPS/logs/';
        const arcdps = '/pfx/Documents/Guild Wars 2/addons/arcdps/arcdps.cbtlogs';
        expect(axidpsArcdpsFolders(logDir, '/home/me/Documents', existsOnly(arcdps))).toEqual([arcdps]);
    });

    it('adds the Documents arcdps folder only for an axidps logDirectory', () => {
        const docsArc = '/docs/Guild Wars 2/addons/arcdps/arcdps.cbtlogs';
        expect(axidpsArcdpsFolders('/elsewhere/Guild Wars 2/axidps/logs', '/docs', existsOnly(docsArc))).toEqual([docsArc]);
        expect(axidpsArcdpsFolders('/somewhere/else', '/docs', () => true)).toEqual([]);
        expect(axidpsArcdpsFolders(docsArc, '/docs', () => true)).toEqual([]);
    });

    it('drops missing folders and de-duplicates', () => {
        expect(axidpsArcdpsFolders('/docs/Guild Wars 2/axidps/logs', '/docs', () => false)).toEqual([]);
        expect(axidpsArcdpsFolders('/docs/Guild Wars 2/axidps/logs', '/docs', () => true))
            .toEqual(['/docs/Guild Wars 2/addons/arcdps/arcdps.cbtlogs']);
    });
});

describe('isAxidpsZevtc', () => {
    it('accepts axidps names only', () => {
        expect(isAxidpsZevtc('/x/20261205-180532_axidps.zevtc')).toBe(true);
        expect(isAxidpsZevtc('C:\\x\\20261205-180532_axidps_2.ZEVTC')).toBe(true);
        expect(isAxidpsZevtc('/x/20261205-180532.zevtc')).toBe(false);
        expect(isAxidpsZevtc('/x/20261205-180532.axlog')).toBe(false);
        expect(isAxidpsZevtc('/x/20261205-180532_axidps.evtc')).toBe(false);
    });
});
