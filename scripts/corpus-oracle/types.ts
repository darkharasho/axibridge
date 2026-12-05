/**
 * Shapes shared by the corpus oracle runner and its check registry.
 *
 * A check is a named, pure function from one parsed fight to a list of rows.
 * Each row is one EI value set against the native value the app now reads in
 * its place. The runner owns comparison, tolerance, aggregation and output;
 * a check only says which two numbers are supposed to agree.
 *
 * PRIVACY: row `key`s go into the console and the JSON report. They must
 * never carry account, character or guild names. Use `ctx.anon(entity)` (an
 * entity-id tag like `m12`), skill/buff ids, condition names or field names.
 * A row whose VALUES can hold a name (identity keys) sets `redact: true`, so
 * only "match"/"differ" is reported.
 */

export type RowValue = number | string | boolean | null | undefined;

export interface Tolerance {
    /** Absolute slack for numeric rows. */
    abs?: number;
    /** Relative slack for numeric rows, as a fraction of max(|ei|, |native|). */
    rel?: number;
}

export interface Row {
    /** Anonymous row key: `m12`, `m12/s9168`, `Burning`, `fight`. */
    key: string;
    /** What is compared, e.g. `damage`, `uptime`, `generation.squad`. */
    field: string;
    ei: RowValue;
    native: RowValue;
    /**
     * `eq` (default): equal within tolerance. `gte`/`lte`: native must be
     * >= / <= EI (for documented one-sided rulings, e.g. the npc ruling).
     */
    cmp?: 'eq' | 'gte' | 'lte';
    /** Row-level tolerance; overrides the check's. */
    tol?: Tolerance;
    /** Values may contain names: never print them. */
    redact?: boolean;
}

export interface Join {
    /** Native squad entity. */
    entity: any;
    /** The EI `players[]` row with `instanceID === entity.instid`, if any. */
    player: any | null;
}

export interface FightContext {
    /** 1-based corpus index. The only fight identifier ever printed. */
    index: number;
    /**
     * The details object exactly as the app holds it after a parse: EI-shaped
     * output from axilog, `details.native` carry set attached, EI compat shims
     * applied (AxilogManager.parseLog's order).
     */
    details: any;
    /** `details` without `native`: what an EI-only reader sees. */
    eiOnly: any;
    /** `details.native`. */
    native: any;
    /** Native squad entities joined to EI players by instid <-> instanceID. */
    joins: Join[];
    /** Anonymous tag for a native entity: `m<id>`. */
    anon: (entity: any) => string;
}

export interface Check {
    /** Unique dotted name, e.g. `damage.perTargetSkill`. Printed in tables. */
    name: string;
    /** Migration unit the check covers, e.g. `4`, `6`, `#90`. */
    unit: string;
    /** One line on what is compared and against what. */
    description: string;
    /**
     * Set when mismatches are EXPECTED and already explained (e.g. a `.raw`
     * twin that measures a known EI quirk). Printed under the results table.
     */
    note?: string;
    /** Default numeric tolerance for every row (exact if omitted). */
    tol?: Tolerance;
    /** Synchronous, or a Promise for checks that must await (unit 10's embed capture). */
    run: (ctx: FightContext) => Row[] | Promise<Row[]>;
}
