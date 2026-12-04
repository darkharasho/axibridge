/** Version of the durable (IndexedDB) details entries and their manifest.
 *  Bump it when what is stored changes shape; older entries are then treated as
 *  absent, re-hydrated, and removed by `DetailsCache.sweep`.
 *  3: manifest entries record the parse key and axilog coverage. */
export const DETAILS_CACHE_SCHEMA_VERSION = 3;
