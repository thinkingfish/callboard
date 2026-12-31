---
status: open
opened: 2026-12-30
updated: 2026-12-30
---

# Tasks of a stack build on each other's branches

Callboard task `callboard.238`. Single-PR lifecycle: the branch `stack-work`
merges it. This is the plan, for review before any code.

## Goal

A task that depends on another starts when the other's draft PR opens, not
when it merges, and builds on that branch. Its PR shows only its own changes.
When the task below changes, it rebases and keeps its review where its own
changes stay the same. PRs merge from the bottom up.

This is the second of three tasks agreed with the developer on 2026-12-29.
The first, the queue and its links, shipped as #221
([entry](2026-12-30-queue-and-stacks.md)). Briefings that know the whole stack
are the third, and are not built here.

In this entry, the task *below* is the one whose branch a task builds on, and
the tasks *above* are those that build on its branch. That is not always how
the views draw the stack (section 1). A task's *cut* is the commit of the branch below that its own commits start
from.

## Decision Criteria

Written before the implementation.

1. In a stack of three, each PR's file list on its base holds only that task's
   own files: at the start, after a change below, and after each merge.
   Refuted by a test that finds another task's file there.
2. A clean rebase that leaves a task's own changes the same starts no review.
   Every other rebase starts one. Refuted by a carried commit whose own diff
   differs from the reviewed one.
3. No forced push replaces a commit that Callboard did not push itself.
   Refuted by a test where someone else's commit is lost.
4. A task with no link behaves as before: same prompts, same pushes, same
   base. Refuted by any existing test that has to change for a reason other
   than its text.
5. A task already started when the new version first opens the database is not
   asked to rebase, whatever links it has.

## Evidence

### The code, read on commit 9dc8472

- `[ready]` waits until every task waited for has closed or merged (`waited`
  in `src/queue.ts`). A new branch starts from `task.base` (`branchStart` in
  `src/launch.ts`), and the PR opens into `task.base` (`openingOf` in
  `src/publish.ts`).
- About 25 places measure a change from `task.base`: the check's scope, the
  private-name scan, the journal, the diff, the advisor, and the prompts. Most
  go through `forkPoint` or `baseRefFor` in `src/privacy.ts`.
- `nextPublish` refuses a push that does not descend from the branch on origin.
  Callboard never forces one.
- `submit --rebase-of` exists. The reviewer gets the `git range-diff` only when
  that submission itself starts the review. An author's round or a catch-up
  after it drops the line (idea I408).
- `src/carry.ts` keeps a convergence on one more commit that Callboard checked
  itself. It has two kinds today, `journal` and `notes`.
- A stack is drawn from the links within one initiative, whatever the
  repositories (`chains` in `src/core/stacks.ts`). Each task has at most one
  drawn above it, so a second task that depends on the same one is drawn
  elsewhere ("in another stack"), and joins when the first closes.
- `callboard ci run --after` squashes the first PR onto the base, then merges
  the second (`.github/merge-checked.sh`). It refuses two PRs with different
  bases (`askRun` in `src/cirun.ts`).
- `src/conflicts.ts` names the files a merge would conflict on. It uses git's
  own merge base, and compares only PRs with the same base.
- The simulator holds one task (`World.taskId` in `test/sim/scheduler.ts`).

### Git, tried in scratch repositories with git 2.53

- After the branch below is rewritten, `git merge-base` of the two branches is
  no longer the cut. A diff from it blamed the files of the task below on the
  task above. So the cut must be known, not computed from the branches as they
  are now.
- After the task below was squash-merged, merging main into the branch above
  conflicted where both had edited the same line. `git rebase --onto main
  <cut>` did not, and left only the task's own commit. `ci run --after` makes
  that same merge when the second PR builds on the first, so it would report
  conflicts that the rebase does not have.
- For a clean rebase, `git merge-tree --write-tree --merge-base=<old cut>
  <new cut> <old head>` gave exactly the rebased tree.
- A rebase can be clean and still change the task's own diff: when the task
  below takes over a file that the task above also added, that file leaves the
  diff.
