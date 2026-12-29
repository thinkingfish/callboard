---
status: shipped
opened: 2026-12-28
updated: 2026-12-28
prs: [187]
---

# Tests that do not fail or stall for reasons outside the change

Callboard task `callboard.211`, for reports I363, I273, and I358.
Single-PR lifecycle: the branch `reliable-tests` merges it.

## Goal

- No test reaches the network, so an outage neither slows a check nor
  changes its result (I363).
- A run can start every test home's clock a minute before midnight, to find
  the tests that fail when a run crosses it (I273).
- A process left holding a finished test file's output does not hold the run
  or its queue place (I358).

## Decision Criteria

From the brief: a test that would contact github.com fails at once; a sweep
of the whole suite with the midnight option gives no false failure; the
runner ends only processes its run started, and says what it ended.

## Evidence

### What reached the network (main at 15832c5, measured 2026-12-28)

The whole suite ran with its proxy set to a local listener that logged each
request and refused it. It passed, and asked for:

- `github.com`, twice: `git fetch` in `test/e2e-derive.test.ts`;
- `api.github.com` and `mise-versions.jdx.dev`, once each. No test asks for
  these. The likely source is mise, whose `node` shim is first on this
  machine's PATH: the `gh` stand-in on the PATH was never called, and
  running the end-to-end files that start sessions alone did not repeat it.

So refusing git's transports alone would not have kept the suite offline.

### The leftover process

With `spawn('sleep', ['300'], { stdio: 'inherit' })` in a passing file, the
run had not ended after 60 s, in the run's process group or in a session of
its own.

## Decisions

- **Off the network in one place** (`test/offline.ts`), for the runner's
  environment and for `test/helpers.ts`'s own process: git speaks only
  `file`, and the proxy variables name a local port nothing listens on, for
  every other program that reads them. A test that needs another protocol
  sets `GIT_ALLOW_PROTOCOL` in the environment it uses.
- **`CALLBOARD_TEST_MIDNIGHT=1`, a minute before the next local midnight.**
  The clock can then be a day ahead of the real one, so what a test gives
  Callboard to compare with its clock must be on that clock. A smaller
  offset would have hidden the mismatch, but works only near midnight.
- **A leftover is known by the output it holds, not by its parent or its
  process group.** Each test file's process records the sockets behind its
  standard output and error as it starts (`test/output-preload.ts`).
  node:test makes them for that file alone, so only what the file started
  can hold them. This finds a child of a file that ran between two looks,
  and one that moved to a session of its own, and can match no other
  process. While the file runs, what holds its output is left alone.
- **It is ended one look (at most 5 s) after the file is seen to have
  ended**, so one about to exit does, and a leftover does not wait for the
  file's budget.
- **The output is followed until nothing holds it.** A leftover can start
  another process at SIGTERM and end, which leaves the other with no parent
  to find it by. So the runner looks for holders of the output again while
  it ends them, and forgets a file only after two looks in a row found none
  (review round 1).
- **The file's result stands.** A run that ended a leftover does not fail for
  it: its tests passed, and the run did before, once the process ended. The
  run names it where it happens and in its summary. The file's time, which
  includes the wait, is not recorded.

## The sweep

Measured 2026-12-28 with `CALLBOARD_TEST_MIDNIGHT=1` and
`TZ=America/Sao_Paulo`, which put the clock 22 h ahead at that hour: the
worst case for a test that compares it with real time. The first pass ran
every file, in three runs, and logged every `connect` with `strace`.

Four mismatches came up, all in the tests' own tools, and none depends on the date.
The first two are the ones the
[2026-12-15 sweep](2026-12-15-test-flakes.md) named, and were fixed before it:

- `test/e2e-agents.test.ts`: the fake agent stamped its transcript with the
  real time. It uses Callboard's clock now.
- `test/e2e-resources.test.ts`: the cleanup sweep's test sets its files'
  times by Callboard's clock.
- `test/testqueue.test.ts` (new): `announce` and `quickWhy` in
  `test/admission.ts` wrote the real time where Callboard reads its own. In
  a real run the two are the same.
- `test/e2e-agy.test.ts` (new): Callboard confirms an agy launch by its
  transcript's modification time, which the fake agent now sets on
  Callboard's clock.

No midnight flake turned up. The whole suite then passed the sweep at
`f492259`: 1403 unit and CLI tests and 175 end-to-end tests. Of the end-to-end files, none tried to connect
to an address outside the machine or to the refusing proxy. Of the unit and
CLI files, none reached outside; the proxy refused `test/offline.test.ts`'s
own probes and one thread of a program that is not a test (likely mise).

## Tests

- `test/offline.test.ts`: git to github.com over https and ssh is refused in
  the test's process and in Callboard's. Before, the first call reached
  GitHub.
- `test/midnight.test.ts`: where the clock starts, with the option and
  without, and in the last millisecond of a day. The test holds the real
  time still, so it does not itself fail near midnight (review round 1).
- `test/runner-left-output.test.ts`: the leftover in the run's group and in
  a session of its own is ended and named, and the run passes and frees its
  place. A process that holds no output, one no test started, and a daemon
  whose file still runs are left alone. One that hands the output on as it
  ends is followed. Before, the first three failed with
  "the quick check ended within a minute".

## Outcome

[PR #187](https://github.com/thinkingfish/callboard/pull/187) carries the change
on `reliable-tests`, and the three criteria hold:

- git to github.com is refused at once, in a test's own process and in
  Callboard's.
- The whole suite passes with `CALLBOARD_TEST_MIDNIGHT=1`. That sweep ran at
  `f492259`. After the later commits, which changed the runner and its tests,
  only four files ran with the option again, at `ead21ae`: `midnight`,
  `runner-left-output`, `runner-budget`, and `offline`. They passed.
- The runner ends what a finished test file left holding its output, names it,
  and leaves other processes alone.

`callboard check` ran the full check on `9959b4c` with a clean tree, and it
passed in 8m 44s: 1405 unit and CLI tests and 175 end-to-end tests. The review
converged on that commit in round 5. Round 1 found the handed-on output and the
midnight test's own flake; round 3 found that the test of the handed-on output
could see the new process before its `exec` and fail, which `9959b4c` fixes.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: each part's tests failed first.
- `superpowers:receiving-code-review`: the findings of review rounds 1 and 3.
- `pr-guide`: the PR body.
- `engineering-journal`: this entry's close.
