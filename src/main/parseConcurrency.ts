import os from 'node:os';
import { BULK_PROCESS_CONCURRENCY } from '../shared/constants';

export const PARSE_CONCURRENCY_MAX = 6;
export const PARSE_WORKERS_ENV = 'AXIBRIDGE_PARSE_WORKERS';
const PARSE_OVERRIDE_MAX = 16;

export function defaultParseConcurrency(availableParallelism: number): number {
    if (!Number.isFinite(availableParallelism)) return 1;
    return Math.max(1, Math.min(availableParallelism - 2, PARSE_CONCURRENCY_MAX));
}

export function resolveParseConcurrency(
    env: Record<string, string | undefined> = process.env,
    availableParallelism: number = os.availableParallelism()
): number {
    const raw = env[PARSE_WORKERS_ENV]?.trim();
    if (raw && /^\d+$/.test(raw)) {
        return Math.max(1, Math.min(parseInt(raw, 10), PARSE_OVERRIDE_MAX));
    }
    return defaultParseConcurrency(availableParallelism);
}

export function bulkProcessConcurrency(parseConcurrency: number): number {
    return Math.max(BULK_PROCESS_CONCURRENCY, parseConcurrency);
}
