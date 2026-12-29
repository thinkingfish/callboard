---
status: shipped
opened: 2026-12-29
updated: 2026-12-29
prs: [194]
beta_skills: [pr-guide]
---

# A shorter draft-PR test file, and stopped tests that finish their cleanup

Callboard task `callboard.223`, for reports I383 and I382.
Single-PR lifecycle: the branch `test-speed` merges it.

## Goal

- `test/cli-draft-pr.test.ts`, the longest CLI file, no longer holds up the
  end of the unit and CLI tier, and checks all it did (I383).
- The runner's SIGINT-while-stopping test does not time out for a reason
  outside the change, and the cause is known (I382).

## I382: the runner stopped the reader of the tests' output with the tests

Repeating the test's steps (start the runner on `slow-stop.ts`, SIGTERM as
soon as the pid file is there) on a busy machine (load 34 to 39) failed 1
time in 157, and under `strace` 3 times in 191. Each trace shows the same:

1. The runner signals the whole process group at once. `test/ordered.ts`,
   which reads what the test files report, has no handler and ends.
2. The test file has written its pid but not yet sent node:test's first
   report (`test:dequeue`). It writes it, to a pipe nobody reads: `EPIPE`.
3. While a file is still starting, node:test rethrows an error no test
   caught. The process exits with code 7, before the event loop reaches the
   SIGTERM handler, so "cleaning" never appears.

So the race was in the runner, and longer waits could not have helped.
The end-to-end files run under `node --test`, which had a second fault: as
it stops at the signal, it sends each file another SIGTERM. A file whose
handler was installed with `once` is then ended in the middle of its cleanup.

**The fix** (`stopTests` in `test/run.ts`): the runner pauses the process that
reads the reports (SIGSTOP), and waits until it is paused. Then it signals the
group, waits for the files to end, within the 5 s they had before, and lets the
reader go on to its own waiting signal. A paused reader keeps the pipes open and starts no other
file, and this needs nothing from node:test's own handling of signals.
Without `/proc` (not Linux) the runner stops as before.

Two limits:

- A runner killed with SIGKILL in those seconds leaves the reader paused;
  AGENTS.md says how to let it end.
- A file that writes more than its pipe holds while it stops waits, and is
  killed when the 5 s are over.

## I383: where the time went

Measured alone in the runner, on a busy machine: 504 s, of which 404 s in 483
passes (`callboard tick`, about 0.8 s each). There was little waiting to
remove: 5 s in sleeps. Two costs were repeated:

- 29 of the 43 tests made the same home, converged its review, opened the draft,
  and (25 of them) asked for the PR body: several seconds each time.
- Every pass that polls starts the fake `gh` several times. Node took about
  as long again to load its type stripper as to run the fake (0.28 s a call
  against 0.15 s as JavaScript, at load 38).

What changed:

- Those 29 tests start from one home, prepared once. `savedHome`
  (`test/helpers.ts`) copies its directory and environment, and puts them back,
  at the same path, before each test. They are subtests of "with a draft
  open", so a `--test-name-pattern` has to match that name to run them.
- `fakeGh` strips the types of `test/fake-gh.ts` once in each test file's
  process and starts the JavaScript. Every file that uses the fake gains.

Before and after, run at the same time on the same machine (load 31 to 34),
one run each:

| | before | after |
|---|---|---|
| whole file | 487 s | 269 s |
| passes | 474 | 334 |
| a pass, on average | 0.80 s | 0.61 s |

The next longest CLI file last took 240 s, so this one no longer ends the tier
alone.

## Coverage

No test was removed, merged, or split, and no assertion changed: 43 tests
before, the same 43 after, and the one that holds the 29. What the shared
preparation no longer repeats (the review converging, the draft opening, the
prompt for the PR body) is still checked by "a converged review is pushed and
opened as a draft…" and "with the draft open the author is still asked for
the PR body…", which keep homes of their own.

## Tests

- `test/runner.test.ts`: a stopped file ends its cleanup, still starting
  (`test/fixtures/runner/stopped-starting.ts`, which holds the moment of the
  race open), under `test/ordered.ts` and under `node --test`; and cleaning
  up, under `node --test`. Before the fix all three failed with "the test
  process ended its cleanup". After it they pass, and the repeated steps
  failed 0 times in 156.
- `test/home-cleanup.test.ts`: `savedHome` puts the files, the repository, the
  database, and the environment back, more than once.
- The shorter test file changes no behavior, so there is no failing test for
  it; the times above stand in for one.

## Outcome

[PR #194](https://github.com/thinkingfish/callboard/pull/194) carries the change
on `test-speed`, and both goals are met:

- The draft-PR test file took 269 s against 487 s before, with the same 43
  tests, one run each, side by side. The next longest CLI file last took
  240 s.
- The cause of the runner test's timeout is known, and the runner no longer has
  that race: it keeps the reader of the tests' output until the files have
  ended. The three tests of it failed before the fix and pass after it. The
  0 failures in 156 repeats do not prove it alone, at 1 in 157 before.

`callboard check` ran the full check on `f950d17` with a clean tree, and it
passed in 19m 39s, its wait for the test queue included: 1482 unit and CLI
tests and 175 end-to-end tests. The review converged on that commit in round 1,
with no findings.

Not tested: a runner killed with SIGKILL while it stops tests.

## Deferred

`stopLeftRunning` (`src/background.ts`) sends SIGTERM to every process of a
command a session left running, at once, so a test run stopped that way may
meet the same race. Read in the code, not reproduced; proposed as an idea.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: opening with the behavior, then where to look, then what
  the checks do and do not show. The developer approved the PR body as written.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging`: the cause of the runner test's timeout.
- `pr-guide` (beta): the PR body.
- `engineering-journal`: this entry's close.
