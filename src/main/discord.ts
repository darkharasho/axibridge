import axios from 'axios';
import FormData from 'form-data';
import {
    computeEntityIncomingDisruptions,
    computeEntityDownContribution,
    computeEntitySquadHealing,
    computeEntitySquadBarrier,
    computeEntityOutgoingCrowdControl,
    computeSquadStabilityGenerationNative,
} from '@axiapps/bridge-metrics/combatMetrics';
import { deriveReviveLogSummary, reviveeEntityKey, type ReviveLogSummary } from '@axiapps/bridge-metrics';
import { hasNativeSquad, getFightSquadMembers, getFightFriendlyMembers } from '@axiapps/bridge-metrics/computePlayerAggregation';
import { curatedTargetEntities } from '@axiapps/bridge-metrics/nativeDamage';
import { getEntityProfession, squadEntities, friendlyPlayerEntities, hasEntityCommanderTag } from '@axiapps/bridge-metrics/nativeRoster';
import { getEncounterDurationMs, getEncounterStartMs, getEncounterLabel } from '@axiapps/bridge-metrics/nativeEncounter';
import { buildNativeDistanceLookup } from '@axiapps/bridge-metrics/nativePositioning';
import {
    getEntityDefenseTotals,
    getEntitySupportTotals,
    getEntityTargetStats,
    getEntityOutgoingDamage,
    computeEntityCleansesArcdps,
    computeEntityStrips,
    getEntityVindicatorDodgeCasts,
} from '@axiapps/bridge-metrics/nativePlayerTotals';
import { DEFAULT_DISRUPTION_METHOD, DisruptionMethod } from '../shared/metricsSettings';
import { getProfessionAbbrev, getProfessionBase, getProfessionEmoji } from '../shared/professionUtils';
import { getProfessionEmojiToken } from '@axiapps/bridge-metrics/professionUtils';
import { resolveEnemyClassLabel } from '../shared/computePlayerAggregation';
import { shareIdentity } from '../shared/shareIdentity';
import { buildFightLabelV2, computeFightAvgPosition } from '../shared/mapUtils';
import { getWvwTeamColor, teamMapFromLog, WVW_TEAM_COLOR_META, WVW_TEAM_COLOR_ORDER, type WvwTeamMap } from '../shared/wvwTeams';
import { formatEncounterDuration } from './axilogParser';
import { TIMESTAMP_MS_THRESHOLD } from '../shared/constants';
import { buildFightMitigationByAccount } from './embedMitigation';

export const DISCORD_WEBHOOK_AVATAR_URL = 'https://raw.githubusercontent.com/darkharasho/axibridge/main/public/img/AxiBridge-glyph.png';

export type DiscordDestination =
    | { id: string; kind: 'webhook'; url: string }
    | { id: string; kind: 'bridge'; relayUrl: string; token: string };

export type SendFailureReason = 'revoked' | 'forbidden' | 'rate-limited' | 'rejected' | 'network';

export type SendResult =
    | { ok: true; destinationId: string }
    | { ok: false; destinationId: string; reason: SendFailureReason; message: string };

// `deriveReviveLogSummary` walks the whole roster's rotation/replay data --
// skip it entirely when the Revives column is disabled, matching the sibling
// `showDamageMitigation` gate below ("~25ms; skipped entirely when the stat
// is disabled").
const EMPTY_REVIVE_SUMMARY: ReviveLogSummary = {
    hasData: false, downs: 0, recovered: 0, died: 0,
    byKind: { hand: 0, utility: 0, self: 0, unattributed: 0 },
    players: new Map(), utilities: new Map(), iolRevives: [],
};

// Embed stat settings interface
export interface IEmbedStatSettings {
    showSquadSummary: boolean;
    showEnemySummary: boolean;
    showIncomingStats: boolean;
    showClassSummary: boolean;
    showDamage: boolean;
    showDownContribution: boolean;
    showHealing: boolean;
    showBarrier: boolean;
    showCleanses: boolean;
    showBoonStrips: boolean;
    showCC: boolean;
    showStability: boolean;
    showResurrects: boolean;
    showDistanceToTag: boolean;
    showKills: boolean;
    showDowns: boolean;
    showBreakbarDamage: boolean;
    showDamageTaken: boolean;
    showDeaths: boolean;
    showDodges: boolean;
    showDamageMitigation: boolean;
    showBlocks: boolean;
    showEvades: boolean;
    showInvulns: boolean;
    maxTopListRows: number;
    classDisplay: 'off' | 'short' | 'emoji';
    /** Attach a map slice showing where the fight happened. */
    includeMapSlice: boolean;
}

// Default settings - all enabled except additional stats
const DEFAULT_EMBED_STATS: IEmbedStatSettings = {
    showSquadSummary: true,
    showEnemySummary: true,
    showIncomingStats: true,
    showClassSummary: true,
    showDamage: true,
    showDownContribution: true,
    showHealing: true,
    showBarrier: true,
    showCleanses: true,
    showBoonStrips: true,
    showCC: true,
    showStability: true,
    showResurrects: false,
    showDistanceToTag: false,
    showKills: false,
    showDowns: false,
    showBreakbarDamage: false,
    showDamageTaken: false,
    showDeaths: false,
    showDodges: false,
    showDamageMitigation: false,
    showBlocks: false,
    showEvades: false,
    showInvulns: false,
    maxTopListRows: 10,
    classDisplay: 'off',
    includeMapSlice: true,
};

// Discord embed limits
/**
 * dps.report uploads can fail or still be in flight when an embed goes out.
 * Return the link only when it is actually usable, so callers can omit the
 * embed `url` and drop the markdown link instead of emitting `[dps.report]()`.
 */
export const toReportLink = (permalink?: string): string | undefined => {
    const trimmed = typeof permalink === 'string' ? permalink.trim() : '';
    return /^https?:\/\/\S+$/i.test(trimmed) ? trimmed : undefined;
};

/**
 * The link an embed points at, and what to call it.
 *
 * Share links supersede dps.report, so `shareIdentity` decides WHICH url wins.
 * The label has to follow that choice rather than stay hardcoded: a share link
 * labelled "dps.report" would send readers somewhere the name does not match,
 * and is the kind of thing nobody notices until a user asks why our link claims
 * to be someone else's site.
 */
export const reportLinkFor = (
    logData: { permalink?: string | null; shareUrl?: string | null }
): { url: string; label: string } | undefined => {
    const url = toReportLink(shareIdentity(logData));
    if (!url) return undefined;
    const share = typeof logData?.shareUrl === 'string' ? logData.shareUrl.trim() : '';
    return { url, label: share && url === share ? 'AxiBridge' : 'dps.report' };
};

const DISCORD_EMBED_CHAR_LIMIT = 6000;
const DISCORD_EMBED_FIELD_LIMIT = 25;
const DISCORD_MAX_EMBEDS = 10;

/**
 * Characters the AxiTools relay *adds* when it substitutes one `{{spec:key}}`
 * token for a real application emoji.
 *
 * `{{spec:<key>}}` is `9 + key.length`; the rendered `<:<key>:<id>>` is
 * `4 + key.length + id.length`. The key cancels, so the growth is exactly
 * `id.length - 5` for every spec — 14 for the 19-digit snowflakes every live
 * emoji currently has. We budget 15 so a future 20-digit id cannot quietly
 * push a report back over the line.
 */
const BRIDGE_TOKEN_GROWTH = 15;
const BRIDGE_TOKEN_PATTERN = /\{\{spec:[a-z0-9]+\}\}/g;

/**
 * Length of `text` as Discord will count it *after* the relay substitutes.
 *
 * Embed packing happens here, on pre-substitution text, but the character
 * limit is enforced on what the relay actually posts — and the relay's
 * overflow behaviour is to drop the offending field and every field after it
 * without telling anyone (Discord still answers 200). Budgeting for the growth
 * up front keeps that arithmetic honest: a worst-case bridged report with all
 * eight stat lists at ten rows grows by ~1,500 characters, which is the
 * difference between fitting and silently losing the last board.
 */
export const getSubstitutedLength = (text: string | undefined, isBridge: boolean): number => {
    const length = text?.length || 0;
    if (!isBridge || length === 0) return length;
    const tokens = text!.match(BRIDGE_TOKEN_PATTERN)?.length || 0;
    return length + (tokens * BRIDGE_TOKEN_GROWTH);
};

/**
 * Drop trailing newline-separated rows from `value` until its substituted
 * length fits `limit`, returning '' if nothing fits.
 *
 * Rows are never split, so a `{{spec:x}}` token can never be cut in half.
 * A fenced value is all-or-nothing: shedding rows from a ```-wrapped block
 * would take the closing fence with them and render the rest as prose.
 */
