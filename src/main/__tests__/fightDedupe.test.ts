import { describe, expect, it } from 'vitest';
import {
    AXIDPS_GRACE_MS,
    FightDedupe,
    duplicateRowUpdate,
    isAxidpsLog,
    liveGraceMs,
} from '../fightDedupe';
import type { FightIdentity } from '../fightIdentity';

const fight = (over: Partial<FightIdentity> = {}): FightIdentity => ({
    pov: 'Recorder.1234',
    mapId: 1099,
    bossId: 1,
    startUnix: 1_000_000,
    players: ['Recorder.1234', 'Second.5678'],
    ...over,
});

const ARC = '/logs/arcdps.cbtlogs/WvW (1)/20261118-200601.zevtc';
const AXI = '/axidps/logs/20261118-200602_axidps.zevtc';

describe('isAxidpsLog', () => {
    it('recognises axidps names', () => {
        expect(isAxidpsLog(AXI)).toBe(true);
        expect(isAxidpsLog('/x/20261118-200602_axidps_2.zevtc')).toBe(true);
        expect(isAxidpsLog('C:\\x\\20261118-200602_AXIDPS.zevtc')).toBe(true);
    });

    it('rejects other logs', () => {
        expect(isAxidpsLog(ARC)).toBe(false);
        expect(isAxidpsLog('/x/20261118-200602_axidps_two.zevtc')).toBe(false);
        expect(isAxidpsLog('/x/20261118-200602_axidps.axlog')).toBe(false);
        expect(isAxidpsLog('/x_axidps/20261118-200602.zevtc')).toBe(false);
    });
});

describe('FightDedupe', () => {
    it('release drops a claim so the other copy is no longer a duplicate', () => {
        const d = new FightDedupe();
        d.claim(ARC, fight());
        d.release(ARC);
        expect(d.claim(AXI, fight())).toEqual({ duplicateOf: null });
        // and the released path can claim again
        const d2 = new FightDedupe();
        d2.claim(ARC, fight());
        d2.release(ARC);
        expect(d2.claim(ARC, fight())).toEqual({ duplicateOf: null });
        expect(d2.claim(AXI, fight())).toEqual({ duplicateOf: ARC });
    });

    it('compares the recorder case-insensitively', () => {
        const d = new FightDedupe();
        d.claim(ARC, fight({ pov: 'Recorder.1234' }));
        expect(d.claim(AXI, fight({ pov: 'RECORDER.1234' }))).toEqual({ duplicateOf: ARC });
    });

    it('marks the axidps copy of an already-claimed arcdps fight as a duplicate', () => {
        const d = new FightDedupe();
        expect(d.claim(ARC, fight())).toEqual({ duplicateOf: null });
        expect(d.claim(AXI, fight({ startUnix: 1_000_001 }))).toEqual({ duplicateOf: ARC });
    });

    it('marks the arcdps copy of an already-claimed axidps fight as a duplicate', () => {
        const d = new FightDedupe();
        d.claim(AXI, fight());
        expect(d.claim(ARC, fight())).toEqual({ duplicateOf: AXI });
    });

    it('never dedupes two arcdps logs or two axidps logs from the same recorder', () => {
        const d = new FightDedupe();
        d.claim(ARC, fight());
        expect(d.claim('/logs/other.zevtc', fight())).toEqual({ duplicateOf: null });
        const e = new FightDedupe();
        e.claim(AXI, fight());
        expect(e.claim('/axidps/logs/other_axidps_2.zevtc', fight())).toEqual({ duplicateOf: null });
    });

    it('requires the same non-null pov', () => {
        const d = new FightDedupe();
        d.claim(ARC, fight());
        expect(d.claim(AXI, fight({ pov: 'Someone.9999', players: ['Someone.9999'] })).duplicateOf).toBeNull();
        const e = new FightDedupe();
        e.claim(ARC, fight({ pov: null }));
        expect(e.claim(AXI, fight({ pov: null })).duplicateOf).toBeNull();
    });

    it('requires the same map', () => {
        const d = new FightDedupe();
        d.claim(ARC, fight({ mapId: 1099 }));
        expect(d.claim(AXI, fight({ mapId: 96 })).duplicateOf).toBeNull();
    });

    it('falls back to the boss id when either map id is missing', () => {
        const d = new FightDedupe();
        d.claim(ARC, fight({ mapId: null, bossId: 1 }));
        expect(d.claim(AXI, fight({ mapId: 1099, bossId: 1 })).duplicateOf).toBe(ARC);
        const e = new FightDedupe();
        e.claim(ARC, fight({ mapId: null, bossId: 1 }));
        expect(e.claim(AXI, fight({ mapId: 1099, bossId: 2 })).duplicateOf).toBeNull();
    });

    it('requires both starts and at most 15 s apart', () => {
        const d = new FightDedupe();
        d.claim(ARC, fight({ startUnix: 1_000_000 }));
        expect(d.claim(AXI, fight({ startUnix: 1_000_015 })).duplicateOf).toBe(ARC);
        const e = new FightDedupe();
        e.claim(ARC, fight({ startUnix: 1_000_000 }));
        expect(e.claim(AXI, fight({ startUnix: 999_984 })).duplicateOf).toBeNull();
        const f = new FightDedupe();
        f.claim(ARC, fight({ startUnix: null }));
        expect(f.claim(AXI, fight({ startUnix: null })).duplicateOf).toBeNull();
    });

    it('does not treat the same path claimed twice as a duplicate', () => {
        const d = new FightDedupe();
        d.claim(ARC, fight());
        expect(d.claim(ARC, fight())).toEqual({ duplicateOf: null });
    });

    it('keeps reporting a skipped duplicate as a duplicate when it comes back', () => {
        const d = new FightDedupe();
        d.claim(ARC, fight());
        expect(d.claim(AXI, fight()).duplicateOf).toBe(ARC);
        expect(d.claim(AXI, fight()).duplicateOf).toBe(ARC);
    });

    it('keeps only the most recent claims', () => {
        const d = new FightDedupe(2);
        d.claim(ARC, fight());
        d.claim('/logs/b.zevtc', fight({ startUnix: 5 }));
        d.claim('/logs/c.zevtc', fight({ startUnix: 10 }));
        expect(d.claim(AXI, fight()).duplicateOf).toBeNull();
    });
});

