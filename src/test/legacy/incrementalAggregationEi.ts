/**
 * Slices of the pre-migration `incrementalAggregation`, preserved verbatim
 * from `src/renderer/stats/incrementalAggregation.ts` at 84464ce7 (before unit
 * 8b moved them to native). The two private methods are restated as free
 * functions that RETURN the entry they used to push; nothing else changed.
 *
 * Test-only: the unit 8b oracle baseline. Deleted at Step N with the rest of
 * the EI path. DO NOT "fix" anything in here.
 */
import { resolveFightTimestamp } from '../../renderer/stats/utils/timestampUtils';
import { resolveMapName } from '../../renderer/stats/utils/labelUtils';
import { formatDurationMs } from '../../renderer/stats/utils/dashboardUtils';
import { resolveProfessionLabel } from '../../renderer/stats/computePlayerAggregation';
import { resolveSquadRoleCommanderAccount } from '../../renderer/stats/utils/squadRoleCommander';
import type { ReplayDpsSample, DamageSpikeEvent } from '../../renderer/stats/map/replayTypes';

function memberKey(p: any): string {
    return String(p?.account || p?.name || '');
}

function rollingMedian(arr: number[], windowEnd: number, windowSize: number): number {
    const start = Math.max(0, windowEnd - windowSize);
    const slice = arr.slice(start, windowEnd);
    if (!slice.length) return 0;
    const sorted = [...slice].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function computeDamageSpikeEventsEi(details: any): DamageSpikeEvent[] {
    const events: DamageSpikeEvent[] = [];
    for (const p of details?.players ?? []) {
        if (p?.isFake || p?.notInSquad) continue;
        const cumulative: number[] = p?.damage1S?.[0] ?? [];
        if (cumulative.length < 2) continue;
        const perSecond: number[] = [];
        for (let i = 1; i < cumulative.length; i++) {
            perSecond.push(Math.max(0, cumulative[i] - cumulative[i - 1]));
        }
        const key = memberKey(p);
        for (let i = 0; i < perSecond.length; i++) {
            const magnitude = perSecond[i];
            if (magnitude < 20_000) continue;
            const median = rollingMedian(perSecond, i, 10);
            if (median > 0 && magnitude >= median * 2) {
                events.push({ timeMs: (i + 1) * 1000, memberKey: key, magnitude });
            }
        }
    }
    events.sort((a, b) => a.timeMs - b.timeMs);
    return events;
}

export function computeSquadDpsSamplesEi(details: any): ReplayDpsSample[] {
    const squad = Array.isArray(details?.players) ? details.players.filter((p: any) => !p?.notInSquad && !p?.isFake) : [];
    if (!squad.length) return [];
    const seriesLen = Math.max(...squad.map((p: any) => p?.damage1S?.[0]?.length ?? 0));
    if (seriesLen === 0) return [];

    const samples: ReplayDpsSample[] = [];
    for (let t = 1; t < seriesLen; t++) {
        let total = 0;
        for (const p of squad) {
            const arr = p?.damage1S?.[0];
            if (!arr || arr.length <= t) continue;
            total += (arr[t] - arr[t - 1]);
        }
        samples.push({ timeMs: t * 1000, squadDps: total });
    }
    return samples;
}

const normalizeCumulative = (value: any): number[] => {
    if (!Array.isArray(value) || value.length === 0) return [];
    const first = value[0];
    if (typeof first === 'number') return value.map((e: any) => Number(e || 0));
    if (Array.isArray(first) && first.length > 0 && typeof first[0] === 'number') {
        return first.map((e: any) => Number(e || 0));
    }
    return [];
};

const toDeltas = (series: number[]) => {
    const out: number[] = [];
    for (let i = 0; i < series.length; i += 1) {
        out.push(Math.max(0, Number(series[i] || 0) - (i > 0 ? Number(series[i - 1] || 0) : 0)));
    }
    return out;
};

const toBuckets = (deltas: number[], size: number) => {
    const out: number[] = [];
    for (let i = 0; i < deltas.length; i += size) {
        let sum = 0;
        for (let j = i; j < Math.min(i + size, deltas.length); j += 1) sum += Number(deltas[j] || 0);
        out.push(sum);
    }
    return out;
};

export function processIncomingDamagePerSecondEi(log: any, idx: number): any {
    const details = log?.details;
    if (!details) return;
    const players = Array.isArray(details.players) ? details.players : [];
    const squadPlayers = players.filter((p: any) => !p?.notInSquad);
    const series = squadPlayers.map((p: any) => toDeltas(normalizeCumulative(p?.damageTaken1S)));
    const maxLen = series.reduce((best: number, s: number[]) => Math.max(best, s.length), 0);
    const summed = new Array<number>(maxLen).fill(0);
    series.forEach((s: number[]) => { for (let i = 0; i < s.length; i += 1) summed[i] += Number(s[i] || 0); });
    const buckets5s = toBuckets(summed, 5);
    const total = squadPlayers.reduce((sum: number, p: any) => {
        const def = Array.isArray(p?.defenses) ? p.defenses[0] : p?.defenses;
        return sum + Math.max(0, Number(def?.damageTaken || 0));
    }, 0);
    // Scale buckets to match the authoritative total
    const bucketSum = buckets5s.reduce((s, v) => s + v, 0);
    if (total > 0 && bucketSum > 0) {
        const scale = total / bucketSum;
        for (let i = 0; i < buckets5s.length; i += 1) buckets5s[i] *= scale;
    }
    const perSecondSum = summed.reduce((s, v) => s + v, 0);
    if (total > 0 && perSecondSum > 0) {
        const scale = total / perSecondSum;
        for (let i = 0; i < summed.length; i += 1) summed[i] *= scale;
    }
    const fightId = String(log?.filePath || log?.id || `fight-${idx + 1}`);
    return ({
        fightId,
        timestamp: resolveFightTimestamp(details, log),
        perSecond: summed,
        buckets5s,
        total,
    });
}

export function processSquadCompEi(log: any, idx: number): any {
    const details = log?.details;
    if (!details) return;
    const players = Array.isArray(details.players) ? details.players.filter((player: any) => !player?.notInSquad) : [];
    const parties = new Map<number, {
        party: number;
        players: Array<{ account: string; characterName: string; profession: string; isCommander?: boolean }>;
        classCounts: Record<string, number>;
        seenAccounts: Set<string>;
    }>();
    players.forEach((player: any) => {
        const partyRaw = Number(player?.group);
        const party = Number.isFinite(partyRaw) && partyRaw > 0 ? partyRaw : 0;
        if (!parties.has(party)) {
            parties.set(party, { party, players: [], classCounts: {}, seenAccounts: new Set() });
        }
        const profession = resolveProfessionLabel(player?.profession || player?.name || 'Unknown');
        const account = String(player?.account || 'Unknown');
        const characterName = String(player?.name || player?.character_name || '');
        const isCommander = Boolean(player?.hasCommanderTag);
        const row = parties.get(party)!;
        if (row.seenAccounts.has(account)) return;
        row.seenAccounts.add(account);
        row.players.push({ account, characterName, profession, isCommander });
        row.classCounts[profession] = (row.classCounts[profession] || 0) + 1;
    });
    // Nobody tagged: let the squad roster name who led (see
    // `resolveFightCommander`). Logs without `native.squad` get nothing.
    const roleCommanderAccount = players.some((player: any) => player?.hasCommanderTag)
        ? null
        : resolveSquadRoleCommanderAccount(details?.native?.squad);
    const partyRows = Array.from(parties.values())
        .map(({ seenAccounts: _seen, ...row }) => ({
            ...row,
            players: row.players.sort((a, b) => {
                const commanderDelta = Number(Boolean(b.isCommander)) - Number(Boolean(a.isCommander));
                if (commanderDelta !== 0) return commanderDelta;
                const profDelta = String(a.profession).localeCompare(String(b.profession));
                if (profDelta !== 0) return profDelta;
                return String(a.account).localeCompare(String(b.account));
            })
        }))
        .sort((a, b) => {
            if (a.party === 0 && b.party !== 0) return 1;
            if (b.party === 0 && a.party !== 0) return -1;
            return a.party - b.party;
        });
    return ({
        timestamp: resolveFightTimestamp(details, log),
        result: {
            id: String(log?.filePath || log?.id || `fight-${idx + 1}`),
            label: `F${idx + 1}`,
            timestamp: resolveFightTimestamp(details, log),
            mapName: resolveMapName(details, log),
            duration: formatDurationMs(Number(details?.durationMS || 0)),
            parties: partyRows,
            ...(roleCommanderAccount ? { roleCommanderAccount } : {}),
        }
    });
}