export const trimFieldValueToLength = (value: string | undefined, limit: number, isBridge: boolean): string => {
    const text = value || '';
    if (getSubstitutedLength(text, isBridge) <= limit) return text;
    if (text.startsWith('```')) return '';
    const rows = text.split('\n');
    while (rows.length > 0) {
        rows.pop();
        const candidate = rows.join('\n');
        if (getSubstitutedLength(candidate, isBridge) <= limit) return candidate;
    }
    return '';
};

/**
 * Build the embed payload for a report that carries a map slice.
 *
 * Only the `attachment://` scheme is used: the relay's whitelist accepts
 * nothing else, deliberately, so a paired client cannot make the bot
 * render an arbitrary remote image.
 */
export const buildSlicePayloadJson = (embeds: any[], isBridge: boolean): Record<string, unknown> => {
    const withImage = embeds.map((embed, i) =>
        i === embeds.length - 1
            ? { ...embed, image: { url: 'attachment://slice.png' } }
            : embed);
    const payload: Record<string, unknown> = { embeds: withImage };
    if (!isBridge) {
        payload.username = 'AxiBridge';
        payload.avatar_url = DISCORD_WEBHOOK_AVATAR_URL;
    }
    return payload;
};

/** The widest a top-list row may render inside a Discord embed's inline-field
 *  column, in monospace cells. This is measured, not documented: Discord has
 *  quietly narrowed the column twice (26 -> 23 -> 20 here), each time making
 *  every row wrap into two ragged lines with names cut mid-word. If rows start
 *  wrapping again, lower this first. */
export const TOP_LIST_MAX_LINE_WIDTH = 20;

export type TopListClassDisplay = 'off' | 'short' | 'emoji';

export interface TopListEntry {
    /** Displayed position. Passed in rather than derived, because boards skip
     *  players whose stat is zero and the surviving ranks keep their gaps. */
    rank: number;
    name: string;
    /** Unicode emoji, a `{{spec:x}}` bridge token, a short abbreviation, or ''. */
    classToken: string;
    /** Already formatted; padded into a common column here. */
    value: string;
}

/** Lays top-list entries out as fixed monospace columns that fit
 *  `TOP_LIST_MAX_LINE_WIDTH`.
 *
 *  Column widths come from the entries themselves, not from the cap: a board
 *  of short names produces short rows. Padding every name to the widest name
 *  the cap ALLOWS is what made low-value boards wrap needlessly, since a row
 *  then always measured exactly the cap even when its content was half that.
 *
 *  Ruling K / option D2. A bridged row's class cell is a `{{spec:x}}` token the
 *  relay turns into a custom application emoji, and a custom emoji inside a
 *  fence renders as literal `<:name:id>` text -- so a fully fenced row can have
 *  aligned columns or icons, never both. D2 splits the row into per-segment
 *  inline code spans with the token BETWEEN them:
 *      `RR` {{spec:x}} `Name - Value`
 *  Each span is monospace, and because every custom emoji renders at one
 *  uniform glyph width the trailing span starts at the same offset on every
 *  row, so the columns still line up. Only the bridge emoji path takes this
 *  layout: 'short'/'off' emit plain text a fence renders correctly, and the
 *  webhook path's unicode emoji render inside a fence too. */
export const buildTopListRows = (
    entries: TopListEntry[],
    options: { useSpanLayout: boolean; classDisplay: TopListClassDisplay }
): string[] => {
    if (entries.length === 0) return [];

    const RANK_WIDTH = 3; // "10 "
    const MIN_SEPARATOR = 1; // at least one space between name and value
    const SPAN_TOKEN_WIDTH = 2; // one emoji glyph + separator space
    const SPAN_VALUE_SEPARATOR = ' - ';

    const valueWidth = Math.max(1, ...entries.map((entry) => entry.value.length));
    const availableWidth = options.useSpanLayout
        ? TOP_LIST_MAX_LINE_WIDTH - RANK_WIDTH - SPAN_TOKEN_WIDTH - SPAN_VALUE_SEPARATOR.length
        : TOP_LIST_MAX_LINE_WIDTH - RANK_WIDTH - MIN_SEPARATOR;
    const maxNameWidth = Math.max(0, availableWidth - valueWidth);

    // In the span layout the token lives outside the padded text entirely, so
    // the name cell holds only real monospace characters. In the fenced layout
    // the token shares the cell, and short-form tokens vary in length, so each
    // cell is built first and the column is sized to the widest one.
    const cells = entries.map((entry) => {
        if (options.useSpanLayout) return entry.name.substring(0, maxNameWidth);
        const classCell = entry.classToken
            ? (options.classDisplay === 'emoji' ? `${entry.classToken} ` : `[${entry.classToken}] `)
            : '';
        const room = Math.max(0, maxNameWidth - classCell.length);
        return `${classCell}${entry.name.substring(0, room)}`;
    });
    const nameWidth = Math.max(0, ...cells.map((cell) => cell.length));

    return entries.map((entry, i) => {
        const name = cells[i].padEnd(nameWidth);
        const value = entry.value.padStart(valueWidth);
        if (options.useSpanLayout) {
            // A row with no resolvable spec still pads to `nameWidth`, keeping
            // its value column aligned with its neighbours instead of sliding
            // one glyph left.
            const tokenCell = entry.classToken ? `${entry.classToken} ` : '';
            return `\`${String(entry.rank).padStart(2)}\` ${tokenCell}\`${name}${SPAN_VALUE_SEPARATOR}${value}\``;
        }
        return `${String(entry.rank).padEnd(2)} ${name} ${value}`;
    });
};

