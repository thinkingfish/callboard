---
status: shipped
opened: 2026-12-04
updated: 2026-12-04
prs: [99]
beta_skills: [pr-guide]
---

# Tests that fail under load only on regressions

## Goal

Make a full check fail only on real regressions. On 2026-12-04 the lead
merged #85, #86, and #89 under the fallback rule (the check of the PR
merged with main failed, and the failing file passed when run alone), and
reviewers lost rounds the same way on docs-only commits. The failures came
from four clusters: a second of real time in pinned durations
(`speakers.test.ts`, `waiting.test.ts`), the rest of `waiting.test.ts`
under load, nine `ticklock.test.ts` tests failing together, and end-to-end
homes losing their database during busy full checks.

This entry takes in ideas I141, I143, I146, I147, I148, I154, and I155.

## Decision Criteria

Written after the work started, from the task's brief:

1. Each cluster has a cause found, not a longer budget.
2. Each fixed file passes 8 copies at once, three rounds, at the load the
   machine has while sessions run (20–45 on 16 cores).
3. A full `callboard check` passes on the final commit.

## Scope

In: the four clusters, the test clock's design, AGENTS.md on how a test
pins time. Out: which tests a change runs (callboard.109), file order
(I145), and deleting a flaky test instead of fixing it.

## Evidence

### Method

As I155 did: an export of a tree (`git archive`), and N copies of one file
started at once, each with its own `CALLBOARD_TEST_TMP`, counting the
copies that fail in each round. Measured on 2026-12-04. The before counts
first ran on `ce18f36` (main) alone. Then the before and after trees ran
side by side, 8 copies of each in the same round (16 at once), so both
saw the same load. The loads are the one-minute load average on 16 cores,
measured at the start of each round and at its peak.

### A second of real time in pinned durations (I141, I147, I148)

