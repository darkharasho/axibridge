// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { readFightIdentity } from '../fightIdentity';

// Synthetic EVTC rev 1, laid out as axilog's reader decodes it: 16-byte header,
// u32 agent count + 96-byte agents (name at offset 28), u32 skill count +
// 68-byte skills, then 64-byte events (src_agent @8, value @24, is_statechange @56).
const LOG_START = 9;
const POINT_OF_VIEW = 13;
const MAP_ID = 25;

type Agent = { addr: bigint; character: string; account: string };
type Event = { statechange: number; src?: bigint; value?: number };

const header = (bossId: number, revision = 1) => {
    const b = Buffer.alloc(16);
    b.write('EVTC', 0, 'latin1');
    b.write('20260501', 4, 'latin1');
    b[12] = revision;
    b.writeUInt16LE(bossId, 13);
    return b;
};

const agentRecord = ({ addr, character, account }: Agent) => {
    const b = Buffer.alloc(96);
    b.writeBigUInt64LE(addr, 0);
    Buffer.from(`${character}\0:${account}\0${'1'}\0`, 'utf8').copy(b, 28);
    return b;
};

const eventRecord = ({ statechange, src = 0n, value = 0 }: Event) => {
    const b = Buffer.alloc(64);
    b.writeBigUInt64LE(1000n, 0);
    b.writeBigUInt64LE(src, 8);
    b.writeUInt32LE(value >>> 0, 24);
    b[56] = statechange;
    return b;
};

const u32 = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n, 0);
    return b;
};

const buildEvtc = (opts: { bossId?: number; revision?: number; agents?: Agent[]; skills?: number; events?: Event[]; filler?: number }) => {
    const agents = opts.agents ?? [];
    const skills = opts.skills ?? 0;
    const filler = Array.from({ length: opts.filler ?? 0 }, () => eventRecord({ statechange: 0 }));
    return Buffer.concat([
        header(opts.bossId ?? 1, opts.revision ?? 1),
        u32(agents.length),
        ...agents.map(agentRecord),
        u32(skills),
        Buffer.alloc(skills * 68),
        ...filler,
        ...(opts.events ?? []).map(eventRecord),
    ]);
};

/** A one-entry zip, as arcdps and axidps write `.zevtc`. */
const zip = (evtc: Buffer, opts: { dataDescriptor?: boolean } = {}) => {
    const deflated = zlib.deflateRawSync(evtc);
    const name = Buffer.from('fight.evtc');
    const extra = Buffer.from([1, 2, 3]);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(opts.dataDescriptor ? 0x08 : 0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(opts.dataDescriptor ? 0 : deflated.length, 18);
    local.writeUInt32LE(opts.dataDescriptor ? 0 : evtc.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(extra.length, 28);
    return Buffer.concat([local, name, extra, deflated, Buffer.from('PK\x01\x02 trailing central directory')]);
};

const recorder: Agent = { addr: 0x2222n, character: 'Recorder Char', account: 'Recorder.1234' };
const other: Agent = { addr: 0x1111n, character: 'Other Char', account: 'Other.5678' };
const fullEvents: Event[] = [
    { statechange: MAP_ID, src: 1099n },
    { statechange: LOG_START, value: 1_768_702_180 },
    { statechange: POINT_OF_VIEW, src: recorder.addr },
];

let dir = '';
const write = (name: string, data: Buffer) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, data);
    return p;
};

beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fight-identity-'));
});
afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('readFightIdentity', () => {
    it('reads pov account, map, boss and start from a raw .evtc', async () => {
        const p = write('raw.evtc', buildEvtc({ bossId: 1, agents: [other, recorder], skills: 3, events: fullEvents }));
        expect(await readFightIdentity(p)).toEqual({
            pov: 'Recorder.1234',
            mapId: 1099,
            bossId: 1,
            startUnix: 1_768_702_180,
            players: ['Other.5678', 'Recorder.1234'],
        });
    });

    it('reads the same identity from a zipped .zevtc', async () => {
        const p = write('zipped.zevtc', zip(buildEvtc({ bossId: 22343, agents: [recorder, other], skills: 2, events: fullEvents })));
        expect(await readFightIdentity(p)).toEqual({
            pov: 'Recorder.1234',
            mapId: 1099,
            bossId: 22343,
            startUnix: 1_768_702_180,
            players: ['Recorder.1234', 'Other.5678'],
        });
    });

    it('does not rely on the zip header sizes (data descriptor)', async () => {
        const p = write('descriptor.zevtc', zip(buildEvtc({ agents: [recorder], events: fullEvents }), { dataDescriptor: true }));
        expect((await readFightIdentity(p))?.pov).toBe('Recorder.1234');
    });

    it('falls back to the character name when the POV agent has no account', async () => {
        const noAccount: Agent = { addr: 0x3333n, character: 'Only Char', account: '' };
        const p = write('noaccount.evtc', buildEvtc({ agents: [noAccount], events: [{ statechange: POINT_OF_VIEW, src: noAccount.addr }] }));
        expect((await readFightIdentity(p))?.pov).toBe('Only Char');
    });

    it('lists only agents with an account as players', async () => {
        const npc: Agent = { addr: 0x4444n, character: 'Siege Golem', account: '' };
        const p = write('players.evtc', buildEvtc({ agents: [npc, recorder, other], events: fullEvents }));
        expect((await readFightIdentity(p))?.players).toEqual(['Recorder.1234', 'Other.5678']);
    });

    it('leaves fields it did not find null', async () => {
        const p = write('partial.evtc', buildEvtc({ bossId: 7, agents: [recorder], events: [{ statechange: LOG_START, value: 42 }] }));
        expect(await readFightIdentity(p)).toEqual({ pov: null, mapId: null, bossId: 7, startUnix: 42, players: ['Recorder.1234'] });
    });

    it('stops after the first 5000 events', async () => {
        const p = write('late.evtc', buildEvtc({ agents: [recorder], filler: 5000, events: fullEvents }));
        expect(await readFightIdentity(p)).toEqual({ pov: null, mapId: null, bossId: 1, startUnix: null, players: ['Recorder.1234'] });
    });

    it('finds statechanges within the first 5000 events', async () => {
        const p = write('early.zevtc', zip(buildEvtc({ agents: [recorder], filler: 4997, events: fullEvents })));
        expect((await readFightIdentity(p))?.startUnix).toBe(1_768_702_180);
    });

    it('returns null for something that is not an EVTC', async () => {
        expect(await readFightIdentity(write('junk.zevtc', Buffer.from('not a log at all')))).toBeNull();
        expect(await readFightIdentity(write('badzip.zevtc', Buffer.concat([zip(buildEvtc({})).subarray(0, 40)])))).toBeNull();
    });

    it('returns null for an unsupported revision or a truncated header', async () => {
        expect(await readFightIdentity(write('rev0.evtc', buildEvtc({ revision: 0 })))).toBeNull();
        expect(await readFightIdentity(write('short.evtc', header(1).subarray(0, 10)))).toBeNull();
    });

    it('returns null for a missing file', async () => {
        expect(await readFightIdentity(path.join(dir, 'missing.zevtc'))).toBeNull();
    });

    it('reads the committed anonymized WvW fixture', async () => {
        const fixture = path.resolve(__dirname, '../../../test-fixtures/axilog/wvw-small.anon.zevtc');
        const identity = await readFightIdentity(fixture);
        expect(identity).not.toBeNull();
        expect(identity!.startUnix).toBe(1_768_702_180);
        expect(identity!.mapId).toEqual(expect.any(Number));
        expect(identity!.pov).toEqual(expect.any(String));
        expect(identity!.players).toContain(identity!.pov);
    });
});
