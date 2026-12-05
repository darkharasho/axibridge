// Single import point for the fixture used by Commander metric tests.
// Update FIXTURE_FILENAME if the chosen fixture is removed.
//
// Read at runtime rather than `import`ed: a static import hands `tsc --noEmit`
// a ~38 MB structural literal to infer, which alone is enough to push
// `npm run typecheck` past its 8 GB heap.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { shimmedOracleFixture } from '../../test/shimmedOracle';

export const FIXTURE_FILENAME = '20260128-190427.json';
export const commanderTestFixture = JSON.parse(
    readFileSync(resolve(process.cwd(), `test-fixtures/boon/${FIXTURE_FILENAME}`), 'utf8'),
) as import('../dpsReportTypes').DPSReportJSON;

/**
 * Unit 11c: the Commander metrics read the native report, which the EI-only
 * JSON above does not carry. Their invariant tests run on the committed
 * fixture parsed by axilog (EI + native, shimmed), as the app holds it.
 */
export const commanderNativeFixture = (): import('../dpsReportTypes').DPSReportJSON =>
    // The parse runs on first call only (shimmedOracleFixture caches it).
    shimmedOracleFixture().ei;
