/**
 * Units 1-3: roster and identity, encounter facts, positioning.
 * Mirrors unit1Roster / unit2Encounter / unit3Positioning oracle tests.
 */
import {
    partitionSquadPlayers, getPlayerAccountKey, squadEntities, friendlyPlayerEntities,
    enemyPlayerEntities, getEntityAccountKey, getEntityProfession,
    getEncounterDurationMs, getEncounterZone, getEncounterTeamMap,
} from '@axiapps/bridge-metrics';
import { getEncounterEiFightName } from '@axiapps/bridge-metrics/nativeEncounter';
import { getArena, getPollMs, getPositionTracks, worldToPixel } from '@axiapps/bridge-metrics/nativePositioning';
import { teamMapFromLog } from '../../../src/shared/wvwTeams';
import type { Check, Row } from '../types';

export const rosterEncounterChecks: Check[] = [
    {
        name: 'roster.counts',
        unit: '1',
        description: 'squad (incl. idle), non-squad ally and enemy roster sizes: EI partitionSquadPlayers/targets vs native roles',
        // `pugs` compares the helper the app STILL uses for ally counts
        // (partitionSquadPlayers keys account-less allies by name) against
        // native, which keys them by instid. See the corpus report.

        run: ({ eiOnly, native }) => {
            const part = partitionSquadPlayers(eiOnly.players ?? []);
            return [
                { key: 'fight', field: 'squad', ei: part.squadPrimaries.length + part.idleSquadPrimaries.length, native: squadEntities(native).length },
                { key: 'fight', field: 'pugs', ei: part.pugPrimaries.length, native: friendlyPlayerEntities(native).length },
                { key: 'fight', field: 'enemies', ei: (eiOnly.targets ?? []).length, native: enemyPlayerEntities(native).length },
            ];
        },
    },
    {
        name: 'roster.join',
        unit: '1',
        description: 'every native squad entity joins exactly one EI squad player by instid <-> instanceID',
        run: ({ joins, anon }) => joins.map((j) => ({
            key: anon(j.entity), field: 'joined', ei: true, native: Boolean(j.player && !j.player.notInSquad),
        })),
    },
    {
        name: 'roster.member',
        unit: '1',
        description: 'per squad member: profession, subgroup, commander tag, identity key (redacted)',
        run: ({ joins, anon }) => {
            const rows: Row[] = [];
            for (const { entity, player } of joins) {
                if (!player) continue;
                const key = anon(entity);
                rows.push({ key, field: 'profession', ei: player.profession, native: getEntityProfession(entity) });
                rows.push({ key, field: 'subgroup', ei: player.group, native: entity.subgroup });
                rows.push({ key, field: 'commander', ei: Boolean(player.hasCommanderTag), native: Boolean(entity.commander) });
                rows.push({ key, field: 'identityKey', ei: getPlayerAccountKey(player), native: getEntityAccountKey(entity), redact: true });
            }
            return rows;
        },
    },
    {
        name: 'encounter.facts',
        unit: '2',
        description: 'duration, zone, EI-spelled fight name, and each team id native reports (native may omit a colour; EI fabricates one)',
        run: ({ details }) => {
            const rows: Row[] = [
                { key: 'fight', field: 'durationMs', ei: Number(details.durationMS), native: getEncounterDurationMs(details) },
                { key: 'fight', field: 'zone', ei: details.zone, native: getEncounterZone(details) },
                { key: 'fight', field: 'fightName', ei: details.fightName, native: getEncounterEiFightName(details) },
            ];
            const eiMap = teamMapFromLog({ ...details, native: undefined });
            const nativeMap = getEncounterTeamMap(details);
            for (const color of ['red', 'green', 'blue'] as const) {
                if (!nativeMap || !nativeMap[color]) continue;
                rows.push({ key: 'fight', field: `team.${color}`, ei: eiMap?.[color] ?? null, native: nativeMap[color] });
            }
            return rows;
        },
    },
    {
        name: 'positioning.replay',
        unit: '3',
        description: 'poll rate, EI canvas size from the arena, median projected position error (px, <0.01)',
        run: ({ details, eiOnly, native }) => {
            const meta = eiOnly.combatReplayMetaData;
            const arena = getArena(details);
            const poll = getPollMs(details);
            if (!meta || !arena || !poll) {
                return [{ key: 'fight', field: 'replayPresent', ei: Boolean(meta), native: Boolean(arena && poll) }];
            }
            const rows: Row[] = [{ key: 'fight', field: 'pollMs', ei: meta.pollingRate, native: poll }];
            const [w, h] = meta.sizes ?? [];
            const scale = Math.min(750 / arena.image_width, 750 / arena.image_height);
            rows.push({ key: 'fight', field: 'canvas.w', ei: w, native: Math.round(arena.image_width * scale) });
            rows.push({ key: 'fight', field: 'canvas.h', ei: h, native: Math.round(arena.image_height * scale) });

            const crdByInstid = new Map<number, any>();
            for (const p of eiOnly.players ?? []) crdByInstid.set(Number(p.instanceID), p.combatReplayData);
            const entityById = new Map<number, any>((native.entities ?? []).map((e: any) => [e.id, e]));
            const errors: number[] = [];
            for (const [id, track] of getPositionTracks(details)) {
                const crd = crdByInstid.get(Number(entityById.get(id)?.instid));
                if (!crd?.positions?.length) continue;
                const first = Math.ceil(Number(crd.start) / poll) * poll;
                for (const [t, x, y] of track.samples) {
                    const idx = (t - first) / poll;
                    if (!Number.isInteger(idx) || idx < 0 || idx >= crd.positions.length) continue;
                    const [px, py] = worldToPixel(arena, x, y, meta.sizes);
                    const [ex, ey] = crd.positions[idx];
                    errors.push(Math.hypot(px - ex, py - ey));
                }
            }
            errors.sort((a, b) => a - b);
            const median = errors.length ? errors[Math.floor(errors.length / 2)] : null;
            rows.push({ key: 'fight', field: 'medianPxError', ei: 0, native: median, cmp: 'lte', tol: { abs: 0.01 } });
            return rows;
        },
    },
];
