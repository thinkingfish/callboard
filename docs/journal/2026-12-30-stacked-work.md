---
status: shipped
opened: 2026-12-30
updated: 2026-12-30
prs: [230]
---

# Tasks of a stack build on each other's branches

Callboard task `callboard.238`. Single-PR lifecycle: the branch `stack-work`
merges it. The plan was reviewed before any code (five rounds, converged on
7db92fc); it is kept below as agreed, and [Results](#results) says what came
of it and where the code differs.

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
the views draw the stack (section 1). A task's *cut* is the commit of the
branch below that its own commits start from.

## Decision Criteria

Written before the implementation.

1. In a stack of three, each PR's file list on its base holds only that task's
   own files: at the start, after a change below, and after each merge.
   Refuted by a test that finds another task's file there.
2. A clean rebase that leaves a task's own changes the same starts no review.
   Every other rebase starts one. Refuted by a carried commit whose own diff
   differs from the reviewed one.
3. No forced push replaces a commit unless git confirmed that Callboard's own
   push put it on that branch of that repository, or the developer named that
   commit. Refuted by a test where any other commit is replaced.
4. No push of a task publishes a commit of a task below that is not on GitHub
   already. Refuted by a test where one gets there that way.
5. A task with no link behaves as before: same prompts, same pushes, same
   base. Refuted by any existing test that has to change for a reason other
   than its text.
6. A task already started when the new version first opens the database is not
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
- `nextPublish` pushes a converged commit before it looks at whether there is a
  PR to open (`src/core/publish.ts`).
- A push is recorded as done when git said so, or when GitHub is found to have
  the commit (`settlePush` in `src/publish.ts`). So the record does not say who
  put it there. It does not name the repository either.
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
- `git push --porcelain` tells an update this push made (flag space, `+`, or
  `*`) from a commit that was there already (`=`).
- A clean rebase can keep every added and removed line and still lose a change
  of file mode, when the task below makes the same one.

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

A new table, `stack_moves`, keeps what each task is to stand on. A row is one
*move*: the task, what it builds on (another task, or `tasks.base`), the commit
of it to stand on, when that was decided, and when the move was *settled*. A
start on the branch below is the first move. Every rebase asked for in section
4 is another, also when only the commit changes and not the branch. A row is
only ever settled, never edited. So the latest row is where the task is going,
and the rows from the last settled one on are where it may still be. A task
with no row was never stacked. `tasks.base` keeps its meaning: the branch the
work finally merges into.

**A move is settled** when the converged commit stands on the commit asked for,
and GitHub has nothing older:

- *The task has a PR:* one poll shows it with the new base branch and with that
  converged commit as its head.
- *It has no PR, but its branch may be on GitHub:* a read of the branch there
  gives that converged commit. A branch may be there from the moment a push of
  it starts, whatever became of the push or of the open after it.
- *Neither:* no push of it was ever started, or none is under way and GitHub
  says it has no such branch.

The rebase in the author's worktree, or its submission, does not settle it.
Until then the move is pending, over any restart. While it is pending:

- the earlier row still names the old base, so the old cut can be found, also
  after a link was cleared or replaced twice;
- the PR may be retargeted from any base of those rows, and the forced push of
  section 5 is still allowed;
- Callboard does not mark the PR ready, and the `Check` line and every merge
  hold say why.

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

**What a task builds on changes only with an event about the link itself**,
never because the drawing changed: the task starts, `task after` links it while
it runs, the PR below merges, or the link is cleared. The last two move it to
`tasks.base`. So when a sibling closes and the drawing joins two tasks, nothing
happens to their branches. A running task that gets a second link keeps its
base, unless the new task below already holds the old one; its PR then waits
for both to merge.

`task after` refuses to link a task whose PR is open and marked ready, since
that PR could then be merged into the branch below. It gives the command that
makes it a draft (`gh pr ready --undo`). Once the task is at the bottom again,
the developer marks it ready with `callboard pr ready`.

The views say what the drawing cannot. A stacked task's `Stack` line adds
"builds on callboard.237's branch", also when it is drawn in another stack. A
drawn neighbor in another repository reads "waits for its merge: another
repository".

The cut is read from git, not stored. Of the commits Callboard recorded for the
every task it ever stood on (submissions, rounds, the targets of its moves)
and the merge base with `tasks.base`, it is the latest one that the branch
contains. These are ancestors of the branch, so git keeps them after the branch
below is rewritten. If there are two such commits and neither contains the
other, as after main is merged into an upper branch, the cut is unknown. Then
nothing carries over, and the check is a full one.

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

The new branch starts from the *target*: the latest converged commit of the task
below. It is not the branch's tip, which may hold work nobody reviewed. This is
the one rule for where a task should stand, at the start and at every later
rebase, with drafts on or off. The author's
briefing names the task below, the cut, and the rule for changes: work above
the cut, and leave the lower task's code to its author. A session runs in a
worktree of its own, as now.

If the developer starts the task earlier, it starts from main and is asked to
move onto the branch below once that converges. The same happens when
`task after` links a task that is already running. A task that started before
this version has no row, and nothing gives it one by itself.

### 3. The PR's base

**Nothing is pushed before what it builds on.** A push sends every commit GitHub
lacks, so pushing an upper branch would publish the tasks below it. With drafts
off, that could be work whose publication the developer has not approved, or a
commit held for a private name. Before each push of a stacked task, Callboard
reads from GitHub the head of the branch below, in the repository the push goes
to. The cut must be in it, or in `tasks.base` there. If it is in neither, the
push waits, and the item says for which task. A branch on GitHub that lags the
cut therefore holds the push too, as does an owed rebase. The private-name scan
of the upper task stays on its own commits, since its author cannot reword the
others'.

The PR opens into the branch below, after that same read.

When the PR below merges, or the link is cleared, Callboard sets the base of
the PR above to `tasks.base` with `gh pr edit --base`, through the same guarded
child as its other writes: it reads the PR first, and changes the base only
from one the pending move is leaving. If GitHub has retargeted it already,
there is nothing to do. A base that is neither is someone's choice, so
Callboard leaves it and tells the developer. Callboard deletes no branch, and
closing the task below says not to delete its branch while a PR still targets
it.

The order after a merge is: retarget, rebase, push. Between the first and the
last, the PR also lists the commits of the task below. The move is pending all
that time, so the PR is neither marked ready nor to be merged.

**An upper PR stays a draft** until its move to `tasks.base` is settled, also
when the developer approved it as ready. The new base alone is not enough.
GitHub merges no draft, so nobody can merge it into the branch below by
mistake. Callboard then marks it ready.

### 4. Rebase when the task below changes

A rebase is *owed* when the branch does not stand on what it should. Callboard
then records the move, or moves the pending one's target by adding a row:

| The task below | Should stand on | Not owed when |
| --- | --- | --- |
| is open | the target of section 2 | the only commits since the cut are ones Callboard checked itself, such as a journal's close |
| merged | `tasks.base` on origin, with the merge in it | never |
| closed without a merge | the cut it has | always, until the developer decides (section 6) |

A revision below that is under review asks nothing of the task above, since the
last converged commit stays the target until the next one converges.

The target does not depend on whether that commit is on GitHub. If the task
below converged on A2 while GitHub still has its A1, a task above starts on A2,
or is asked to move there, and is never sent back to A1. Section 3 holds its
push until A2 is on GitHub. If A2 cannot be published, as with a private name in
it, the task below converges on another commit, and the one above rebases once
more.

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
- the task's own diff is the same before and after: the same paths, each with
  the same status, the same old and new mode and type, and the same added and
  removed lines, or, for a file that is not text, a symbolic link, or a
  submodule, the same old and new content;
- its commit messages are the same.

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

- the task has a pending move;
- the branch is the task's own, and not `tasks.base` or the default branch;
- the commit converged, by a review or a carry, and stands on the commit that
  move asks for;
- the head of the branch on GitHub, read just before, is a commit that
  Callboard is known to have put there.

**What counts as known.** Pushes run with `--porcelain`. The record gets the
repository, the branch, and whether git confirmed that this push updated it.
Only a confirmed update counts, in the same repository and branch. A commit
found there already does not, whether someone else pushed the same one first,
an answer was lost, or the push went by a path on this machine. Neither does a
push recorded before this version. The commit is then still published, as
now, but it gives no right to replace it.

In those cases nothing is pushed, and the `[publish]` item names the commit on
GitHub and asks the developer. `callboard pr retry <task> --over <commit>`
allows a forced push over that one commit. It is refused if the branch has
moved on, and it covers no later one. A lost answer thus costs the developer a
question at the next rebase. Guessing would cost more.

The push is `--force-with-lease=refs/heads/<branch>:<that commit>`, with the
commit written out. GitHub compares it as it takes the push, so a commit that
arrives in between is never replaced. It never uses `--force`, and never the
short form of the lease, which trusts what was last fetched. If another
condition fails, nothing is pushed either, and the developer gets the
`[publish]` item of today. A push whose answer was lost is made again with the
same lease, which is harmless. Everywhere else the rule stays: Callboard never
forces a push. The texts that say so are corrected for stacked tasks.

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
change.

That is true only if the upper branch holds the version asked about. Both heads
are read from GitHub, and the lower one must be an ancestor of the upper one.
Otherwise the request is refused, and says which task has to rebase first. In a
stack A, B, C, after A changed and before B is rebased and pushed, C still
stands on what B last pushed, so `C --after A` is refused though C itself owes
nothing. There is one exception: if all that the upper branch lacks are commits
Callboard checked itself, such as a journal's close, the run is made. It is
recorded for the lower commit it does hold, and the report names the ones it
left out. Without that, no stack could be tested once the lowest PR is ready to
merge, since its journal closes last. As with any `--after`, the result is
reported and never decides a merge. The notes on open PRs that conflict with
each other compare PRs by `tasks.base`, and leave out a PR and those it builds
on.

**An approved text** stands after a rebase that carried over, since the change
it describes is the same. After a rebase that was reviewed, it also stands, as
it does today after any later revision. The rebase prompt asks the author to
reread it and to ask for a new approval if it is no longer true. The
developer's item names the files whose own change differs since they approved.

**When the task below is parked, abandoned, or rethought,** the tasks above
keep working. Each author gets one message saying what happened and that
nothing is asked of it yet. The developer and delegates get one `[stack]` item
that names the tasks above. "Rethought" means that its author submitted a new
plan, or that its PR was closed without merging while the task stays open. For
an abandoned task the item gives the two ways on:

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
- `src/db.ts`: the table, and what a push record gains, with their schema
  fixture.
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
- `test/publish-decision.test.ts`: the new acts and conditions, each with a
  rule. Among them: no forced push without every condition of section 5, no
  push before what it builds on is on GitHub, and nothing marked ready while a
  move is pending.
- `test/carry.test.ts`: a clean rebase carries. A conflict, an extra edit, a
  changed message, a file taken over below, a mode change made below too, and a
  wrong cut do not. A journal's close carries before and after a rebase.
- `test/cli-stack-work.test.ts` (CLI, real git, fake `gh`): a stack of three
  through a change below, a conflict, and the three merges in order, with
  criterion 1 checked at each step. Also someone else's push before a forced
  one, two tasks on one branch, a drawn neighbor in another repository, `ci run
  --after` within the stack, a retarget GitHub made first, an answer lost at
  each write, and a task below that is parked, abandoned, and closed.
- The same file, for what the first review found: with drafts off, an upper PR
  approved first while a private name holds the push below, and a branch below
  that lags on GitHub; a restart between the rebased submission and its push,
  after a merge and after a mere change below; a link cleared and one replaced
  after the PR is published; a link refused for a ready PR; someone else
  pushing the same commit first, then a rebase, with and without `--over`; and
  `C --after A` before B is pushed again.
- The same file, for the second review: a push that arrived and an open that
  failed, then a merge below, the rebase, a restart, and the retry, which must
  force the push and open the PR; and a start and a rebase, each with the exact
  cut asserted, while the task below converged on A2, which rewrote A1: with
  drafts on and A2 not pushed yet, and with drafts off before its first PR.
- An end-to-end file for one restack prompt reaching a session and its answer.
- `test/migration.test.ts`: a started task with a link stays unstacked, and an
  old push record gives no right to force.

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
   Callboard makes. Where Callboard cannot prove that it pushed the commit it
   would replace, it asks the developer.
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

## Results

Against the criteria. The tests are CLI tests with real git and a fake `gh`,
unless another kind is named.

| # | Held? | What shows it |
| --- | --- | --- |
| 1 | Yes | `test/stack-three.ts` takes a stack of three through a change below, a conflict, and three merges, in four orders, and compares each open PR's file list with its task's own file after every step (`cli-stack-order`, `cli-stack-conflict`) |
| 2 | Yes | The same runs count converged rounds for each task: only the changed task and the one with a conflict have a second. `test/carry.test.ts` refuses a changed line, message, mode, or cut |
| 3 | Yes, after a fix | `cli-stack-force`: the default branch, a second push URL, another repository, and another commit are each refused. `cli-stack-work` and `cli-stack-writes`: someone else's commit stays, also when it is the same commit Callboard was about to push, until the developer names it. `publish-decision` checks every combination of the facts |
| 4 | Yes | A private name holds the push of the task below, and nothing of the one above reaches GitHub |
| 5 | Mostly | See below |
| 6 | Yes | `test/migration.test.ts` upgrades every fixture with a linked task and an old push: no move, and no right to replace a commit |

**Criterion 5.** Existing tests changed in these ways. A task with no link
gives the same prompts and pushes. The start line of a *linked* task now
names what it waits for, so `cli-lanes` expects other words. `[stack]` is a new
kind that `attention-sections` has to place. `conflicts` compares a result that
gained a field. A push row says where it went.

**What the tests found while it was built.** Each has its test:

- A branch can contain the commit asked for and still hold work the task below
  took back. So "stands on" compares the cut, not only the ancestry.
- A private name found in an upper branch was answered with
  `git reset --soft main`, which would have squashed the tasks below into it.
- A base change whose answer was lost before GitHub had it waited for the
  developer. It only repeats a write guarded by the base it leaves, so it is
  now made again, as an interrupted push is.
- `callboard journal` gave an entry of the task below the number of the PR
  above.

**What the review of the code found.** Seven gaps, each now with a test that
failed on 31781d1:

- The plan ruled out forcing the base and the default branch, and the code did
  not check. Now it does, and an answer that names no default branch counts
  as a no.
- A forced push went to every push URL of origin, also to an unchecked copy on
  this machine. And `--over` was good for any repository and any later commit.
- With drafts off, an upper PR approved as ready opened ready, and so could be
  merged into the branch below. It opens as a draft now, and the request
  waits.
- After main was merged into an upper branch and its link cleared, the unknown
  cut counted as clean, so the dropped task's work stayed. The same unknown
  cut kept the branch from ever being pushed while the link stood, and gave a
  scope where the plan promised a full check.
- The base was read from `origin/main`, which may be from a repository origin
  named before.
- "Merged" had two meanings: git's for readiness, GitHub's for holds. A task
  merged by hand held the one above for good, and a squash merge in another
  repository kept it from starting. There is one answer now.
- With drafts off and nothing ever pushed, an unreachable GitHub ended the
  task's whole pass.

The next round found two of these half fixed. With no PR to go by, a stale
`origin/main` still made the task below look merged, and where the fetch failed
the upper branch moved to main past the check of what GitHub has. On the old
code, two of the tests in `cli-stack-stale` show another task's unpublished work
reaching GitHub that way. A move now needs a successful fetch, and the check
covers a task that is back on its base. And a PR merged into some other branch
counted as merged unless its task was itself stacked; now it has to have gone
into the task's own base.

That last fix left a warning that its own advice could not end: with the work
brought into main, the item and the hold on the close stayed until the link was
cleared. A pass now records the work as arrived, after a fetch.
Until then nothing that waits for the task goes on, whatever this repository's
copy of main shows; at first readiness and the merge hold still went by it.

The advisor's reading of the converged change found two more. A task planned as
solo started from the unmerged branch below, though nobody would ask its worker
to rebase; it now waits for the merge. And the cut looked only at moves since the last settled one. Once the
task below had merged and the rebase settled, a commit from before that rebase
was measured from main, so the merged task's files were named as changed since
the approved text. The cut now looks at all moves. That makes no branch
ambiguous that was not: a move settles only once all the branch still contains
from below is in the base or in the branch it builds on.

Main then took in retries by themselves for publishes that cannot reach GitHub
(#228). A new base for a PR follows that rule too, as the other steps do.

The advisor's next reading found two more. What GitHub has is read before a
stacked push or open, and a read that failed was only logged: no attention item
said so, and every pass asked again. It now counts as a failed attempt at the
step it held up, with the same pauses and the same items, though nothing was
sent. The review then found a second read, of whether GitHub shows a move,
that still ran on every pass; it now keeps to the same pauses. And a task added with a solo template was offered at the draft below
until it was planned. It now counts as solo by the template it would be planned
with.

Main then took in runs of CI that Callboard asks for by itself (#227), which
gave `callboard ci run --after` a second reader. Such a run merges the other PR
first, and its result may count once that PR has merged. One within a stack
merges nothing first, but carries the other task's commit too. As merged by
text alone, #227's rules took it for one of theirs: it held up the ordinary run
after main moved, and the `Check` line told it twice. They now leave it out. An
upper PR is retested only once it merges into the base of its task and its
author has rebased it. #227 already waited for the first. The second matters
only where someone marks the PR ready on GitHub before the rebase.

The review of that merge found that a request for a run within a stack read
each branch again after it had checked it. A push in between could have been
recorded, and a pass told, as one that holds the task below. Each branch is now
read once for a request, and a PR from another branch than its task's is
refused.

While main is merged into an upper branch and not into the one below, GitHub
also lists main's changes in the upper PR. That ends when the lower task takes
main in or merges.

**Where the code differs from the plan.** The function is `measuredFrom`, with
`cutOf` and `baseOf` beside it, not one `standsOn`. The notes about trouble
below have a file of their own, `src/stacktrouble.ts`. Tests are split over
several `test/cli-stack-*.test.ts` files, to stay within the CPU limit of a
file.

**GitHub, tried** (2026-12-30, in a private scratch repository with a
`pull_request` workflow and eight small PRs, as the developer allowed; choice 6):

| Tried | What GitHub did |
| --- | --- |
| Squash-merge the lower PR, set the upper one's base to `main` | The upper PR listed both tasks' files. No CI run started within 12 s |
| Then push the rebased branch with the lease | The PR listed only its own file, and CI ran on the new head with `main` as its base |
| Delete the lower branch by a push, its PR not merged | Both PRs closed |
| `gh pr merge --squash --delete-branch` on the lower PR | The upper PR **closed** (`base_ref_deleted`) |
| Change the closed PR's base, or reopen it | Both refused |
| Push the lower branch back, reopen, change the base | It worked |
| Merge with the repository setting that deletes merged branches | GitHub set the upper PR's base to `main` itself |

So the order retarget, rebase, push gets the right CI run. The plan did not
rely on a deleted base, but a common command closes the upper PR. The `Check`
line of the lower PR therefore says to keep the branch, and `[pr-closed]` gives
the commands that bring the PR back, since plain reopening is refused.

**Killed part way.** `cli-stack-force` kills Callboard right after it starts
the base change, and again right after it starts the forced push. Later passes
end with the right base and the rebased branch, and the base is set once. The
`gh` and `git` it started were left to finish. A machine that dies with them is
covered only by the tests of a lost answer.

**Failing first.** The tests that drove each part were run before its code and
failed for the missing behavior. In one group (`cli-stack-merge`) three of five
first failed on mistakes in the tests. They were run again, corrected, on the
commit before that code, and all five failed on what was missing.

Others were written once the parts existed, to try them together, and passed
when first run: the four orders of a stack of three, both tests of
`cli-stack-behind`, the end-to-end test, and in `cli-stack-writes` all but the
interrupted base change, the private name, and the approved text. They show that
the parts fit, not that each would catch its bug. So did the test in
`cli-stack-force` for a branch that is its own base: measured against itself it
has no changes, so no push comes up. The rule itself is tested in
`publish-decision`. For four of the conditions on
a push, a run with the condition taken out failed the test meant for it.

## Outcome

Built as planned, on `stack-work`. A task starts at the draft of the one it
depends on, its PR shows its own changes, a clean rebase keeps its review, and
PRs merge from the bottom up. The developer's choices stand as recommended
until they say otherwise. A simulator with several tasks is proposed as an idea
of its own.

## Appendix: Skills Invoked

- `engineering-journal`: this entry.
- `technical-prose`: the wording of this entry.
- `review-exchange`: the rounds on the plan.
- `superpowers:receiving-code-review`: checking each finding on the plan and on
  the code before answering it.
- `superpowers:test-driven-development`: each slice. Its rule to look at *why* a
  test fails caught the three tests above that failed on their own mistakes.
