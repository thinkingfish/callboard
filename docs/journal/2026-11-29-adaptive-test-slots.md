---
status: shipped
prs: [21]
opened: 2026-11-29
updated: 2026-11-29
---

# Admit test runs by what the machine can take

## Goal

Let `npm test` runs start when the machine has room for them, instead of
waiting for one fixed machine-wide slot. This is Callboard task
`callboard.28`, decided by the developer on 2026-11-29: "test slots should
be inferred from machine usage". Lifecycle mode: single-PR.

What happened, as the task brief reports it (not observed by the author):
`test/run.ts` (#15) took one of `CALLBOARD_TEST_SLOTS` slots, default 1.
That ended load averages of 28–50 on 16 cores from three suites each
running 15 files at once. With four tasks in progress, every author,
reviewer, and lead check then waited in one queue: at 20:27,
`callboard.27`'s author had waited 15 minutes for a slot while the machine
sat at load 5–7. A run takes 3–5 minutes.

## Decision Criteria

From the task brief, written before the work (kept outside the
repository; copied here). Done when:

- With two suites started at once on an idle machine, both run at once.
- With the load already near the threshold, the second waits and says why.
- The log shows each admission.

The admission rule the brief gives: a run costs its end-to-end concurrency
plus half its unit concurrency (8 cores with the defaults); it starts when
load plus that cost stays at or below about 75% of the cores, memory
pressure is below `resources.max-pressure`, and available memory less
about 1.5 GiB per run stays above `resources.min-available`; a run
admitted in the last 20 s counts with its expected cost; and one run always
starts when no other is in progress. `CALLBOARD_TEST_SLOTS`, when set, is
the most runs at once; unset, `floor(cores / cost)`.

## Scope

In: `test/admission.ts` (new), `test/run.ts`, `src/resources.ts` (load and
core count, injectable), the runner's tests, `AGENTS.md` Commands, and
`docs/design-m1.md` ("Memory and cleanup"). Out: Callboard's launch gate,
which judges sessions, not test runs.

## Evidence

- **The brief's 75% share and its first done-when criterion disagree on
  this machine** (derived from the rule): 16 cores give a limit of 12. Two
  full suites started at once: 0 load + 8 for the first (under 20 s old) +
  8 = 16, so the second waits. The machine idles near load 7 from agent
  sessions (7.39 read from `/proc/loadavg` at the start of this task), so
  7 + 8 = 15 also holds a second suite beside a running one; the 20:27
  case (load 5–7) would still wait. Raised with the developer; see Outcome.
- **A full suite's load, measured by the author** with the 1-minute load
  average sampled every 3 s during one `npm test` of this branch on the
  shared machine: from 6.6 when it started to 15.4–16.4 in the end-to-end
  phase, about +9. An older runner from another worktree started its own
  suite about three minutes in, so part of the rise is that run's unit
  phase. The brief's 8 cores per run is not refuted.
- **What a full suite adds in CPU and disk use**, measured by the author
  on main (the runner before this change, so the run was alone) with
  `/proc/stat` and `/proc/diskstats` sampled every 2 s: busy cores were
  2.0–4.2 in the 30 s before the suite started, then a mean of 5.0 (80th
  percentile 6.5) in the unit phase and 7.7 (80th percentile 9.8, max
  12.9) in the end-to-end phase, which took 180 s; 115 unit and 76
  end-to-end tests passed. Derived: a suite adds about 5 cores on average
  and 6–7 at its sustained high, so the default of 8 errs toward waiting.
  The busiest disk (`nvme0n1`) stayed at 1–14% busy, median 5–6%, before
  and during the suite: the tests' files are on tmpfs. The default of 20%
  per suite is conservative there too. The 1-minute load average moved
  only from 6.0 to 8.7 in that run.
- **An overlapping run removed a live run's directory.** In that same run,
  8 end-to-end tests failed with `ENOENT: no such file or directory,
  mkdtemp '/tmp/cb-run-JD9Ly7/cb-e2e-XXXXXX'` or `unable to open database
  file`: the run's root was removed mid-run. The runner admitted alongside
  it, at about 20:39, was the older runner in a Codex session
  (`pane-geometry-reviewer`), whose leftover sweep removes a `cb-run-*`
  root when `process.kill(runner pid, 0)` throws for any reason. The
  author's runner was alive. Inferred, not verified: Codex's sandbox
  refuses the signal to a process outside it (`EPERM`), which the sweep
  took for a dead run. With one fixed slot the sweep never met a live
  run; with runs overlapping it does. Fixed here: only `ESRCH` means gone
  (`gone()` in `test/admission.ts`, tested with pid 1, which refuses the
  signal and is alive). Runners on branches without this fix can still
  sweep a live run's root until they take it.

- **`npm run check` on this branch** (the author, 2026-11-29 21:01
  local): typecheck clean; 122 unit and 74 end-to-end tests passed and the
  leftover check passed; the suite took 180 s. It first waited 2 min 32 s
  while another worktree's suite ran, printing "waiting for the machine:
  CPU 8.9 of 16 cores busy (this run adds about 8, and starts while the
  total stays within 12.8), 1 run in progress; next check in 10 s" and
  then "admitted after waiting 2 min 32 s: CPU 4.0 of 16 cores busy, 0
  runs in progress". Its log lines, as written:

  ```
  2026-11-30T05:01:12.132Z admitted pid=3773439 cpu=4.0/16 disk=nvme0n1:3% available=22.26GiB pressure=0.00 in-progress=0 cost=8 projected-cpu=8.0 projected-memory=1.50GiB projected-disk=20% projected-from=default waited=152s by=room
  2026-11-30T05:04:11.914Z finished pid=3773439 took=180s cost=8 alone-windows=16 shared-windows=1 added-cpu=4.34 added-memory=0.56GiB added-disk=3.0%
  ```

  The learned 4.34 cores agrees with the calibration above.
- **Two suites at once on the real machine** (the author's `npm run check`
  after review round 1, 21:10 local): with another suite in progress and
  5.5 cores busy, the run was projected at 4.3 cores from the one learned
  run and started after 2 s; 123 unit and 74 end-to-end tests and the
  leftover check passed, in 190 s. It learned nothing, as designed:

  ```
  2026-11-30T05:10:51.330Z admitted pid=21452 cpu=5.5/16 disk=nvme0n1:6% available=21.95GiB pressure=0.00 in-progress=1 cost=8 projected-cpu=4.3 projected-memory=0.56GiB projected-disk=3% projected-from=1-runs waited=2s by=room
  2026-11-30T05:14:01.770Z finished pid=21452 took=190s cost=8 baseline=shared alone-windows=0 shared-windows=19 added-cpu=unknown added-memory=unknown added-disk=unknown
  ```

- **Overlapping suites fail timing-dependent end-to-end tests,** measured
  by the author after rebasing onto `36073d6` (#20). `npm run check` ran
  beside two other suites (one admitted 30 s after it at 6.6 busy cores):
  143 unit tests passed, 8 of 82 end-to-end tests failed on timeouts
  ("condition not met within 30000ms"; handoffs left "sitting unsubmitted"
  in a fake agent's input box), and the suite took 345 s against about
  190 s alone. The same 7 files then ran side by side, main at `36073d6`
  and this branch, each with its own lock directory so neither waited:
  main failed 4 of 26, this branch 5 of 26, mostly the same tests
  (`e2e-docs`, `e2e-prwatch`, `e2e-solo`, plus one each of `e2e-followup`,
  privacy, and the sweep), with the load average at 17. Main alone, run
  just before, passed 26 of 26. So the failures come from overlap, not
  from this change's code; but the busy-CPU projection (4.3 cores per
  suite) admits exactly that overlap. Asked the developer (Q23), who
  answered: "if we switch to simulation this may not matter much soon.
  Whichever is the cheapest for now is fine." The cheapest: one run with
  end-to-end files at a time (see Design and Implementation).
- **Starvation on the old single slot,** reported by the lead: at 22:12
  four suites were queued on the old runner's slot, and one had waited 31
  minutes while later runs took it first, at load 6 on 16 cores. The old
  runner retries flock with no order. The author's own rerun with
  `CALLBOARD_TEST_SLOTS=1` waited 35 minutes for the same reason (old
  runners kept taking the slot, which this runner counts as a run in
  progress) and was stopped.

## Design and Implementation

The developer's answer to the disagreement above (Q13, 2026-11-29): "load
is not a good metric to use. Projected CPU, memory, and diskIO
utilization are better metrics." The lead added suggestions, which the
design follows: utilization from `/proc/stat` and `/proc/diskstats`
deltas, a ceiling per resource, and the footprint learned from earlier
runs, with a conservative default before there is history. The load-based
rule of the first draft is gone.

`test/admission.ts` holds the rule (`judge()`, pure), the projection
(`project()`), what a run added (`added()`), and the waiting loop
(`admit()`), tested on given figures in `test/admission.test.ts`.
`src/resources.ts` gains `readCpu()` (`/proc/stat`, or `CALLBOARD_STAT`)
and `readDisks()` (`/proc/diskstats`, or `CALLBOARD_DISKSTATS`). The
runner tests drive a fake 16-core machine whose counters advance at the
CPU and disk use the test sets.

- **Ceilings.** Busy CPU within 80% of the cores, the busiest whole disk
  within 80% of its time, available memory at or above
  `resources.min-available`, memory pressure at or below
  `resources.max-pressure`. Chosen by the author; the log is there to
  revisit them.
- **Footprint.** Each run measures, in 10 s windows while no other run is
  in progress, CPU and disk use above its admission window and the fall
  in available memory, and logs the 80th percentile (CPU, disk) and the
  largest fall (memory) when it ends with at least three such windows. Only a run admitted with no
  other run in progress, at either end of its admission window, learns;
  and a window counts only with no other run at its start or end. Review
  round 1 (codex-reviewer) found that the first revision let a run
  admitted beside another learn from a baseline holding the other's use:
  in the reviewer's two-process reproduction, B was admitted at 4.5 busy
  cores beside A, ran alone at 4.5 after A ended, and logged
  `added-cpu=0.04` while A logged `added-cpu=4.05`. Such near-zero history
  would shrink later projections and raise the automatic cap. Fixed; the
  `finished` line now says `baseline=alone` or `baseline=shared`, and
  `test/runner.test.ts` covers the case (without the fix, B logs
  `added-cpu=0.00` and the test fails). A
  run stopped by a signal logs nothing. The projection is the median per
  unit of cost over the last five runs, times this run's cost, so one
  full suite's history also sizes a one-file run. Default per unit of
  cost: 1 core, 192 MiB, 2.5% of the disk (a full suite: 8 cores, 1.5
  GiB, 20%).
- **Noise.** Other agents' CPU use moves between about 4 and 12 busy
  cores within 20 s on this machine (measured by the author, 2 s windows,
  no test run going), and the admission window is 2 s. One run's figure
  is noisy; the median of five is the defense. The 80th percentile biases
  each run's figure upward, which errs toward waiting.
- Each admitted run holds `callboard-test-run-<pid>.lock` with flock(1),
  kept by a `cat` reading the runner's pipe, as #15's slots were, so
  `kill -9` frees the place. The file holds the run's start and
  projection. Only an admission check, under `callboard-test-admit.lock`,
  removes a file whose lock is free: a run being registered has its file
  before its lock. A held `callboard-test-slot-<n>.lock` of the older
  runner counts as a run in progress; an older runner does not see the
  new runs.
- **One run with end-to-end files at a time.** A run with end-to-end
  files waits while another run that has them is in progress, whatever
  the measurements say; the run's lock file and its `admitted` line record
  `e2e`, and a run of unknown kind (an older runner's slot) counts as one.
  Runs of unit files only, such as an agent checking one file, start by
  the measurements beside anything (but behind an earlier waiter). A
  check of this rule failed at first: the author's run started alone,
  then older runners on other branches, which cannot see this runner's
  lock files, started beside it (34 of its 35 measured windows shared),
  and 5 of 87 end-to-end tests failed. So a run with end-to-end files
  also holds the older runner's slot locks, with its pid written in them
  so this runner does not count them as more runs. The author's next
  `npm run check` waited 32 s, then ran with no other run beside it
  (`alone-windows=26 shared-windows=0`): 157 unit and 87 end-to-end tests
  and the leftover check passed, in 268 s. So the projection decides when a full
  suite may start beside unit-only runs and other agents' work, not
  whether two full suites overlap.
- **First come, first served** (asked by the lead after the starvation
  above). A waiting run holds `callboard-test-wait-<pid>.ticket` with its
  arrival time, locked like a run's lock file; only the earliest live
  waiter may start, even onto an empty machine, and the others say "1
  earlier run waiting first". A dead waiter's ticket is skipped and
  removed. The first revision kept no order: the admission lock was held
  only for a check, so a later, smaller run could go first. Review round 7
  (codex-reviewer) found that a ticket was written, then locked, outside
  the admission lock, so another run's check could sweep it in between;
  flock then recreated it empty, and its owner, reading it as an earlier
  waiter of pid 0, waited forever and held everyone behind it (reproduced
  by the reviewer with a paused flock). Fixed: a ticket is registered
  under the admission lock, and a locked ticket without a pid and an
  arrival time holds nobody; both have tests, and the registration test
  fails without the fix. Runners from
  before this change still take their slot without a ticket.
- `resources.max-pressure` and `resources.min-available` are read from the
  developer's database with `node:sqlite` in read-only mode, global layer
  only; opening it with `openDb` would migrate it to this branch's schema.
- Messages say what holds the run and what lets it start, at the first
  check, when the reason changes, and once a minute.

## Outcome

Shipped on branch `adaptive-test-slots` (#21), which merges this entry. Test
runs no longer wait for one fixed slot: a run starts when projected CPU,
disk, and memory use fit under their ceilings, with what a run adds
learned from earlier runs; waiting runs start first come, first served;
and runs with end-to-end files go one at a time, since two at once fail
on timing. Review converged in round 3 (codex-reviewer, at `199d4af`),
after one finding, fixed in `199d4af`: learn only from a baseline with no
other run. First come, first served and the end-to-end rule came after a
rebase onto #20 and are reviewed with it.

Against the done-when criteria:

- **Two suites at once.** Not met, by decision: two suites' end-to-end
  tests at once fail on timing (Evidence), so runs with end-to-end files
  go one at a time. What runs at once is a full suite beside unit-only
  runs, by the measurements. The brief's other complaint, a 15-minute
  wait in one queue, is addressed by first come, first served: no run
  starves behind later ones.
- **The second waits and says why.** Met: tested for CPU, disk, memory
  pressure, the cap, an earlier waiter, and another run's end-to-end
  tests on a fake machine, and seen on the real one ("waiting for the
  machine: CPU 8.9 of 16 cores busy …").
- **The log shows each admission.** Met, with an `admitted` line per run and
  a `finished` line with what it added.

Verified by `npm run check` at `199d4af` (typecheck, 123 unit and 74
end-to-end tests, leftover check) and by the reviewer (27 admission,
resources, and runner tests); after the rebase onto #20, with first come,
first served and the end-to-end rule, by `npm run check` (157 unit and 87
end-to-end tests, leftover check). The orphan sweep's `EPERM` fix shipped with
it; runners on branches without it can still sweep a live run's
directory until they merge main.

## Derived Documents

- `docs/design-m1.md`, "Memory and cleanup": Test admission.
- `AGENTS.md`, Commands.

## Deferred or Reopen Items

- Two runs' end-to-end tests at once fail on timing. Not derived as a
  task: the developer expects a move to simulation to make it moot.
  Reopen if the end-to-end tests stay on tmux and the one-at-a-time rule
  becomes the bottleneck; then harden the timing-dependent tests and
  drop the rule.
- Whether the 80% CPU and disk ceilings and the 8-core default are right
  after a day of use, from `$XDG_RUNTIME_DIR/callboard-test-runs.log`.
  Reopen if runs wait while the machine has room, or end-to-end tests fail
  on timing while two runs overlap.

## Appendix: Skills Invoked

- `engineering-journal` — opened this entry, updated it for the
  developer's answer and review round 1, and closed it.
