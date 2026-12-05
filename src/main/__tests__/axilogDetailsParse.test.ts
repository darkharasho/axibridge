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
        parseFileEi: vi.fn(() => ({ players: ['two-call'] })),
        parseFile: vi.fn(() => nativeReport()),
    });

    it('makes one call, asking for both outputs and only the carried blocks', () => {
        const binding = singleBinding(() => ({ ei: { players: [] }, native: nativeReport() }));
        const out = parseDetailsWithNative(binding, '/tmp/a.zevtc', OPTIONS);

        expect(binding.parse).toHaveBeenCalledTimes(1);
        expect(binding.parse).toHaveBeenCalledWith('/tmp/a.zevtc', {
            ...OPTIONS,
            outputs: ['ei', 'native'],
            blocks: [...CARRIED_BLOCK_PATHS],
            raw: true,
        });
        expect(binding.parseFileEi).not.toHaveBeenCalled();
        expect(binding.parseFile).not.toHaveBeenCalled();
        expect(out.nativeError).toBeNull();
        expect(out.singleParseError).toBeNull();
    });

    it('uses ei as the details and trims the projection to the carry set', () => {
        const ei = { players: [] };
        const out = parseDetailsWithNative(singleBinding(() => ({ ei, native: nativeReport() })), '/tmp/a.zevtc', OPTIONS);
        expect(out.details).toBe(ei);
        // The projection keeps all of `catalogs` and `warnings`; the carry set doesn't.
        expect(out.details.native).toEqual(expectedCarry);
    });

    it('gives the same details as the two calls for the same documents', () => {
        const single = parseDetailsWithNative(
            singleBinding(() => ({ ei: { players: [] }, native: nativeReport() })), '/tmp/a.zevtc', OPTIONS);
        const twice = parseDetailsWithNative(
            { parseFileEi: () => ({ players: [] }), parseFile: () => nativeReport() }, '/tmp/a.zevtc', OPTIONS);
        expect(JSON.stringify(single.details)).toBe(JSON.stringify(twice.details));
    });

    it('decodes raw JSON buffers', () => {
        const json = (v: unknown) => Buffer.from(JSON.stringify(v), 'utf8');
        const out = parseDetailsWithNative(
            singleBinding(() => ({ ei: json({ players: [{ account: ':Ünïcode.1234' }] }), native: json(nativeReport()) })),
            '/tmp/a.zevtc', OPTIONS);
        expect(out.details.players).toEqual([{ account: ':Ünïcode.1234' }]);
        expect(out.details.native).toEqual(expectedCarry);
        expect(out.singleParseError).toBeNull();
    });

    it('parses twice when a raw buffer is not valid JSON', () => {
        const out = parseDetailsWithNative(
            singleBinding(() => ({ ei: Buffer.from('{"players":'), native: Buffer.from('{}') })), '/tmp/a.zevtc', OPTIONS);
        expect(out.details.players).toEqual(['two-call']);
        expect(out.singleParseError).not.toBeNull();
    });

    it('leaves details.native absent when native has no axilog key', () => {
        const out = parseDetailsWithNative(
            singleBinding(() => ({ ei: { players: [] }, native: { blocks: {} } })), '/tmp/a.zevtc', OPTIONS);
        expect('native' in out.details).toBe(false);
    });

    it('parses twice when parse throws, and says why', () => {
        const binding = singleBinding(() => { throw new Error('unknown native path "blocks.nope"'); });
        const out = parseDetailsWithNative(binding, '/tmp/a.zevtc', OPTIONS);
        expect(binding.parseFileEi).toHaveBeenCalledWith('/tmp/a.zevtc', OPTIONS);
        expect(binding.parseFile).toHaveBeenCalledWith('/tmp/a.zevtc', OPTIONS);
        expect(out.details.players).toEqual(['two-call']);
        expect(out.details.native).toEqual(expectedCarry);
        expect(out.singleParseError).toContain('blocks.nope');
        expect(out.nativeError).toBeNull();
    });

    it('parses twice when parse returns no ei', () => {
        const binding = singleBinding(() => ({ native: nativeReport() }));
        const out = parseDetailsWithNative(binding, '/tmp/a.zevtc', OPTIONS);
        expect(out.details.players).toEqual(['two-call']);
        expect(out.singleParseError).toMatch(/no ei/);
    });

    it('keeps EI details without native when only the native half fails', () => {
        const binding = {
            parse: vi.fn(() => { throw new Error('native boom'); }),
            parseFileEi: vi.fn(() => ({ players: [] })),
            parseFile: vi.fn(() => { throw new Error('native boom'); }),
        };
        const out = parseDetailsWithNative(binding, '/tmp/a.zevtc', OPTIONS);
        expect('native' in out.details).toBe(false);
        expect(out.nativeError).toContain('native boom');
    });

    it('still fails a log EI cannot parse', () => {
        const binding = {
            parse: vi.fn(() => { throw new Error('corrupt log'); }),
            parseFileEi: vi.fn(() => { throw new Error('corrupt log'); }),
            parseFile: vi.fn(() => nativeReport()),
        };
        expect(() => parseDetailsWithNative(binding, '/tmp/a.zevtc', OPTIONS)).toThrow('corrupt log');
    });
});

describe('parseDetailsWithNative with a binding that has no parse (axilog 1.18.0)', () => {
    it('calls parseFileEi then parseFile with the options unchanged', () => {
        const calls: string[] = [];
        const binding = {
            parseFileEi: vi.fn(() => { calls.push('ei'); return { players: [] }; }),
            parseFile: vi.fn(() => { calls.push('native'); return nativeReport(); }),
        };
        const out = parseDetailsWithNative(binding, '/tmp/a.zevtc', OPTIONS);
        expect(calls).toEqual(['ei', 'native']);
        expect(binding.parseFileEi).toHaveBeenCalledWith('/tmp/a.zevtc', OPTIONS);
        expect(binding.parseFile).toHaveBeenCalledWith('/tmp/a.zevtc', OPTIONS);
        expect(out.details.native).toEqual(expectedCarry);
        expect(out.nativeError).toBeNull();
        expect(out.singleParseError).toBeNull();
    });

    it('reports a native failure without failing the parse', () => {
        const out = parseDetailsWithNative({
            parseFileEi: () => ({ players: [] }),
            parseFile: () => { throw new Error('native boom'); },
        }, '/tmp/a.zevtc', OPTIONS);
        expect('native' in out.details).toBe(false);
        expect(out.nativeError).toContain('native boom');
    });

    it('carries nothing when the binding has no parseFile either', () => {
        const out = parseDetailsWithNative({ parseFileEi: () => ({ players: [] }) }, '/tmp/a.zevtc', OPTIONS);
        expect('native' in out.details).toBe(false);
        expect(out.nativeError).toBeNull();
    });
});

describe('AxilogManager in-process parse', () => {
    it('uses the one-call parse when the binding has it, and logs a fallback', async () => {
        const progress: string[] = [];
        const parse = vi.fn(() => ({ ei: { players: [], durationMS: 1000 }, native: nativeReport() }));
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
