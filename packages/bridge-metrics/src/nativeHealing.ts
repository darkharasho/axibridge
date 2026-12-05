/**
 * The only reader that knows `blocks.healing`.
 *
 * EI's `outgoingHealingAllies`/`outgoingBarrierAllies` are positional over
 * every friendly player and include self-healing; native's equivalent is
 * `detail.by_ally`, keyed by ally id with the healer at its own id. The
 * row-level scalars (`outgoing_total`, `outgoing_allies`, `barrier_out`)
 * measure something else and match EI's allies sums on 23/37, 18/37 and
 * 36/37 players respectively — do not swap them in.
 *
 * `null` = not measured: `coverage.healing` is `unsupported` on a log
 * recorded without the arcdps healing addon, and the block is omitted.
 */
export interface NativeAllyOutput { healing: number; barrier: number }
export interface NativeAmountRow { skillId: number; total: number; hits: number }

const healingOf = (details: any): any => details?.native?.blocks?.healing ?? null;
const rowOf = (details: any, entityId: number): any => healingOf(details)?.by_entity?.[String(entityId)] ?? null;

export const hasHealingBlock = (details: any): boolean => Boolean(healingOf(details)?.by_entity);

export const getEntityAllyOutput = (details: any, entityId: number): NativeAllyOutput | null => {
    if (!hasHealingBlock(details)) return null;
    const row = rowOf(details, entityId);
    if (!row) return { healing: 0, barrier: 0 };
    const byAlly = row.detail?.by_ally;
    if (!byAlly) return null;
    let healing = 0;
    let barrier = 0;
    for (const v of Object.values<any>(byAlly)) {
        healing += Number(v?.healing ?? 0);
        barrier += Number(v?.barrier ?? 0);
    }
    return { healing, barrier };
};

export const getEntityBarrierOut = (details: any, entityId: number): number =>
    Number(rowOf(details, entityId)?.barrier_out ?? 0);

export const getEntityHealingSkillRows = (details: any, entityId: number): NativeAmountRow[] =>
    Object.entries<any>(rowOf(details, entityId)?.detail?.by_skill ?? {}).map(([id, v]) => ({
        skillId: Number(id),
        total: Number(v?.total ?? 0),
        hits: Number(v?.hits ?? 0),
    }));