The test clock is the real clock plus a stored offset (`src/clock.ts`), so
real time passes between recording a time and asserting on it.
`speakers.test.ts:364` (the Codex subagent's `[stopped]` test) asserts
`no progress for 31m 00s`. Under load it read
`waiting on background work: subagent: reader_trial, 31m 01s, no progress for 31m 01s`.
On main, `waiting.test.ts` already tolerated this: its `quietFor` accepted
up to the seconds the test had taken. That tolerance is how its 31m and
32m tests passed.

| File | Tree | Round 1 | Round 2 | Round 3 | Load (start → peak) |
| --- | --- | --- | --- | --- | --- |
| speakers | main alone | 0/8 | 2/8 | 0/8 | 27 → 36 |
| speakers | main, side by side | 1/8 | 0/8 | 0/8 | 11 → 38 |
| speakers | fixed, side by side | 0/8 | 0/8 | 0/8 | 11 → 38 |
| waiting | main alone | 0/8 | 0/8 | 0/8 | 15 → 27 |
| waiting | main, side by side | 0/8 | 0/8 | 0/8 | 36 → 40 |
| waiting | fixed, side by side | 0/8 | 0/8 | 0/8 | 36 → 40 |

The other `waiting.test.ts` failures I155 measured (the monitor test, and
the two that read held locks from `/proc/locks`) did not recur in 48
copies of main at loads up to 40. The monitor test's `32m 01s` is the same
real second, which main's tolerance and now the frozen clock absorb. The
`/proc/locks` failures were not reproduced, so their cause stays unknown
(see Deferred).

### Nine ticklock tests failing together (I143, I154)

`ticklock.test.ts:227` runs the watcher's `acquireForPass` on a simulated
clock. Its sleep hook kills the process that holds the kernel lock at the
third sleep, then asserts `clock.sleeps > from + 3` ('it waited'). The
sleeps it counts include `acquire`'s own 5 ms retries. Whether the next
retry finds the lock free depends on how soon this process runs again
after `kill()`. On an idle machine, a few retries pass before the kernel
lets go. On a busy one, this process is descheduled, the holder dies
meanwhile, and the very next try takes the lock at exactly `from + 3`.

The eight failures after it follow from the first. The failed test never
calls `release()`, so the lock stays in the process's `mine` map, and every
later test in the file finds it taken.

Load alone did not reproduce it here. In 24 copies of main, alone and
side by side, at loads peaking at 58, nothing failed. A deterministic
reproduction did: a 300 ms pause after the `kill()`, standing in for the
preemption, fails exactly the nine tests the ideas name, first at 'it
waited'. With the fix, the same pause passes 19/19.

| File | Tree | Round 1 | Round 2 | Round 3 | Load (start → peak) |
| --- | --- | --- | --- | --- | --- |
| ticklock | main alone | 0/8 | 0/8 | 0/8 | 31 → 31 |
| ticklock | main, side by side | 0/8 | 0/8 | 0/8 | 40 → 58 |
| ticklock | fixed, side by side | 0/8 | 0/8 | 0/8 | 40 → 58 |
| ticklock, 300 ms pause after the kill | main | 9 tests fail | | | |
| ticklock, 300 ms pause after the kill | fixed | 19/19 pass | | | |

### End-to-end homes losing their database (I146)

Two recorded checks showed the symptom:
`902811a…/1796387286647-4123936.log` and
`582331c…/1796397938225-2093905.log` under `.git/callboard-checks/`. In
both, the failing tests are in four alphabetically adjacent end-to-end
files (console, converged, delegated-tab, delegation; park, publish,
resources, restart): the four the runner had going at that moment. The
symptoms say every home in the run's root went at once. A command right
after `client add` found no client, `rows()` could not open the database
file, and a `tick` returned status null, which the in-process runner gives
when the test's directory is gone. So one event emptied the run's root.
It was not a race between two tests.

The cause: `test/run.ts`, at its start, removes the roots of earlier runs
it takes for orphans, and judged that by `kill(pid, 0)` on the pid in
`runner.pid`. Codex sessions run `npm run check:quick` inside
`codex-linux-sandbox`, which gives them a pid namespace of their own but
shares the host's `/tmp`. Seen live on 2026-12-04: a runner whose
`/proc/<pid>/status` read `NSpid: 3235668 14`, started by
`codex-linux-sandbox` for the seeded-convergence reviewer, with a root in
`/tmp` whose `runner.pid` said `14`. From inside that namespace, every
host runner's pid gets ESRCH, so its sweep removed the roots of runs in
progress. `gone()` already allowed for EPERM from a sandbox, but not for
a pid namespace.

Reproduced with the real runner (`repro146.sh` in the session's scratch
directory). A host run of `test/speakers.test.ts`, and once its root
existed, a second runner on the same `CALLBOARD_TEST_TMP` under
`bwrap --dev-bind / / --unshare-pid --proc /proc`:

| Host run | Sandboxed sweeper | Host root while its run was in progress, after the sweeper started |
| --- | --- | --- |
| main | main | removed, 4 of 4 trials |
| `bf0c12c` | `bf0c12c` | present, 3 of 3 trials |
| `e916333` | main (the older runner) | present, 3 of 3 trials |
| `e916333` | `e916333` | present, 1 of 1 trial |

The third row is the mixed-version case from review round 1. `bf0c12c`
still wrote `runner.pid`, which main's sweeper reads.

It struck this effort's own author-round quick check on `bf0c12c` too.
At 15:12:33 a Codex reviewer's sandboxed `check:quick`
(console-tab-order-reviewer, `NSpid: … 14`, running main's runner) started
while the quick check had `e2e-namespace` and `e2e-park` running. Those
two failed, one with `unable to open database file` and one with
`callboard tick exited null`. At `bf0c12c` that was still possible: the
runner held the lock but also wrote `runner.pid`, which main's sweeper
reads. Review round 1 found it, and `e916333` stopped writing
`runner.pid`. Since then, a root this runner makes survives main's
sweeper (the table above, and the mixed-version test). What older
runners still sweep is roots that older runners made, which have
`runner.pid`, until their branches pick this change up.

A second, rarer way for two tests to break each other turned up along the
way and was reproduced: two homes that draw the same tag share one tmux
server and the same session names, and the later one's launches fail with
`duplicate session`. It does not explain I146, where all four running
files failed at once, and is filed as an idea (see Deferred).

## Design and Implementation

- **Frozen test clock** (`src/clock.ts`). The clock file may hold, after
  the offset, the real time to read in place of the real clock:
  `<offset> <frozen at>` (`parseClock`, `clockText`). On a frozen clock,
  time moves only when the test advances the offset, or when Callboard
  waits: a wait moves the clock by its own length and returns at once, as
  the simulator's clock does. Without that rule, `awaitSay`'s timeout
  never ended. `frozenClock(t, dir)` in `test/helpers.ts` sets it up.
  `advance` and `clockNow` keep a frozen clock frozen. A frozen clock was
  chosen over one captured `nowMs()` per test because the spawned hook
  commands read the clock too, and the file reaches them.
- **Moves are appended** (review round 1). Both writers, a test's
  `advance` and a wait on a frozen clock, first read the file, then wrote
  it back through a rename, so a move made between another process's read
  and its rename was lost. The reviewer forced it: a child's
  `sleepSync(1)` paused before its rename turned a 60,000 ms advance into
  1 ms. The clock file's first line is now the offset (and the frozen
  time), and each move appends a line `+<ms>` (`advanceClock`), one write
  that no other move undoes. In `clock.test.ts`, 2000 advances in this
  process and 2000 one-millisecond waits in another all count. With
  read, change, and rename put back, the same test lost about 435 s.
- `speakers.test.ts` and `waiting.test.ts` run on it. `waiting.test.ts`
  drops `quietFor`'s tolerance and asserts `31m 00s` and `32m 00s`
  exactly. In `speakers.test.ts`, three tests had recorded a turn's end in
  the same millisecond as the prompt that began it, which the engine
  rightly does not take as the end of that turn. `turnEnds` now waits one
  second on the clock first, as a real turn ends after what started it.
- `ticklock.test.ts:227` asserts what it means, that the lock came after
  the kill (`killed && sleeps >= from + 3`), and releases the lock in
  `t.after` as well, so one failure cannot fail the rest of the file.
- **Run roots live by a lock** (`test/admission.ts`, `test/run.ts`). A
  runner takes SQLite's exclusive lock on `<root>/runner.lock` (the same
  kernel lock the tick lock uses), then writes `runner.owner`, and holds
  the lock until it exits. `orphaned(root)` calls a marked root orphaned
  once nothing holds that lock, whatever pid namespace it is read from.
  The probe (`lockHeld`) opens the lock read-only, so it never creates
  the file. A lock or root that disappears meanwhile, because another
  runner is sweeping it, counts as not orphaned. Both are from review
  round 1: the reviewer removed a root between the existence check and
  the open, and the probe threw ENOENT out of the startup sweep.
