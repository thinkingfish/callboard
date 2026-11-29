---
status: shipped
opened: 2026-11-29
updated: 2026-11-29
prs: [9]
---

# Resolve a submitted revision in the author's checkout

## Goal

Record the commit the author meant when it submits a symbolic revision.
On 2026-11-29 the `callboard.11` author ran
`callboard submit --task callboard.11 --revision HEAD` in its worktree,
where HEAD was d9ec41d. `ingestSubmit` (`src/engine.ts`) resolved the
revision with `cwd: task.repo`, the primary checkout, whose HEAD was
`main` at 0eb25e9. Callboard recorded 0eb25e9, the task's base, and handed
the reviewer a re-review of it; the reviewer noticed and asked (Q6).
Earlier authors had all passed a full SHA. `HEAD`, `@`, `HEAD~1`, and other
checkout-relative names mean different commits in different checkouts.
This is Callboard task `callboard.15`.

## Decision Criteria

From the task brief, written before the work:

- an end-to-end test where the fake author submits `HEAD` from its
  worktree while the primary checkout's HEAD differs records the
  worktree's commit;
- a submission of the base commit is rejected with a message of the form
  "0eb25e9 is the base of close-left-race; did you mean the branch tip
  d9ec41d?";
- a commit that is neither on the task's branch nor reachable from it is
  accepted and shown in `attention`;
- `npm run check` passes.

## Scope

`callboard submit` (`src/cli.ts`), `ingestSubmit` (`src/engine.ts`), a
`warning` column on `submissions` (`src/db.ts`), a `[submission-warning]`
attention item (`src/view.ts`), the author briefing
(`src/core/prompts.ts`), and the signals section of `docs/design-m1.md`.
Not in scope: telling the author directly that a signal was rejected; it
appears in the developer's `attention`, as every rejected signal does.

## Evidence

- `test/e2e-submit.test.ts` (measured by the author, 2026-11-29):
  - the fake author, launched in tmux, commits in its worktree and submits
    `HEAD` and then `HEAD~1`. The primary checkout stays on `main`. The
    recorded submission is the worktree's tip with revision text `HEAD`;
    `HEAD~1` is rejected as "`<base>` ("HEAD~1") is the base of feat/demo;
    did you mean the branch tip `<tip>`?";
  - a sender outside any repository, an unresolvable revision, a sender in
    another repository, the base given by SHA, and a later `main` commit
    are each refused;
  - a commit on another branch is accepted with a warning and listed in
    `attention` until the next submission;
  - the tip of a branch already merged into its base is accepted with a
    note.
- The first test fails on the previous code: ingest resolved `HEAD` in the
  primary checkout, which is the base (reasoned from the code, not run).
- `npm run check` passed, 90 tests (measured by the author).
- Agent review converged at round 1 on f5f96a0 with no findings and no
  open questions.
- `test/helpers.ts` now runs the CLI from the test repository. Before
  this, tests ran `submit` from the Callboard checkout and passed only
  because ingest ignored the sender's directory.

## Design and Implementation

`callboard submit` resolves the revision in its own working directory with
`git rev-parse --verify <rev>^{commit}` and records the repository's
shared git directory (`git rev-parse --path-format=absolute
--git-common-dir`). It exits with an error when the directory is not in a
repository or the revision does not resolve. The spool entry carries the
text given, the full commit, and the shared git directory.

`ingestSubmit` refuses a submission whose shared git directory is not the
task repository's, which also covers any worktree of it, and checks that
the commit exists there. A commit already reachable from the base is
refused when the branch has commits of its own; the message names the
branch tip. It says "is the base of" when the commit is the fork point,
and "is on `<base>` and holds none of `<branch>`'s changes" otherwise.

Alternatives considered:

- Refusing every commit reachable from the base would also refuse a
  post-merge review of a merged branch, whose tip is on `main`. Such a
  review ran once in this initiative (skills-mcp, `callboard.2`). When
  the branch tip is itself on the base (merged, or nothing committed yet),
  the submission is accepted with a warning instead.
- Recording the fork commit when Callboard creates a worktree would give
  an exact base, but tasks on existing branches have none recorded. The
  fork point is computed as `git merge-base <base> <branch>`.

A spool entry from an older `callboard` without a resolved commit is
rejected with a request to submit again, not resolved in the primary
checkout.

## Outcome

Shipped on branch `submit-resolve` at f5f96a0: `callboard submit`
resolves the revision in the sender's checkout, ingest refuses a sender
outside the task's repository and a commit that holds none of the
branch's changes, and `[submission-warning]` lists a commit off the
branch. Agent review converged at round 1 on f5f96a0. Opened as #9
(`submit-resolve` into `main`).

While the old `callboard` was still installed, the author's own
`--revision HEAD` submission of this change resolved to 0eb25e9 in the
primary checkout, the bug this entry fixes. It was rejected only because
its input was not in that commit. The author then resubmitted with the
full SHA.

## Derived Documents

- `docs/design-m1.md`, "Signals from agents": where a revision is
  resolved, the new refusals, and `[submission-warning]`.

## Deferred or Reopen Items

- The author is not told when its submission is rejected; the developer
  sees it in `attention` and relays it.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
