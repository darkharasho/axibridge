/**
 * StatsView's drill-down fallbacks, as pure functions of a log's details.
 *
 * The Spike Damage and Incoming Strike sections normally draw from the
 * aggregated stats, which already carry each fight's 5 s buckets, marker
 * indices and per-skill rows. These functions fill in when a stored result
 * predates one of those fields, by recomputing that one fight.
 *
 * Unit 11d: they read the native report, through the same aggregator modules
 * that produce the stored fields (`computeSpikeDamageData`,
 * `ingestLogIncomingStrikeDamage`) and the entity's own replay row, so a
 * fallback can no longer disagree with the value it stands in for. The
 * pre-migration EI copies are src/test/legacy/statsViewDrilldownsEi.ts.
 *
 * Players are keyed as the aggregator keys them: account, else character
 * (EI's inline fallback keyed `account|profession`).
 */
import {
    computeSpikeDamageData,
    createSpikeDamageAccumulator,
    ingestLogSpikeDamage,
    finalizeSpikeDamage,
    type SpikeDamageFightValue,
} from './computeSpikeDamageData';
import {
    createIncomingStrikeDamageAccumulator,
    ingestLogIncomingStrikeDamage,
    finalizeIncomingStrikeDamage,
} from './computeIncomingStrikeDamageData';
import { hasNativeSquad } from './computePlayerAggregation';
import { squadEntities, getEntityProfession } from '@axiapps/bridge-metrics/nativeRoster';

/** The spike player key the aggregator uses for an entity. */
export const spikeKeyOf = (entity: any, splitPlayersByClass = false): string => {
    const account = String(entity?.account || entity?.character || 'Unknown');
    const profession = String(getEntityProfession(entity) || 'Unknown');
    return splitPlayersByClass && profession !== 'Unknown' ? `${account}::${profession}` : account;
};

/** The spike-damage data recomputed from raw logs (the `spikeDamageData` fallback). */
export const deriveSpikeDamageFromLogs = (derivationLogs: any[], getDetails: (log: any) => any) =>
    computeSpikeDamageData(
        derivationLogs
            .map((log) => ({ ...log, details: getDetails(log) }))
            .filter((log) => hasNativeSquad(log.details)),
    );

/** One fight's spike value for one player, recomputed (a solo aggregator run). */
const spikeValueFor = (log: any, details: any, key: string): SpikeDamageFightValue | null => {
    if (!hasNativeSquad(details)) return null;
    const acc = createSpikeDamageAccumulator();
    ingestLogSpikeDamage({ ...log, details }, acc);
    return finalizeSpikeDamage(acc).fights[0]?.values?.[key] ?? null;
};

/**
 * The selected player's down and death start times (fight ms) and the replay
 * offset hints the drill-down tries when placing them: the entity's own
 * `blocks.replay.by_entity[id]` row (EI's `combatReplayData`), and the
 * earliest `start_ms` across the roster's rows.
 */
export const spikeDrilldownReplay = (
    details: any, key: string,
): { downMsRaw: number[]; deathMsRaw: number[]; replayOffsetHints: number[] } => {
    const byEntity = details?.native?.blocks?.replay?.by_entity ?? {};
    const entity = squadEntities(details?.native ?? {}).find((e) => spikeKeyOf(e) === key || spikeKeyOf(e, true) === key);
    const row = entity ? byEntity[String(entity.id)] : null;
    const starts = (intervals: unknown) => (Array.isArray(intervals) ? intervals : [])
        .filter((iv: any) => Array.isArray(iv) && Number.isFinite(Number(iv[0])) && Number(iv[0]) >= 0)
        .map((iv: any) => Number(iv[0]));
    const ownStart = Number(row?.start_ms);
    const minGlobal = Object.values<any>(byEntity)
        .map((r) => Number(r?.start_ms))
        .filter((v) => Number.isFinite(v) && v >= 0)
        .reduce((min, v) => Math.min(min, v), Number.POSITIVE_INFINITY);
    const replayOffsetHints = [
        0,
        Number(details?.logStartOffset || 0),
        ...(Number.isFinite(ownStart) && ownStart >= 0 ? [ownStart] : []),
        Number.isFinite(minGlobal) ? minGlobal : 0,
    ].filter((value) => Number.isFinite(value) && value >= 0);
    return { downMsRaw: starts(row?.down), deathMsRaw: starts(row?.dead), replayOffsetHints };
};

/** The 5 s buckets for the drill-down when the fight entry carries none. `null` when the player is not in the fight. */
export const spikeDrilldownBuckets = (
    log: any, details: any, key: string, spikeDamageBasis: string,
): Array<{ label: string; value: number }> | null => {
    const value = spikeValueFor(log, details, key);
    if (!value) return null;
    const buckets = spikeDamageBasis === 'downContribution' ? value.buckets5sDown : value.buckets5s;
    return buckets.map((bucket, index) => ({ label: `${index * 5}s-${index * 5 + 5}s`, value: Number(bucket || 0) }));
};

/** One player's per-skill rows in one fight (top 30 by damage) when the fight entry carries none. */
export const spikeSkillRows = (log: any, details: any, key: string) =>
    (spikeValueFor(log, details, key)?.skillRows ?? [])
        .filter((row) => Number(row?.damage || 0) > 0 || Number(row?.downContribution || 0) > 0)
        .sort((a, b) => Number(b.damage || 0) - Number(a.damage || 0))
        .slice(0, 30);

/** One enemy class's per-skill rows in one fight (top 30 by damage) when the fight entry carries none. */
export const incomingStrikeSkillRows = (log: any, details: any, professionKey: string) => {
    if (!details?.native) return [];
    const acc = createIncomingStrikeDamageAccumulator();
    ingestLogIncomingStrikeDamage({ ...log, details }, acc);
    const value: any = finalizeIncomingStrikeDamage(acc).fights[0]?.values?.[professionKey];
    return (Array.isArray(value?.skillRows) ? value.skillRows : [])
        .filter((row: any) => Number(row?.damage || 0) > 0)
        .sort((a: any, b: any) => Number(b.damage || 0) - Number(a.damage || 0))
        .slice(0, 30);
};
