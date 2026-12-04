---
status: open
opened: 2026-12-03
updated: 2026-12-03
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
5. The check before a merge does not change.

The cost claim, one full run saved per review round, is not measured here.
It needs the test queue's log for a period after this ships.

## Scope

In scope are the `check` signal, its records, `submit`'s output, the
first-review, re-review, and catch-up requests, the author's briefing and
findings prompt, the lane bind for the records, AGENTS.md, and the design
notes. Out of scope: showing checks in `status` or the console, and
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
  as before. The author's briefing and the findings prompt name
  `callboard check` only when the repository declares a command
  (`TaskCtx.check`, read at the branch tip or the base).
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
- **Trust.** A record is what a session wrote, like a submission. The
  request shows what ran and where the log is, and tells the reviewer to
  rerun the full suite when it doubts the result and to say why.
- **Timing.** The request is composed when its handoff is created, the
  pass after the submission or the author's round. A check that finishes
  later is not in it. The briefing and the findings prompt tell the author
  to run the check first.

## Outcome

Open. The criteria are implemented and tested in `test/check.test.ts`
(the rules and prompts) and `test/e2e-check.test.ts` (the CLI, the
records, `submit`, and the composed request).

## Deferred or Reopen Items

- A handoff composed before its commit's check finished keeps saying no
  check is recorded. Recompose pending review handoffs when a check lands,
  if authors turn out to submit before their checks finish.
- `status` and the console do not show checks.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
