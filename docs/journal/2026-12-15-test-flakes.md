---
status: shipped
opened: 2026-12-15
updated: 2026-12-15
prs: [133]
beta_skills: [pr-guide]
---

# Confirm the tick-lock, midnight, and admission flakes are fixed, and sweep for the rest

## Goal

callboard.161 asked for three groups of flaky tests to be fixed:

- **I154** (with I136, I143): nine `test/ticklock.test.ts` tests failed
  together under load, the first at `:247` ("it waited"). The spawned
  lock-holder's kill raced the simulated clock.
- **I67** (with I193, I209, I35): tests that expect a same-day time
  (`e2e-park`, `e2e-tick-lock`, `e2e-agents`) failed when a run crossed
  midnight, because Callboard then prints the date.
- **I126** (with I181): the runner admission test faked CPU and memory but
  read the real disk, so a busy machine failed it.

## Decision Criteria

From the brief, written before the work: each test passes under load and
across midnight because it controls what it depends on, and the product's
behavior stays the same unless a test shows a real bug. A failing-first
test is impractical for a flake, so each one is shown failing
deterministically (the race forced, the clock put before midnight, the
disk busied) and then passing.

## Scope

Tests only. No change to `src/`.

## Evidence

### Every sighting predates the fix already on main

The ideas were never closed after earlier PRs fixed them:

| Idea | Sightings at | Fixed by | Sightings contain the fix? |
| --- | --- | --- | --- |
| I154, I136, I143 | `5735e8c`, `8819de3`, `1174a4b` | #99 (`ac1c81c`) | no, none of the three |
| I67, I193 (park) | 2026-12-03, `c25a142` | #102 (`e34cb97`) | no |
| I209 (e2e-tick-lock) | `f5563c4`, 2026-12-05 23:50 | #117 (`edbcd29`, 2026-12-06) | no |
| I35 (e2e-agents) | — | `341b89f`, #108 (`c2b4222`) | — |
| I126, I181 (admission) | 2026-12-03, `d6dde10` | #102 (`e34cb97`) | no (`d6dde10` lacks it) |

Checked with `git merge-base --is-ancestor <fix> <sighting>`. Of the 231
recorded check logs under the common git directory, the only one with a
`ticklock.test.ts` failure location is the `5735e8c` run I154 cites.

### I154: the race, forced

A 300 ms block (`Atomics.wait`) right after the hook's `k.kill('SIGKILL')`
lets the kernel release the lock before the watcher's next wait. Measured
on 2026-12-15, `node --test` on scratch copies of the file:

- the test as it was before #99 (`ac1c81c~1`): 9 of 19 fail, the first
  `AssertionError [ERR_ASSERTION]: it waited` at `:247`, I154's signature;
- the test on main: 19 of 19 pass.

Under load: 8 copies of `test/ticklock.test.ts` on main at once, three
rounds, load average 24 rising to 36 on 16 cores: 24 of 24 passed.

### I126: the disk, busied

`dd if=/dev/zero bs=1M count=1500 oflag=direct` in a loop beside 4 copies
of `test/runner-admission.test.ts` at once: `nvme0n1`'s io-ticks grew by
61 s during the run (measured from `/proc/diskstats`), and 4 of 4 passed.
`machine()` feeds the admission sampler fake counters through
`CALLBOARD_TEST_MACHINE` (`test/admission.ts:203`), so the real disk does
not reach it.

### I67: a sweep of the whole suite before midnight

The earlier midnight fixes found their tests one at a time (I67, then I35,
then I209), each from a run that happened to cross midnight. This effort
swept the whole suite instead. A scratch change to `test/helpers.ts`, not
committed, started every test home's Callboard clock (`setup` and
`frozenClock`) 60 s before the next local midnight, when
`CB_SWEEP_MIDNIGHT_S=60` was set. Callboard's `clock()`
(`src/view.ts:56`) decides "today" from that clock, so each test's first
minute of Callboard time crosses midnight.

Setting `TZ` per file was tried first and dropped: Node takes only IANA
zone names (a POSIX string such as `SWP+9:58` is ignored), which place
midnight only on a quarter hour.

