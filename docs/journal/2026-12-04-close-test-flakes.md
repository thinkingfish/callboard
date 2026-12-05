---
status: shipped
opened: 2026-12-04
updated: 2026-12-05
prs: [103]
beta_skills: [pr-guide]
---

# Close tests that pass under load and beside other files

## Goal

Make `test/e2e-close.test.ts` fail only on real regressions. Reviewers and
the lead were rerunning it alone and passing it by hand. Three ideas
describe its failures:

- **I81**: "a close leaves alone the tick lock a watcher took while it
  waited" times out waiting for `/exit` to reach the author, under load,
  on main too (2026-12-02 and 2026-12-03).
- **I20**: "close confirms Claude Code's prompt to stop background work,
  and leaves any other prompt alone" times out waiting for `/exit` to reach
  the reviewer whenever `test/e2e-console.test.ts` runs beside it
  (2026-11-30).
- **I153**: close reports `pane dead after 0.5s` without `(exit status 0)`,
  and "closing a converged task ends both sessions with /exit ..." fails on
  the author's line (one full check of test-tiers at `ba953a9`).

## Decision Criteria

Written after the work started, from the task's brief:

1. Each failure has a cause found, not a longer budget.
2. `e2e-close.test.ts` passes 8 copies at once, three rounds, at the load
   the machine has while sessions run. So does the close and console
   pairing.
3. A full `callboard check` passes on the final commit.

## Scope

In: the close tests, `closePastGrace` in `test/helpers.ts`, and close's
wait after `/exit` (`src/close.ts`). Out: other files' flakes, and the
behavior #79's journal left as an idea (a session reads as idle between
SessionStart and its briefing's `UserPromptSubmit`).

## Evidence

### Method

As `2026-12-04-load-proof-tests.md` did: an export of a tree
(`git archive`), and N copies of the file started at once with
`node --test`, each with its own `CALLBOARD_TEST_TMP`. The root is named
`cb-run-*`, since the test clock is honored only under such a root. Loads
are the one-minute load average on 16 cores, at the start of each round
and at its peak. Measured on 2026-12-04, on main at `618336d`.

### I81 and I20: a close refused, reported as a timeout

`closePastGrace` (`test/helpers.ts`) starts the close, then waits up to
120 s (stretched on a busy machine) for the fake agent's `exit-ignored` or
`exit-prompt` marker. It did not watch the close itself. A close that
refused, and exited with status 2 at once, therefore read as
`timed out waiting for /exit to reach the author` two minutes later, with
the refusal lost.

Every recorded failure fits a refusal. Three logs were found, with four
such failures, from sessions of 2026-12-01 and 2026-12-03 (scratch logs of
the inharness-background and e2e-in-process authors): the I20 test twice,
the I81 test, and the archive test after it. The I81 sightings on
callboard.81 left no log. In each failure, the
fake agents' markers end at `turn-end` with no `exit-ignored`, and
`callboard status` two minutes on shows the author `running/working`.
That is the state close refuses ("fake-author is working").

The race behind it: a session just started reads as idle from its
SessionStart until its briefing's `UserPromptSubmit`. The tests waited
for "the author idle", which passed before the briefing arrived; by the
time the spawned close ran, the author was working on it. Load and a
neighbor file (I20's console tests) widen that window. #79 (`705c567`,
merged 2026-12-04 02:45) found the same race and made these tests wait
for the first `turn-end` (`idleAfterBriefing`). All four logs predate it.

Load alone no longer reproduces it on main. No copy of main, in any run
below, timed out waiting for `/exit`:

| Files | Tree | Round 1 | Round 2 | Round 3 | Load (start → peak) |
| --- | --- | --- | --- | --- | --- |
| close | main | 0/8 | 0/8 | 0/8 | 18 → 28, 28 → 36, 34 → 42 |
| close + console | main | 0/8 | 0/8 | 0/8 | 28 → 76, 53 → 82, 62 → 89 |

