/**
 * The native parse behind every details object: axilog's native report,
 * sliced to the carry set and attached as `details.native`. Step N: AxiBridge
 * no longer asks axilog for the EI-shaped document. Every reader reads
 * `details.native` (the corpus oracle's `stepN.*` checks show the whole stats
 * aggregation, dashboard, manifest and gates identical on all 184 real fights
 * with native alone), and the header facts the log lists read (`fightName`,
 * `durationMS`, `success`, times) are projected from the native encounter by
 * `applyNativeHeaderFacts`. Skipping the EI render is most of the parse time.
 *
 * Shared by the parse worker and the in-process fallback so the two cannot
 * drift apart.
 *
 * ## One call when the binding can
 *
 * axilog's `parse` (added after 1.18.0) does one decode and one analysis,
 * renders only the requested outputs, and projects `native` onto the block
 * paths the carry set reads, so the rest of `blocks` is never serialized or
 * turned into JS objects. An older binding has no `parse` and gets
 * `parseFile`, whose whole document `buildNativeCarrySet` then slices.
 *
 * ## Raw output
 *
 * `parse` is asked for `raw` output, compact JSON bytes, which are then
 * `JSON.parse`d here. That is faster than letting the addon build the JS
 * objects, both in the worker and when posting the details to the main thread
 * (N-API makes every number a heap double where `JSON.parse` makes small
 * integers Smis). The objects compare equal either way.
 *
 * ## The EI document is the last resort
 *
 * When the native parse fails, `parseFileEi` still runs, so a log only EI can
 * read yields EI-shaped details without `native`, as an imported EI JSON file
 * does, and is read through the EI fallbacks. A log neither can read fails.
 */

import { buildNativeCarrySet, CARRIED_BLOCK_PATHS } from './nativeCarrySet';
import type { AxilogParseOptions } from './axilogParser';

/** What `parse` takes on top of {@link AxilogParseOptions}. */
interface ParseCallOptions extends AxilogParseOptions {
    outputs: Array<'native' | 'ei'>;
    blocks: string[];
    raw: boolean;
}

/** The slice of `@axiapps/axilog` the details parse uses. */
export interface AxilogDetailsBinding {
    /** EI-shaped parse: only the last-resort fallback now. */
    parseFileEi: (path: string, opts?: AxilogParseOptions) => any;
    /** Native `ReportV1` parse. Optional so existing test doubles stay valid. */
    parseFile?: (path: string, opts?: AxilogParseOptions) => unknown;
    /**
     * One-analysis parse; absent before the axilog release that added it.
     * With `raw: true` each output is a `Buffer` of JSON.
     */
    parse?: (path: string, opts: ParseCallOptions) => { native?: unknown; ei?: unknown };
}

export interface DetailsParseResult {
    details: any;
    /** Set when the native parse failed and the details are EI-shaped. */
    nativeError: string | null;
    /** Set when `parse` threw and `parseFile` ran instead. */
    singleParseError: string | null;
}

/** A raw output's JSON bytes as objects. Anything else passes through. */
const decodeRaw = (output: unknown): unknown =>
    Buffer.isBuffer(output) ? JSON.parse(output.toString('utf8')) : output;

const nativeDetails = (report: unknown): { native: any } => {
    const carry = buildNativeCarrySet(report);
    if (!carry) throw new Error('axilog returned no native report');
    return { native: carry };
};

/** `parseFile`, else the EI document without `native`. */
const parseFallback = (binding: AxilogDetailsBinding, logPath: string, options: AxilogParseOptions) => {
    let nativeError: string | null = null;
    if (typeof binding.parseFile === 'function') {
        try {
            return { details: nativeDetails(binding.parseFile(logPath, options)), nativeError };
        } catch (err) {
            nativeError = String(err);
        }
    } else {
        nativeError = 'axilog binding has no native parse';
    }
    return { details: binding.parseFileEi(logPath, options) as any, nativeError };
};

export const parseDetailsWithNative = (
    binding: AxilogDetailsBinding,
    logPath: string,
    options: AxilogParseOptions,
): DetailsParseResult => {
    let singleParseError: string | null = null;
    if (typeof binding.parse === 'function') {
        try {
            const result = binding.parse(logPath, {
                ...options,
                outputs: ['native'],
                blocks: [...CARRIED_BLOCK_PATHS],
                raw: true,
            });
            return { details: nativeDetails(decodeRaw(result?.native)), nativeError: null, singleParseError: null };
        } catch (err) {
            singleParseError = String(err);
        }
    }
    return { ...parseFallback(binding, logPath, options), singleParseError };
};
