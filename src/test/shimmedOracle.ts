/**
 * The oracle pair with the EI half run through `applyEiCompatShims`, which is
 * what the app actually displays from: variant labels baked into `skillMap`
 * names and every `skillMap`/`buffMap` icon backfilled. Raw `parseFileEi`
 * carries 0/515 icons and unlabelled names, so comparing against it would
 * allowlist differences no user ever saw.
 *
 * Both halves come from the one shimmed object, so the skill-name cache's
 * writes into `native.catalogs` (it learns into both maps) are seen by both
 * sides.
 */
import { oracleFixture, FIXTURE_PATH } from './axilogOracle';
import { applyEiCompatShims } from '../main/axilogParser';
import { resetSkillNameCache } from '../main/skillNameCache';

let cached: { ei: any; native: any } | null = null;

export const shimmedOracleFixture = (): { ei: any; native: any } => {
    if (cached) return cached;
    const { ei, native } = oracleFixture();
    resetSkillNameCache();
    const shimmed = structuredClone(ei);
    shimmed.native = structuredClone(native);
    applyEiCompatShims(shimmed, FIXTURE_PATH);
    cached = { ei: shimmed, native: shimmed.native };
    return cached;
};