- `git push --force-with-lease=refs/heads/<branch>:<commit>`, with the commit
  written out, was refused once someone else had pushed, even after their
  commit was fetched. Repeating a push that had arrived changed nothing.

### GitHub

- **A base branch that is deleted.** GitHub's changelog of 2020-05-19 says that
  when a PR merges and its branch is deleted, open PRs into that branch are
  retargeted to the merged PR's base, not closed. I found nothing from GitHub
  on a branch deleted another way (`git push --delete`, or the API). This
  repository does not delete branches on merge
  (`delete_branch_on_merge: false`), so the merge alone retargets nothing.
  None of this has been tried yet; see choice 6.
- **CI after a retarget.** A workflow on `pull_request` runs by default when a
  PR is opened, reopened, or pushed to. A changed base is an `edited` event,
  which starts nothing. So the base must change before the rebased commit is
  pushed. Our workflow has no branch filter, so it runs on a PR into any
  branch.
- **GitHub's own stacks.** They are further along than when last looked at. The
  `gh-stack` extension is at v0.3.0 (2026-10-26), GitHub documents the feature,
  and it rebases the PRs above after a merge. One site outside GitHub says it
  became generally available on 2026-10-06. I could not confirm that on
  GitHub's pages, which give no status. This plan does not use it. If someone
  turns our PRs into a GitHub stack, GitHub may move the upper branches
  itself. Callboard then finds a head it did not push, and stops.

## Plan

### 1. What a task stands on

`tasks` gets one column, `stacked_on`: the task whose branch this one builds
on, or NULL. `tasks.base` keeps its meaning: the branch the work finally merges
into.

**It follows the links, not the drawing.** The drawing gives each task one
neighbor above, because a column in a pane has room for one. Git has no such
limit. If only drawn neighbors built on each other, the second of two tasks
that depend on one would wait for the merge, which the developer decided
against, only because it was linked later.

- **Two tasks depend on one.** Both start at its draft and build on its branch.
  Each PR has that branch as its base. After it merges, both are retargeted and
  rebased, and neither waits for the other.
- **A task depends on two.** A branch has one base. It builds on the one that
  already holds the other, as when A is below B and the task needs both: it
  builds on B. If neither holds the other, it waits until all but one have
  merged, then builds on the one left.
- **The task it depends on is in another repository**, has another base, or is
  a solo task. There is no branch to build on: a solo task has no review, and
  Callboard does not publish it. It waits for the close or merge, as now, and
  starts from its own base. In a stack drawn A, B, C with only B in another
  repository, C starts once B merges, and is not stacked.

**It changes only by an event about the link itself**, never because the
drawing changed. It is set when the task starts, or when `task after` links a
task that is already running. It ends when the branch stands on `tasks.base`
after the merge below, or when the link is cleared. So when a sibling closes
and the drawing joins two tasks, nothing happens to their branches. A running
task that gets a second link keeps its base, unless the new task below already
holds the old one; its PR then waits for both to merge.

The views say what the drawing cannot. A stacked task's `Stack` line adds
"builds on callboard.237's branch", also when it is drawn in another stack. A
drawn neighbor in another repository reads "waits for its merge: another
repository".

The cut is read from git, not stored. Of the commits Callboard recorded for the
task below (submissions, rounds, pushes) and the merge base with `tasks.base`,
it is the latest one that the branch contains. These are ancestors of the
branch, so git keeps them after the branch below is rewritten. If there are two
such commits and neither contains the other, as after main is merged into an
upper branch, the cut is unknown. Then nothing carries over, and the check is a full
one.

One function, `standsOn(db, task, commit)` in a new `src/stackwork.ts`, answers
with the cut and the branch the PR should target. Every place that measures a
change from `task.base` asks it instead. For a task that stands on nothing it
gives today's answer.

`callboard check`, `check:quick`, and `submit` can run in a sandbox without the
database. They read the cut from a file beside the recorded checks, as they
read `ci-tasks.json` now. `CALLBOARD_CHECK_BASE` is fixed when a session
starts, so for a stacked task the file goes before it.

### 2. Start at the draft

