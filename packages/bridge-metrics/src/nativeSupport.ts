/**
 * The only reader that knows `blocks.cc.by_entity`, `blocks.defenses`,
 * `blocks.support` and the strip half of `blocks.contribution`.
 *
 * Durations are ms everywhere here. Elite Insights reports both
 * `boonStripsTime` fields in SECONDS (EI === native / 1000 exactly on the
 * reference fixture), and the EI-era consumers fed them to code expecting ms.
 *
 * `null` means "this block is not here" (not computed, or not carried);
 * a zero row means "the block is here and this entity did nothing".
 */
export interface NativeCountDuration { count: number; durationMs: number }

const ZERO: NativeCountDuration = { count: 0, durationMs: 0 };
const nativeOf = (details: any): any => details?.native ?? null;

const rowOf = (details: any, block: string, entityId: number): any | null | undefined => {
    const byEntity = nativeOf(details)?.blocks?.[block]?.by_entity;
    if (!byEntity || typeof byEntity !== 'object') return undefined;
    return byEntity[String(entityId)] ?? null;
};

const pair = (row: any | null | undefined, count: (r: any) => unknown, ms: (r: any) => unknown): NativeCountDuration | null => {
    if (row === undefined) return null;
    if (row === null) return { ...ZERO };
    return { count: Number(count(row) ?? 0), durationMs: Number(ms(row) ?? 0) };
};

export const getEntityCcApplied = (details: any, entityId: number) =>
    pair(rowOf(details, 'cc', entityId), (r) => r.applied_total, (r) => r.applied_duration_ms);

export const getEntityCcReceived = (details: any, entityId: number) =>
    pair(rowOf(details, 'defenses', entityId), (r) => r.received_cc_count, (r) => r.received_cc_duration_ms);

export const getEntityStripsTaken = (details: any, entityId: number) =>
    pair(rowOf(details, 'defenses', entityId), (r) => r.boon_strips_taken, (r) => r.boon_strips_taken_duration_ms);

export const getEntityStrips = (details: any, entityId: number) =>
    pair(rowOf(details, 'support', entityId), (r) => r.strips, (r) => r.strips_duration_ms);

export const getEntityStripDownContribution = (details: any, entityId: number) =>
    pair(
        rowOf(details, 'contribution', entityId),
        (r) => r.downs_contribution?.strips,
        (r) => r.downs_contribution?.strips_duration_ms,
    );

export const getEntityBarrierAbsorbed = (details: any, entityId: number): number =>
    Number(rowOf(details, 'defenses', entityId)?.barrier_damage ?? 0);
