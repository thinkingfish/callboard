---
status: open
opened: 2026-12-03
updated: 2026-12-03
---

# End-to-end tests run Callboard's commands in process

## Goal

Make the end-to-end tests fast enough that the test queue stops holding
every task's author and reviewer. On 2026-12-03 the lead found twelve full
runs queued, about two hours of waiting, and the developer made every speed
fix to the test runs the first priority.

## Decision Criteria

Written before the change, from the lead's measurement of main on
2026-12-03 (a full run at end-to-end concurrency 2):

- The end-to-end tests' summed duration (2,382 s measured) at least halves.
- A full `npm run check` at default concurrency takes well under its
  current ~10 minutes, measured on this machine.
- No test's assertions weaken; the suite still fails on a leftover
  directory, tmux session, or server; the simulator's seeds still pass.

If the measurement puts the time somewhere other than starting
`bin/callboard` (tmux, fake agents, fixed waits), the fix goes there.

## Scope

`test/helpers.ts` and the test runner's helpers, the CLI's entry for a call
in process, and the module-level state that would carry one test's home
into another's call. Not the fake agent's own hooks, which are a separate
process by design (a harness runs `callboard hook`).

## Evidence

(measurement pending)

## Design and Implementation

(pending)

## Outcome

Open.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