A linked task is `[ready]` once the PR of the task it is to build on is open,
draft or not, and every other task it waits for has closed or merged, or is
held by that branch (section 1). The item says which PR it starts from.

Where drafts are off, what counts is the converged review of the task below.
That is the moment a draft would open, and the branch starts from the commit on
this machine, so nothing needs GitHub yet.

The new branch starts from the latest converged commit of the task below, not
from its branch's tip, which may hold work nobody reviewed. The author's
briefing names the task below, the cut, and the rule for changes: work above
the cut, and leave the lower task's code to its author. A session runs in a
worktree of its own, as now.

If the developer starts the task earlier, it starts from main and is asked to
move onto the branch below once that converges. The same happens when
`task after` links a task that is already running. A task that started before
this version has no `stacked_on`, and nothing gives it one by itself.

### 3. The PR's base

The PR opens into the branch below. If that branch is not on origin yet, the
open waits.

When the PR below merges, Callboard sets the base of the PR above to
`tasks.base` with `gh pr edit --base`, through the same guarded child as its
other writes: it reads the PR first, and changes the base only from the branch
below. If GitHub has retargeted it already, there is nothing to do. A base
that is neither is someone's choice, so Callboard leaves it and tells the
developer. Callboard deletes no branch, and closing the task below says not to
delete its branch while a PR still targets it.

The order after a merge is: retarget, rebase, push. Between the first and the
last, the PR also lists the commits of the task below. The `Check` line says
that it is not to be merged and why.

**An upper PR stays a draft** until its base is `tasks.base`, also when the
developer approved it as ready. GitHub merges no draft, so nobody can merge it
into the branch below by mistake. Callboard marks it ready once it is at the
bottom.

### 4. Rebase when the task below changes

A rebase is *owed* when the branch does not stand on what it should:

| The task below | Should stand on | Not owed when |
| --- | --- | --- |
| has an open PR | its latest converged commit that Callboard pushed (with drafts off, its latest converged commit) | the only commits since the cut are ones Callboard checked itself, such as a journal's close |
| merged | `tasks.base` on origin, with the merge in it | never |
| closed, abandoned | the cut it has | always, until the developer decides (section 6) |

So neither an unreviewed push below nor a revision still under review asks
anything of the task above.

**When the author is asked:**

- *Working on a first submission or on findings:* the findings prompt says so
  and gives the commands. `callboard submit` refuses a commit that owes a
  rebase, with the same commands. A plan (`--plan`) is not refused.
- *Its review is under way:* nothing, until the reviewer answers.
- *Converged:* a prompt of its own (follow-up `restack`), before the journal's
  close. Several changes below that arrive before it is typed make one prompt.

The prompt says what changed below: the commits, the files, and which files the
rebase would conflict on. Those come from `tryMerge` in `src/conflicts.ts`,
given the cut as the merge base; the same call gives the tree that the carry
below compares with. For a stacked task this prompt replaces the one of #216
about main, which would have the author merge main in. When main moves, only
the bottom task hears of it, and the others get it through the branch below.
The prompt gives the exact commands, with commit IDs that are
already on this machine:

    git rebase --onto <new> <cut>
    callboard submit --task <task> --revision HEAD --rebase-of <old head>

**What happens to the review.** A third kind of carry, `rebase`, keeps the
convergence when all of these hold:

- the submission rebases the commit the convergence stands on;
- the new cut is the one asked for;
- the tree is exactly what `git merge-tree` gives for that rebase, so there was
  no conflict and nothing else was edited;
- the task's own diff, compared by its added and removed lines in each file,
  and its commit messages are the same before and after.

Otherwise it is reviewed. The request gives the reviewer the old and new cuts
and the `range-diff`, and asks them to check what the rebase changed. A git too
old for this `merge-tree` gives no carry, so the commit is reviewed.

This looks at text only. A change below can break the code above without
touching it, so the tests run again on every rebased commit: CI on the push, or
the recorded check where `check.full` is `local`. The usual waits on that
result apply.

