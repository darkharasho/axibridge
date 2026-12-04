# Release Notes

Version v3.25.3 — December 3, 2026

## No more freeze after a crash
- If AxiBridge crashed with a big session open, the restarted window could hang for minutes while it reloaded every fight at once. Restored fights now load from the local cache instead, so the app comes back right away.

## Lower memory use
- Big WvW logs take a lot less memory now. A 45 MB log with 150+ enemies used to take about 169 MB once loaded; it's now about 77 MB. That headroom is what was running out before the crashes above.
- Fights you've already parsed get the same trim when they're read back from the cache.

## Fixes
- Fixed the replay's target focus always pointing at the same enemy. It now follows who each player was actually hitting.
