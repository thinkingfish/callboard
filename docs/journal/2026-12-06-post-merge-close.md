---
status: shipped
opened: 2026-12-06
updated: 2026-12-06
prs: [114]
beta_skills: [pr-guide]
---

# Close a merged task and its clean worktrees without the lead

A task whose PR merged did not close cleanly, for two separate reasons.
Close kept its clean worktrees after Callboard pushed the branch and the
PR merged by squash (idea I114). And nothing closed an acknowledged,
merged task, nor said what it waited on (idea I188). Callboard task
`callboard.132`. Single-PR lifecycle: the branch `post-merge-close`
merges it, in PR #114.

## Goal

- Close removes a clean worktree whose commit Callboard pushed, or whose
  commit is in the head of the task's merged PR, as it already did for a
  commit in the branch's upstream or merged into the base.
- Once the developer has acknowledged a task and its PR has merged, with
  any docs read given, the watcher closes the task as `callboard close`
  would. Until then, the `[merged]` attention item says what the close
  still waits on, and names no wait that is already over.

## Decision Criteria

Written from the brief before the work:

1. After a Callboard push (no upstream) and a squash merge, close removes
   the clean author and reviewer worktrees.
2. Close keeps a worktree with a commit newer than anything pushed or
   merged, and a dirty one.
3. An acknowledged task whose PR merged closes without the developer or
   the lead. One not acknowledged, a docs task without its read, or one
   whose session is still working stays open. Its `[merged]` item names
   each of these waits that still holds, and no other.
4. Each new test fails on the branch's base.

## Scope

`src/close.ts` (the worktree verdict, the waits, the watcher's close),
`src/engine.ts` (one more step in the pass), `src/view.ts` (the `[merged]`
item), and `src/board.ts` (the console's worktree list uses the same
verdict). Out of scope: the per-task briefing and docs-read gates
themselves (I182).

## Evidence

### I114: why close kept the worktrees

The idea's account of the cause holds. `worktreeVerdict` counted a commit
as pushed only when `<branch>@{upstream}` contained it, and as merged only
when the base did. Callboard pushes with
`git push origin <commit>:refs/heads/<branch>` (`src/publish.ts`), which
configures no upstream. A squash merge puts none of the branch's commits
in the base.

One more fact made a narrower fix unsafe. Git moves `origin/<branch>` on
that push, so checking it would cover the push. But once GitHub deletes
the merged branch, a fetch with `--prune` drops `origin/<branch>`. In
this repository's main checkout, on 2026-12-06, only `origin/HEAD` and
`origin/main` remain. Callboard's own records survive the prune: the
`publishes` row of each push that succeeded, and the PR's head as the
watcher last read it, recorded as `MERGED`.

### I188: why the task stayed open

The `[merged]` item existed. In callboard.89's case the lead's
`converged` delegation covered it (`coverOf` in `src/delegate.ts`), so
the item showed in the lead's delegated list rather than the developer's
attention. Its text said only "callboard close". Nothing in Callboard
closed a task on its own except a scheduled run's (`mergeStep` in
`src/schedule.ts`). That step is the precedent for this one: the watcher
calls `closeTask`, and a refusal is tried again on the next pass.

## Design and Implementation

### Published commits (I114)

`publishedOf(db, task)` collects the commits Callboard pushed and the
merged PR's head. `worktreeVerdict(task, p, pub)` removes a clean
worktree whose commit is contained in one of these, checked in order:

1. the branch's upstream;
2. `origin/<branch>`, when it exists;
3. a commit Callboard pushed;
4. the base (local, origin's, or origin's default branch);
5. the head of the task's PR once it merged.

Containment is `git merge-base --is-ancestor`, so a reviewer's detached
worktree at an earlier round counts too. A commit after all of them, or
any dirt, keeps the worktree, and the message names every check that
failed. Close, its preview, and the console's worktree list all pass the
same record.

The brief's optional step, setting the upstream when Callboard pushes,
is not done. Once GitHub deletes the merged branch, that upstream would
point at a ref that no longer exists, and the record above already
covers what the upstream would. It would also write branch configuration
into the developer's repository.

### The watcher's close (I188)

`mergedCloseWaits(c, task)` lists what the close of a task whose PR
merged still waits on, each with the command that ends the wait when
there is one. The waits, in the order the developer meets them:

- the ending acknowledged (`callboard ack`);
- the review converged, or a solo task's worker done;
- a docs task's read of that round (`callboard docs helped`);
- no park collecting notes;
- each live session ready to take `/exit`.

