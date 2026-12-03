---
status: open
opened: 2026-12-03
updated: 2026-12-03
---

# Hold the tick lock per pass, so say works while the watcher runs

## Goal

Idea I22. `callboard watch` took the tick lock once, before its loop, and
kept it for its whole life (`src/cli.ts`, `case 'watch'`, before this
change). Every command that needs the lock therefore failed while a
watcher ran:

- `callboard say` waited 30 s and died with "another callboard process
  (pid …) holds the tick lock; try again";
- `park`'s immediate pass and `freshenSessions` (the refresh before
  `close`, `archive --close-tasks`, `resume`, `park`) skipped their work
  without a word;
- `callboard tick` died at once.

On 2026-12-03 a lead on another client reported the same with three
watchers in a row: `say` failed throughout, and messages to an author
were delayed for hours, one getting through only in the gap between two
watchers. The developer's own lead had stopped using `say` for the same
reason and typed into sessions by hand.

The fix: the watcher holds the tick lock only while a pass runs, commands
take it between passes without being starved, a holder kept far longer
than a pass is reported, and a second watcher still refuses to start.

## Decision Criteria

Written at the start of the work, from the brief:

1. `say` succeeds while a watcher runs (end to end, fake harness).
2. A second `callboard watch` refuses while one runs.
3. A holder of the tick lock past the pass threshold is named, with its
   pid and how long, by a waiter and by `callboard attention`.
4. No pass runs while another process holds the tick lock (the reason
   the lock exists: a pass and a `say` must not type into one session at
   once).
5. Zero runtime dependencies; `npm run check` passes.

## Scope

In: the two locks, the watcher loop, every caller of the old lock
(`say`, `park`, `tick`, `watch`, `freshenSessions`), the `[lock]`
attention item, status and the console's status bar, docs.

Out: a kernel lock (Node has no portable `flock`; the pid file stays);
the visibility of refused signals in a client's narrowed view (below).

## Evidence

- Before: `src/cli.ts` `case 'watch'` called `acquireLockWaiting(30, …)`
  once, then `for (;;) { tick(c); notifyPass(c); await sleep(ms); }`.
- `submit`, `ask`, `done`, `derive`, and the other agent signals write to
  the spool (`writeSpool`, `src/spool.ts`) and take no lock, so the
  watcher never blocked them. The brief asked to check the other lead's
  report of a `submit` blocked or dropped without an error. No submit
  path waits on this lock or on anything the watcher holds. A signal a
  pass refuses goes to `rejected_signals` and to attention as
  `[signal-rejected]`, but `src/view.ts` lists only lane refusals in a
  view narrowed with `--client`. A lead working in a narrowed view would
  therefore not see a refused submit. That is a plausible cause of
  "dropped without an error", but it is unverified and outside this
  change; it is proposed as an idea.

## Design and Implementation

`src/ticklock.ts` holds both locks:

- `watch.lock`: one watcher at a time, held for the watcher's life. A
  second `watch` waits 30 s (a watcher restarted in place starts while
  the old one exits), then refuses with the command to stop the other.
- `tick.lock`: one process at a time reconciling or typing. The watcher
  takes it at the start of each pass (`acquireForPass`) and releases it at
  the end, sleeping without it.
- Lock files hold `pid`, the time taken (on Callboard's clock, so tests
  can advance past the threshold), and what for. A file holding the pid
  alone (an older Callboard's) dates from its mtime.
- Waiters get a turn: `acquireWaiting` on the tick lock writes a ticket
  `tick.waiters/<pid>-<rand>` holding its deadline while it waits. The
  watcher starts no pass while a live, unexpired ticket is there; it
  removes tickets of exited or expired waiters. A waiter polls every
  100 ms, so it takes the lock within one pass.
- Stuck holders: `STUCK_AFTER_MS` is two minutes (a pass takes seconds).
  A waiter says so at once with the holder's pid, what it holds the lock
  for, and how long, and gives up after 30 s with the same words. The
  watcher prints it once and logs a `tick-lock` event. Attention lists
  `[lock]` first, in place of `[watcher]`, since the watcher may be alive
  and waiting. `status` opens with it, and the console's status bar
  shows it.
- `freshenSessions` waits for a running pass; if it still cannot take
  the lock, it says so and goes on with what the last pass recorded.
  `park` says its requests go in on the next pass.

The simulator was not changed: it runs whole passes and whole commands in
one process, one at a time, which is the order the per-pass lock gives.
Its in-process commands find the lock file naming their own pid and take
it, as before.

## Outcome

Open. Verification so far:

- `test/ticklock.test.ts`: lock contents, takeover of an exited holder,
  pid-only files, the stuck threshold, waiter tickets, the watcher
  yielding to a waiter, the watcher waiting for and reporting a holder.
- `test/e2e-tick-lock.test.ts`: `say` while a watcher runs at 0.5 s
  intervals; `close` between passes; a second watcher refused; a pass
  that waits for a holder; a holder past the threshold reported by the
  watcher, attention, status, and a waiting `tick`.
- `test/e2e-resources.test.ts` and `test/e2e-console.test.ts` updated for
  `watch.lock`.

## Deferred or Reopen Items

- Refused signals are not listed in a view narrowed to a client (see
  Evidence); proposed as an idea.
- The lead's memory notes that `say` fails while the watcher runs; it
  should be updated once this merges.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
