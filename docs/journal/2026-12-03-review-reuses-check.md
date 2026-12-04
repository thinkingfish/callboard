---
status: shipped
opened: 2026-12-03
updated: 2026-12-03
prs: [80]
beta_skills: [pr-guide]
---

# Reviewers reuse the author's recorded check

## Goal

A reviewer does not rerun the full test suite on a commit its author has
already checked and passed. Callboard records each check by commit and
shows it to the reviewer.

## Decision Criteria

These were written after implementation started.

1. `callboard check --task T` runs the check command the repository
   declares, not one hard-coded for Callboard. It records the commit,
   whether the tree was clean, the result, the duration, and where the log
   is.
2. `submit` prints the submitted commit's recorded check, or says there is
   none.
3. A review request for a commit with a passing check on a clean tree
   tells the reviewer not to rerun the full suite. A request for a commit
   whose check failed, ran on a dirty tree, or is missing tells it to run
   the check.
4. A check on a dirty tree does not count.
5. The check before a merge does not change. Replaced on 2026-12-03
   (below): the merge may reuse a passing record on the PR's exact head
   when that head contains current main.
6. Added on 2026-12-03, on the developer's decision that rounds before
   convergence skip the full suite: the reviewer records the full check
   on the commit it converges on, each run says who ran it, and `status`
   shows whether the lead's check before merging can reuse it.

The cost claim, one full run saved per review round, is not measured here.
It needs the test queue's log for a period after this ships.

## Scope

In scope are the `check` signal, its records, `submit`'s output, the
first-review, re-review, and catch-up requests, the author's briefing,
the lane bind for the records, AGENTS.md, and the design
notes, and `status`'s `Check` line for the merge. Out of scope: showing
checks in the console, and
rewriting a handoff whose check finishes after the handoff was composed.

## Evidence

- Reported by the lead on 2026-12-03, not measured here: the test queue
  held twelve full runs, and two were reviewers' runs of commits their
  authors had just checked. Each full run takes about 10 minutes, and on a
  busy machine the queue starts them one at a time.
- The developer, 2026-12-03: "let's prioritize all of these, as they will
  speed up all changes currently in queue or in process".

## Design and Implementation

- **The command comes from the repository.** A `check` script in
  `package.json` runs as `npm run check`. Otherwise a `check` target in
  the Makefile runs as `make check` (`checkCommandOf` in
  `src/core/check.ts`). A command passed as a flag would let any command
  stand in for the full suite, so `callboard check` takes none.
- **The records live in the common git directory.** Each run is a JSON
  record beside its log in `.git/callboard-checks/<commit>/`
  (`src/check.ts`). Callboard's signals usually go through the spool into
  the database, but `submit` runs in the author's session, which may be in
  a lane without the database. The common git directory is the one place
  the author's `submit`, the reviewer's worktree, and the engine can all
  read. A lane binds it read-write, and the directory is made if missing
  (`gitCommonBinds` in `src/lanes.ts`). Nothing runs the records; the
  engine only parses them.
- **The latest clean run counts.** A tree is clean when `git status
  --porcelain` (untracked files included, ignored files excluded) is empty
  before and after the run, and HEAD did not move. A run on a dirty tree
  never counts, even when it is the latest (`checkStanding`).
- **What each side reads.** `submit` prints the standing
  (`submitCheckLine`). The submission's event records it. The review
  request carries a line from `reviewCheckLine`. When the repository
  declares no command and nothing is recorded, the request says nothing,
  as before. The author's briefing names `callboard check` only when the
  repository declares a command (`TaskCtx.check`, read at the branch tip
  or the base). The findings prompt named it too, until the developer's
  2026-12-03 decision left when an author runs the full check to
  callboard.101.
- **Harness sandboxes.** Review round 1 found that Codex's workspace-write
  sandbox makes the common git directory read-only, so a Codex session
  could not record a check. The launch now names the records directory as
  writable: `--add-dir` for Codex, as for the spool, and an `Edit` rule
  for Claude Code (`checksDirFor`, `src/launch.ts`). Before adding it, a
  check against Codex 0.173.0's own sandbox (`codex sandbox -P :workspace`)
  showed that a writable root inside `.git` is writable while `.git/config`
  beside it stays read-only. `codex sandbox` does not take `--add-dir`, so
  the working directory stood in for the added root.
- **Hostile contents.** Round 1 also found that pruning followed links and
  that a FIFO named like a record would block the engine's read. Readers
  now take only real directories and regular files with Callboard's names,
  opened with `O_NOFOLLOW | O_NONBLOCK` and read up to 64 KiB. Pruning
  removes only run files and uses `rmdir`, and a run refuses a link in
  place of a directory and creates its files with `wx`.
- **The command at the commit.** Round 1 found that a request read the
  command at the branch tip while it read the record at the submitted
  commit. Both now read the submitted commit. Makefiles follow GNU make's
  order, and `check` counts in a list of targets (`ruleTargets`).
