---
status: shipped
opened: 2026-12-04
updated: 2026-12-05
prs: [102]
beta_skills: [pr-guide]
---

# Keep unit tests off the real machine's disk and calendar

Callboard task `callboard.113`. It resolves ideas I36, I67, I131, and I181.
Single-PR lifecycle.

## Goal

Tests that fail on a busy machine or at the wrong hour should depend only on
what the test controls. Four ideas named them: the admission projection test
(I181, and I36 before the test moved), the park tests' times of day (I67),
and an advisor-pool comment that contradicted its assertion (I131).

## Decision Criteria

Written after the work started.

1. The admission tests pass with 8 copies at once, in 3 rounds, at the
   machine's usual load. Before the change, the same run fails at least
   once.
2. The park tests pass with Callboard's clock started at 23:59 local
   time. Before the change, the same run fails as I67 describes.
3. Every assertion on a time that Callboard prints through `clock()`
   accepts the dated form that `clock()` uses for another day.
4. A full `callboard check` passes on the final commit.

## Scope

Only how the tests feed and read admission and the clock. How admission
decides is unchanged, and so is `src/`. The close test and test-home
isolation belong to other tasks in this batch.

## Evidence

### I181 and I36: admission's disk figure

- The brief guessed that the real disk counters reach the test. They do
  not. `machine()` in `test/runner-helpers.ts` already passes
  `CALLBOARD_DISKSTATS` with its CPU, memory, and pressure files, and
  `inherited()` drops the suite's own copies of those variables. So the
  runner under test reads only the fake files.
- The actual cause is timing. The fixture rewrites its counters every
  50 ms from a timer. A disk share is the I/O time between two samples
  over the wall-clock time the reader saw pass between them
  (`usage()`, `test/admission.ts`). When the fixture's timer runs late
  on a busy machine, the file the reader sees is older than the
  reader's clock, so any figure other than 0 moves. With 200 ms windows
  (`CALLBOARD_TEST_CHECK_MS`), a 50 ms difference in lag moves a 2% disk
  by about half a point and a 95% disk by about 24 points (derived).
  CPU use does not move this way: it is busy ticks over total ticks,
  both taken from the same write.
- The projection test let `added-disk` read `0.x%` but required
  `projected-disk=0%`. The projection is `toFixed(0)` of the added
  figure, so an added 0.5% or more printed `1%`.
- Measured before the change, with 8 copies of
  `test/runner-admission.test.ts` at once, 3 rounds, at load 31–34:
  2 failures in 24 copies. One failure was I181 exactly
  (`projected-disk=1%`, log line `disk=nvme0n1:2%`). The other was the
  disk-busy test, whose disk was set to 95% but read `busy 79%`, outside
  its `(8\d|9\d|100)%`.
