---
status: shipped
opened: 2026-12-04
updated: 2026-12-04
prs: [85]
beta_skills: [pr-guide]
---

# Seed the converged pair task for end-to-end tests

End-to-end tests that need a converged pair task now reach it through
Callboard's own commands with no session (`seededConverged` in
`test/helpers.ts`), instead of running a fake author and reviewer through
a whole exchange in tmux. Callboard task `callboard.105`, from the
2026-12-04 test-suite assessment (`.callboard-worktrees/reports/test-assessment.md`,
§2.4, §4.2, §6). Single-PR lifecycle.

## Goal

Cut the time the suite spends bringing tasks to "converged" before the
behavior a test is about, in e2e-publish, e2e-prwatch, e2e-followup,
e2e-converged, and the advisor tests whose subject starts after
convergence, while each test keeps asserting what it asserted.

## Decision Criteria

Written after the work started, before the measurements.

1. Every converted test keeps its assertions. Where seeding changes what a
   test can see, this entry and the review round say so.
2. Measured on the same machine state: the summed time of the converted
   end-to-end files falls by at least 40%. Under 20% refutes the approach.
3. The fake agent's per-turn cost is measured and recorded; it changes in
   this effort only if the change is small and the measurement shows a
   clear win.

## Evidence

All figures measured on this machine on 2026-12-04, with
`CALLBOARD_TEST_PROFILE` (each test's time, and from this change its
sessions' turns, `n:turns`). The base is main at 705c567 in a scratch
worktree, with the same turn counter added for the measurement only.

**Two full runs, back to back** (`npm test`, end-to-end files 4 at once):
base 368 s, this branch 379 s. They are not comparable: the load average
went from 23 to 15 during the first and from 15 to 30 during the second,
and the end-to-end files this change does not touch summed 490 s in the
first and 669 s in the second (+37%). (The base run's one failure is
`runner.test.ts`'s quick-check tests, which cannot find `typescript` from
the scratch worktree; the environment's, not the code's.) The turn
counts do compare: 541 turns in the base run, 404 on this branch.

**The eight converted files, run from both trees at the same moment**
(each 4 files at once, load average 24 to 31), so both saw the same load:

| | tests | base, summed | branch, summed | change | turns |
| --- | ---: | ---: | ---: | ---: | --- |
| the 8 files, whole | 56 | 978 s | 800 s | −18% | 338 → 202 |
| converted tests | 34 | 695 s | 502 s | −28% | 251 → 116 |
| publish, prwatch, followup, converged | 21 | 284 s | 171 s | −40% | |
| advisor, advisor-pool, advisor-standby, park | 13 | 411 s | 330 s | −20% | |
| tests left as they were | 22 | 283 s | 298 s | +5% | 87 → 86 |

The eight files' wall time went from 347 s to 238 s (−31%).
e2e-publish alone went from 185 s to 101 s (−45%); its seeded tests that
start no session take 1.7–7.4 s each, against 6.0–15.8 s before.

**Why the advisor tests gain less.** Their time is the advisor's and the
memory-maker's sessions, which the test is about and which still run;
seeding removes the pair's exchange only. The assessment's estimate for
them (50–70% of their time in the fixture, §4.2) was too high.

**A network call in `plan`.** Profiling the first seeded tests showed
`callboard plan` taking 1–2.5 s. `plan` asks origin whether the branch
exists there (`branchUse`, `src/tasks.ts:100`, `git ls-remote`), and
`fakeGh` gives the test repository a github.com origin, so every test
with `fakeGh` that planned a task asked GitHub, took about a second, and
failed. `fakeGh` now sets `GIT_ALLOW_PROTOCOL=file` for Callboard's
commands, so the call fails at once. Summed over a full run, `plan` took
55 s in the base run and 21 s on this branch.

**The fake agent's per-turn cost** (load average about 14, 15 runs each):
`bin/callboard hook fake` with a Stop payload, median 321 ms; `node`
importing only `src/spool.ts`, 64 ms; `node -e ""`, 21 ms. A turn sends
two hooks synchronously (`test/fake-agent.ts`, `sendHook`) and sleeps
200 ms, so it carries about 0.85 s however little it does. At 404 turns
a full run, that is at most about 340 s of summed end-to-end time (an
upper bound: not every turn is on a test's critical path).

## Design and Implementation

- `seededPair(e, task)` makes the author's worktree where the plan puts
  it, on the task's branch made from the task's base, as a launch makes
  it (`.callboard-worktrees/<branch>-author`, with `ensureExclude` as a
  launch does), plans the task with the fakepair
  template, and turns delivery on. It returns a `Seeded` with the moves
  the test makes: `commit`, `submit`, `review` (the reviewer signs a round
  at the branch's head with `git review-note --branch` from the primary
  checkout), `reply`, `askPrBody` (with the command the PR-body prompt
  gives), `start`, and `converge`. A pass runs between the steps, as the
  exchange has one between turns. `seededConverged(e, opts)` is
  `seededPair(...).converge(opts)`: one draft commit (or the files
  given), a submission, round 1 converged, or findings, a fix, and
  round 3 converged; with `prBody`, the PR-body question.
- **Planned participants, not external ones.** The brief said external
  (`callboard assign`), as the assessment's sketch did. Callboard never
  launches an external participant (`src/launch.ts`, `EXTERNAL`), so a
  test that needs a live session after convergence could not start one.
  A planned participant can be started from the seeded state, which is
  also what the exchange has before its sessions start. The test acts for
  each with `--as <agent name>`, as a session Callboard did not launch
  does.
- **What a seeded task shows that the exchange does not.** With no session
  started, each handoff to the author waits ("waiting: fake-author is
  planned"), and attention shows it as `[handoff-blocked]`. A test that
  asserts an empty attention, or that a prompt was sent, starts the
  session it needs (`s.start('author')`), which then receives the prompt
  after its briefing. The author's worktree existed before any launch, so
  close keeps it once a session ran there.
- **Converted**: e2e-publish, 17 of 18 (the parked task's test,
  `exchangeTask`, keeps the exchange end to end); e2e-prwatch's two
  tests with PRs (authors live for the checks, rebase, and merge
  prompts; the test signs the reviewer's rounds once each fix is
  submitted); followup's privacy test (author live); converged's
  `[converged]` test (author live after convergence, for its empty
  attention); e2e-advisor's four tests; six of advisor-pool's eight (the
  other two have no pair task); advisor-standby's briefing test; and
  e2e-park's two advisor tests (both sessions live, for the park).
- **What seeding changes in what a test can see.**
  - publish's no-commits close test waited for the reviewer's converging
    turn to end before answering; with no session, the answer closes the
    task at once, so the test no longer passes through "close waits for
    the sessions to be at rest". That was not its subject.
  - Where the reviewer's convergence raced the test's next step (publish's
    "a PR-body question waits while a newer revision is under review"),
    the test now signs the round when the step before it is checked, so
    the waiting state is seen every time. Before it signs, it checks that
    the new revision's review handoff went to the reviewer and waits only
    because no reviewer session runs: once signed, the handoff is
    cancelled and its reason overwritten, so the later "no review was
    paused" check alone would pass even if the review had been held for
    the question (review round 1).
  - advisor-pool's held-author test typed into the author after it
    submitted; it now types after the author's first turn, before the
    task converges, which is what the test needs (the advisor's question
    held by the typed hold).
  - advisor's PR-open test and advisor-pool's busy-advisor test start the
    reviewer too: the first for its later convergences, the second
    because the author and reviewer must fill `resources.max-sessions`.
    The busy-advisor test starts both from `seededPair` and waits for them
    to run before the task converges, so both places are taken when the
    briefing's advisor launches, as in the exchange (review round 1).
  - park's advisor tests keep a no-op rule for the author's briefing, so
    "the author took the question in" still means the question's turn.
- `fakeGh` sets `GIT_ALLOW_PROTOCOL=file` (above). No test depends on the
  network call: the one that checks "exists on origin only" uses a local
  bare origin.
- `CALLBOARD_TEST_PROFILE` lines carry `n:turns`, each test's sessions'
  prompt hooks as Callboard recorded them.
- The fake agent is unchanged (criterion 3). Its fixed cost is in its two
  hook spawns, each of which loads all of `src/cli.ts`; making the hook
  load less is a change to the product's hook entry point, which every
  real Claude and Codex hook runs too, so it went to the developer as an
  idea. The 200 ms sleep is a one-line change, but it saves at most
  0.2 s a turn, and nothing records why it is there (it dates from
  f17f0c4), so the flake risk was not worth taking here.

## Outcome

Shipped on branch `seeded-convergence`, which merges it, in PR #85, at
commit `1174a4b` (review converged at round 3). The full `npm run check`
passed on that commit, recorded through `callboard check`: 585 unit and
204 end-to-end tests, and the leftovers check. The developer accepted the
measured timings for adoption (Q150), with criterion 2 unmet as below.
Against the criteria:

1. Met: every converted test asserts what it asserted; the differences
   above are in the waits, not the assertions.
2. Not met as written. The eight files fell 18% (978 s to 800 s summed,
   at the same load), under the 20% refutation line; the 34 converted
   tests fell 28%, and the 21 outside the advisor files 40%. The criterion
   counted whole files, which also hold the 22 tests this change leaves
   alone, and assumed the assessment's advisor estimate. The developer
   judged a 28% cut in the converted tests (31% in those files' wall
   time) worth the fixture (Q150).
3. Met: measured and recorded above; no change.

## Deferred or Reopen Items

- Ideas proposed to the developer from this task: a hook that loads only
  the spool writer (about 0.25 s a hook); and a bug, `setUp` in
  `src/db.ts` setting `busy_timeout` after `journal_mode`, so a command
  that opens the database while another process writes fails with
  "database is locked" (seen once in e2e-converged.test.ts:26 during this
  work, passing 4 of 4 reruns on both trees).
- The full-run comparison could not be made at the same load on this
  machine; the side-by-side run of the converted files stands in for it.

## Skill Feedback

### pr-guide (beta)

- **Friction**: asked to draft the PR body. The skill says not to impose
  a fixed word count, but the developer asks for bodies under about 400
  words. The draft ran to 466 words; I cut it to 419 by shortening the
  network-call and fake-agent items and dropping a validation bullet that
  repeated the timing paragraph, keeping every decision and number.
- **Confirmation**: the skill's warning against implying that reported
  fixes were independently verified caught a sentence saying the reviewer
  had reproduced each round-1 fix; the record showed only that round 3
  confirmed them resolved, so the sentence went. Checking validation
  against the record also corrected the draft's claim that the full check
  ran on an earlier commit.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
- `pr-guide` (beta) — the body of PR #85.
