/**
 * Unit 10 oracle. The Discord embed built by `DiscordNotifier` from the
 * native report vs the frozen pre-migration notifier from SHIMMED EI, on the
 * committed fixture parsed both ways. Compared on the exact JSON body posted to
 * Discord (fake clock, so `timestamp`/footer match), for every stat enabled,
 * every class display, webhook and bridge, and the per-team split.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('axios');
import axios from 'axios';
import { type DivergenceAllowlist } from '../axilogOracle';
import { shimmedOracleFixture } from '../shimmedOracle';
import { DiscordNotifier } from '../../main/discord';
import { DiscordNotifier as DiscordNotifierEi } from '../legacy/discordEi';
import { hasEntityCommanderTag, squadEntities } from '@axiapps/bridge-metrics/nativeRoster';

export const ALLOWLIST: DivergenceAllowlist = {
    'embed.stability': {
        reason: 'Native is right; the unit-6 entry. EI rounds boon generation to 3 dp and stability is an '
            + 'intensity buff, so the rounding scales with duration x squad size: per-player |delta| <= 0.886 s on '
            + 'the fixture. The Stability board shows whole numbers, so 3 of its 10 values move by 1 and two '
            + 'players whose EI values tied (504) are now ordered by their real values. Asserted: same players, '
            + 'each value within 1 of EI.',
    },
    'embed.tagCommander': {
        reason: 'Owner decision (follow-up 20): the Distance to Tag board leaves the commander out, as the '
            + 'app\'s Closest to Tag board does. The EI embed tested an `isCommander` flag no row carried, so it '
            + 'always listed the commander (distance ~0) first. Asserted: native\'s rows are EI\'s rows without '
            + 'the commander, in the same order.',
    },
    'embed.tieOrder': {
        reason: 'Neither side is wrong. Top-list ties were listed in EI players[] order (arcdps agent order), which '
            + 'native does not carry; native breaks ties on the display name. On the anonymized fixture the names '
            + 'were numbered in EI order, so the two coincide and every other board is byte-identical; on real logs '
            + 'equal-value rows (and the last row at a tied cut-off) can swap.',
    },
};

const ALL_STATS = {
    showSquadSummary: true, showEnemySummary: true, showIncomingStats: true, showClassSummary: true,
    showDamage: true, showDownContribution: true, showHealing: true, showBarrier: true, showCleanses: true,
    showBoonStrips: true, showCC: true, showStability: true, showResurrects: true, showDistanceToTag: true,
    showKills: true, showDowns: true, showBreakbarDamage: true, showDamageTaken: true, showDeaths: true,
    showDodges: true, showDamageMitigation: true, showBlocks: true, showEvades: true, showInvulns: true,
    maxTopListRows: 10, includeMapSlice: false,
};

const logData = (split: boolean) => ({ permalink: 'https://dps.report/abcd', id: 'log-1', filePath: 'fight.zevtc', mode: 'embed' as const, splitEnemiesByTeam: split });
const webhook = { id: 'w', kind: 'webhook' as const, url: 'https://discord.invalid/api/webhooks/1/x' };
const bridge = { id: 'b', kind: 'bridge' as const, relayUrl: 'https://relay.invalid', token: 't' };

export const postedEmbeds = async (Notifier: any, details: any, opts: { classDisplay: string; dest: any; split: boolean; stats?: any }) => {
    vi.mocked(axios.post).mockClear();
    const n = new Notifier();
    n.setDestinations([opts.dest]);
    n.setEmbedStatSettings({ ...ALL_STATS, ...(opts.stats ?? {}), classDisplay: opts.classDisplay });
    await n.sendLog(logData(opts.split), details);
    return vi.mocked(axios.post).mock.calls.map((c) => JSON.stringify(c[1]));
};

describe('unit 10 oracle — Discord embed', () => {
    beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-05T12:00:00Z')); });
    afterAll(() => { vi.useRealTimers(); });
    beforeEach(() => { vi.mocked(axios.post).mockResolvedValue({ status: 204, data: {} } as never); });

    const cases = [
        ...['off', 'short', 'emoji'].flatMap((classDisplay) => [webhook, bridge].map((dest) => ({ classDisplay, dest, split: false }))),
        { classDisplay: 'off', dest: webhook, split: true },
        { classDisplay: 'emoji', dest: bridge, split: true },
    ];
    it.each(cases)('embed equals EI (class %#)', async (c) => {
        const { ei, native } = shimmedOracleFixture();
        const next = await postedEmbeds(DiscordNotifier, { ...ei, native }, c);
        const prev = await postedEmbeds(DiscordNotifierEi, ei, c);
        expect(next.length).toBeGreaterThan(0);
        // Everything except the Stability and Distance to Tag boards is byte-identical.
        const OWN_CHECKS = new Set(['Stability:', 'Distance to Tag:']);
        const withoutStability = (body: string) => JSON.stringify({
            ...JSON.parse(body),
            embeds: JSON.parse(body).embeds.map((e: any) => ({ ...e, fields: e.fields.filter((f: any) => !OWN_CHECKS.has(f.name)) })),
        });
        expect(next.map(withoutStability)).toEqual(prev.map(withoutStability));
        // The Stability board: same players, every value within 1 of EI (allowlisted).
        expect(ALLOWLIST['embed.stability']).toBeDefined();
        const board = (body: string) => {
            const field = JSON.parse(body).embeds.flatMap((e: any) => e.fields).find((f: any) => f.name === 'Stability:');
            const rows = String(field?.value ?? '').split('\n').filter((l) => l.includes('Anon'));
            return new Map(rows.map((l) => {
                const m = l.match(/(Anon\d+)\D*?(\d[\d,]*)\s*`?$/)!;
                return [m[1], Number(m[2].replace(/,/g, ''))] as [string, number];
            }));
        };
        const a = board(prev[0]); const b = board(next[0]);
        expect([...b.keys()].sort()).toEqual([...a.keys()].sort());
        // A bridged board can shed rows to fit the relay budget; both sides shed alike.
        expect(a.size).toBeGreaterThanOrEqual(9);
        for (const [name, v] of b) expect(Math.abs(v - a.get(name)!)).toBeLessThanOrEqual(1);

        // Distance to Tag: EI's rows without the commander, in the same order (allowlisted).
        expect(ALLOWLIST['embed.tagCommander']).toBeDefined();
        const commanders = new Set(squadEntities(native).filter(hasEntityCommanderTag).map((e: any) => e.character));
        expect(commanders.size).toBeGreaterThan(0);
        const tagRows = (body: string) => {
            const field = JSON.parse(body).embeds.flatMap((e: any) => e.fields).find((f: any) => f.name === 'Distance to Tag:');
            return String(field?.value ?? '').split('\n').map((l) => l.match(/Anon\d+/)?.[0]).filter(Boolean) as string[];
        };
        const eiTag = tagRows(prev[0]);
        const nativeTag = tagRows(next[0]);
        // Some layouts leave the board out entirely; then both sides do.
        expect(nativeTag.length === 0).toBe(eiTag.length === 0);
        if (eiTag.length > 0) {
            expect(eiTag.some((n) => commanders.has(n))).toBe(true);
            expect(nativeTag.some((n) => commanders.has(n))).toBe(false);
            const eiWithout = eiTag.filter((n) => !commanders.has(n));
            // Native fills the freed slot with the next player, so compare EI's shorter list as a prefix.
            expect(nativeTag.slice(0, eiWithout.length)).toEqual(eiWithout);
        }
    });

    it('uses the elite spec for class tokens (the profession trap)', async () => {
        const { ei, native } = shimmedOracleFixture();
        const body = (await postedEmbeds(DiscordNotifier, { ...ei, native }, { classDisplay: 'short', dest: webhook, split: false }))[0];
        expect(body).toContain('[ama]');
        expect(body).toContain('[hol]');
        expect(body).not.toContain('[eng]');
    });

    it('sentinel: an EI-only log (no native) gets the simple embed, not stats from EI players', async () => {
        const { ei, native } = shimmedOracleFixture();
        const { native: _n, ...eiOnly } = { ...ei, native };
        const [body] = await postedEmbeds(DiscordNotifier, eiOnly, { classDisplay: 'off', dest: webhook, split: false });
        expect(JSON.parse(body).embeds[0].title).toBe('Log Uploaded');
        expect(body).not.toContain('Squad Summary');
    });

    it('sentinel: no blocks.defenses -> squad downs and deaths read 0, though EI defenses[0] still has them', async () => {
        const { ei, native } = shimmedOracleFixture();
        const { defenses: _d, ...blocks } = native.blocks;
        const [body] = await postedEmbeds(DiscordNotifier, { ...ei, native: { ...native, blocks } }, { classDisplay: 'off', dest: webhook, split: false });
        const squad = JSON.parse(body).embeds[0].fields.find((f: any) => f.name === 'Squad Summary:').value;
        expect(squad).toContain('Downs:  0');
        const [prevBody] = await postedEmbeds(DiscordNotifierEi, ei, { classDisplay: 'off', dest: webhook, split: false });
        expect(JSON.parse(prevBody).embeds[0].fields.find((f: any) => f.name === 'Squad Summary:').value).not.toContain('Downs:  0');
    });
});