The session check here leaves out the last step of `deliverable`, which
reads the screen twice, the session's settle time apart (800 ms for
Claude Code and Codex). `deliverable(c, p, { settle: false })` stops
after the session's status, typed hold, hook state, and launch. Attention
and every pass read the waits. With the settle in, each idle session of
each merged task that waited on an acknowledgment cost every attention
call and every pass that time, inside the tick lock in the pass's case.
Review round 1 found this. `closeTask` still settles each session before
it types `/exit`, so a session that only looked idle refuses the close,
which is tried again on the next pass.

It returns null for a task the watcher leaves alone: closed, outside an
active initiative, with no merged PR, or a scheduled run, which its
schedule closes. With delivery off it says so instead: the developer
drives those sessions, and the close stays theirs.

`closeMerged(c)` runs first among the pass's late steps. It calls
`closeTask` for each merged task with no waits, with the reason "closed
by Callboard: PR #N merged, and nothing else waited on the close". A
refusal (a session turned busy) is left for the next pass. The `[merged]`
item text adds "Callboard closes <task> once nothing waits on its close:
it waits on …", and its action gives the first wait's command.

The close types `/exit` and waits up to close-grace for each session,
inside the watcher's pass, as a scheduled run's close already does.

The prompt the author gets when its PR merges said "The developer closes
the task". It now says Callboard closes the task once the developer has
acknowledged it.

## Outcome

Shipped in PR #114 from the branch `post-merge-close`. The review
converged at round 3 on ce18ca0. Criteria 1 to 4 hold, by the tests
below. Close counts a commit as published through Callboard's record of
its push or the merged PR's head, and keeps an unpushed or dirty
worktree. The watcher closes an acknowledged, merged task, and the
`[merged]` item names only the waits that still hold.

Verification: `callboard check --task callboard.132` (full) passed on a
clean tree of ce18ca0 in 8m 44s: 76 unit, 23 CLI, and 38 end-to-end
files (measured). An earlier full run on 446fdfb failed in the existing
merge test of `test/e2e-prwatch.test.ts`. The test read the `[merged]`
item while demo.1's author was still on its merge turn, so the item also
named that session. ce18ca0 makes the test wait until the author's turn
has ended and the session reads idle; the test then passed 3 times alone
and in the full run above. Every test uses the fake harness and fake
`gh`. Nothing ran against real Claude Code or Codex sessions or GitHub.

Tests, each failing on the base (452ace6), with the fix's file copied in
(10 of the 15 in the three files; the other 5 were unchanged):

- `test/worktree-verdict.test.ts`: a push without an upstream counts
  through `origin/<branch>`, then, once that is pruned, through
  Callboard's record. A squash-merged PR's head counts for the author's
  and the reviewer's worktrees. A newer commit or dirt keeps one.
- `test/cli-close-merged.test.ts`: close after Callboard's push and a
  squash merge removes both clean worktrees and keeps an unpushed or
  dirty one. An acknowledged task closes on the pass that sees the merge.
  Without the acknowledgment, the docs read, or delivery, it stays open,
  and its item names only that wait.
- `test/e2e-prwatch.test.ts`: an acknowledged merged task waits while its
  author works on the merge prompt, its item naming only that session,
  and closes with `/exit` once the author's turn ends. A merged task that
  waits on the acknowledgment never settles its idle session: with a
  60-second settle time set on that session, attention and a pass each
  finish within 30 seconds. Before the round-1 fix (3a78a25), attention
  took 60.05 seconds (measured). On the base, the test fails instead on
  the item's naming of the acknowledgment, since the base's attention
  never settles; its timing bound passes there (run on 2026-12-06). The
  existing merge test's expected item text now names the acknowledgment,
  and it pins the merge prompt's new sentence.

## Deferred or Reopen Items

None. Setting the upstream on Callboard's push is not deferred: Design
and Implementation gives the reasons it is not done.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: its rule against listing checks without their limits
  put the body's line that every test used the fake harness and fake
  `gh`, and that nothing ran against real sessions or GitHub, under
  Validation next to the passing full check.

## Appendix: Skills Invoked

The session's record was compacted before this entry closed, so this
list holds the skills the remaining record shows.

- `superpowers:test-driven-development`: tests first, each checked to
  fail on the base.
- `engineering-journal`: this entry.
- `pr-guide` (beta): the body of PR #114.