`CB_SWEEP_MIDNIGHT_S=60 npm test` on `99057a7`: 1012 unit and CLI tests
with 1 failure, 159 end-to-end tests with 2.

- `test/e2e-agents.test.ts:40` ("last 5 hours: no tokens used") and
  `test/e2e-resources.test.ts:149` ("last modified 22h ago") are
  artifacts of the sweep: the offset put Callboard's clock about 22 hours
  ahead of the real time that transcripts and file modification times
  carry. Neither depends on the date.
- `test/cli-console.test.ts:470` is a real flake, which came in with
  #130. It expected the grant's last use on
  `new Date().toISOString().slice(0, 10)`, the real UTC date read after
  Callboard had recorded the use on its own clock. A run where UTC
  midnight (16:00 PST) falls between the two readings fails it.

A search of `test/*.test.ts` for expectations built from the real date
(`new Date().toISOString`, `new Date().getDate` and kin) found no other;
the remaining hits only build test input.

## Design and Implementation

`test/cli-console.test.ts`: the test freezes Callboard's clock
(`frozenClock(t, e.dir)`) before `instruction use`, and expects the use
on the UTC date of that clock (`clockNow(e)`), read right after it.

With the sweep's clock (`CB_SWEEP_MIDNIGHT_S=60 npm test --
test/cli-console.test.ts`, measured 2026-12-15):

- before: 13 of 14 pass; `cli-console.test.ts:470`, `+ 'G1 grant Merging
  "merge when green" 2026-12-04: used once, last 2026-12-16'` against
  `- '... last 2026-12-15'`;
- after: 14 of 14 pass, and 14 of 14 without the sweep.

### A coverage test's removal racing its process (review round 2)

The reviewer's recorded quick check on `167dab1` failed in
`test/coverage.test.ts`, a file this branch had not changed: "a process
whose coverage directory is gone stops recording" removed the coverage
directory with `rmSync(dir, { recursive: true, maxRetries: 10 })` while
the coverage preload in the test's process could still add its dump, and
the removal threw `ENOTEMPTY` (log
`.git/callboard-checks/167dab1ae002038dd7c284904332d6214c43ada0/1797332085181-3674750.log`).
Retrying cannot win against a writer that keeps adding files.

The test now renames the directory to a sibling (`coverage.gone`) in the
same temp directory. The path is gone in one step, whatever is written
to it, and the renamed directory goes with the test's temp directory
after the process has exited. The reviewer suggested this.

Forced (scratch copy of the test, with a second process writing files
into the directory in a loop throughout the removal, measured
2026-12-15): before, the test fails at the removal with `ENOTEMPTY:
directory not empty, rmdir '.../coverage'`; after, 3 of 3 runs pass.

## Outcome

Shipped on branch `test-flakes`, in PR #133. The three groups the task
named (I154, I67, I126, and the ideas merged into them) needed no new
change: each was fixed by an earlier PR, and each fix held under its
forced condition above. The whole-suite midnight sweep found one more
flake, in `test/cli-console.test.ts`, which this branch fixes. Review
round 2 met a fourth, in `test/coverage.test.ts`, also fixed here. No
file under `src/` changed.

Verified at `ea7ff75`: the reviewer's `callboard check --task
callboard.161 --quick` passed on a clean tree (the quick check with no
end-to-end file, which is what the scope needs). codex-reviewer converged
at round 1; the coverage fix followed in round 2. The midnight sweep stays a scratch change; making it a
standing option is a proposed idea, since two end-to-end tests compare
Callboard's clock with real file and transcript times.

## Deferred or Reopen Items

- Reopen I154 if `ticklock.test.ts` fails again on a commit that contains
  `ac1c81c`; I126 likewise for `e34cb97`.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: the developer's standing preference is a body under
  about 400 words, decisions first. "Publish only findings that help the
  reviewer" kept the per-idea ancestry table and the reproductions in
  this entry, with only their results in the body (422 words), which the
  developer approved as written.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: the `cli-console` fix, red under
  the sweep's clock, then green.
- `engineering-journal`: this entry.
- `pr-guide` (beta): the body of PR #133.