/** Fight start for the title: native `started_at_unix`, else the log's upload time. */
const resolveFightTimestampMs = (jsonDetails: any, logData: any) => {
    const nativeStart = getEncounterStartMs(jsonDetails);
    if (nativeStart !== null && nativeStart > 0) return nativeStart;
    const raw = logData?.uploadTime;
    if (raw === undefined || raw === null || raw === '') return 0;
    const numeric = Number(raw);
    if (Number.isFinite(numeric) && numeric > 0) {
        return numeric > TIMESTAMP_MS_THRESHOLD ? numeric : numeric * 1000;
    }
    const parsed = Date.parse(String(raw));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

/**
 * The fight's name as axilog's EI output spelled it (`Detailed WvW - <map>`
 * for WvW, the encounter name otherwise) — the title, the fallback title and
 * the embed colour all match on that spelling.
 */
const nativeFightName = (jsonDetails: any): string => {
    const encounter = jsonDetails?.native?.encounter;
    const map = typeof encounter?.map === 'string' ? encounter.map.trim() : '';
    if (encounter?.kind === 'wvw' && map) return `Detailed WvW - ${map}`;
    return getEncounterLabel(jsonDetails) ?? '';
};

const formatFightTitleForDiscord = (jsonDetails: any, logData: any) => {
    const timestampMs = resolveFightTimestampMs(jsonDetails, logData);
    const fightName = nativeFightName(jsonDetails);
    const fightLabel = buildFightLabelV2({
        zone: fightName || logData?.encounterName || '',
        durationMs: getEncounterDurationMs(jsonDetails) ?? undefined,
        avgPosition: computeFightAvgPosition(jsonDetails),
    });
    const dateLabel = timestampMs > 0
        ? new Date(timestampMs).toLocaleDateString(undefined, { month: '2-digit', day: '2-digit' })
        + ' '
        + new Date(timestampMs).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
        : '';
    if (dateLabel && fightLabel) return `${dateLabel} - ${fightLabel}`;
    if (fightLabel) return fightLabel;
    return fightName || 'Log Uploaded';
};

/**
 * An entity's WvW team id: its own `team_id` (axilog 1.26+, follow-up 21),
 * which also names a team the WvW team table cannot colour, as EI's raw id
 * did. Reports without it fall back to the team colour resolved through
 * `encounter.teams`; there an `unknown` colour cannot be told from arcdps's
 * team 0 (no team), so it resolves to null and the split falls back to the
 * combined summary. Null when the entity has no team.
 */
const nativeTeamIdOf = (details: any, entity: any): number | null => {
    // axilog 1.26+ carries the raw arcdps team id, which also names a team the
    // WvW team table cannot colour; older reports only carry the colour.
    const own = Number(entity?.team_id);
    if (Number.isFinite(own) && own > 0) return own;
    const color = typeof entity?.team === 'string' ? entity.team : '';
    if (!color || color === 'unknown') return null;
    const teams: any[] = Array.isArray(details?.native?.encounter?.teams) ? details.native.encounter.teams : [];
    const id = Number(teams.find((t) => t?.color === color)?.team_id);
    return Number.isFinite(id) && id > 0 ? id : null;
};

/**
 * Enemy summary split by WvW team, from native (unit 10): curated enemies by
 * their team, their own damage (`damage.total`, EI's target `dpsAll`), their
 * class (`elite_spec`), and the squad's downs/kills on them from curated
 * `per_target.detail`. Non-squad allies on a non-ally team (EI's
 * `notInSquad` rows) still count, as before. Returns [] when any enemy has no
 * team, so the caller falls back to the combined summary.
 */
export const computeEnemyTeamBreakdown = (details: any, durationSec: number, teamMap: WvwTeamMap | null) => {
    const native = details?.native ?? {};
    const allyTeamIds = new Set<number>();
    getFightSquadMembers(details).forEach((entity: any) => {
        const teamId = nativeTeamIdOf(details, entity);
        if (teamId !== null) allyTeamIds.add(teamId);
    });

    const teamOfEnemy = new Map<string, number>();
    const enemyTeamCountMap = new Map<number, number>();
    const enemyTeamDmgMap = new Map<number, number>();
    const enemyTeamDmgFallbackMap = new Map<number, number>();
    const enemyTeamClassMap = new Map<number, Record<string, number>>();
    let hasUntaggedEnemy = false;
    const damageOf = (entity: any) => Number(native?.blocks?.damage?.by_entity?.[String(entity?.id)]?.total ?? 0);
    curatedTargetEntities(details).forEach((enemy: any) => {
        const teamId = nativeTeamIdOf(details, enemy);
        if (teamId === null) {
            hasUntaggedEnemy = true;
            return;
        }
        if (allyTeamIds.has(teamId)) return;
        teamOfEnemy.set(String(enemy.id), teamId);
        enemyTeamCountMap.set(teamId, (enemyTeamCountMap.get(teamId) || 0) + 1);
        const targetDamage = damageOf(enemy);
        if (targetDamage > 0) enemyTeamDmgMap.set(teamId, (enemyTeamDmgMap.get(teamId) || 0) + targetDamage);
        const profession = getEntityProfession(enemy);
        if (profession !== 'Unknown') {
            if (!enemyTeamClassMap.has(teamId)) enemyTeamClassMap.set(teamId, {});
            const classCounts = enemyTeamClassMap.get(teamId)!;
            classCounts[profession] = (classCounts[profession] || 0) + 1;
        }
    });

    getFightFriendlyMembers(details).forEach((ally: any) => {
        const teamId = nativeTeamIdOf(details, ally);
        if (teamId === null || allyTeamIds.has(teamId)) return;
        enemyTeamCountMap.set(teamId, (enemyTeamCountMap.get(teamId) || 0) + 1);
        const playerDamage = damageOf(ally);
        if (playerDamage > 0) enemyTeamDmgFallbackMap.set(teamId, (enemyTeamDmgFallbackMap.get(teamId) || 0) + playerDamage);
        const profession = getEntityProfession(ally);
        if (profession !== 'Unknown') {
            if (!enemyTeamClassMap.has(teamId)) enemyTeamClassMap.set(teamId, {});
            const classCounts = enemyTeamClassMap.get(teamId)!;
            if (classCounts[profession] === undefined) classCounts[profession] = 1;
        }
    });
    enemyTeamDmgFallbackMap.forEach((fallbackDamage, teamId) => {
        const targetDamage = enemyTeamDmgMap.get(teamId) || 0;
        if (targetDamage <= 0 && fallbackDamage > 0) enemyTeamDmgMap.set(teamId, fallbackDamage);
    });

    if (hasUntaggedEnemy) return [];

    const enemyTeamDownsMap = new Map<number, number>();
    const enemyTeamKillsMap = new Map<number, number>();
    getFightSquadMembers(details).forEach((member: any) => {
        const perTarget = native?.blocks?.damage?.by_entity?.[String(member.id)]?.per_target ?? {};
        Object.entries<any>(perTarget).forEach(([targetId, row]) => {
            const teamId = teamOfEnemy.get(targetId);
            if (teamId === undefined || !row?.detail) return;
            enemyTeamDownsMap.set(teamId, (enemyTeamDownsMap.get(teamId) || 0) + Number(row.detail.downed || 0));
            enemyTeamKillsMap.set(teamId, (enemyTeamKillsMap.get(teamId) || 0) + Number(row.detail.killed || 0));
        });
    });

    const teamIds = Array.from(new Set<number>([
        ...enemyTeamCountMap.keys(),
        ...enemyTeamDmgMap.keys(),
        ...enemyTeamDownsMap.keys(),
        ...enemyTeamKillsMap.keys()
    ])).sort((a, b) => a - b);

    return teamIds
        .map((teamId) => {
            const dmg = enemyTeamDmgMap.get(teamId) || 0;
            const classCounts = enemyTeamClassMap.get(teamId) || {};
            return {
                teamId,
                color: getWvwTeamColor(teamId, teamMap),
                count: enemyTeamCountMap.get(teamId) || 0,
                dmg,
                dps: Math.round(dmg / durationSec),
                downs: enemyTeamDownsMap.get(teamId) || 0,
                kills: enemyTeamKillsMap.get(teamId) || 0,
                classCounts
            };
        })
        .sort((a, b) => WVW_TEAM_COLOR_ORDER.indexOf(a.color) - WVW_TEAM_COLOR_ORDER.indexOf(b.color))
        .map((team, _i, all) => {
            // Teams the WvW table cannot colour all read "Unknown"; number
            // them when there are several so their fields stay apart.
            const base = WVW_TEAM_COLOR_META[team.color].label;
            const same = all.filter((t) => t.color === team.color);
            return { ...team, label: same.length > 1 ? `${base} ${same.indexOf(team) + 1}` : base };
        });
};

/**
 * One roster row for the embed (unit 10): a native squad or ally entity with
 * every stat the embed reads, under the names the embed's EI code used.
 * `dps` is rounded per player, as EI's integer `dpsAll[0].dps` was, so the
 * summed DPS lines stay what they were.
 */
type EmbedMember = {
    entity: any; isSquad: boolean; name: string; account: string; profession: string;
    dps: number; dmg: number; defense: Record<string, number> | null; dodges: number;
    downContrib: number; healing: number; barrier: number; cleanses: number;
    kills: number; downed: number; breakbar: number; resurrects: number;
};

const buildEmbedMember = (details: any, entity: any, isSquad: boolean): EmbedMember => {
    const outgoing = getEntityOutgoingDamage(details, entity.id);
    const defense = getEntityDefenseTotals(details, entity.id);
    const targets = getEntityTargetStats(details, entity.id);
    return {
        entity,
        isSquad,
        name: String(entity?.character || entity?.account || 'Unknown'),
        account: String(entity?.account || ''),
        profession: getEntityProfession(entity),
        dps: Math.round(outgoing?.dps ?? 0),
        dmg: outgoing?.damage ?? 0,
        defense,
        dodges: defense ? defense.dodgeCount + getEntityVindicatorDodgeCasts(details, entity.id) : 0,
        downContrib: computeEntityDownContribution(details, entity.id),
        healing: computeEntitySquadHealing(details, entity.id),
        barrier: computeEntitySquadBarrier(details, entity.id),
        cleanses: computeEntityCleansesArcdps(details, entity.id),
        kills: targets?.totals.killed ?? 0,
        downed: targets?.totals.downed ?? 0,
        breakbar: outgoing?.breakbarDamage ?? 0,
        resurrects: getEntitySupportTotals(details, entity.id)?.resurrects ?? 0,
    };
};

export class DiscordNotifier {
    private destinations: DiscordDestination[] = [];
    private embedStatSettings: IEmbedStatSettings = DEFAULT_EMBED_STATS;
    private disruptionMethod: DisruptionMethod = DEFAULT_DISRUPTION_METHOD;

    constructor() {
    }

    public setDestinations(dests: DiscordDestination[]) {
        this.destinations = dests;
    }

    /** Post an embed/content payload to one destination. */
    private async postPayload(dest: DiscordDestination, payload: Record<string, unknown>): Promise<void> {
        if (dest.kind === 'webhook') {
            await axios.post(dest.url, {
                username: "AxiBridge",
                avatar_url: DISCORD_WEBHOOK_AVATAR_URL,
                ...payload
            });
            return;
        }
        // A bot cannot override username/avatar_url — bridged reports post as the
        // bot itself, and the relay rejects unknown keys.
        await axios.post(`${dest.relayUrl}/bridge/report`, payload, {
            headers: { Authorization: `Bearer ${dest.token}` }
        });
    }

    /** Post a multipart (PNG attachment) payload to one destination. */
    private async postForm(dest: DiscordDestination, form: FormData): Promise<void> {
        if (dest.kind === 'webhook') {
            await axios.post(dest.url, form, { headers: form.getHeaders() });
            return;
        }
        await axios.post(`${dest.relayUrl}/bridge/report`, form, {
            headers: { ...form.getHeaders(), Authorization: `Bearer ${dest.token}` }
        });
    }

    /**
     * Post embeds plus a PNG attachment referenced as `attachment://slice.png`.
     *
     * Only the `attachment://` scheme is used: the relay's whitelist accepts
     * nothing else, deliberately, so a paired client cannot make the bot
     * render an arbitrary remote image.
     */
    private async postEmbedsWithImage(dest: DiscordDestination, embeds: any[], png: Buffer): Promise<void> {
        const payload = buildSlicePayloadJson(embeds, dest.kind === 'bridge');

        const form = new FormData();
        form.append('payload_json', JSON.stringify(payload));
        form.append('file', png, { filename: 'slice.png', contentType: 'image/png' });
        await this.postForm(dest, form);
    }

    /** Map a thrown axios error to a SendResult. */
    private classify(error: any): { ok: false; reason: SendFailureReason; message: string } {
        const status = error?.response?.status;
        const relayMessage = error?.response?.data?.error;
        if (status === 401) {
            return { ok: false, reason: 'revoked', message: 'This link was revoked — pair again.' };
        }
        if (status === 403) {
            return { ok: false, reason: 'forbidden', message: relayMessage || 'Axi cannot post in that channel.' };
        }
        if (status === 429) {
            return { ok: false, reason: 'rate-limited', message: 'Too many reports — try again shortly.' };
        }
        // Minor 16: a 400 is the relay's deterministic validation rejection
        // (e.g. `validate_report`'s "report is empty") -- retrying it can
        // only ever fail the same way again. Mapping it to 'network' put it
        // through the 2s-sleep-then-retry branch below, costing every
        // rejected report two round-trips instead of surfacing immediately.
        if (status === 400) {
            return { ok: false, reason: 'rejected', message: relayMessage || 'The relay rejected this report.' };
        }
        return { ok: false, reason: 'network', message: relayMessage || String(error?.message || error) };
    }

    public setEmbedStatSettings(settings: IEmbedStatSettings) {
        this.embedStatSettings = { ...DEFAULT_EMBED_STATS, ...settings };
    }

    public setDisruptionMethod(method: DisruptionMethod) {
        this.disruptionMethod = method || DEFAULT_DISRUPTION_METHOD;
    }

    public async sendLog(logData: { permalink: string, shareUrl?: string, shareId?: string, id: string, filePath: string, imageBuffer?: Uint8Array, imageBuffers?: Uint8Array[], suppressContent?: boolean, mode?: 'image' | 'embed', splitEnemiesByTeam?: boolean, mapSlicePng?: Uint8Array }, jsonDetails?: any): Promise<SendResult[]> {
        if (this.destinations.length === 0) {
            console.log("No Discord destination configured, skipping notification.");
            return [];
        }

        const results: SendResult[] = [];
        // Sequential, never Promise.all: two enabled destinations must not
        // double the instantaneous request rate against Discord, and a
        // rate-limit backoff on one must not run concurrently with another's
        // post.
        for (const dest of this.destinations) {
            results.push(await this.sendToDestination(dest, logData, jsonDetails));
        }
        return results;
    }

    /** One destination's send, with the retry policy the single-destination
     *  path used to own. A failure here is returned, never thrown, so one
     *  dead destination cannot suppress the rest of the loop. */
    private async sendToDestination(dest: DiscordDestination, logData: Parameters<DiscordNotifier['sendLog']>[0], jsonDetails?: any): Promise<SendResult> {
        try {
            await this.resend(dest, logData, jsonDetails);
            return { ok: true, destinationId: dest.id };
        } catch (error) {
            const result = { ...this.classify(error), destinationId: dest.id };
            if (result.reason === 'rate-limited' || result.reason === 'network') {
                const rawRetryAfter = String((error as any)?.response?.headers?.['retry-after'] ?? '').trim();
                const parsedRetryAfter = rawRetryAfter === '' ? NaN : Number(rawRetryAfter);
                const waited = Number.isFinite(parsedRetryAfter) && parsedRetryAfter >= 0 ? parsedRetryAfter : 2;
                await new Promise(resolve => setTimeout(resolve, waited * 1000));
                try {
                    await this.resend(dest, logData, jsonDetails);
                    return { ok: true, destinationId: dest.id };
                } catch (retryError) {
                    return { ...this.classify(retryError), destinationId: dest.id };
                }
            }
            // Never log the raw error: it carries `config.headers.Authorization`
            // with the bridge token verbatim (`util.inspect`, which
            // `console.error` uses, serializes it in full), and 401/403 —
            // the exact non-retry branch that reaches here — is the first
            // thing a revoked/forbidden bridge link hits. Match
            // index.ts:800/952's `error?.message || error` pattern instead.
            console.error("Failed to send Discord notification:", (error as any)?.message || error);
            return result;
        }
    }

    private async resend(dest: DiscordDestination, logData: { permalink: string, shareUrl?: string, shareId?: string, id: string, filePath: string, imageBuffer?: Uint8Array, imageBuffers?: Uint8Array[], suppressContent?: boolean, mode?: 'image' | 'embed', splitEnemiesByTeam?: boolean, mapSlicePng?: Uint8Array }, jsonDetails?: any): Promise<void> {
        const isBridge = dest.kind === 'bridge';
        const mode = logData.imageBuffer ? 'image' : (logData.mode || 'embed');
        console.log(`[Discord] sending log. Mode: ${mode}`);

        {
            if (mode === 'image' && (logData.imageBuffer || logData.imageBuffers)) {
                // IMAGE MODE: Plain text with suppression + PNG attachment
                const form = new FormData();

                // User Request:
                // 1. Stats Share (id='stats-dashboard'): Image ONLY.
                // 2. Individual Logs: Image + dps.report Link.

                let content = '';
                if (logData.id !== 'stats-dashboard' && !logData.suppressContent) {
                    const reportLink = reportLinkFor(logData);
                    content = `**${formatFightTitleForDiscord(jsonDetails, logData)}**`;
                    if (reportLink) {
                        content += `\n[${reportLink.label}](${reportLink.url})`;
                    }
                }

                const payload: any = {};
                if (!isBridge) {
                    payload.username = "AxiBridge";
                    payload.avatar_url = DISCORD_WEBHOOK_AVATAR_URL;
                }

                if (content) {
                    payload.content = content;
                }

                form.append('payload_json', JSON.stringify(payload));

                if (logData.imageBuffers && logData.imageBuffers.length > 0) {
                    logData.imageBuffers.forEach((buffer, index) => {
                        form.append(`file${index + 1}`, Buffer.from(buffer), {
                            filename: `log_summary_${index + 1}.png`,
                            contentType: 'image/png'
                        });
                    });
                } else if (logData.imageBuffer) {
                    form.append('file', Buffer.from(logData.imageBuffer), {
                        filename: 'log_summary.png',
                        contentType: 'image/png'
                    });
                }

                await this.postForm(dest, form);
                console.log("Sent Discord notification with image.");
            } else {
                // EMBED MODE: Complex Rich Embed based on GitHub reference
                // Unit 10: the rich embed reads the native report only. The roster
                // is the native squad (deduped, active members) plus the non-squad
                // allies; every stat comes from the unit 6-8 native readers.
                if (jsonDetails && hasNativeSquad(jsonDetails)) {
                    console.log('[Discord] Building Complex Rich Embed...');
                    const settings = this.embedStatSettings;
                    const splitEnemiesByTeam = Boolean(logData.splitEnemiesByTeam);
                    // Two rosters, as the EI embed had: every squad entity and every
                    // non-squad ally (EI's `players[]`, idle members included) for the
                    // totals and the top lists, and the distinct ACTIVE members (EI's
                    // `partitionSquadPlayers` primaries) for the head counts and the
                    // class summaries.
                    const squadMembers = squadEntities(jsonDetails?.native ?? {}).map((e: any) => buildEmbedMember(jsonDetails, e, true));
                    const allyMembers = friendlyPlayerEntities(jsonDetails?.native ?? {}).map((e: any) => buildEmbedMember(jsonDetails, e, false));
                    const players: EmbedMember[] = [...squadMembers, ...allyMembers];
                    const memberById = new Map(players.map((m) => [m.entity.id, m]));

                    // Stability generated, per entity (unit 6's native twin).
                    const stabilityByEntity = computeSquadStabilityGenerationNative(jsonDetails);
                    const stabilityOf = (p: EmbedMember) => stabilityByEntity.get(p.entity.id) ?? 0;

                    let embedFields: any[] = [];

                    const clampTopRows = (value: number) => Math.min(10, Math.max(1, Math.floor(value)));
                    const maxTopRows = clampTopRows(settings.maxTopListRows ?? 10);

                    // --- Helpers ---
                    const fmtInt = (n: number) => Math.round(n).toLocaleString();

                    let totalDps = 0;
                    let totalDmg = 0;
                    let totalDowns = 0;
                    let totalDeaths = 0;
                    let totalDmgTaken = 0;

                    let totalMiss = 0;
                    let totalBlock = 0;
                    let totalEvade = 0;
                    let totalDodge = 0;

                    let squadDps = 0;
                    let squadDmg = 0;
                    let squadDowns = 0;
                    let squadDeaths = 0;

                    let totalCCTaken = 0;
                    let totalCCMissed = 0;
                    let totalCCBlocked = 0;

                    let totalStripsTaken = 0;
                    let totalStripsMissed = 0;
                    let totalStripsBlocked = 0;

                    const squadPrimaries = getFightSquadMembers(jsonDetails).map((e: any) => memberById.get(e.id)!);
                    const pugPrimaries = getFightFriendlyMembers(jsonDetails).map((e: any) => memberById.get(e.id)!);

                    const squadClassCounts: { [key: string]: number } = {};
                    const enemyClassCounts: { [key: string]: number } = {};

                    players.forEach((p) => {
                        const isSquad = p.isSquad;

                        const dps = p.dps;
                        const dmg = p.dmg;
                        totalDps += dps;
                        totalDmg += dmg;
                        if (isSquad) {
                            squadDps += dps;
                            squadDmg += dmg;
                        }
                        if (p.defense) {
                            totalDowns += p.defense.downCount;
                            totalDeaths += p.defense.deadCount;
                            totalDmgTaken += p.defense.damageTaken;

                            if (isSquad) {
                                squadDowns += p.defense.downCount;
                                squadDeaths += p.defense.deadCount;
                            }

                            totalMiss += p.defense.missedCount;
                            totalBlock += p.defense.blockedCount;
                            totalEvade += p.defense.evadedCount;
                            totalDodge += p.dodges;
                            // Uses per-skill weighting for CC/Strips instead of raw summary fields
                        }
                        const pStats = computeEntityIncomingDisruptions(jsonDetails, p.entity.id, this.disruptionMethod);
                        totalCCTaken += pStats.cc.total;
                        totalCCMissed += pStats.cc.missed;
                        totalCCBlocked += pStats.cc.blocked;

                        totalStripsTaken += pStats.strips.total;
                        totalStripsMissed += pStats.strips.missed;
                        totalStripsBlocked += pStats.strips.blocked;
                    });

                    squadPrimaries.forEach((p) => {
                        const prof = p.profession || 'Unknown';
                        squadClassCounts[prof] = (squadClassCounts[prof] || 0) + 1;
                    });

                    // Enemy (target) stats: the curated enemies, and how many times
                    // WE downed/killed them (squad `per_target.detail`, EI's
                    // `statsTargets` phase 0).
                    const enemies = curatedTargetEntities(jsonDetails);
                    let enemyDowns = 0;
                    let enemyDeaths = 0;
                    let enemyCount = enemies.length;
                    const durationMs = getEncounterDurationMs(jsonDetails) ?? 0;
                    const durationSec = durationMs ? durationMs / 1000 : 1;
                    const enemyTeams = computeEnemyTeamBreakdown(jsonDetails, durationSec || 1, teamMapFromLog(jsonDetails));

                    if (enemyCount === 0) {
                        enemyCount = pugPrimaries.length;
                    }

                    const fromPlayers: Record<string, number> = {};
                    const enemyPlayers = pugPrimaries;
                    enemyPlayers.forEach((p) => {
                        const prof = p.profession === 'Unknown' ? '' : p.profession;
                        if (!prof) return;
                        fromPlayers[prof] = (fromPlayers[prof] || 0) + 1;
                    });

                    // Group by PROFESSION (the enemy's elite spec), never by name.
                    const fromTargets: Record<string, number> = {};
                    enemies.forEach((enemy: any) => {
                        const profession = getEntityProfession(enemy);
                        const label = resolveEnemyClassLabel({ profession: profession === 'Unknown' ? undefined : profession });
                        fromTargets[label] = (fromTargets[label] || 0) + 1;
                    });
                    const playerTotal = Object.values(fromPlayers).reduce((sum, count) => sum + count, 0);
                    const targetTotal = Object.values(fromTargets).reduce((sum, count) => sum + count, 0);
                    const minExpectedFromPlayers = Math.max(3, Math.floor(enemyCount * 0.6));
                    const usePlayerCounts = playerTotal > 0 && (enemyCount === 0 || playerTotal >= minExpectedFromPlayers || targetTotal === 0);
                    Object.assign(enemyClassCounts, usePlayerCounts ? fromPlayers : fromTargets);

                    squadMembers.forEach((p) => {
                        enemyDowns += p.downed;
                        enemyDeaths += p.kills;
                    });

                    // Parse Duration
                    const totalIncomingDps = Math.round(totalDmgTaken / durationSec);

                    // Build Description
                    // The recorder is the entity `encounter.recorded_by` names, shown by
                    // account (EI's `recordedBy`); the duration in EI's spelling.
                    const recorderId = jsonDetails?.native?.encounter?.recorded_by;
                    const recorder = (jsonDetails?.native?.entities ?? []).find((e: any) => e?.id === recorderId);
                    let desc = `**Recorded by:** ${recorder?.account || 'Unknown'}\n`;
                    desc += `**Duration:** ${durationMs > 0 ? formatEncounterDuration(durationMs) : 'Unknown'}\n`;

                    // Line 1: Squad Summary | Team Summary (Enemy)
                    const formatStatLine = (label: string, value: string | number) => {
                        const paddedLabel = label.padEnd(8);
                        return `${paddedLabel}${value}`;
                    };

                    // Squad Summary (conditionally shown)
                    if (settings.showSquadSummary) {
                        const squadSummaryLines = [
                            formatStatLine('Count:', pugPrimaries.length > 0 ? `${squadPrimaries.length} (+${pugPrimaries.length})` : squadPrimaries.length),
                            formatStatLine('DMG:', fmtInt(squadDmg)),
                            formatStatLine('DPS:', fmtInt(squadDps)),
                            formatStatLine('Downs:', squadDowns),
                            formatStatLine('Deaths:', squadDeaths)
                        ].join('\n');

                        embedFields.push({
                            name: "Squad Summary:",
                            value: `\`\`\`\n${squadSummaryLines}\n\`\`\``,
                            inline: true
                        });
                    }

                    // Enemy Summary (conditionally shown)
                    if (settings.showEnemySummary) {
                        if (splitEnemiesByTeam && enemyTeams.length > 0) {
                            enemyTeams.forEach((team) => {
                                const teamSummaryLines = [
                                    formatStatLine('Count:', team.count),
                                    formatStatLine('DMG:', fmtInt(team.dmg)),
                                    formatStatLine('DPS:', fmtInt(team.dps)),
                                    formatStatLine('Downs:', team.downs),
                                    formatStatLine('Kills:', team.kills)
                                ].join('\n');
                                embedFields.push({
                                    name: `${team.label} team:`,
                                    value: `\`\`\`\n${teamSummaryLines}\n\`\`\``,
                                    inline: true
                                });
                            });
                        } else {
                            const enemySummaryLines = [
                                formatStatLine('Count:', enemyCount),
                                formatStatLine('DMG:', fmtInt(totalDmgTaken)),
                                formatStatLine('DPS:', fmtInt(totalIncomingDps)),
                                formatStatLine('Downs:', enemyDowns),
                                formatStatLine('Kills:', enemyDeaths)
                            ].join('\n');

                            embedFields.push({
                                name: "Enemy Summary:",
                                value: `\`\`\`\n${enemySummaryLines}\n\`\`\``,
                                inline: true
                            });
                        }
                    }

                    const formatClassLines = (counts: Record<string, number>, useAbbrev = true, maxItems?: number, includeSummary?: boolean, maxColumns?: number) => {
                        // An entry carries its count as a number rather than baked into
                        // its label. The overflow totals below used to recover the count
                        // by string-parsing the rendered label (`Number(entry.split(':')[1])`),
                        // which works for the webhook label `FRB: 4` but yields NaN for
                        // every bridge label -- `'{{spec:firebrand}} 4'.split(':')[1]` is
                        // `'firebrand}} 4'` -- so a bridged overflow row rendered as the
                        // literal `+ NaN`. Summing a real field cannot drift that way.
                        type ClassEntry = { label: string; count: number; overflow?: boolean };
                        const entries: ClassEntry[] = Object.entries(counts)
                            .filter(([, count]) => count > 0)
                            .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
                            .map(([profession, count]) => {
                                // A webhook can never render Discord application
                                // emoji, so this stays plain-text abbrev there
                                // (byte-identical to today's output). The bridge
                                // relay substitutes real per-spec icons, so it
                                // gets a token instead regardless of classDisplay.
                                if (isBridge) {
                                    return { label: getProfessionEmojiToken(profession), count };
                                }
                                const labelText = useAbbrev
                                    ? getProfessionAbbrev(profession).toUpperCase().padEnd(3, ' ')
                                    : profession.toUpperCase();
                                return { label: `${labelText}:`, count };
                            });
                        if (entries.length === 0) return 'No Data';

                        let limitedEntries: ClassEntry[] = (() => {
                            if (!maxItems || entries.length <= maxItems) {
                                return entries;
                            }
                            const overflowTotal = entries
                                .slice(maxItems)
                                .reduce((sum, entry) => sum + entry.count, 0);
                            const base = entries.slice(0, maxItems);
                            if (!includeSummary || overflowTotal <= 0) return base;
                            return [...base, { label: '+', count: overflowTotal, overflow: true }];
                        })();

                        const maxRows = 5;
                        if (maxColumns && maxColumns > 0) {
                            const maxVisibleEntries = maxRows * maxColumns;
                            if (limitedEntries.length > maxVisibleEntries) {
                                const overflowStart = Math.max(0, maxVisibleEntries - 1);
                                const overflowTotal = limitedEntries
                                    .slice(overflowStart)
                                    .reduce((sum, entry) => sum + entry.count, 0);
                                limitedEntries = [
                                    ...limitedEntries.slice(0, overflowStart),
                                    { label: '+', count: overflowTotal, overflow: true }
                                ];
                            }
                        }

                        // Ruling K / option D2: on the bridge path each row is
                        // `{{spec:x}} \`N\`` -- the token sits OUTSIDE the code span so
                        // the relay's custom emoji actually renders, while the count keeps
                        // a monospace cell. There is deliberately no fence and no padded
                        // column grid here: a fence turns every custom emoji into literal
                        // `<:name:id>` text, and space padding buys nothing once the text
                        // is laid out in Discord's proportional body font. Rows are
                        // space-joined and left to wrap.
                        if (isBridge) {
                            return limitedEntries
                                .map(entry => (entry.overflow
                                    ? `\`+ ${entry.count}\``
                                    : `${entry.label} \`${entry.count}\``))
                                .join('  ');
                        }

                        const rendered = limitedEntries.map(entry => (entry.overflow
                            ? `+ ${entry.count}`
                            : `${entry.label} ${entry.count}`));
                        const columns: string[][] = [];
                        for (let i = 0; i < rendered.length; i += maxRows) {
                            columns.push(rendered.slice(i, i + maxRows));
                        }
                        const colWidth = Math.max(...rendered.map(entry => entry.length)) + 2;
                        const lines: string[] = [];
                        for (let row = 0; row < maxRows; row += 1) {
                            const line = columns
                                .map(col => (col[row] || '').padEnd(colWidth))
                                .join('')
                                .trimEnd();
                            lines.push(line);
                        }
                        return lines.join('\n').trimEnd();
                    };

                    // Bridge class rows carry custom-emoji tokens, which render as literal
                    // `<:name:id>` text inside a fence -- so they ship unfenced. The webhook
                    // path keeps the fence: its unicode emoji render fine inside one, and the
                    // padded column grid needs a monospace font to mean anything.
                    const classFieldValue = (body: string) => (isBridge
                        ? body
                        : `\`\`\`\n${body}\n\`\`\``);

                    if (settings.showClassSummary && (settings.showSquadSummary || settings.showEnemySummary)) {
                        embedFields.push({ name: '\u200b', value: '\u200b', inline: false });
                    }

                    if (settings.showClassSummary && settings.showSquadSummary) {
                        embedFields.push({
                            name: "Squad Classes:",
                            value: classFieldValue(formatClassLines(squadClassCounts)),
                            inline: true
                        });
                    }

                    if (settings.showClassSummary && settings.showEnemySummary) {
                        if (splitEnemiesByTeam && enemyTeams.length > 0) {
                            enemyTeams.forEach((team) => {
                                embedFields.push({
                                    name: `${team.label} classes:`,
                                    value: classFieldValue(formatClassLines(team.classCounts, true, undefined, true, 2)),
                                    inline: true
                                });
                            });
                        } else {
                            embedFields.push({
                                name: "Enemy Classes:",
                                value: classFieldValue(formatClassLines(enemyClassCounts, true, 14, true)),
                                inline: true
                            });
                        }
                    }

                    // Add spacer if we showed summary sections
                    if (settings.showSquadSummary || settings.showEnemySummary) {
                        embedFields.push({ name: '\u200b', value: '\u200b', inline: false });
                    }

                    // Line 2: Incoming Attacks | Incoming CC | Incoming Strips (conditionally shown)
                    if (settings.showIncomingStats) {
                        const formatIncoming = (val1: number, val2: number, total: number) => {
                            const missBlock = Math.round(val1 + val2);
                            const totalRounded = Math.round(total);
                            return [
                                `Miss/Blk:  ${missBlock.toString().padStart(6)}`,
                                `Total:     ${totalRounded.toString().padStart(6)}`
                            ].join('\n');
                        };

                        embedFields.push({
                            name: "Incoming Attacks:",
                            value: `\`\`\`\n${formatIncoming(totalMiss, totalBlock, totalMiss + totalBlock + totalEvade + totalDodge)}\n\`\`\``,
                            inline: true
                        });
                        embedFields.push({
                            name: "Incoming CC:",
                            value: `\`\`\`\n${formatIncoming(totalCCMissed, totalCCBlocked, totalCCTaken)}\n\`\`\``,
                            inline: true
                        });
                        embedFields.push({
                            name: "Incoming Strips:",
                            value: `\`\`\`\n${formatIncoming(totalStripsMissed, totalStripsBlocked, totalStripsTaken)}\n\`\`\``,
                            inline: true
                        });
                    }

                    // --- Top Lists Helper ---
                    const addTopList = (
                        title: string,
                        sortFn: (a: any, b: any) => number,
                        valFn: (p: any) => any,
                        fmtVal: (v: any) => string,
                        options?: {
                            filterFn?: (p: any) => boolean;
                            allowZero?: boolean;
                        }
                    ) => {
                        // Ties break on the display name. EI's tie order was its
                        // players[] order (arcdps agent order), which native does not
                        // carry; a name order is deterministic and readable.
                        const top = [...squadMembers]
                            .filter((p: any) => options?.filterFn ? options.filterFn(p) : true)
                            .sort((a, b) => sortFn(a, b) || a.name.localeCompare(b.name))
                            .slice(0, maxTopRows);
                        const classDisplay = settings.classDisplay ?? 'off';
                        const getClassToken = (p: any) => {
                            if (classDisplay === 'short') {
                                return getProfessionAbbrev(p.profession || 'Unknown');
                            }
                            if (classDisplay === 'emoji') {
                                const profession = p.profession || 'Unknown';
                                // On the bridge path AxiTools substitutes a real
                                // per-spec emoji, so the colour-collision hacks
                                // below are unnecessary.
                                if (isBridge) return getProfessionEmojiToken(profession);
                                const professionBase = getProfessionBase(profession);
                                if (professionBase === 'Ranger') return '🟩';
                                if (professionBase === 'Revenant') return '🟥';
                                return getProfessionEmoji(profession);
                            }
                            return '';
                        };

                        const useSpanLayout = isBridge && classDisplay === 'emoji';
                        // Zero-stat players are dropped but the survivors keep their
                        // original ranks, so a board can read 1, 2, 5 -- the rank is
                        // carried on the entry rather than re-derived from the row index.
                        const entries: TopListEntry[] = [];
                        top.forEach((p: any, i: number) => {
                            const val = valFn(p);
                            const shouldRenderValue = options?.allowZero
                                ? (
                                    typeof val === 'number'
                                        ? Number.isFinite(val)
                                        : (typeof val === 'string' ? val !== '' : Boolean(val))
                                )
                                : (val > 0 || (typeof val === 'string' && val !== '0' && val !== ''));
                            if (!shouldRenderValue) return;
                            entries.push({
                                rank: i + 1,
                                name: p.name,
                                classToken: getClassToken(p),
                                value: fmtVal(val),
                            });
                        });
                        const rows = buildTopListRows(entries, {
                            useSpanLayout,
                            classDisplay: classDisplay as TopListClassDisplay,
                        });
                        const str = rows.length > 0 ? `${rows.join('\n')}\n` : '';

                        // A board whose every row was filtered out (all-zero stat, or a
                        // metric this parse cannot populate) leaves `str` empty. The fenced
                        // webhook value still has its backticks, but a span-layout value
                        // would be the empty string -- and Discord rejects an empty
                        // `field.value` with a 400 for the whole message. The relay happens
                        // to drop empty-valued fields before posting, but that is its
                        // leniency, not a contract: emit an explicit placeholder instead,
                        // matching `formatClassLines`' own empty case.
                        const spanValue = str.trimEnd() || 'No Data';
                        embedFields.push({
                            name: title + ":",
                            value: useSpanLayout ? spanValue : `\`\`\`\n${str}\`\`\``,
                            inline: true
                        });
                    };

                    // Native `dist_to_com` (else `stack_dist`), by account then character.
                    const nativeDistance = buildNativeDistanceLookup(jsonDetails);
                    const getDistanceToTag = (p: EmbedMember) => {
                        const d = nativeDistance({ account: p.account, name: p.name });
                        return d === null ? 0 : Math.round(d);
                    };
                    // Derived once per fight (not per player) and skipped entirely when
                    // the stat is disabled. `hasData` false means this fight lacks the
                    // data the derivation needs -- the Revives column is omitted then,
                    // never rendered as a fabricated 0. The derivation reads the
                    // native squad (unit 11a).
                    const reviveSummary = settings.showResurrects
                        ? deriveReviveLogSummary(jsonDetails)
                        : EMPTY_REVIVE_SUMMARY;
                    // Keyed `account|elite spec`, as the derivation keys each squad entity.
                    const getRevivesCompleted = (p: EmbedMember) => {
                        const counts = reviveSummary.players.get(reviveeEntityKey(p.entity));
                        return counts ? counts.handRevives + counts.utilityRevives : 0;
                    };
                    const getBreakbarDamage = (p: EmbedMember) => p.breakbar;
                    const getDamageTaken = (p: EmbedMember) => p.defense?.damageTaken ?? 0;
                    const getDeaths = (p: EmbedMember) => p.defense?.deadCount ?? 0;
                    const getDodges = (p: EmbedMember) => p.dodges;

                    // Runs the shared metrics pipeline on this one fight (~25ms);
                    // skipped entirely when the stat is disabled.
                    const mitigationByAccount = settings.showDamageMitigation
                        ? buildFightMitigationByAccount(jsonDetails)
                        : new Map<string, number>();
                    const getMitigation = (p: EmbedMember) => mitigationByAccount.get(p.account && p.account !== 'Unknown' ? p.account : p.name) || 0;

                    const topListItems: Array<{
                        enabled: boolean;
                        title: string;
                        sortFn: (a: any, b: any) => number;
                        valFn: (p: any) => any;
                        fmtVal: (v: any) => string;
                    }> = [
                            {
                                enabled: settings.showDamage,
                                title: "Damage",
                                sortFn: (a: any, b: any) => b.dmg - a.dmg,
                                valFn: (p: any) => p.dmg,
                        fmtVal: (v: any) => fmtInt(v)
                            },
                            {
                                enabled: settings.showDownContribution,
                                title: "Down Contribution",
                                sortFn: (a: any, b: any) => b.downContrib - a.downContrib,
                                valFn: (p: any) => p.downContrib,
                        fmtVal: (v: any) => fmtInt(v)
                            },
                            {
                                enabled: settings.showHealing,
                                title: "Healing",
                                sortFn: (a: any, b: any) => b.healing - a.healing,
                                valFn: (p: any) => p.healing,
                        fmtVal: (v: any) => fmtInt(v)
                            },
                            {
                                enabled: settings.showBarrier,
                                title: "Barrier",
                                sortFn: (a: any, b: any) => b.barrier - a.barrier,
                                valFn: (p: any) => p.barrier,
                        fmtVal: (v: any) => fmtInt(v)
                            },
                            {
                                enabled: settings.showCleanses,
                                title: "Cleanses",
                                sortFn: (a: any, b: any) => b.cleanses - a.cleanses,
                                valFn: (p: any) => p.cleanses,
                        fmtVal: (v: any) => fmtInt(v)
                            },
                            {
                                enabled: settings.showBoonStrips,
                                title: "Boon Strips",
                                sortFn: (a: any, b: any) => computeEntityStrips(jsonDetails, b.entity.id, this.disruptionMethod) - computeEntityStrips(jsonDetails, a.entity.id, this.disruptionMethod),
                                valFn: (p: any) => computeEntityStrips(jsonDetails, p.entity.id, this.disruptionMethod),
                        fmtVal: (v: any) => fmtInt(v)
                            },
                            {
                                enabled: settings.showCC,
                                title: "CC",
                                sortFn: (a: any, b: any) => computeEntityOutgoingCrowdControl(jsonDetails, b.entity.id, this.disruptionMethod) - computeEntityOutgoingCrowdControl(jsonDetails, a.entity.id, this.disruptionMethod),
                                valFn: (p: any) => computeEntityOutgoingCrowdControl(jsonDetails, p.entity.id, this.disruptionMethod),
                        fmtVal: (v: any) => fmtInt(v)
                            },
                            {
                                enabled: settings.showStability,
                                title: "Stability",
                                sortFn: (a: any, b: any) => stabilityOf(b) - stabilityOf(a),
                                valFn: (p: any) => stabilityOf(p),
                        fmtVal: (v: any) => fmtInt(v)
                            },
                            {
                                enabled: settings.showResurrects && reviveSummary.hasData,
                                title: "Revives",
                                sortFn: (a: any, b: any) => getRevivesCompleted(b) - getRevivesCompleted(a),
                                valFn: (p: any) => getRevivesCompleted(p),
                        fmtVal: (v: any) => fmtInt(v)
                            },
                            {
                                enabled: settings.showDistanceToTag,
                                title: "Distance to Tag",
                                sortFn: (a: any, b: any) => getDistanceToTag(a) - getDistanceToTag(b),
                                valFn: (p: any) => getDistanceToTag(p),
                        fmtVal: (v: any) => fmtInt(v)
                            },
                            {
                                enabled: settings.showKills,
                                title: "Kills",
                                sortFn: (a: any, b: any) => b.kills - a.kills,
                                valFn: (p: any) => p.kills,
                        fmtVal: (v: any) => fmtInt(v)
                            },
                            {
                                enabled: settings.showDowns,
                                title: "Downs",
                                sortFn: (a: any, b: any) => b.downed - a.downed,
                                valFn: (p: any) => p.downed,
                        fmtVal: (v: any) => fmtInt(v)
                            },
                            {
                                enabled: settings.showBreakbarDamage,
                                title: "Breakbar Damage",
                                sortFn: (a: any, b: any) => getBreakbarDamage(b) - getBreakbarDamage(a),
                                valFn: (p: any) => getBreakbarDamage(p),
                        fmtVal: (v: any) => fmtInt(v)
                            },
                            {
                                enabled: settings.showDamageTaken,
                                title: "Damage Taken",
                                sortFn: (a: any, b: any) => getDamageTaken(b) - getDamageTaken(a),
                                valFn: (p: any) => getDamageTaken(p),
                        fmtVal: (v: any) => fmtInt(v)
                            },
                            {
                                enabled: settings.showDeaths,
                                title: "Deaths",
                                sortFn: (a: any, b: any) => getDeaths(b) - getDeaths(a),
                                valFn: (p: any) => getDeaths(p),
                        fmtVal: (v: any) => fmtInt(v)
                            },
                            {
                                enabled: settings.showDodges,
                                title: "Dodges",
                                sortFn: (a: any, b: any) => getDodges(b) - getDodges(a),
                                valFn: (p: any) => getDodges(p),
                        fmtVal: (v: any) => fmtInt(v)
                            },
                            {
                                enabled: settings.showDamageMitigation,
                                title: "Damage Mitigation",
                                sortFn: (a: any, b: any) => getMitigation(b) - getMitigation(a),
                                valFn: (p: any) => getMitigation(p),
                        fmtVal: (v: any) => fmtInt(v)
                            },
                            {
                                enabled: settings.showBlocks,
                                title: "Blocks",
                                sortFn: (a: any, b: any) => (b.defense?.blockedCount ?? 0) - (a.defense?.blockedCount ?? 0),
                                valFn: (p: any) => p.defense?.blockedCount ?? 0,
                        fmtVal: (v: any) => fmtInt(v)
                            },
                            {
                                enabled: settings.showEvades,
                                title: "Evades",
                                sortFn: (a: any, b: any) => (b.defense?.evadedCount ?? 0) - (a.defense?.evadedCount ?? 0),
                                valFn: (p: any) => p.defense?.evadedCount ?? 0,
                        fmtVal: (v: any) => fmtInt(v)
                            },
                            {
                                enabled: settings.showInvulns,
                                title: "Invulns",
                                sortFn: (a: any, b: any) => (b.defense?.invulnedCount ?? 0) - (a.defense?.invulnedCount ?? 0),
                                valFn: (p: any) => p.defense?.invulnedCount ?? 0,
                        fmtVal: (v: any) => fmtInt(v)
                            }
                        ];

                    const enabledTopLists = topListItems.filter(item => item.enabled);
                    if (enabledTopLists.length > 0) {
                        const lastField = embedFields[embedFields.length - 1];
                        if (lastField?.inline) {
                            embedFields.push({ name: '\u200b', value: '\u200b', inline: false });
                        }

                        let rowCount = 0;
                        enabledTopLists.forEach((item, index) => {
                            addTopList(
                                item.title,
                                item.sortFn,
                                item.valFn,
                                item.fmtVal,
                                item.title === 'Distance to Tag'
                                    ? {
                                        // The commander is the tag, so their distance is ~0 and
                                        // they would top their own board. Left out, as the app's
                                        // Closest to Tag board does (follow-up 20; the EI embed
                                        // tested a flag no row carried and never excluded them).
                                        filterFn: (p: any) => !hasEntityCommanderTag(p?.entity),
                                        allowZero: true
                                    }
                                    : undefined
                            );
                            rowCount += 1;
                            const isRowEnd = rowCount === 2;
                            const isLast = index === enabledTopLists.length - 1;
                            if (isRowEnd && !isLast) {
                                embedFields.push({ name: '\u200b', value: '\u200b', inline: false });
                                rowCount = 0;
                            }
                        });

                    }

                    // Determine embed color based on borderland
                    // WvW map names: "Detailed WvW - Red Desert Borderlands", "Detailed WvW - Blue Alpine Borderlands", etc.
                    // EI's `success`: a PvE encounter states it; axilog's EI output
                    // marked every WvW fight successful.
                    const encounterSuccess = jsonDetails?.native?.encounter?.success;
                    const fightSucceeded = typeof encounterSuccess === 'boolean' ? encounterSuccess : jsonDetails?.native?.encounter?.kind === 'wvw';
                    const getEmbedColor = (fightName: string): number => {
                        const name = (fightName || '').toLowerCase();

                        // Check specific borderland patterns
                        if (name.includes('red desert') || name.includes('red borderland') || name.includes('desert borderlands')) {
                            return 0xE74C3C; // Red
                        } else if (name.includes('blue alpine') || name.includes('blue borderland')) {
                            return 0x3498DB; // Blue
                        } else if (name.includes('green alpine') || name.includes('green borderland')) {
                            return 0x2ECC71; // Green
                        } else if (name.includes('eternal battleground') || name.includes('ebg') || name.includes('stonemist')) {
                            return 0xFFFFFF; // White for EBG
                        }

                        // Default: success = green, failure = red
                        return fightSucceeded ? 0x2ECC71 : 0xE74C3C;
                    };

                    const baseEmbed = {
                        author: {
                            name: 'AxiBridge',
                            icon_url: DISCORD_WEBHOOK_AVATAR_URL,
                        },
                        title: formatFightTitleForDiscord(jsonDetails, logData),
                        url: reportLinkFor(logData)?.url,
                        description: desc,
                        color: getEmbedColor(nativeFightName(jsonDetails)),
                        timestamp: new Date().toISOString(),
                        footer: {
                            text: `AxiBridge • ${new Date().toLocaleTimeString()}`
                        }
                    };


                    const getEmbedBaseCharCount = (embed: typeof baseEmbed) => {
                        // The author name repeats on every embed this message
                        // splits into, so it is charged with the rest of the base.
                        return getSubstitutedLength(embed.author?.name, isBridge)
                            + getSubstitutedLength(embed.title, isBridge)
                            + getSubstitutedLength(embed.description, isBridge)
                            + getSubstitutedLength(embed.footer?.text, isBridge);
                    };

                    const buildEmbeds = (fields: any[]) => {
                        if (fields.length === 0) {
                            return [{ ...baseEmbed, fields: [] }];
                        }
                        const embeds: any[] = [];
                        const baseCharCount = getEmbedBaseCharCount(baseEmbed);
                        let currentFields: any[] = [];
                        // Discord's 6000-character cap is a whole-message total across
                        // every embed, not a per-embed allowance, so this budget is
                        // charged down once for the entire post and each additional
                        // embed re-pays the base cost it repeats.
                        let remaining = DISCORD_EMBED_CHAR_LIMIT - baseCharCount;

                        const flush = () => {
                            if (currentFields.length === 0) return;
                            embeds.push({ ...baseEmbed, fields: currentFields });
                            currentFields = [];
                        };

                        const pushField = (field: any) => {
                            const isBlank = field.name === '\u200b' && field.value === '\u200b';

                            if (currentFields.length >= DISCORD_EMBED_FIELD_LIMIT) {
                                flush();
                                remaining -= baseCharCount;
                            }

                            if (isBlank && currentFields.length === 0) {
                                return;
                            }

                            const nameCharCount = getSubstitutedLength(field.name, isBridge);
                            let value = field.value;

                            if (nameCharCount + getSubstitutedLength(value, isBridge) > remaining) {
                                // Trim here rather than letting the relay do it: its
                                // overflow rule drops this field and every field after
                                // it, silently, so a report one row over budget loses
                                // whole boards instead of that one row.
                                value = trimFieldValueToLength(value, Math.max(0, remaining - nameCharCount), isBridge);
                                if (!value) {
                                    console.warn(`[Discord] Dropping field "${field.name}" \u2014 no room left in the 6000-character message budget.`);
                                    return;
                                }
                                console.warn(`[Discord] Trimmed field "${field.name}" to fit the 6000-character message budget.`);
                                field = { ...field, value };
                            }

                            remaining -= nameCharCount + getSubstitutedLength(value, isBridge);
                            currentFields.push(field);
                        };

                        for (const field of fields) {
                            pushField(field);
                        }

                        flush();

                        if (embeds.length > DISCORD_MAX_EMBEDS) {
                            console.warn(`[Discord] Truncating embeds from ${embeds.length} to ${DISCORD_MAX_EMBEDS} due to Discord limits.`);
                            return embeds.slice(0, DISCORD_MAX_EMBEDS);
                        }

                        return embeds;
                    };

                    const embeds = buildEmbeds(embedFields);

                    const slicePng = this.embedStatSettings.includeMapSlice !== false && logData.mapSlicePng?.length
                        ? Buffer.from(logData.mapSlicePng)
                        : null;
                    if (slicePng && embeds.length > 0) {
                        try {
                            await this.postEmbedsWithImage(dest, embeds, slicePng);
                        } catch (err: any) {
                            // The slice is decorative: ANY failure to post it — a
                            // relay 400 (predates the `image` whitelist entry), a
                            // timeout, a 5xx, a 413 on the multipart body, a bare
                            // network error — must fall back to the plain payload
                            // rather than lose the whole report. If that retry also
                            // fails, let it propagate: at that point it's a genuine
                            // destination failure, not a slice failure, and the
                            // existing sendLog retry/classify logic needs to see it.
                            if (err?.response?.status === 400) {
                                console.warn('[Discord] destination rejected the map slice; sending without it.');
                            } else {
                                console.warn('[Discord] failed to post the map slice; sending without it.', err?.message || err);
                            }
                            await this.postPayload(dest, { embeds });
                        }
                    } else {
                        await this.postPayload(dest, { embeds });
                    }
                    console.log("Sent complex Discord notification.");
                } else {
                    // Fallback Simple Embed
                    await this.postPayload(dest, {
                        embeds: [{
                            title: "Log Uploaded",
                            description: (() => {
                                const fileName = logData.filePath.split(/[\\\/]/).pop();
                                const reportLink = reportLinkFor(logData);
                                return `**Log:** ${reportLink ? `[${fileName}](${reportLink.url})` : fileName}`;
                            })(),
                            color: 3447003,
                            timestamp: new Date().toISOString()
                        }]
                    });
                }
            }
        }
    }
}