**The reviewer is told of a rebase however the review starts (I408).** For any
request, Callboard compares the commit with the one last reviewed. If it does
not descend from it, the request carries the rebase line, with or without
`--rebase-of`.

### 5. The forced push

A rebased branch that is on GitHub needs one. Callboard makes it only when all
of these hold:

- the task has `stacked_on`, and Callboard opened its PR or pushed its branch;
- the branch is the task's own, and not `tasks.base` or the default branch;
- the commit converged, by a review or a carry, and is a rebase asked for in
  section 4;
- the head of the branch on GitHub, read just before, is the commit Callboard
  last recorded as pushed.

The push is `--force-with-lease=refs/heads/<branch>:<that commit>`, with the
commit written out. GitHub compares it as it takes the push, so a commit that
arrives in between is never replaced. It never uses `--force`, and never
the short form of the lease, which trusts what was last fetched. If any
condition fails, nothing is pushed, and the developer gets the `[publish]`
item of today. A push whose answer was lost is made again with the same lease,
which is harmless. Everywhere else the rule stays: Callboard never forces a
push. The texts that say so are corrected for stacked tasks.

**The alternative** is to add a merge commit that takes the new base in with
the cut as its merge base. I tried it: it needs no forced push, and the PR's
files are right. But the PR keeps listing every commit of the tasks below after
they are squash-merged, which the brief rules out. The branch above would also
carry that history. So I recommend the rebase; see choice 1.

### 6. Merge from the bottom up, and trouble below

A PR waits for every task its own depends on, whether it builds on it or not.

**The `Check` line** of an upper PR begins "Not to merge yet: it waits for
PR #N (task) below it". The `[converged]` item says the same, a delegate with
`converged` is refused, and a scheduled auto-merge waits. If a PR is merged
into the branch below anyway, Callboard does not count the task as merged or
close it, and tells the developer.

**Testing a stack before it merges.** An upper PR's own CI run tests it with
the branch below as it is on GitHub, not with main as it is now.
`callboard ci run <task> --after <below>` is to answer that. For a PR that
builds on the other, directly or through others, Callboard asks for the upper
branch merged with `tasks.base` as it is now. That branch already holds the
other's commits, so nothing is squashed first, and the workflow needs no
change. It is refused while a rebase is owed, since the branch then holds an
old version of the one below. As with any `--after`, the result is reported and
never decides a merge. The notes on open PRs that conflict with each other
compare PRs by `tasks.base`, and leave out a PR and those it builds on.

**An approved text** stands after a rebase that carried over, since the change
it describes is the same. After a rebase that was reviewed, it also stands, as
it does today after any later revision. The rebase prompt asks the author to
reread it and to ask for a new approval if it is no longer true. The
developer's item names the files whose own change differs since they approved.

**When the task below is parked, abandoned, or rethought,** the tasks above keep
working. Each author gets one message saying what happened and that nothing is
asked of it yet. The developer and delegates get one `[stack]` item that names
the tasks above. "Rethought" means that its author submitted a new plan, or that
its PR was closed without merging while the task stays open. For an abandoned task the item gives the two
ways on:

- drop it: `callboard task after <task> --clear <below>`, after which the task
  above is asked to rebase onto main without it;
- keep it: reopen the task below.

**Cost.** After each merge every task above it rebases once, so a stack of
three makes three rebases, each with a run of CI and, when clean, no review.

**The first user** is to be a planned stack that splits the big source files
(idea I422). It is the hard case. When a task moves code to another file and
the task below then edits that code, the rebase either conflicts or changes the
task's own diff, so it is reviewed every time. The guide will advise keeping
the files of such layers apart, as that idea already proposes with one layer
for each file, and letting a layer converge before the next one starts, which
starting at the draft gives. In that stack each layer touches other files, and
clean rebases carry.

### Where the code goes

- `src/core/stackwork.ts`, new and pure: what a task should stand on, whether a
  rebase is owed, and what the PR's base should be.
- `src/stackwork.ts`: reads the facts for it, the cut, and the file for
  sandboxes.