- **The reviewer's check, and the merge's.** The developer decided on
  2026-12-03, relayed by the lead, that rounds before convergence do not
  run the full suite. The full check runs once on the commit that
  converges: the reviewer runs it before signing `--verdict converged`,
  and the lead before merging. So the review request now tells a reviewer
  whose commit has no passing record to run targeted tests while it has
  findings, and to record the full check with `callboard check` before it
  converges. `describeRun` names who ran a check. `mergeCheck`
  (`src/check.ts`) gives `status` a `Check` line for the open PR's head,
  or the branch tip. It says the check before merging can reuse a passing
  clean record only when that record is for that exact head and the head
  contains `origin/<base>` (or the local base when there is no remote
  ref). The round rules themselves are callboard.101's to write in
  AGENTS.md; this change states only how a check is recorded and when a
  merge can reuse it.
- **Round 3.** The `Check` line had inferred the PR's base from the local
  `origin/<base>` or `<base>`, which can lag GitHub. A PR not yet polled
  also fell back to the branch tip. Now the PR watch stores `baseRefOid`
  beside `headRefOid` (`prs.base_oid`). The line judges reuse only on
  those, says they are as of the last poll, and gives the commands that
  confirm them at merge. Without them it says nothing is reusable. A run
  whose command came from a file the commit does not declare (an ignored
  `GNUmakefile` beside a committed `Makefile`) is recorded as not clean.
  `checkEntryOf` names the declaring file for both the checkout and the
  commit. Pruning, reads, and a run's writes go through the directory as
  opened (`O_NOFOLLOW`, then `/proc/self/fd/<fd>`) rather than resolving
  its path again. `submit` no longer tells the author when to run the
  check.
- **Round 5.** A run checked only the commit's directory for a link, so a
  link in place of the records directory let it write records that readers,
  which open that directory with `O_NOFOLLOW`, never see. A run now opens
  the records directory first and makes and opens the commit's directory
  through it.
- **Trust.** A record is what a session wrote, like a submission. The
  request shows what ran and where the log is, and tells the reviewer to
  rerun the full suite when it doubts the result and to say why.
- **Timing.** The request is composed when its handoff is created, the
  pass after the submission or the author's round. A check that finishes
  later is not in it. A reviewer's own check, run before it converges,
  needs no request: the reviewer has just seen the result.

## Outcome

Shipped on branch `review-reuses-check`, PR #80, which merges this entry.
Criteria 1 to 4 and 6 are met. Criterion 5 was replaced on 2026-12-03, as
described above: a merge may reuse a passing record on the PR's polled
head when that head contains the PR's polled base, once the lead confirms
both at merge time.

Verification, at 367e309:

- The reviewer ran the full `npm run check` through `callboard check`,
  so this change recorded its own check. The run passed on a clean tree
  (exit 0, 1733 s, run by `callboard.99.reviewer`), and its record is in
  `.git/callboard-checks/367e3091d2a096c44c783252962512d1fb27fece/`.
- `test/check.test.ts` covers the rules and prompt text.
  `test/e2e-check.test.ts` covers the CLI, the records, links and FIFOs in
  the records directory, an ignored makefile, `submit`, the composed review
  request, and `status` against a fake `gh` whose base moves. The reviewer
  ran that file on b9120d9 (11 of 11) and the full check on 367e309.
- The review converged in round 7, after findings in rounds 1, 3, and 5:
  Codex's sandbox, pruning through links, blocking reads, the command
  read at the wrong revision, makefile targets, merge reuse judged on local
  refs, an ignored makefile earning a clean pass, `submit` timing advice,
  and a run writing through a linked records root.
- Not covered: a directory swapped while a run uses it. The cost claim,
  one full run saved per review round, is not measured.

## Deferred or Reopen Items

- A handoff composed before its commit's check finished keeps saying no
  check is recorded. Recompose pending review handoffs when a check lands,
  if authors turn out to submit before their checks finish.
- The console does not show checks.
- Callboard does not hold a `--verdict converged` round that has no passing
  record for its commit; the review request asks for one. Hold it if
  reviewers converge without recording.

## Skill Feedback

### pr-guide (beta)

- **Friction.** PR #80's body was asked for. The skill says "Do not impose a
  fixed word count", but the developer's standing preference is a body of
  about 400 words. The first draft ran to 495 words. I cut it to 443 by
  merging the validation bullets and dropping repeated detail, and left the
  rest of the detail in this entry.
- **Confirmation.** "Report validation at its actual strength" held. The
  body says the Codex sandbox check used the records directory as the
  working directory, not `--add-dir`, and that no test swaps a directory
  while a run uses it. It does not claim a broader result.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
- `pr-guide` (beta) — PR #80's body.
