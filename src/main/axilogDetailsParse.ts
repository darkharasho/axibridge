/**
 * The native parse behind every details object: the EI-shaped document with
 * the native carry set attached as `details.native`.
 *
 * Shared by the parse worker and the in-process fallback so the two cannot
 * drift apart.
 *
 * ## One parse when the binding can, two when it cannot
 *
 * axilog's `parse` (added after 1.18.0) does one decode and one analysis and
 * renders both documents from it: `ei` equals `parseFileEi` and `native` equals
 * `parseFile` for the same options. It also projects `native` onto the block
 * paths the carry set reads, so the rest of `blocks` is never serialized or
 * turned into JS objects. `parseFileEi` followed by `parseFile` pays for the
 * decode and the analysis twice and materialises the whole native document
 * only for `buildNativeCarrySet` to keep a slice of it.
 *
 * An older binding has no `parse`, and gets the two calls exactly as before.
 *
 * ## Raw output
 *
 * `parse` is asked for `raw` output, compact JSON bytes, which are then
 * `JSON.parse`d here. That beats letting the addon build the JS objects on
 * two counts, measured on the parse worker (median of 7, see the commit that
 * added this): the worker parse is another ~10-15% faster, and posting the
 * details to the main thread costs about half, on both sides of
 * `postMessage` (on a 12 MB log, ~325 ms from the post to the main thread's
 * handler instead of ~660 ms). Most likely because N-API makes every number a
 * heap double where `JSON.parse` makes small integers Smis, which the
 * structured clone then copies as such. The objects compare equal either way.
 *
 * Both routes produce the same details for the same axilog version, so the
 * details cache key (which includes the axilog version) does not need to know
 * which one ran. `axilogDetailsParse.equivalence.test.ts` checks that on real
 * logs.
 *
 * ## A native failure never fails the parse
 *
 * With two calls a native failure only costs `details.native`. One call cannot
 * fail half-way, so when `parse` throws the two calls run instead: a log that
 * EI cannot parse still fails, and a log that only native cannot parse still
 * yields EI details without `native`, exactly as before.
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
    /** Set when the native half failed; the EI half is still good. */
    nativeError: string | null;
    /** Set when `parse` threw and the two-call parse ran instead. */
    singleParseError: string | null;
}

const parseTwice = (binding: AxilogDetailsBinding, logPath: string, options: AxilogParseOptions) => {
    const details = binding.parseFileEi(logPath, options) as any;
    let nativeError: string | null = null;
    if (typeof binding.parseFile === 'function') {
        try {
            const carry = buildNativeCarrySet(binding.parseFile(logPath, options));
            if (carry) details.native = carry;
        } catch (err) {
            nativeError = String(err);
        }
    }
    return { details, nativeError };
};

/** A raw output's JSON bytes as objects. Anything else passes through. */
const decodeRaw = (output: unknown): unknown =>
    Buffer.isBuffer(output) ? JSON.parse(output.toString('utf8')) : output;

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
                outputs: ['ei', 'native'],
                blocks: [...CARRIED_BLOCK_PATHS],
                raw: true,
            });
            const details = decodeRaw(result?.ei) as any;
            if (!details || typeof details !== 'object') throw new Error('parse returned no ei output');
            const carry = buildNativeCarrySet(decodeRaw(result.native));
            if (carry) details.native = carry;
            return { details, nativeError: null, singleParseError: null };
        } catch (err) {
            singleParseError = String(err);
        }
    }
    return { ...parseTwice(binding, logPath, options), singleParseError };
};