describe('FightDedupe across recorders', () => {
    const SECOND = '/logs/arcdps.cbtlogs/WvW (1)/20261118-200603.zevtc';
    const SECOND_AXI = '/axidps/logs/20261118-200604_axidps_2.zevtc';
    const second = (over: Partial<FightIdentity> = {}) => fight({ pov: 'Second.5678', ...over });

    it('dedupes two arcdps logs when each recorder is a player in the other', () => {
        const d = new FightDedupe();
        d.claim(ARC, fight());
        expect(d.claim(SECOND, second({ startUnix: 1_000_010 })).duplicateOf).toBe(ARC);
    });

    it('dedupes any mix of loggers across recorders', () => {
        const d = new FightDedupe();
        d.claim(AXI, fight());
        expect(d.claim(SECOND_AXI, second()).duplicateOf).toBe(AXI);
        const e = new FightDedupe();
        e.claim(AXI, fight());
        expect(e.claim(SECOND, second()).duplicateOf).toBe(AXI);
    });

    it('compares players case-insensitively', () => {
        const d = new FightDedupe();
        d.claim(ARC, fight({ players: ['recorder.1234', 'SECOND.5678'] }));
        expect(d.claim(SECOND, second()).duplicateOf).toBe(ARC);
    });

    it('needs each recorder in the other log, not just one way', () => {
        const d = new FightDedupe();
        d.claim(ARC, fight({ players: ['Recorder.1234'] }));
        expect(d.claim(SECOND, second()).duplicateOf).toBeNull();
        const e = new FightDedupe();
        e.claim(ARC, fight());
        expect(e.claim(SECOND, second({ players: ['Second.5678'] })).duplicateOf).toBeNull();
    });

    it('still needs the same place and close starts', () => {
        const d = new FightDedupe();
        d.claim(ARC, fight());
        expect(d.claim(SECOND, second({ mapId: 96 })).duplicateOf).toBeNull();
        expect(d.claim(SECOND, second({ startUnix: 1_000_016 })).duplicateOf).toBeNull();
    });

    it('does not match an unknown recorder', () => {
        const d = new FightDedupe();
        d.claim(ARC, fight());
        expect(d.claim(SECOND, second({ pov: null })).duplicateOf).toBeNull();
    });
});

