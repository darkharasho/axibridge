# Release Notes

Version v3.38.0 — December 30, 2026

## Above 90% Health
- New table under Offense showing how much each squadmate gets done while above 90% health: hits, damage, the share of their total for each, and how much of the fight they spent up there. Handy for judging runes, relics and traits that only work while you're healthy.
- Uptime leaves out time spent downed, dead or disconnected, so a death doesn't drag the number down.
- It goes by the player's own health, not the target's, and doesn't include pet or minion hits.

NOTE: Fights you've already parsed are parsed again when they're next loaded, as long as the log file is still there. Web reports you've already published won't have the table's numbers until you publish them again.

Version v3.37.1 — December 28, 2026

## Fixes
- Sigil of Fire hits no longer show up as the engineer's Flame Blast. When an engineer was in the fight, everyone's sigil hits were filed under the engineer skill, so several fights together gave two "Flame Blast" rows with the damage split between them. The sigil now has one row, "Flame Blast (Sigil of Fire)".
- The same goes for other sigils that share a skill's name, such as Sigil of Air (Lightning Strike) and Sigil of Geomancy (Ring of Earth).

NOTE: Fights you've already parsed keep the old rows until you re-parse them.

Version v3.37.0 — December 24, 2026

## Stats
- Cleanses and boon strips done by pets, spirits and other minions now count for the player who owns them, the same as Elite Insights 3.32 and later. A Druid's Frost Spirit and bear add to the Druid's cleanses, so classes with minions show higher cleanse numbers than before.
- A minion cleansing its own owner counts as that player's self-cleanse.

Version v3.36.0 — December 23, 2026

## Rotation
- Rotation now tells a cast the player cancelled apart from one an enemy interrupted. Above a player's track, the single "Interrupted" count is now "Cancelled" (dodged, moved, swapped or cast something else) and "Interrupted by enemies".
- Cancelled casts have an amber border and enemy-interrupted ones a red border, and the legend says which is which. Clicking an interrupted cast names the enemy skill that stopped it, for example "Interrupted by Full Counter".
- Fights parsed by an older AxiBridge keep the single "Interrupted" count, since those logs can't say who cut a cast short.
- Older `.zevtc` logs from arcdps and AxiDPS still work the same way.

Version v3.35.0 — December 5, 2026

## Fixes
- New AxiDPS fights show up again when AxiBridge watches AxiDPS's log folder (`Guild Wars 2\axidps\logs`). AxiDPS 1.2.2 to 1.2.6 saved the fight log in arcdps's folder and only the `.axlog` in its own, so AxiBridge never saw the fight. It now also watches arcdps's folder next to it for AxiDPS's logs, and leaves arcdps's own logs there alone.
- Ready for AxiDPS 1.2.7, which keeps everything in `axidps\logs`: fight logs in its `zevtc` folder and `.axlog` files in its `axlog` folder. Point AxiBridge at `axidps\logs` and it finds both.
- Older `.zevtc` logs from arcdps and AxiDPS still work the same way.

Version v3.34.0 — December 5, 2026

## Fixes
- AxiBridge now remembers duplicate copies of a fight after a restart. If arcdps and axidps both record the same fight, or a squadmate's log of it arrives later, it is still counted once. Entries older than 30 days are dropped.
- Older `.zevtc` logs from arcdps and axidps still work the same way.

Version v3.33.0 — December 5, 2026

## Fixes
- "Allies Revived" now counts real revives: downed squad members picked back up by another player, by hand or with a revive skill. It used to show 0 in nearly every fight.
- Discord "Distance to Tag" leaves the commander out, since the commander's distance to themselves is always 0.
- Enemy teams the game gives no colour are now shown as separate teams on Discord and the log card, the way Elite Insights splits them, instead of one combined summary. When there are several, Discord numbers them ("Unknown 1", "Unknown 2").
- Older `.zevtc` logs from arcdps and axidps still work the same way.

Version v3.32.0 — December 5, 2026

## Faster parsing
- AxiBridge now asks axilog only for its own output and no longer builds an Elite Insights-style copy of every fight. Parsing took about 40% less time across 184 test fights, and every stat came out the same.
- Older `.zevtc` logs from arcdps and axidps, `.axlog` files and the fights you already have saved work the same way. Elite Insights JSON you import still works.

## Fixes
- Commander kills now match Elite Insights. An enemy that died and then left the map, or died just before the log ended, was sometimes not counted as a kill.
- Deaths followed by the player leaving the map, or by the end of the log, now count. Across 184 test fights, 118 deaths in 54 fights were missing before. Time spent dead no longer counts as active time.

Version v3.31.0 — December 5, 2026

## Everything reads axilog's output now
- Discord posts, the log card, the web report, revives, the Commander view, the replay map and the fight charts now read axilog's own output instead of the Elite Insights format. Numbers match across 184 real fights, apart from the changes below.
- Older `.zevtc` logs from arcdps and axidps still work the same way.

## Commander view and replay map
- Enemy classes in the Commander view show the real class instead of one big "Unknown" bar.
- Allies without an account (pugs) now show boons, casts, health and damage taken on the replay map.

