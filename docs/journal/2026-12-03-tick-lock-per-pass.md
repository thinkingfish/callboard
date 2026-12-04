---
status: shipped
opened: 2026-12-03
updated: 2026-12-03
prs: [77]
beta_skills: [pr-guide]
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

Out: a dependency for a kernel lock (Node has no `flock`; SQLite's lock,
already built in, serves, and the pid file stays for older Callboards);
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
- Who holds a lock is decided by a kernel lock: SQLite's exclusive lock
  on `<lock>.db` (`BEGIN EXCLUSIVE` through `node:sqlite`), which the
  kernel releases when its process exits, however it exits. A take of a
  lock the process already holds counts.
- Lock files hold the pid alone, which every older Callboard reads as the
  whole file (`Number(readFileSync(lock))`). The file's mtime is when it
  was taken, set on Callboard's clock so tests can advance past the
  threshold, and a sidecar `<lock>.<pid>` says what for. A holder without
  a sidecar is an older Callboard's.
- Only the kernel lock's holder writes or removes the pid file: it clears
  an exited holder's and links its own into place, written whole under a
  temporary name. A live pid on file (an older Callboard's) is honoured;
  an empty lock file under a second old is an older Callboard's mid-write
  and is waited for. A process with the kernel lock and no pid on file yet
  is contention, waited out like any other. Any other file system error
  is thrown.
- A new watcher waits 30 s for a holder of the tick lock that has no
  sidecar (an older Callboard's, most likely its watcher), then refuses.
- Waiters get a turn: `acquireWaiting` on the tick lock writes a ticket
  `tick.waiters/<pid>-<deadline>-<rand>` while it waits. The
  watcher starts no pass while a live, unexpired ticket is there; it
  removes tickets of exited or expired waiters. A waiter polls every
  100 ms, so it takes the lock within one pass.
- Stuck holders: `STUCK_AFTER_MS` is two minutes (a pass takes seconds).
  An older Callboard's holder counts only once its passes are overdue too
  (two minutes and three of the recorded watch intervals), since its
  watcher holds the lock for its whole life.
- A pid on file with a sidecar names the holder only while the kernel lock
  is held, so a dead holder's pid, given since to another process, is
  never named or offered to `kill`; the sidecar records the writer's
  process instance (boot id and start time), which must match.
  A waiter says so at once with the holder's pid, what it holds the lock
  for, and how long, and gives up after 30 s with the same words. The
  watcher prints it once and logs a `tick-lock` event. Attention lists
  `[lock]` in place of `[watcher]`, first under "Something looks wrong",
  since the watcher may be alive and waiting. `status` opens with it, and the console's status bar
  shows it.
- `freshenSessions` waits for a running pass; if it still cannot take
  the lock, it says so and goes on with what the last pass recorded.
  `park` says its requests go in on the next pass.

The simulator was not changed: it runs whole passes and whole commands in
one process, one at a time, which is the order the per-pass lock gives.
Its in-process commands find the lock file naming their own pid and take
it, as before.

### Review round 1

The first revision (9f44f8f) wrote `pid`, time, and purpose into the lock
file after creating it with `openSync(path, 'wx')`. Review found:

- a contender could read the empty file, take it for stale, remove it, and
  take the lock beside its first holder. Six processes taking the round-1
  lock 300 times each overlapped 172 times (measured in this worktree);
  with publish-by-link and the guarded break, none did;
- any file system error fell through to the success return;
- an older Callboard parsing the multiline file got `NaN` and removed a
  live lock;
- a new watcher started beside an older one, which holds only the tick
  lock, then waited forever for its first pass;
- a waiter's ticket was visible before its deadline was written, and the
  watcher could remove it;
- `resources` still said to start a watcher when a stuck holder was the
  reason no pass ran.

All six were fixed in eab2307, the last with the guard described below.

### Review round 3

eab2307 removed a dead holder's lock under a guard file, `<lock>.break`.
Review found:

- a guard left by a process that died while breaking a lock was itself
  removed by check-then-unlink, so the round-1 race came back one level
  up: whoever removes a dead guard can be overtaken. No file-only scheme
  avoids this. The guard is gone; a kernel lock that the kernel releases
  on exit decides who may touch the pid file. A contention test whose
  holders leave an exited process's pid behind each time, beside
  processes killed while they hold the lock, overlapped 2 times in 572
  takes with the kernel lock disabled, and never with it;
- a live process holding the guard used up acquisition's tries in
  milliseconds, and the exception ended the watcher. Such a holder is now
  contention, waited out to the caller's deadline;
- an older Callboard's watcher, healthy, was reported as stuck by its
  hold's age. It is now judged by its passes.

### Review round 5

e0bbe0e introduced the kernel lock. Review found:

- a second watcher refused by a holder that had not written its pid
  (reported as pid 0) said `kill 0`, which signals the caller's whole
  process group. It now names no pid and says how to find it;
- a live pid on file with a sidecar was honoured, and reported, with no
  process holding the kernel lock: a dead holder's pid that the system
  had given to another process. It is now trusted only while the kernel
  lock is held (round 7 below adds the process instance);
- a file system error after taking the kernel lock, or while letting go
  of it, left it held. Everything after taking it is now under a
  `finally` that lets go of it;
- an older watcher started with a long `--interval` was reported as
  stuck between passes. Its passes are now judged against three of its
  recorded intervals as well as the two-minute threshold.

With the sidecar trusted only under the kernel lock, the contention
script without the kernel lock overlapped 17 and 23 times in about 1,700
takes, and never with it.

### Review round 7

a6e956d still named an unrelated process when a process holding the
kernel lock was held up while clearing a dead holder's pid, which the
system had given to that unrelated process: a busy kernel lock proves
some process holds it, not that it is the one on file. Looking twice did
not help. The sidecar now records the writer's process instance (boot id
and start time from `/proc/<pid>/stat`), and a pid with a sidecar names
the holder only when the live process with that pid is that instance.
Otherwise the holder is unknown: no pid is named, nothing is called
stuck, and no `kill` is offered. The two-look rule was dropped. A test of
that state, with a real kernel-only holder kept alive throughout, fails
against a6e956d and passes now.

### Review round 9

72b5cc3 still trusted a pid it could not verify in two fallbacks: where
the observer could not read process identity, it took a live pid alone;
and a sidecar that could not be read was taken for an older Callboard's
absent one. Now only a sidecar that is not there at all marks an older
Callboard's lock; any other holder of this Callboard must be shown to be
the recorded instance, or its pid is not on file. On a system without
`/proc` this names no holder of this Callboard and reports none stuck,
which is the price of never naming the wrong process. The regression
tests now plant each unconfirmable state (the dead holder's instance,
none, an empty sidecar, an unreadable one, no identity to read) with the
kernel lock held and free; each restored fallback fails them.

## Outcome

Shipped; merges from branch `tick-lock-per-pass` in PR #77. The watcher
holds the tick lock only while a pass runs, so `say`, `park`, `tick`, and
the refresh before `close` take it between passes; a separate watcher
lock keeps one watcher at a time; ownership is decided by SQLite's
exclusive lock, which the kernel releases when its holder exits; and a
holder of this Callboard is named, or offered to `kill`, only when it is
shown to be the process instance that wrote its pid. An older
Callboard's lock, its pid alone with no sidecar, has no instance to
check: its pid is named while it is alive, and the refusal to start
beside an older watcher offers to stop that pid. The review converged in
round 11 at `5fd270f`, after findings in rounds 1 (six), 3 (three), 5
(four), 7 (one), and 9 (one), all verified resolved by round 11; the
recycled-pid finding of round 5 took rounds 7 and 9 to close.

Decision criteria: 1 to 4 are met by the tests below. Criterion 5 is met
in part: zero runtime dependencies holds; `npm run check` passed at
`eab2307` (530 unit, 181 end-to-end), but from round 3 on, under the
developer's interim rule, each round ran typecheck and the unit files
only (538 passed at `5fd270f`). After main (`2a447ba`) was merged in,
`npm run check:quick` passed with typecheck, every unit file, and the
nine end-to-end files that cover the change (`e2e-tick-lock`,
`e2e-resources`, `e2e-console`, `e2e-close`, `e2e-park`, `e2e-say`,
`e2e-namespace`, `e2e-publish`, `e2e-lanes`). Its first run there found
three unit tests (`board`, `queue`, `delegate`) that built attention from
a database of their own while reading the tick lock in the developer's
real home, where a running watcher was taken for a stuck one; they now
set a home of their own. The full `npm run check` runs before merge.

Tests:

- `test/ticklock.test.ts`: lock contents as older Callboards read them,
  takeover of an exited holder, an older Callboard's lock mid-write, file
  system errors, six independent processes contending
  (`test/lock-contender.ts`) while others are killed holding the lock
  (`test/lock-holder.ts`), a holder killed while it holds the lock, a
  live kernel holder with no pid on file yet, a dead holder's pid given to
  another process, file system errors under the kernel lock, a nested
  take in one process, the watcher's words for a holder with no pid, a
  dead holder's pid given to another process while a process holds the
  kernel lock, the stuck threshold and an older Callboard's watcher told
  by its passes, waiter tickets, the watcher yielding to a waiter, the
  watcher waiting for and reporting a holder.
- `test/e2e-tick-lock.test.ts`: `say` while a watcher runs at 0.5 s
  intervals; `close` between passes; a second watcher refused; a pass
  that waits for a holder; a holder past the threshold reported by the
  watcher, attention, status, and a waiting `tick`; a new watcher refused
  beside an older Callboard's watcher, which is not reported while its
  passes run and is reported once they stop.
- `test/e2e-resources.test.ts`: a stuck holder in status, attention, and
  `resources`, none of which then says to start a watcher.
- `test/e2e-resources.test.ts` and `test/e2e-console.test.ts` updated for
  `watch.lock`.

## Deferred or Reopen Items

- Refused signals are not listed in a view narrowed to a client (see
  Evidence); proposed as an idea.
- The lead's memory notes that `say` fails while the watcher runs; it
  should be updated once this merges.
- On a system without `/proc`, no holder of this Callboard is named or
  reported stuck (see Review round 9). Reopen if Callboard is to run
  supervised on such a system.
- An older and a newer Callboard that both find a dead holder's pid file
  can race to replace it during an upgrade. Reopen if mixed versions are
  expected to run against one home for long.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — "Report validation at its actual strength" and
  "If a relevant check was skipped, say which and why" led the PR body to
  state, in its own bolded line, that the end-to-end files had not run on
  the converged commit, rather than folding it under "all tests pass".

## Appendix: Skills Invoked

Context was compacted once during the effort; this list is from the
record that remained.

- `engineering-journal` — this entry.
- `review-exchange` — answering review rounds 1 to 9.
- `pr-guide` (beta) — the body of PR #77.