describe('liveGraceMs', () => {
    it('delays a non-axidps log while an axidps folder is watched', () => {
        expect(liveGraceMs(ARC, true)).toBe(AXIDPS_GRACE_MS);
        expect(AXIDPS_GRACE_MS).toBe(15000);
    });

    it('never delays an axidps log', () => {
        expect(liveGraceMs(AXI, true)).toBe(0);
    });

    it('does not delay when no axidps folder is watched', () => {
        expect(liveGraceMs(ARC, false)).toBe(0);
    });
});

describe('duplicateRowUpdate', () => {
    it('sends nothing when the renderer has no row for the file (live watch)', () => {
        expect(duplicateRowUpdate(AXI, ARC, { rowShown: false })).toBeNull();
    });

    it('finishes an existing row as an error naming the other log', () => {
        expect(duplicateRowUpdate(AXI, ARC, { rowShown: true })).toEqual({
            id: '20261118-200602_axidps.zevtc',
            filePath: AXI,
            status: 'error',
            error: 'Same fight as 20261118-200601.zevtc, skipped so it is only counted once.',
        });
    });
});

describe('FightDedupe across restarts', () => {
    const NOW_S = 2_000_000_000;
    const now = () => NOW_S * 1000;
    const memoryStore = (initial: unknown = undefined) => {
        const state = { saved: initial as any, writes: 0 };
        return {
            state,
            store: {
                read: () => state.saved,
                write: (entries: unknown) => {
                    state.saved = JSON.parse(JSON.stringify(entries));
                    state.writes++;
                },
            },
        };
    };

    it('remembers a finished fight after a restart', () => {
        const { store } = memoryStore();
        const before = new FightDedupe(2000, store, now);
        before.claim(AXI, fight({ startUnix: NOW_S - 60 }));
        before.confirm(AXI);

        const after = new FightDedupe(2000, store, now);
        expect(after.claim(ARC, fight({ startUnix: NOW_S - 58 })).duplicateOf).toBe(AXI);
    });

    it('does not remember a claim whose run never finished', () => {
        const { store, state } = memoryStore();
        const before = new FightDedupe(2000, store, now);
        before.claim(AXI, fight({ startUnix: NOW_S - 60 }));
        expect(state.writes).toBe(0);

        const after = new FightDedupe(2000, store, now);
        expect(after.claim(ARC, fight({ startUnix: NOW_S - 58 })).duplicateOf).toBeNull();
    });

    it('forgets a released claim on disk too', () => {
        const { store } = memoryStore();
        const before = new FightDedupe(2000, store, now);
        before.claim(AXI, fight({ startUnix: NOW_S - 60 }));
        before.confirm(AXI);
        before.release(AXI);

        const after = new FightDedupe(2000, store, now);
        expect(after.claim(ARC, fight({ startUnix: NOW_S - 58 })).duplicateOf).toBeNull();
    });

    it('drops fights older than the keep window on load', () => {
        const old = NOW_S - 31 * 24 * 3600;
        const { store } = memoryStore([{ path: AXI, identity: fight({ startUnix: old }) }]);
        const after = new FightDedupe(2000, store, now);
        expect(after.claim(ARC, fight({ startUnix: old + 2 })).duplicateOf).toBeNull();
    });

    it('ignores a damaged file instead of failing', () => {
        for (const bad of [null, 'nope', { path: AXI }, [{ path: 5 }], [{ path: AXI, identity: { pov: 1 } }]]) {
            const { store } = memoryStore(bad);
            const d = new FightDedupe(2000, store, now);
            expect(d.claim(ARC, fight({ startUnix: NOW_S })).duplicateOf).toBeNull();
        }
        const throwing = { read: () => { throw new Error('ENOENT'); }, write: () => undefined };
        expect(() => new FightDedupe(2000, throwing, now)).not.toThrow();
    });

    it('keeps the same path re-imported after a restart from being a duplicate of itself', () => {
        const { store } = memoryStore();
        const before = new FightDedupe(2000, store, now);
        before.claim(AXI, fight({ startUnix: NOW_S - 60 }));
        before.confirm(AXI);
        const after = new FightDedupe(2000, store, now);
        expect(after.claim(AXI, fight({ startUnix: NOW_S - 60 })).duplicateOf).toBeNull();
    });
});
