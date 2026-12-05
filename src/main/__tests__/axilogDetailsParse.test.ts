import { describe, expect, it, vi } from 'vitest';
import { parseDetailsWithNative } from '../axilogDetailsParse';
import { CARRIED_BLOCK_PATHS, CARRIED_PATHS } from '../nativeCarrySet';
import { AxilogManager } from '../axilogParser';

const OPTIONS = { replay: true, skillDamage: true, timeseries: true, rotation: true, modifiers: true };

const nativeReport = () => ({
    axilog: { schema: '1.0' },
    encounter: { map: 'Green Alpine Borderlands' },
    entities: [{ id: 0, role: 'squad' }],
    coverage: { damage: 'present' },
    catalogs: { skills: { 1: 's' }, buffs: { 2: 'b' }, minions: { 3: 'm' }, damage_mods: { 4: 'd' } },
    warnings: ['w'],
    blocks: { replay: { tracks: [1] }, damage: { by_entity: {} }, cc: { squad: {}, taken_events: [7] } },
});

const expectedCarry = {
    axilog: { schema: '1.0' },
    encounter: { map: 'Green Alpine Borderlands' },
    entities: [{ id: 0, role: 'squad' }],
    coverage: { damage: 'present' },
    catalogs: { skills: { 1: 's' }, buffs: { 2: 'b' }, minions: { 3: 'm' }, damage_mods: { 4: 'd' } },
    blocks: { replay: { tracks: [1] }, damage: { by_entity: {} }, cc: { taken_events: [7] } },
};

describe('CARRIED_BLOCK_PATHS', () => {
    it('is every carried path under blocks, and only those', () => {
        expect(CARRIED_BLOCK_PATHS).toEqual(CARRIED_PATHS.filter((p) => p.split('.')[0] === 'blocks'));
        // Everything else is an envelope key `parse` keeps whatever `blocks` says.
        // `squad` joined axilog's always-kept keys in 1.21.0, `revives` in 1.22.0.
        const envelope = ['axilog', 'encounter', 'entities', 'catalogs', 'coverage', 'warnings', 'squad', 'revives'];
        for (const path of CARRIED_PATHS.filter((p) => !p.startsWith('blocks.'))) {
            expect(envelope).toContain(path.split('.')[0]);
        }
    });
});

describe('parseDetailsWithNative with a binding that has parse', () => {
    const singleBinding = (result: () => any) => ({
        parse: vi.fn(result),
        parseFileEi: vi.fn(() => ({ players: ['ei-fallback'] })),
        parseFile: vi.fn(() => nativeReport()),
    });

    it('makes one call, asking for the native output only and only the carried blocks', () => {
        const binding = singleBinding(() => ({ native: nativeReport() }));
        const out = parseDetailsWithNative(binding, '/tmp/a.zevtc', OPTIONS);

        expect(binding.parse).toHaveBeenCalledTimes(1);
        expect(binding.parse).toHaveBeenCalledWith('/tmp/a.zevtc', {
            ...OPTIONS,
            outputs: ['native'],
            blocks: [...CARRIED_BLOCK_PATHS],
            raw: true,
        });
        expect(binding.parseFileEi).not.toHaveBeenCalled();
        expect(binding.parseFile).not.toHaveBeenCalled();
        expect(out.nativeError).toBeNull();
        expect(out.singleParseError).toBeNull();
    });

    it('returns the carry set alone as the details', () => {
        const out = parseDetailsWithNative(singleBinding(() => ({ native: nativeReport() })), '/tmp/a.zevtc', OPTIONS);
        // The projection keeps all of `catalogs` and `warnings`; the carry set doesn't.
        expect(out.details).toEqual({ native: expectedCarry });
    });

    it('gives the same details as parseFile for the same document', () => {
        const single = parseDetailsWithNative(singleBinding(() => ({ native: nativeReport() })), '/tmp/a.zevtc', OPTIONS);
        const fallback = parseDetailsWithNative(
            { parseFileEi: () => ({ players: [] }), parseFile: () => nativeReport() }, '/tmp/a.zevtc', OPTIONS);
        expect(JSON.stringify(single.details)).toBe(JSON.stringify(fallback.details));
    });

    it('decodes raw JSON buffers', () => {
        const json = (v: unknown) => Buffer.from(JSON.stringify(v), 'utf8');
        const report = { ...nativeReport(), entities: [{ id: 0, role: 'squad', account: ':Ünïcode.1234' }] };
        const out = parseDetailsWithNative(singleBinding(() => ({ native: json(report) })), '/tmp/a.zevtc', OPTIONS);
        expect(out.details.native.entities).toEqual([{ id: 0, role: 'squad', account: ':Ünïcode.1234' }]);
        expect(out.singleParseError).toBeNull();
    });

    it('falls back to parseFile when a raw buffer is not valid JSON', () => {
        const binding = singleBinding(() => ({ native: Buffer.from('{"axilog":') }));
        const out = parseDetailsWithNative(binding, '/tmp/a.zevtc', OPTIONS);
        expect(binding.parseFile).toHaveBeenCalledWith('/tmp/a.zevtc', OPTIONS);
        expect(out.details).toEqual({ native: expectedCarry });
        expect(out.singleParseError).not.toBeNull();
    });

    it('falls back when parse returns no native report, and says why', () => {
        const binding = singleBinding(() => ({ native: { blocks: {} } }));
        const out = parseDetailsWithNative(binding, '/tmp/a.zevtc', OPTIONS);
        expect(out.details).toEqual({ native: expectedCarry });
        expect(out.singleParseError).toMatch(/no native report/);
        expect(binding.parseFileEi).not.toHaveBeenCalled();
    });

    it('keeps EI details without native when the native parse fails both ways', () => {
        const binding = {
            parse: vi.fn(() => { throw new Error('native boom'); }),
            parseFileEi: vi.fn(() => ({ players: [] })),
            parseFile: vi.fn(() => { throw new Error('native boom'); }),
        };
        const out = parseDetailsWithNative(binding, '/tmp/a.zevtc', OPTIONS);
        expect(out.details).toEqual({ players: [] });
        expect('native' in out.details).toBe(false);
        expect(out.nativeError).toContain('native boom');
    });

    it('fails a log neither native nor EI can parse', () => {
        const binding = {
            parse: vi.fn(() => { throw new Error('corrupt log'); }),
            parseFileEi: vi.fn(() => { throw new Error('corrupt log'); }),
            parseFile: vi.fn(() => { throw new Error('corrupt log'); }),
        };
        expect(() => parseDetailsWithNative(binding, '/tmp/a.zevtc', OPTIONS)).toThrow('corrupt log');
    });
});

