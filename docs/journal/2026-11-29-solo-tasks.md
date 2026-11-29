---
status: shipped
opened: 2026-11-29
updated: 2026-11-29
prs: [6]
---

# Solo tasks, and honest names for converged and finished

## Goal

Run a chore that has nothing to review in one session. Some work, such as
rebuilding and installing the skills-mcp server, either worked or did not,
and the developer wants a short report. Every task had been an author and
a reviewer exchanging rounds through the review bridge, which wastes a
session and needs a bridge that some repositories do not have. The same
change renames the `[done]` attention item to `[converged]`: after
convergence the developer still reads the work, acknowledges it, opens a
PR, merges, and closes the task. This was Callboard task `callboard.7`,
decided with the developer on 2026-11-29.

## Decision Criteria

From the task brief, written before the work (kept outside the
repository; copied here). End-to-end tests with the fake harness show:

- `template list` shows `pair` and `solo` with their roles;
- a task planned with `--template solo` signals `done` and is closed;
- a solo task asks, gets an answer, then finishes;
- a `done` from a session that is not the task's worker is rejected;
- no bridge is required in the repository.

## Scope

Templates that declare their roles; a built-in `solo` template with one
`worker` role; `callboard done --task T --note-file <report>`; the
`[finished]` item and `callboard report show`; the worker's briefing; the
`[done]` to `[converged]` rename, including stored notification keys.
`task add` gets no solo flag: a task's shape follows from the template it
is planned with.

## Evidence

- **Tests** (`test/e2e-solo.test.ts`): `template list shows pair and solo
  with their roles; template set takes one shape`; `a solo task needs no
  bridge: the worker signals done, the developer reads the report, and
  close ends it`; `a solo worker asks, gets the answer, then finishes; ack
  clears the item`; `done is refused unless the task's worker sends a
  report; submit is refused for a solo task; the shape is fixed once a
  session starts`; and `a worker never launches into a path that is not
  its own worktree; a retry reuses its own`. Unit tests are in
  `test/solo.test.ts`.
- **Review findings:**
  1. **P1, round 1, at 5663742. A worker launched into any existing path.**
     Every worker gets the path `<branch-with-slashes-replaced>-worker`,
     and `prepareWorktree` accepted whatever already existed there. So
     branches `chore/x` and `chore-x` shared one checkout, and a checkout
     on another branch was used as is. The reviewer reproduced it with a
     recording stub adapter. Fixed in dda8108: `checkWorkerWorktree`
     requires a worktree of the task's repository with the task branch
     checked out, and otherwise blocks the launch before a launch row is
     written.
  2. **P1, round 3, at dda8108. A developer's checkout on the task branch
     still passed.** Matching repository and branch did not prove that
     Callboard had created the checkout. The reviewer made one with `git
     worktree add -b chore-x <planned path> main` and an untracked
     `developer-notes.txt`, and the worker launched into it. Fixed in
     62c3f9b: reuse also requires `participants.worktree_created = 1`,
     which `prepareWorktree` sets only after it created the worktree
     itself. Retry, reopen, and a re-plan with an unchanged path still
     reuse it.

  The regression test above covers both; the author reports it failing
  with each check disabled.
- **Review result.** Converged at round 5 on 62c3f9b. `npm run check`
  passed with 79 tests (measured by the reviewer and the author). After
  the merge, `main` at c9f9825 passes with 81 tests, which adds the two
  migration tests from #5 (measured on 2026-11-29 for this entry).

## Design and Implementation

- **Turns.** The worker is working until it signals `done` or `ask`. The
  prediction is `worker`, `waiting-on-yao` while a question is open, or
  `finished` after `done`. A report must be non-empty and at most 64 KiB
  and come from the task's worker.
- **Guardrails** (`src/core/prompts.ts`). Nobody reviews a solo task, so
  the briefing and the report are the controls. The worker never opens a
  pull request, never pushes to a branch someone else uses, asks before
  anything leaves the machine, works only in its own worktree, and never
  stops processes it did not start. Callboard enforces what it controls:
  the worker's own worktree, no `submit` for a solo task, and `done` only
  from the worker. It does not block `git push`, because it cannot tell
  which push an answer approved.
- **Rename.** Pushed `done:` keys migrate to `converged:` keys
  (`src/db.ts`), so nothing is pushed twice.

Commits 5663742, dda8108, and 62c3f9b. #6 merged on 2026-11-29 as
c9f9825.

## Outcome

Shipped in #6. When it merged, no real solo task had run yet (PR #6 body).

## Derived Documents

- `docs/design-m1.md`, "Solo tasks" and "Converged and finished tasks, and
  pushes".
- `docs/design.html`.
- `docs/demo-m1.md`, the test map.

## Deferred or Reopen Items

- **First real runs.** Queued after #6: refreshing the installed
  skills-mcp server, and a one-line change in cache-rs (PR #6 body).
- **Not changed** (author, round 2): the reviewer's detached worktree has
  the same path collision between `chore/x` and `chore-x`, and the author
  role reuses any checkout of its branch. Both were left outside this
  task.
- **An explicit outcome for a solo report.** Decided with the developer on
  2026-11-29 and queued as a follow-up task: `done` takes `--outcome
  done|no-go`, and the report labels its evidence and names the skills it
  used. Solo chores do not get journal entries. Taken up in
  [Solo reports: explicit outcome, labeled evidence, skills used](2026-11-29-solo-report-outcome.md).

## Appendix: Skills Invoked

- The record is incomplete: this entry was written on 2026-11-29 from Git
  history, PR #6, and the `solo-template` review thread, and none of them
  names a skill invoked during the effort.
