---
status: shipped
opened: 2026-11-29
updated: 2026-11-29
prs: [26]
---

# One clock that tests advance instead of waiting for Callboard's timers

## Goal

End-to-end tests waited in real time for Callboard's own timers: close's
grace period, idle detection, delegation staleness, the watcher-health
limit, the sweep interval, PR polling, and launch confirmation. Under load
those waits stretch, and tests built on them timed out. Give Callboard one
clock that a test can move forward for every Callboard process at once,
and convert the tests that only wait for a Callboard timer. This is
Callboard task `callboard.29`, the first of the test fixes the developer
split into separate tasks on 2026-11-29 ("mock time where it really is
time"). Tests that wait for real processes (tmux, fake agents) are the
next task. Lifecycle mode: single-PR.

## Decision Criteria

From the task brief, written before the work:

1. One clock, `src/clock.ts`, with `nowMs()` and `nowIso()`. Every time
   decision in `src/` goes through it; a test fails if `src/` gains a
   direct `Date.now()` or `new Date()`.
2. With `CALLBOARD_TEST_CLOCK=<path>`, `nowMs()` is the real clock plus the
   offset in milliseconds in that file, read on every call, for the CLI,
   the watcher, the console, and hooks alike. Tests get `advance(e, ms)`.
   Without the variable, behavior is exactly as before.
3. Where Callboard waits for a period, the wait polls `nowMs()` in short
   real steps, so an advance ends it at once.
4. Convert the tests that only wait for a Callboard timer.
5. `CALLBOARD_TEST_CLOCK` never affects a real home: it is ignored, with a
   warning, unless `CALLBOARD_HOME` is inside the test temp root.

Done when the close tests and the timer-driven end-to-end tests pass by
advancing the clock, a full run is faster, and those tests pass under a
CPU-heavy background job.

## Scope

In: `src/clock.ts`; every clock read in `src/`; the test clock and its
guard; the launch environment; the helpers `advance`, `clockNow`,
`cbAsync`, `until`, and `closePastGrace` in `test/helpers.ts`; the tests
listed under Evidence. Out: waits on real processes (the fake agent's
`exit-delay`, a busy author's scripted `sleep`, notify commands, tmux
redraws), which the next task takes.

## Design and Implementation

- **The clock.** `src/clock.ts` exports `nowMs()`, `nowIso()`, a blocking
  `sleepSync(ms)`, and an async `sleep(ms)`. `now()` in `src/db.ts`, which
  most of Callboard already used, now returns `nowIso()`. The direct reads
  in `view.ts`, `console.ts`, `close.ts`, `privacy.ts`, `spool.ts`,
  `prwatch.ts`, `engine.ts`, `cli.ts`, `gate.ts`, `board.ts`, and, after
  the rebase onto #20 and #23, `delegate.ts`, go through it. `tmux.ts`
  named its paste buffer with `Date.now()` only to make it unique; it now
  uses random bytes. `test/clock.test.ts` fails on any `Date.now()` or
  argument-less `new Date()` in `src/` outside `src/clock.ts`. Conversions
  of a recorded time (`new Date(iso)`) are allowed. Comparisons of the
  clock with file modification times (`cleanup tests`) also go through it,
  so an advance ages those files too.
- **The test clock.** With `CALLBOARD_TEST_CLOCK` set, every `nowMs()` reads
  the offset file: one small `readFileSync`, so all processes stay in step.
  A missing or unreadable file counts as offset 0. The decision whether to
  honour the variable is made once per environment. It is honoured only
  when `CALLBOARD_HOME` is set and lies inside `CALLBOARD_TEST_TMP` or
  under a `cb-run-*` directory; otherwise Callboard writes one warning to
  stderr and uses the real clock. The `cb-run-*` rule is the one that
  applies in practice: `test/helpers.ts` removes `CALLBOARD_TEST_TMP` from
  the environment of the Callboard under test, so its sweep looks only at
  its own temp directory.
- **Sessions.** `buildLaunch` passes the clock to a session's environment
  when it is in effect, so the hooks the harness runs write spool entries
  on the same clock. Otherwise it removes the variable (`env -u`), so a
  session never inherits one from the tmux server, which another process
  may have started.
- **Waits.** close's grace loop already polled every 200 ms; it now reads
  `nowMs()`, so an advance ends it within one step. `watch` sleeps between
  passes with `sleep()`, and the tick-lock wait with `sleepSync()`. Both
  poll the clock every 50 ms with a test clock, and are plain sleeps
  without one. Real-process waits stay real: the 400 ms and 1200 ms
  pauses after a paste, the notify timeout, and the console's refresh.
- **Test helpers.** `setup` writes `<dir>/clock` and sets the variable
  when the test's directory is under a `cb-run-*` root, that is, under
  `npm test`. Outside it, `advance` throws and names `npm test -- <file>`.
  `closePastGrace` runs a close without blocking, waits until a fake agent
  with `<role>.ignore-exit` has ignored the `/exit` (the fake agent now
  appends a line to `<role>.exits-ignored` for each), and only then
  advances past close-grace. Advancing any earlier could end the wait on
  a session that would have exited.

## Evidence

Tests converted, and what they now do instead of waiting:

| Test | Before | After |
| --- | --- | --- |
| `e2e-close`: close refuses … `--force` kills it | close-grace 2 s, waited twice | close-grace 300 s, advanced twice |
| `e2e-close`: a close leaves alone the tick lock … | close-grace 4 s, waited | 300 s, advanced |
| `e2e-close`: archive `--close-tasks` does not archive … | close-grace 4 s, waited | 300 s, advanced |
| `e2e-close-race`: `close --all` that leaves a session running … | close-grace 4 s, waited twice; "died" times from the real clock | 300 s, advanced twice; times from `clockNow(e)` |
| `e2e-resources`: `[memory]` and `[cleanup]` … | idle-after 0.001 min, `sleep(200)` | default 30 min, advanced 31 min |
| `e2e-resources`: the watcher has stopped … | `last_pass_at` and `requested_at` rewritten in SQLite | advanced 16 min |
| `e2e-resources`: two clients … | `swept_at` cleared in SQLite | advanced 301 s (`SWEEP_EVERY_S` is 300) |
| `e2e-restart`: idle turns | idle-after 0.001 min | default 30 min, advanced 31 min twice |
| `e2e-delegation`: delegate-stale | delegate-stale 0.001 min | default 30 min, advanced 31 min |
| `e2e-prwatch`: a PR closed without merging … | pr-poll 0, `sleep(2100)` past the backoff | pr-poll 60, advanced 61 s |
| `e2e-launch`: lost startup acknowledgment | launch-timeout 3 s, waited | default 60 s, advanced 61 s once the reviewer's screen settles |

The long close-grace matters as much as the advance. At 2 s or 4 s, a
session that does exit could run into the grace on a loaded machine; at
300 s it cannot, and the test that wants the grace to pass advances it.
`cbAsync` in the close tests, and the terminal close in
`e2e-ack-close-all`, now run with the test's whole environment instead of
`process.env` plus `CALLBOARD_HOME`, so they see the clock (and the test's
`TMPDIR` and fake `/proc` files).

Timings, measured on this machine (16 cores), shared with other agents'
test runs throughout, timed from the moment a run had its test slot:

- `e2e-close` and `e2e-close-race` back to back, twice each (load average
  6 to 9; `duration_ms` from `node:test`): `main` 72.5 s and 72.2 s; this
  branch 62.5 s and 64.9 s. Per test: `close --all` 17.6 / 18.4 s → 10.9 /
  11.2 s; the tick-lock test 8.6 → 5.4 / 5.6 s; `archive --close-tasks`
  10.2 / 10.6 → 6.7 / 6.9 s. Measured before the rebase onto #23.
- The six converted files together (`e2e-close`, `e2e-close-race`,
  `e2e-resources`, `e2e-restart`, `e2e-prwatch`, `e2e-launch`), once each
  at load average 9 to 16: `main` 100.6 s, this branch 111.5 s. At that
  load the run-to-run spread is larger than the waits removed; the
  per-test numbers above, at lower load, are the measurement to use.
- Full `npm test`, once each, back to back: this branch passed 227 of 227
  in 258.5 s (load average 10.7 at the end); `main` (f6a4036) took 333.4 s
  with 6 failures (load average 26.0 at the end, from other sessions'
  runs, and timeouts add time). The load differed too much for these two
  runs to show the speedup by themselves; with the close-test numbers
  above, they are consistent with it. Not repeated, to keep load off the
  shared machine.

Under a CPU-heavy background job: 8 busy loops (`sh -c 'while :; do :;
done'`, one per two cores) at `nice -n 19`, each under `timeout 300`,
started only once the run had its slot and its first test result, and
killed by an `EXIT` trap however the script exited. The six converted
files passed, 35 of 35, in 106.6 s (load average 12.6 at the end), after a
fix to one assertion (below).

A first attempt at that measurement was wrong and harmed other sessions: 16
loops at normal priority, started before the run had its slot, so they ran
for minutes while the run waited, and the load average reached 34. Every
other session's test runs failed until the lead asked for them to be
stopped. The settings above are the ones the lead set for the redo.

Review round 1 (codex-reviewer) found that an advance can cross midnight:
`clock()` in `src/view.ts` then shows a recorded time with its date
(`2026-11-29 23:45`), and the idle-cleanup and watcher assertions in
`e2e-resources` expected `HH:MM` alone, so they would fail in the last 31
and 16 minutes of each day. Both accept the date now, and
`test/clock.test.ts` checks `clock()` on a test clock moved from 23:45 to
00:16. Assertions of `HH:MM` that follow no advance (`e2e-solo`,
`e2e-queued`, the waiting launch in `e2e-resources`) cross midnight only if
real time does between recording and display, as before this change.

Found while measuring, not caused by this change:

- Under load, close reported "pane dead after 0.5s; tmux session killed"
  without "(exit status 0)": tmux can report a pane dead before it has the
  exit status, and close truthfully leaves the status out. The assertion
  in `e2e-close` now accepts either. Whether close should wait briefly for
  the status is for the real-process task.
- `e2e-prwatch`'s "a merge tells its author to stop …" failed once on
  `main` and once on this branch with an unexpected PR head in the rebase
  prompt; it passed in the other runs of each. Not investigated here.

## Outcome

Shipped on branch `test-clock`, which merges this entry; review converged
at round 3 (codex-reviewer, commit 0bcb470) after one finding, the
cross-midnight assertion, was fixed.

Against the criteria:

1. One clock: met. `src/clock.ts`; `test/clock.test.ts` fails on a direct
   read anywhere else in `src/`.
2. A test clock shared across processes: met, with `advance(e, ms)`; the
   launch environment carries it to hooks. Without the variable, the
   waits are the same plain sleeps as before.
3. Waits on the clock: met for close's grace, `watch`, and the tick-lock
   wait.
4. Tests converted: the eleven in the table under Evidence.
5. The guard: met; covered by `test/clock.test.ts`.

Done-when: the converted tests pass by advancing the clock (full suite
227/227 at bd74042), and they pass under the background job described
above (35/35). The close tests are 3 to 7 s faster each (measured). That a
full run is faster is not shown by a clean measurement: the one pair of
full runs differed too much in load.

## Derived Documents

- `docs/design-m1.md`: a paragraph on the clock, after the test runner.
- `AGENTS.md`: `src/clock.ts` under Layout; `advance` under Commands.

## Deferred or Reopen Items

- Tests that wait for real processes: the fake agent's `exit-delay`, a
  busy author's scripted `sleep`, notify pushes (`e2e-converged`), the lock
  holder in the watcher test (`sleep 3`). Next task.
- A converted test run directly with `node --test`, outside `npm test`,
  fails in `advance` with a message naming `npm test -- <file>`.

## Appendix: Skills Invoked

- `engineering-journal` — this entry and its close (its index row went with #24, which dropped the index).
- `review-exchange` — answering review round 1.