## Fixes
- The recorder is no longer marked "partial" in Healing when they healed nobody.
- Skill damage hit counts in target mode were double-counting most skills. They now show the real number of hits.
- Older saved fights that are missing a spike damage or incoming damage drill-down now show the same numbers as the main chart.

## Smaller changes
- Stability on Discord posts and the log card can move by one in the last digit, and players tied in a top list are now listed by name.
- Enemies with no team colour are grouped into one "unknown" team.
- A log with no axilog data, like EI JSON from dps.report, shows as a summary-only fight and gets the simple "Log Uploaded" Discord post.

Version v3.30.0 — December 4, 2026

## Fixes to fight stats
- All Damage, Spike Damage and the per-target skill breakdowns count only hits on enemy players again. Since v3.0.0 they had also counted hits on guards, siege and other NPCs.
- A WvW fight with no enemy players in it (a short scrap with guards or siege) no longer counts NPC hits as player damage.
- Allies outside your squad that WvW shows only by their rank title are no longer merged into one person, so ally counts are right again.
- Special buffs are no longer credited to squad members who were never active in the fight.
- The APM "no auto" and "no procs" columns now really leave out auto-attacks. Raw APM is unchanged.
- Incoming strip time under the "duration" and "tiered" disruption methods was read in the wrong unit and is fixed. The default "count" method was not affected.

## Faster reopening
- Reopening fights you've already imported uses their saved stats again. A bulk import was saving only a few of them, so reopening 184 fights took about 17 seconds; it now takes under 3.

## Smaller changes
- Defense, support, healing, rotation and skill stats are now read from axilog's own output instead of the Elite Insights format. Numbers match EI's across 184 real fights, apart from the fixes above.
- Heal effectiveness now shows skill icons. A few same-name skills may show a different icon than before, and a skill with no icon of its own shows the generic one.
- An axidps log in arcdps's folder is paired with its `.axlog` in axidps's folder.
- Fights cached by an earlier version are parsed again once, so the fixes above apply to them.

Version v3.29.0 — December 4, 2026

## One fight, many recorders
- When several squad members record the same fight, or you multibox, AxiBridge now counts, uploads and posts it once. The first copy is kept and the others are skipped with "Same fight as <file>, skipped so it is only counted once."
- Two logs count as the same fight when they're on the same map, start within 15 seconds, and each recorder is a player in the other's log. This works for arcdps logs, axidps logs and a mix of both.

## Fixes
- Fixed stab performance counting ranger pet spawns as deaths. It now counts real deaths, the same ones the tag distance and spike damage charts use.
- Obsidian Sanctum and Armistice Bastion fights are now named after their map instead of "World vs World".
- The strip-down time in down contribution now fills in for newly parsed fights. Fights already in the cache keep a blank column until they're parsed again.

Version v3.28.0 — December 4, 2026

## Exact hand-revive credit
- Hand revives now go to the player who was actually channelling on the downed player, read from the revive channels axilog reports. Before, anyone channelling nearby when someone stood up could get the credit.
- When several players revive the same person, the one who channelled longest gets the revive and the others get assists.
- Logs recorded before arcdps's May 2026 change don't have channel targets, so they keep the old attribution.

Version v3.27.0 — December 4, 2026

## axidps's own log folder
- AxiBridge now also watches axidps's log folder, `Documents\Guild Wars 2\axidps\logs`, so fights from axidps 1.2.0-rc.4 and later are picked up without changing your settings.
- Each fight is counted once, even when both arcdps and axidps saved a log of it. AxiBridge uses axidps's copy, which loads faster.

## Commander from the squad roster
- When nobody in a fight has the commander tag, AxiBridge now names the squad member who held the commander role longest, read from the squad roster axidps 1.2.0-rc.4 and later save with each fight. A tagged commander still wins, and logs without a roster work as before.

Version v3.26.0 — December 4, 2026

## Faster imports
- Bulk imports parse several logs at once, one per spare CPU core, instead of one at a time. A 184-fight import went from about 2.5 minutes to under 40 seconds with six parse workers.
- Each log is parsed once instead of twice, which cuts parse time by about 40%.
- Fights recorded with axidps 1.2.0 or later load about 4 to 5 times faster: AxiBridge reads the results axidps already saved next to each fight instead of parsing the log again. Older logs and logs from other tools still work as before.
- axidps logs are picked up as soon as they're saved, without the 2-second wait.

## Faster reopening
- Reopening a set of fights you've already imported reuses each fight's saved stats instead of rebuilding them from scratch.
- Parsed fights stay cached until the parser changes, instead of expiring after 24 hours, so yesterday's logs don't get parsed again.
- The cache is about 6.5 times smaller on disk and capped at 1 GB, dropping the least recently used fights first.

Version v3.25.3 — December 3, 2026

## No more freeze after a crash
- If AxiBridge crashed with a big session open, the restarted window could hang for minutes while it reloaded every fight at once. Restored fights now load from the local cache instead, so the app comes back right away.

## Lower memory use
- Big WvW logs take a lot less memory now. A 45 MB log with 150+ enemies used to take about 169 MB once loaded; it's now about 77 MB. That headroom is what was running out before the crashes above.
- Fights you've already parsed get the same trim when they're read back from the cache.

## Fixes
- Fixed the replay's target focus always pointing at the same enemy. It now follows who each player was actually hitting.
