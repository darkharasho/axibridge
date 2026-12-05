import fs from 'node:fs';
import zlib from 'node:zlib';
import type { Readable } from 'node:stream';

/**
 * Who recorded a fight, where and when: enough to tell that an arcdps log and
 * an axidps log are the same fight, read from the head of the EVTC without
 * parsing it.
 */
export interface FightIdentity {
    /** The recording player's account name (character name when it has none). */
    pov: string | null;
    mapId: number | null;
    bossId: number;
    /** `LOG_START`'s server unix timestamp, in seconds. */
    startUnix: number | null;
    /** Account names of every player in the agent table, in table order. */
    players: string[];
}

// EVTC rev 1 layout and statechange codes, as axilog's reader decodes them
// (axilog-core `evtc/mod.rs` sizes, `evtc/header.rs`, `evtc/agent.rs`,
// `evtc/event.rs` `sc::*`).
const HEADER_SIZE = 16;
const AGENT_SIZE = 96;
const AGENT_NAME_OFFSET = 28;
const AGENT_NAME_SIZE = 64;
const SKILL_SIZE = 68;
const EVENT_SIZE = 64;
const EVENT_SRC_AGENT_OFFSET = 8;
const EVENT_VALUE_OFFSET = 24;
const EVENT_STATECHANGE_OFFSET = 56;
/** `CBTS_SQCOMBATSTART`: `value` is the server unix timestamp. */
const SC_LOG_START = 9;
/** `CBTS_POINTOFVIEW`: `src_agent` is the recording agent's address. */
const SC_POINT_OF_VIEW = 13;
/** `CBTS_MAPID`: `src_agent` is the map id. */
const SC_MAP_ID = 25;

/** Statechanges arcdps writes up front; give up if they are not in this many events. */
export const MAX_IDENTITY_EVENTS = 5000;

const ZIP_LOCAL_HEADER = 0x04034b50;
const ZIP_LOCAL_HEADER_SIZE = 30;

/**
 * Incremental EVTC head reader: fed chunks in order, it reports `done` once it
 * has the header, agents, and the three statechanges, or has read
 * {@link MAX_IDENTITY_EVENTS} events.
 */
class EvtcHeadReader {
    private buf: Buffer = Buffer.alloc(0);
    private stage: 'header' | 'agentCount' | 'agents' | 'skillCount' | 'skills' | 'events' = 'header';
    private remaining = 0;
    private eventsRead = 0;
    private readonly agentNames = new Map<bigint, string>();
    private readonly players: string[] = [];
    private povAddr: bigint | null = null;
    bossId: number | null = null;
    mapId: number | null = null;
    startUnix: number | null = null;
    invalid = false;
    done = false;

    push(chunk: Buffer): void {
        this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
        let pos = 0;
        const take = (n: number): Buffer | null => {
            if (this.buf.length - pos < n) return null;
            const slice = this.buf.subarray(pos, pos + n);
            pos += n;
            return slice;
        };
        while (!this.done) {
            if (this.stage === 'header') {
                const h = take(HEADER_SIZE);
                if (!h) break;
                if (h.toString('latin1', 0, 4) !== 'EVTC' || h[12] !== 1) {
                    this.invalid = true;
                    this.done = true;
                    break;
                }
                this.bossId = h.readUInt16LE(13);
                this.stage = 'agentCount';
            } else if (this.stage === 'agentCount' || this.stage === 'skillCount') {
                const c = take(4);
                if (!c) break;
                this.remaining = c.readUInt32LE(0);
                this.stage = this.stage === 'agentCount' ? 'agents' : 'skills';
            } else if (this.stage === 'agents') {
                if (this.remaining === 0) {
                    this.stage = 'skillCount';
                    continue;
                }
                const a = take(AGENT_SIZE);
                if (!a) break;
                const { account, display } = agentName(a);
                this.agentNames.set(a.readBigUInt64LE(0), display);
                if (account) this.players.push(account);
                this.remaining -= 1;
            } else if (this.stage === 'skills') {
                // Skip skills in bulk; there can be thousands.
                const available = Math.floor((this.buf.length - pos) / SKILL_SIZE);
                const n = Math.min(available, this.remaining);
                pos += n * SKILL_SIZE;
                this.remaining -= n;
                if (this.remaining > 0) break;
                this.stage = 'events';
            } else {
                const e = take(EVENT_SIZE);
                if (!e) break;
                this.eventsRead += 1;
                const sc = e[EVENT_STATECHANGE_OFFSET];
                if (sc === SC_LOG_START && this.startUnix === null) {
                    this.startUnix = e.readUInt32LE(EVENT_VALUE_OFFSET);
                } else if (sc === SC_POINT_OF_VIEW && this.povAddr === null) {
                    this.povAddr = e.readBigUInt64LE(EVENT_SRC_AGENT_OFFSET);
                } else if (sc === SC_MAP_ID && this.mapId === null) {
                    this.mapId = Number(e.readBigUInt64LE(EVENT_SRC_AGENT_OFFSET));
                }
                const complete = this.startUnix !== null && this.povAddr !== null && this.mapId !== null;
                if (complete || this.eventsRead >= MAX_IDENTITY_EVENTS) this.done = true;
            }
        }
        this.buf = this.buf.subarray(pos);
    }