describe('parseDetailsWithNative with a binding that has no parse (axilog 1.18.0)', () => {
    it('calls parseFile only, with the options unchanged', () => {
        const binding = {
            parseFileEi: vi.fn(() => ({ players: [] })),
            parseFile: vi.fn(() => nativeReport()),
        };
        const out = parseDetailsWithNative(binding, '/tmp/a.zevtc', OPTIONS);
        expect(binding.parseFile).toHaveBeenCalledWith('/tmp/a.zevtc', OPTIONS);
        expect(binding.parseFileEi).not.toHaveBeenCalled();
        expect(out.details).toEqual({ native: expectedCarry });
        expect(out.nativeError).toBeNull();
        expect(out.singleParseError).toBeNull();
    });

    it('reports a native failure and keeps the EI details', () => {
        const out = parseDetailsWithNative({
            parseFileEi: () => ({ players: [] }),
            parseFile: () => { throw new Error('native boom'); },
        }, '/tmp/a.zevtc', OPTIONS);
        expect('native' in out.details).toBe(false);
        expect(out.nativeError).toContain('native boom');
    });

    it('uses the EI document when the binding has no native parse at all', () => {
        const out = parseDetailsWithNative({ parseFileEi: () => ({ players: [] }) }, '/tmp/a.zevtc', OPTIONS);
        expect(out.details).toEqual({ players: [] });
        expect(out.nativeError).toMatch(/no native parse/);
    });
});

describe('AxilogManager in-process parse', () => {
    it('uses the one-call parse when the binding has it, and logs a fallback', async () => {
        const progress: string[] = [];
        const parse = vi.fn(() => ({ native: nativeReport() }));
        const mgr = new AxilogManager({ parse, parseFileEi: () => { throw new Error('unused'); } } as any);
        mgr.setParseProgressCallback((line) => progress.push(line));
        const details: any = await mgr.parseLog('/tmp/a.zevtc', 'log-1');
        expect(parse).toHaveBeenCalledTimes(1);
        expect(details.native.encounter.map).toBe('Green Alpine Borderlands');
        expect(progress.join('')).not.toMatch(/one-call parse failed/);

        const fallback = new AxilogManager({
            parse: () => { throw new Error('bad path'); },
            parseFileEi: () => ({ players: [] }),
            parseFile: () => nativeReport(),
        } as any);
        fallback.setParseProgressCallback((line) => progress.push(line));
        const fellBack: any = await fallback.parseLog('/tmp/a.zevtc', 'log-2');
        expect(fellBack.native.encounter.map).toBe('Green Alpine Borderlands');
        expect(progress.join('')).toMatch(/one-call parse failed for log-2.*bad path/);
    });
});