- `src/core/publish.ts`, `src/publish.ts`: the acts `retarget` and
  `force-push`, and the wait for the branch below. `src/guardedwrite.ts`: the
  base's write.
- `src/carry.ts`, `src/core/carry.ts`, `src/core/predict.ts`: the `rebase`
  carry.
- `src/queue.ts`, `src/launch.ts`: readiness and the start.
- `src/conflicts.ts`: a merge base given to `tryMerge`. `src/cirun.ts`: a run
  after a PR that the task builds on.
- `src/engine.ts`, `src/core/prompts.ts`: the follow-up, the messages, and the
  rebase line. `src/view.ts`: `Check` and `[stack]`.
- `src/db.ts`: the column, with its schema fixture.
- The guide (`workspace.md`, `publication.md`, `review.md`, `attention.md`), the
  design note, and `AGENTS.md`, which says that Callboard never forces a push.

### Tests, each written first and seen to fail

- `test/stackwork.test.ts` (unit): every combination of the facts for "owed"
  and for the PR's base, checked against rules, as
  `test/publish-decision.test.ts` does.
- The same file: every set of links among four tasks, in one and in two
  repositories, for which task each builds on, whether it is `[ready]`, and
  that closing or linking one task never changes what an unrelated one builds
  on.
- `test/publish-decision.test.ts`: the new acts and conditions, each with a rule.
  Among them: no forced push without every condition of section 5.
- `test/carry.test.ts`: a clean rebase carries. A conflict, an extra edit, a
  changed message, a file taken over below, and a wrong cut do not. A journal's
  close carries before and after a rebase.
- `test/cli-stack-work.test.ts` (CLI, real git, fake `gh`): a stack of three
  through a change below, a conflict, and the three merges in order, with
  criterion 1 checked at each step. Also someone else's push before a forced
  one, two tasks on one branch, a drawn neighbor in another repository,
  `ci run --after` within the stack, a retarget GitHub made first, an answer lost at each write, and a task
  below that is parked, abandoned, and closed.
- An end-to-end file for one restack prompt reaching a session and its answer.
- `test/migration.test.ts`: a started task with a link stays unstacked.

The simulator models one task, and giving it three would change every part of
it. The CLI test instead makes the order of events a parameter: it runs the
stack of three through the orders in which the changes, polls, and merges can
arrive. I would file a simulator with several tasks as an idea.

The schema and the engine put the PR in the full check's scope. CI runs it on
the draft PR.

## The developer's choices

Each has a recommendation, which the implementation follows unless the
developer says otherwise. Choice 6 needs a yes.

1. **Rebase with a forced push, or a merge commit without one?** Recommended:
   the rebase, with the lease of section 5. It is the first forced push
   Callboard makes.
2. **What starts the next task where drafts are off?** Recommended: the
   converged review. The other way is the PR's opening, which waits for the
   approval of its text.
3. **Rebase at each converged change below, or only once it merges?**
   Recommended: at each, since conflicts then show while the author still knows
   the code. The other way saves CI runs, but the PR shows the wrong changes
   whenever the branch below was itself rebased.
4. **Does an approved text stand after a rebase that needed a review?**
   Recommended: yes, with the changed files named. The other way asks again
   each time.
5. **Does an upper PR stay a draft until it is at the bottom?** Recommended:
   yes, so GitHub itself refuses an early merge. The cost is that collaborators
   see "draft" on a PR that is approved.
6. **May I try GitHub's behavior in a scratch repository?** It would be private,
   under the developer's account, and deleted afterward. It would settle what
   happens to a PR when its base branch is deleted, by the merge and by a push,
   and that a retarget followed by a push starts CI on the new base. The design
   does not depend on the first, but it does on the second. I will ask with
   `callboard ask` before the implementation is submitted. Without a yes, the
   entry says that this was not tested.

7. **Do two tasks that depend on one both build on it?** Recommended: yes, as
   section 1 says. The other way is that only the drawn neighbor does, and the
   second waits for the merge.

## Outcome

Open: the plan is under review, and nothing is built.

## Appendix: Skills Invoked

- `engineering-journal`: this entry.
- `technical-prose`: the wording of this entry.