    identity(): FightIdentity | null {
        if (this.invalid || this.bossId === null) return null;
        const pov = this.povAddr === null ? null : this.agentNames.get(this.povAddr) || null;
        return { pov, mapId: this.mapId, bossId: this.bossId, startUnix: this.startUnix, players: this.players };
    }
}

/**
 * `character\0:account\0subgroup\0` → the account (players only) and the
 * display name: the account, else the character.
 */
const agentName = (agent: Buffer): { account: string; display: string } => {
    const raw = agent.subarray(AGENT_NAME_OFFSET, AGENT_NAME_OFFSET + AGENT_NAME_SIZE).toString('utf8');
    const [character = '', account = ''] = raw.split('\0');
    const trimmedAccount = account.replace(/^:/, '').trim();
    return { account: trimmedAccount, display: trimmedAccount || character.trim() };
};

/** Byte offset of the first zip entry's data, or null if it is not deflate/stored. */
const zipEntry = async (handle: fs.promises.FileHandle): Promise<{ start: number; method: number } | null> => {
    const local = Buffer.alloc(ZIP_LOCAL_HEADER_SIZE);
    const { bytesRead } = await handle.read(local, 0, ZIP_LOCAL_HEADER_SIZE, 0);
    if (bytesRead < ZIP_LOCAL_HEADER_SIZE || local.readUInt32LE(0) !== ZIP_LOCAL_HEADER) return null;
    const method = local.readUInt16LE(8);
    if (method !== 0 && method !== 8) return null;
    const start = ZIP_LOCAL_HEADER_SIZE + local.readUInt16LE(26) + local.readUInt16LE(28);
    return { start, method };
};

/**
 * Read a log's {@link FightIdentity} from the head of its EVTC: a `.evtc` is
 * read raw, a `.zevtc`'s first zip entry is inflated as a stream and dropped as
 * soon as the identity is known. Null when the file cannot be read as EVTC.
 */
export const readFightIdentity = async (filePath: string): Promise<FightIdentity | null> => {
    const streams: Readable[] = [];
    try {
        const handle = await fs.promises.open(filePath, 'r');
        let source: Readable;
        try {
            const magic = Buffer.alloc(4);
            await handle.read(magic, 0, 4, 0);
            if (magic.toString('latin1') === 'EVTC') {
                source = fs.createReadStream(filePath);
                streams.push(source);
            } else {
                const entry = await zipEntry(handle);
                if (!entry) return null;
                const raw = fs.createReadStream(filePath, { start: entry.start });
                streams.push(raw);
                if (entry.method === 0) {
                    source = raw;
                } else {
                    const inflate = zlib.createInflateRaw();
                    streams.push(inflate);
                    raw.on('error', (error) => inflate.destroy(error));
                    source = raw.pipe(inflate);
                }
            }
        } finally {
            await handle.close();
        }

        const reader = new EvtcHeadReader();
        for await (const chunk of source) {
            reader.push(chunk as Buffer);
            if (reader.done) break;
        }
        return reader.identity();
    } catch {
        return null;
    } finally {
        for (const stream of streams) stream.destroy();
    }
};