A deterministic stand-in does. The fake agent takes in its briefing
1.5 s late (`setTimeout` around its first `onPrompt`, in the exported
trees only), and `closePastGrace` reports a close that ends first:

| Tree | Result |
| --- | --- |
| `705c567^` (before #79) | tests 3 and 5 fail: `close ... ended (status 2) before /exit reached the reviewer: refused: demo.1.author ... is not ready to exit: fake-author is working`, and for test 5 `fake-author: screen still changing` |
| main | test 2 fails: its refusal reads `fake-author: harness shows it is working`, not `fake-author is working` |
| this branch | 7/7 pass |

Test 2 still had the race: it waited for "the author running and the
reviewer idle", which the reviewer meets before its briefing. Which
wording the busy author's refusal takes then depends on whether a pass
had taken in the author's `UserPromptSubmit` hook (the database says
working) or only its screen showed busy.

### I153: tmux marks a pane dead before it has the exit status

tmux 3.6 marks a pane dead when it reads the end of the pane's terminal,
and records `pane_dead_status` only when it reaps the process. A process
exiting closes its terminal before its parent is told, so the two arrive
in that order, and a busy tmux can answer a look in between. A probe with
a shell that closes its terminal, ignores SIGHUP, and exits 3 a second
later reads `pane_dead=1`, `pane_dead_status` empty for that second, then
`1|3`. Without ignoring SIGHUP, the shell dies of the hangup and reads
`pane_dead_signal=1` with no status at all.