- After the disk fix, a second stress run at load 53–75 found one more
  figure that the real machine sets: the first admission's `waited=`.
  A run's first check comes 0.2 s after it asks (`min(FIRST_MS,
  CALLBOARD_TEST_CHECK_MS)`), and taking the admission lock adds to that.
  One copy in 24 took over 0.5 s, so the figure rounded to `waited=1s`
  where the test expected `waited=0s`. No fixture controls this delay.
- A third run, at load 48–78 and beside a quick check, found the same
  lag in the other direction. The disk-busy test set its disk to 95%, and
  a late write read it at or under 77.5%, below which a run is not held
  (the 80% ceiling, less a projected 1.25% for the new run and 1.25% for
  the run started in the last 20 s). The second run was then
  admitted, correctly for what it read, and the test timed out waiting
  for it to wait. That takes a lag difference of at least 37 ms in a 200 ms
  window (derived).
- Review round 1 showed that no rate fixes this. The first revision set
  the busy disk to 400%, which `usage()` caps at 100%. The reviewer froze
  the fixture's process for 1.8 s just after runner B started. B read
  `disk=nvme0n1:0%` and was admitted, because a window with no write
  shows no growth, however fast the counter is meant to grow. CPU has the
  same gap: with no write, the total does not grow, the CPU figure is
  unknown, and an unknown figure never holds a run.
- I36 named `test/runner.test.ts`. The admission tests moved from there
  to `test/runner-admission.test.ts` in #89 (984f033), so I36 is the
  same test as I181, seen before the move.

### I67: times of day

- `clock()` (`src/view.ts`) prints `HH:MM` for today on Callboard's
  clock, and `YYYY-MM-DD HH:MM` for another day, past or future. A run
  that crosses midnight, or a test that advances the clock past it,
  gets the dated form.
- Nineteen times, on 16 assertion lines in five files, matched only
  `\d\d:\d\d`: 12 in `test/e2e-park.test.ts` (on 9 lines), 4 in
  `test/e2e-solo.test.ts`, and one each in `test/e2e-resources.test.ts`,
  `test/board.test.ts`, and `test/cli-queued.test.ts`. Each of
  these times comes from `clock()`: the park and lost lines in
  `src/park.ts`, the waiting and report lines in `src/view.ts`, and
  `callboard ack` in `src/cli.ts`. `test/e2e-say.test.ts`,
  `test/e2e-agents.test.ts`, and two other lines in
  `test/e2e-resources.test.ts` already took both forms.
- Left as they are: `test/console-page.test.ts` matches the console's
  `HH:MM:SS`, which never carries a date. `test/ideas.test.ts` always
  expects a date. `test/clock.test.ts` sets its own times. The two
  rollout scans in `test/speakers.test.ts` build today's directory, but
  they assert that nothing is found, so a crossing cannot fail them.
- The first revision only changed the solo report header's pattern, and
  that was not enough (review round 1). The terminal render
  (`renderedInATerminal`) draws the header in a 60-column pane.
  `Report R1 on ops.1 Refresh skills from fake-worker, ` takes 52
  columns, so a dated time wraps to the second line, and the test read
  only `lines[0]`. The 23:59 run below did not catch this: the report and
  the render fell on the same day there, so the header stayed `HH:MM`.

### I131: the advisor-pool comment

Already fixed on main. #91 (7783cc5) replaced the comment "Its handoff
was cancelled" with one saying that the handoff stays `sent`.
`approvedAnyway` calls `cancelOwn`, which cancels only handoffs that are
`pending` or `uncertain` (`src/advisor.ts`). A prompt already typed into
the advisor cannot be withdrawn. The check is marked `replaced` instead,
and its late answer is refused (`K3 is not waiting for you`), which the
test asserts. The behavior is right, and the comment now matches it.
Nothing to change here.

### Other tests that read the machine

A search of `test/` for the counter readers (`readMemory`, `readCpu`,
`readDisks`, `takeSample`, `tmpfsUsage`, `processTable`, `treeRss`) and for
`/proc` and `/sys` paths found no machine-wide counter that a test reads
without injecting it:

- `setup()` (`test/helpers.ts`) injects meminfo, pressure, and mounts
  for every Callboard home, and the simulator does the same
  (`test/sim/world.ts`). Those cover the launch gate, standby shedding,
  and the watcher's health.
- The runner tests inject the CPU and disk counters, pressure, and
  meminfo through `machine()`. `test/cpugate.test.ts` passes its own reader, and
  `test/resources.test.ts` reads fixture files.
- `test/agents.test.ts` and `test/waiting.test.ts` use fake process
  tables (`fakeProc`, `CALLBOARD_PROC`).

These read real `/proc` but are not machine counters, and stay as they are:

- `test/run.ts`'s `runnablePerCore` reads the real `procs_running`. It
  only stretches wait budgets on a busy machine and never reaches an
  assertion.
- Session sizes (`treeRss` in `src/gate.ts`) and background CPU time
  (`src/background.ts`) are read from the test's own sessions. Tests
  match the sizes loosely (`[\d.]+ [KMG]iB`).
- `test/cli-console.test.ts`, `test/ticklock.test.ts`,
  `test/e2e-namespace.test.ts`, and `test/inprocess.test.ts` read their
  own processes' `/proc` entries, or the boot ID.

## Design and Implementation

- The fake machine no longer rewrites fake `/proc` files on a timer.
  `machine()` (`test/runner-helpers.ts`) writes a JSON file
  (`CALLBOARD_TEST_MACHINE`, shaped as `FakeMachine` in
  `test/admission.ts`): where each CPU and disk counter stood when the
  test last changed the machine, and how much it grows in a second. It
  writes the file only in `set`, carrying the counters to that moment at
  the old rates first, so they stay continuous.
- `readCounters` (`test/admission.ts`) works out the counters for the
  moment of the sample. With the variable unset, it reads `/proc` as
  before. Admission's `takeSample` and the CPU gate's default reader
  (`test/cpugate.ts`) both use it. `usage()`, `judge()`, and the gate's
  rule are unchanged, and they still compute every figure from two
  counter samples. Only where the counters come from changed.
- No timer is left that can be late, so the figures are the ones the
  test set. The disk starts at 2% again, as on main. The admission tests
  now assert exact figures: `cpu=0.5/16 disk=nvme0n1:2%` on the first
  admission, `busy 95% of the time` while the disk holds the run, and
  `added-disk=0.0%` with `projected-disk=0%` in the projection test.
  These are tighter than main's patterns (`[123]%`, `(8\d|9\d|100)%`,
  `0\.\d%`). The first revision's idle disk and 400% busy disk are
  gone.
- `/proc/stat` and `/proc/diskstats` parsing is still covered by
  `test/resources.test.ts`. The runner tests no longer read it.
- The first admission test accepts any `waited=\d+s`. That a run waits
  for no reason but an earlier run is still checked, through its stderr
  (`FIFO_ONLY`) and `by=room`.
- Each of the 19 times now matches
  `(?:\d{4}-\d\d-\d\d )?\d\d:\d\d`, the form the suite already used in
  other files. Pinning these tests' clocks would have changed their
  timing, since a frozen clock moves only when the test advances it, and
  the clock would still have to stay away from midnight after the
  advances.
- The solo test's terminal render joins the header's lines up to the
  rule before it matches them, so a dated time on the second line still
  matches. Its checks of the 60-column wrap in the body are unchanged.

## Outcome

Shipped on branch `tests-off-the-real`, PR #102, which merges it.
Resolves I36, I67, I131 (already fixed in #91, nothing changed), and
I181. Review converged in round 3 at 906bafe, and `callboard check`
passed on a clean tree at that commit (5m 21s). All four decision
criteria were met:

1. Admission tests: 24 of 24 copies passed on the final design (below),
   and 2 of 24 failed before the change.
2. Park tests with Callboard's clock started at 23:59: the old file
   failed as I67 describes, and the new one passed 12 of 12.
3. All 19 `clock()` times accept the dated form, including the solo
   header that a terminal wraps.
4. The full check passed on the final commit, as above.

The results, by revision:

- Admission, first revision (idle disk, then 400%): 8 copies at once, 3 rounds, at load
  13–18: 24 of 24 passed. Again at load 53–75: 23 of 24 passed. The
  failure was `waited=1s` (see Evidence), fixed after that run. A third
  run, at load 48–78 beside a quick check: 23 of 24 passed. The failure
  was the disk-busy test let in on a low reading (see Evidence), fixed
  after that run. A fourth run, with both fixes, at load 55–62: 24 of 24
  passed, and a fifth, beside the full check, at load 24–52: 24 of 24.
  The reviewer's frozen fixture still let runner B in (see Evidence).
- Admission, with counters read at the moment of the sample: 8 copies
  at once, 3 rounds, beside a quick check, at load 20–27: 24 of 24
  passed. In a temporary copy of the disk-busy test, the test process
  (the fixture's) was frozen for 1.8 s just after runner B started, as
  in the review. B said `disk nvme0n1 busy 95% of the time` and waited.
- Solo header: in a temporary copy of `test/e2e-solo.test.ts` that
  advances the clock a day before the terminal render, the header
  wrapped as `Report R1 on ops.1 Refresh skills from fake-worker,` /
  `2026-12-04 23:43; outcome done; not acknowledged yet`, and all 6 tests
  passed.
- I67 at 23:59: Callboard's clock was started at 23:59:00 local time by
  a temporary, uncommitted change to `setup()` (the clock file's first
  offset). With it, the old `test/e2e-park.test.ts` failed both tests
  that I67 names, on `fake-author at 2026-12-04 23:59` and on
  `until 2026-12-05 00:09`. The new file passed 12 of 12. Under the same
  clock, `test/e2e-solo.test.ts`, `test/cli-queued.test.ts`, and
  `test/board.test.ts` passed. `test/e2e-resources.test.ts` failed one
  test, and that failure came from the demo method: the clock 64 minutes
  ahead made a file's real mtime read "64m ago". Its time assertions
  passed.

## Deferred or Reopen Items

None.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: keeping the author's report, the observed checks,
  and the independent review apart held for PR #102. The body names
  the check that passed at 906bafe and the converged review as separate
  facts, and it says which reproductions were temporary copies.
- **Confirmation**: "read every cited line before publishing" caught
  nothing wrong, but it made sure the three `path:line` citations were
  read at 906bafe, the commit the body names.

## Appendix: Skills Invoked

- `engineering-journal`: this entry, opened and closed.
- `pr-guide` (beta): the body of PR #102.
