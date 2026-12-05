# One fight, many recorders: design

## Why

When several squad members record the same fight, or one person multiboxes
two accounts on one PC, AxiBridge gets one log per recorder. Each is counted,
uploaded and posted as its own fight, so squad totals, fight counts and
Discord posts double up. #79 already counts an arcdps log and axidps's copy
of the same fight once, but only when both come from the same recorder.

## Goals

- Logs of the same fight from different recorders count once, whether each
  came from arcdps, axidps or a mix.
- Works with today's logs: no new data needed from axidps or arcdps.
- Never merges two different fights. Counting a fight twice is the lesser
  error; losing a fight is the worse one.

## Non-goals

- Merging several points of view into one richer fight (Phase 3's "later"
  item, in axilog).
- Remembering claims across AxiBridge restarts (the existing known limit).
- Choosing which recorder's copy is "best". The first copy claimed is kept,
  as in #79, and axidps copies still go first on live watching.

## Approaches

1. **Derive it in AxiBridge (chosen).** Two logs are one fight when they are
   in the same place, started within 15 s, and each recorder is a player in
   the other's log. All of it is in the EVTC head AxiBridge already reads.
   Works for arcdps-only squads and mixed ones.
2. **Agree a fight id over the axidps relay.** Exact, but only when every
   recorder runs axidps, and it needs changes in axidps, the relay and
   AxiBridge. Arcdps-only recorders would still double count.
3. **Match on roster overlap alone.** Same map, close starts, and most of
   the squad in common. Needs a threshold that is hard to get right for
   small fights and splits; the mutual-recorder rule is simpler and stricter.

## Design

- `FightIdentity` gains `players`: the account names of every player agent in
  the log's agent table (agents whose name has an account part). Read in the
  same head pass; no extra I/O.
- `sameFight` keeps the place and start rules (same map, boss id when a map
  id is missing; `LOG_START`s at most 15 s apart).
- Same recorder: unchanged, only an arcdps/axidps pair matches.
- Different recorders: any pair of loggers matches when each recorder's
  account is in the other log's `players` (case-insensitive). Both recorders
  must be known.
- The skipped copy's row says "Same fight as <file>, skipped so it is only
  counted once.", as today.

## Left to the builder

- Tests for the reader (`players` read, characters without an account left
  out) and for `FightDedupe` (cross-recorder match, one-sided presence does
  not match, two arcdps logs from different recorders now can match).