Close's wait after `/exit` (`src/close.ts`) took the status from the
first look that did not show a live pane. Load reproduces it on main. In
16 copies at once, 8 of main and 8 of this branch, main failed twice, on
the author's line in test 1 (`SessionEnd hook after 0.9s; pane dead after
0.9s; tmux session killed`) and in test 3 (`... pane dead after 1.5s;
tmux session killed`). The reviewer's line in the same close had its
status both times:

| File | Tree | Round 1 | Round 2 | Round 3 | Load (start → peak) |
| --- | --- | --- | --- | --- | --- |
| close | main, side by side | 0/8 | 1/8 | 1/8 | 21 → 56, 53 → 62, 60 → 67 |
| close | this branch, side by side | 0/8 | 0/8 | 0/8 | the same |

The I153 line
(`SessionEnd hook after 0.5s; pane dead after 0.5s`) is that first look
landing in the gap. The other way the idea names, an inspection that
returned null, would have been reported the same way; it is not ruled out
for that one log, and close now reports it differently (below).

## Design and Implementation

- **Close waits for the status** (`awaitExitStatus`, `src/close.ts`). A
  pane that reads dead with no status is read again every 50 ms, for up
  to 2 s (`EXIT_STATUS_WAIT_MS`), until tmux has the status. So
  `(exit status N)` is what close reports for a harness that exited. When
  none comes (a harness killed by a signal), the line says so:
  `pane dead after 0.5s (tmux recorded no exit status within 2.0s)`.
- **Close says how the session ended.** The first look that shows no live
  pane, and each look while close waits for the status, tells three cases
  apart: no session left (`session gone after Xs`, nothing killed),
  another launch under the session's name, and a dead pane (killed, as
  before). Another launch is handled as close handles one it finds before
  `/exit`: the session is left alone, and the participant is not ended,
  so close neither removes its temp files nor its worktree, which that
  launch may use. Before, all three read `pane dead`, and the second was
  killed and its participant ended. Review round 1 found that the first
  version of this change still killed a session replaced during the
  status wait, and still ended the participant.
- **`closePastGrace` fails on a command that ends first**, with its status
  and output, instead of timing out two minutes later.
- **Test 2 waits for both briefings**: the reviewer's first turn to end,
  and the author's prompt taken in (state working, held at its gate).
- The close tests assert `(exit status 0)` everywhere; test 2's optional
  status and its comment are gone.
- `test/close-status.test.ts` (unit tier): a stub adapter on a frozen
  clock gives close a dead pane with no status, then the status; a status
  that never comes; no session; another launch; each of the last two
  arriving during the status wait; and a whole close that keeps the
  replaced session's worktree. With the status wait turned off, the
  first two fail; on round 1's revision, the four for review round 1's
  findings fail.

## Outcome

Shipped on branch `close-test-flakes`, PR #103. The review converged at
round 3 on `c25a142`. Round 1 brought two findings, both in the handling
of another launch under the session's name, and both fixed with tests
that fail on the revision before (see Design and Implementation).

Against the decision criteria:

1. A cause was found for each failure. I81 and I20: a close that refused
   while the author was taking in its briefing, which #79 had already
   fixed for those tests; the refusal is now reported, and test 2's same
   race is fixed. I153: tmux's dead pane before its status, which close
   now waits out. No budget was lengthened.
2. On this branch, the close file passed 24 of 24 copies at loads peaking
   at 56 to 67, while main failed 2 (I153). In the close and console
   pairing, at peaks of 122 to 135, the close file passed in all 24 copies
   of this branch. One copy failed in the console file, which this branch
   does not change (see below).
3. A full `callboard check` passed on `c25a142` on a clean tree: exit 0
   in 5m 43s, run by the author. The reviewer reused it.

### After

The close file, main and this branch side by side (16 copies at once):

| File | Tree | Round 1 | Round 2 | Round 3 | Load (start → peak) |
| --- | --- | --- | --- | --- | --- |
| close | main | 0/8 | 1/8 | 1/8 | 21 → 56, 53 → 62, 60 → 67 |
| close | this branch | 0/8 | 0/8 | 0/8 | the same |

Main's two failures are I153's (see Evidence).

The I20 pairing, main and this branch side by side (16 copies of two
files at once, two test files at a time in each). The load ran far above
what sessions alone make, 120 to 135 at its peaks:

| Files | Tree | Round 1 | Round 2 | Round 3 | Load (start → peak) |
| --- | --- | --- | --- | --- | --- |
| close + console | main | 0/8 | 0/8 | 2/8 | 16 → 125, 84 → 135, 78 → 122 |
| close + console | this branch | 1/8 | 0/8 | 0/8 | the same |

- Main, round 3: one is I153 (test 3, `pane dead after 2.9s` with no
  status). The other timed out waiting for convergence in test 1, at
  busy 6×: the author's launch failed at once (`session is gone`), and
  the reviewer's session ended a minute later. Something removed the
  sessions; the cause was not found. Two homes drawing the same tag (I178)
  would do it, but no log shows another copy with that tag.
- This branch, round 1: the console file's
  "live: a question arrives after a tick, ..." failed with
  `socket hang up` (ECONNRESET) from the console. This branch does not
  change the console. Proposed as an idea (see Deferred).

No `/exit` timeout (I81, I20) and no missing status (I153) on this branch
in 48 copies of the close file.

## Deferred or Reopen Items

- The behavior #79 proposed as an idea stays out of scope: a session reads
  as idle between SessionStart and its briefing's `UserPromptSubmit`.
- The console test's `socket hang up` at load 125: proposed as an idea
  from callboard.111.
- The test 1 convergence timeout on main at load 122, with sessions gone:
  reopen with a log that shows which process removed them.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — The repository asks for bodies under about 400
  words, and the first draft ran to about 500. "Omit the reading list
  when it adds nothing to the diff" let the separate "Where to look"
  section fold into the decision it pointed at (the replaced-session
  lines), and "state which commit the locations refer to" became one
  line above the decisions. The body came to about 445 words with its
  load table, nothing material cut.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging` — cause before each fix.
- `engineering-journal` — this entry, opened and closed.
- `pr-guide` (beta) — the body of PR #103.