- **The startup sweep** is `sweepOrphans` in `test/admission.ts`. It
  passes over a root that disappears under it (ENOENT), because another
  runner removed it. It names any other failure to remove a root, with
  the root's path and the error, on the runner's standard error, and goes
  on with the run. This is from review round 3: round 2's catch-all hid a
  permissions failure. The run goes on because a stale root it cannot
  remove belongs to no test in this run.
- **No `runner.pid` in a new root** (review round 1). A runner from
  before this change reads `runner.pid` alone and sweeps once its pid
  reads as gone. With the lock and a pid file, the reviewer's run of the
  merge base's rule inside a bwrap pid namespace still took a live root
  for an orphan. A new root has no `runner.pid`, so an older runner takes
  it for a root still being made and leaves it. A root an older runner
  made has only `runner.pid`. It counts as orphaned only when its pid is
  gone and the root and its `busy` file have lain untouched for
  30 minutes (`OLD_ROOT_IDLE_MS`). Older runners still sweep each other's
  roots by pid until their branches pick this up.
- Tests: `clock.test.ts` covers the frozen clock and concurrent moves.
  `admission.test.ts` covers a live root looked at from a bwrap pid
  namespace, where `gone(pid)` is true and both this runner's `orphaned`
  and ce18f36's pid rule are false. It also covers a root removed between
  finding its marker and opening its lock, the sweep's report of a root
  it cannot remove (and its silence on one removed under it), and the
  older-root rule. The
  namespace test fails under the previous rules, and so does the removal
  test.
- AGENTS.md says how a test pins time.

## Outcome

Shipped on branch `load-proof-tests`, PR #99. The review converged at
round 7 on `2670fe6`. Rounds 1, 3, and 5 brought findings, each fixed
with a regression test that failed on the revision before it:

- Older runners still swept new roots by `runner.pid`.
- The probe threw when a root went mid-check.
- Concurrent clock moves were lost.
- A catch-all hid sweep failures.
- A path was matched as a pattern.

Against the decision criteria:

1. A cause was found for each cluster except the `waiting.test.ts`
   failures that read `/proc/locks`, which did not recur (see Deferred).
   No fix lengthens a budget.
2. `speakers.test.ts`, `waiting.test.ts`, and `ticklock.test.ts` each
   passed 24 of 24 copies, 8 at once, three rounds, at loads peaking at
   58. The ticklock race and I146 also pass their deterministic
   reproductions.
3. A full `callboard check` passed on `2670fe6` on a clean tree: exit 0
   in 6m 57s, run by the reviewer.

The author-round quick check on `bf0c12c` failed once: a Codex reviewer's
sandboxed runner, with main's code, removed two running end-to-end homes,
as described under Evidence. It passed on rerun. That revision still
wrote `runner.pid`. The shipped runner does not, so its roots survive an
older sweeper. Older sweepers can still remove the live roots of runs on
branches without this change, until those branches pick it up.

## Deferred or Reopen Items

- The `/proc/locks` failures of `waiting.test.ts` that I155 reported once
  each in a quick check were not reproduced in 48 copies. Reopen with a
  run that shows them again.
- Two test homes can draw the same tag and share a tmux server: proposed
  as an idea from callboard.110.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — The repository asks for bodies under about 400
  words. "Open with the concrete change" and "a material limitation
  belongs in the opening" kept the I146 mechanism and the older-runner
  limit in the body when it was cut from 510 words to 404. The ticklock
  and clock detail moved to this entry.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging` — root cause before each fix.
- `engineering-journal` — this entry.
- `pr-guide` (beta) — the body of PR #99.
