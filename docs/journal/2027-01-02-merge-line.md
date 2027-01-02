---
status: open
opened: 2027-01-02
updated: 2027-01-02
prs: []
---

# A merge line: which PR merges next, and moving one to the front

Callboard task `callboard.294`, from idea I564; scope agreed with the developer
on 2027-01-01. Single-PR lifecycle: the branch `merge-line` merges this entry.
It builds on `small-names` (`callboard.288`). The plan was reviewed and converged
at c437e62b before any code; Outcome says what was built and where it differs.

## Goal

From the reviewer's last verdict until its PR merges, a task reads `converged`.
The developer wants to tell apart the PR that merges next, one behind another
PR, and one that waits its turn, and to change the order. Callboard still
merges nothing new by itself: whoever merges today follows the line.

## Decision Criteria

Written before the implementation.

1. The order is one. Status, the console, the delegated list, CI's retests and
   an auto-merge run all take it from one function. Refuted by a test that
   builds any two from one database and finds a difference.
2. A PR is never ahead of one it is stacked on. Checked over every set of
   links without a cycle among four PRs, in every stored order.
3. Before the text is approved, and where the line is off, every view prints
   what it prints today. Refuted by a changed line in a test that compares them.
4. No view or answer given to one workspace holds another's task ID, title, or
   PR number.
5. Where nobody has moved a PR, the first approved goes first, so after an upgrade
   CI's retests change their order only where a stack requires it.
6. The state never says a PR can merge while the `Check` line says it cannot,
   nor names a need the `Check` line says is met.

## Evidence

Read on commit c0524374.

- **An order exists, unseen.** `nextRetests` (`src/core/retest.ts`) sorts a
  repository's ready PRs by when the developer first approved their texts, and
  has CI test the first on the base and the second after the first. It is
  computed on each pass, never stored or shown, and no command changes it.
- **Stacks** come from the task links; `stackHold` (`src/stackwork.ts`) says why
  a PR may not merge yet. Status, a delegate's close, and a scheduled merge ask it.
- **Auto-merge** (`mergeStand`, `src/schedule.ts`) looks only at its own PR.
- **`--after` on `callboard ci run`** asks for one test of a combination. It
  schedules no merge. `task add --after` is a link, which stacks already read.
  So Callboard has no other stored merge order than the links.
- **An approval** lapses when a newer revision comes before the PR carries the
  text (`lapsed`, `src/publishing/publish.ts`). Once the PR carries it, the
  approval stands through later revisions. So "a new revision ends its
  approval" is the first case only.
- **Who merges** is recorded nowhere (I222). `mergeWait` (`src/view.ts`) says
  "your merge of PR #N" for every ready PR, also for one that is third.

## Design

### 1. The line

One line for each GitHub repository and base branch, over all workspaces, as
there is one base branch. A PR is in it while it is open, its task is open and its
initiative active, the developer's approval of its text stands, and it is for
the task's base (a stacked PR counts for the base it goes into in the end, as
`otherPrConflicts` reads it).

The order is computed, like the initiative's queue (`src/core/stacks.ts`):

1. by `tasks.merge_place`, a new integer column, NULL until a move; those with
   none come after the rest;
2. then by the first approval of the text, a lapsed one included; then by number;
3. then each PR pulls those it is stacked on to just before itself.

Rule 3 makes criterion 2 hold by construction, also for a link made later, and
it is why moving a PR moves the ones below it. A lower PR approved after the
upper one takes the upper one's place.

Nothing is written when a PR joins: its approval is the record. A move
renumbers the whole line in one transaction, including the tasks that are out
of it for now and keep a place (section 3). It logs a `merge-first` event on
the task with who moved it, and what it passed.

`src/core/mergeline.ts` holds the pure rules: the order, a move, and the state
from facts. `src/mergeline.ts` reads the facts and writes a move.

### 2. What each PR shows

`Stage` in `callboard status`, the task's row in Workstreams, and the
`[converged]` item in attention and the delegated list show one of these.
Status keeps the round and commit after it.

| State | When | Text |
| --- | --- | --- |
| Merging next | The first that is not stacked on an open PR and not held up | `merging next · CI on current main`, or `merging next · ready to merge` |
| Behind | Stacked on a PR that has not merged, approved or not | `behind #260 · stacked on it` |
| Waiting its turn | Any other | `3rd to merge` |
| Held up | Somebody has work to do on it first | `1st in line, not ready · conflicts with main` |

The fourth is an addition to the brief's three. Without it, a PR whose check
fails would read `merging next` for hours, while the lead rightly merges the
second. **A PR that is held up keeps its place, and the next one that is not is
the one merging next.** Places count the whole line, so the PR after a held-up
first one reads `merging next`, and the one after that `3rd to merge`.

What only takes time does not hold a PR up; what needs a person or an agent does:

| Still needed: it stays next | Held up: others may go first |
| --- | --- |
| CI on the current base, running or to come | a check or CI fails, or CI gave no result |
| the converged commit to be pushed | a newer revision is in review |
| Callboard to mark the draft ready | it conflicts with the base: its author merges it in |
| the journal entry to be closed (one commit, no review) | it is to be rebased, after the PR below merged |
| GitHub to be read again, after a read that worked | what it lacks comes only once somebody acts (below) |
| | changes requested on GitHub; a draft nobody asked to be ready; its task is parked |

**What nobody is fetching.** A PR stays next for a result only while Callboard
gets that result by itself. So it is held up where it lacks CI on the current
base, by the reading its `Check` line uses, and no run is going or coming:
GitHub refused a run in the repository, for whichever task, and none asked for
on demand has started since (`refusal` in `src/cirun.ts`, which stops
`nextRetests`); delivery is off; or a `[ci]` item asks somebody to act, as on a
run that goes on too long. The same holds for a push or a read of GitHub that
failed and has its own item. A PR whose result on the current base is there
already is not held up by a refusal. Once a run on demand starts, the stop
ends, and the PR merges next again, from its old place.

These come from the facts `notReady` and `resultOn` (`src/retest.ts`) read,
with the repository's stop, split into the two columns, so retests and the line agree. Where CI runs the
full check, what CI lacks for the next PR comes from the same reading as its
`Check` line, including a head that only closes the journal. Where
`check.full` is `local`, Callboard cannot know cheaply what the merger has still
to run, so the text is `merging next`, with `checks running` where they are,
and never `ready to merge`; status's `Check` line says the rest.

The title line of an initiative counts these tasks as `to merge`, apart from
`converged`.

The `[converged]` item's wait changes with it. Only the next PR waits on "your
merge". Another waits on its turn, or the PR below it, and does not go stale
with a delegate. One that is held up is the delegate's to follow up, as now.

### 3. Moving one

    callboard merge                        # each line: its PRs in order, each with its state
    callboard merge first <task>           # to the front, with those it is stacked on
    :merge first [TASK]                    # the same in the console; also a "first" link on the task

`callboard merge <task>` and anything else prints the usage, which says that
Callboard does not merge the PR. The answer says what moved, then gives the new
order, each PR with the state the views show, from the same function:

    Moved PR #260 (demo.4) to the front of the merge line for main of acme/app,
    with PR #258 (demo.2), which it is stacked on. The line is now:
      1. PR #258 (demo.2)  merging next · ready to merge
      2. PR #260 (demo.4)  behind #258 · stacked on it
      3. PR #255 (demo.1)  3rd to merge

A move is refused, with the reason, for a task whose text is not approved, that
has no open PR, or that is in a repository with no line. Where a PR below is not
approved yet, the move stands, and the answer says that the PR waits for it. One
that is held up can be moved, and the answer says what it still needs.

**Who.** The developer, always. A delegate with `converged` for the task, which
already covers the merge, under two limits:

- it holds `converged` for every PR it moves and every PR it passes, so that a
  lead cannot push back another workspace's PRs;
- it does not pass one the developer moved to the front. `tasks.merge_place_by`
  keeps who last moved a task.

A session Callboard launched may read the line, within its own workspace, and
moves nothing without such a delegation.

There is no `--undo` or `last`: moving another to the front gives any order.

### 4. What the brief asked the plan to settle

- **Main must be brought in, a check fails.** It keeps its place and is held
  up until that is done (section 2).
- **A new revision.** Where the approval stands, the same. Where it lapsed, the
  PR leaves the line and reads as before approval, and returns to its old place
  when the developer approves again. They approved it once already, and a
  second approval should not cost it its turn.
- **Two PRs that conflict with each other.** The second waits its turn. Either
  could go first, so the order is a choice, and the developer can change it.
  The `Check` line names the conflict, as now. Once the first merges, the second
  conflicts with main and is held up.
- **Merges scheduled already.** An auto-merge run whose text was approved is in
  the line, and Callboard merges it when it is the one merging next. Until then
  `mergeStand` waits and says so, with the command to move it. This changes
  what happens today: such a run can now wait for a PR that the developer is
  slow to merge. A solo run has no text to approve, is not in the line, and
  merges as today. `ci run --after` tests a combination and orders nothing.
- **CI's retests** take the line's order in place of the approval's, so what CI
  tests ahead of time is what merges first. A move may ask for one more run, for
  the new pair; the limit of two at once stays.
- **Merged out of order, or closed.** It leaves the line at the next read of
  GitHub, and the others close up. Nothing is undone and nobody is told off. One
  reopened is back in its old place. A PR from outside Callboard is in no line.
  When it merges, the base moves and CI tests the next again.
- **Somebody else merges.** A PR from a fork is in no line: the repository is
  another's. For others, a new preference `merge.order`, `line` (the default) or
  `none`, set by the developer with `--repo` only. Under `none` the views read as today,
  `merge first` refuses and says why, and auto-merge does not wait. It records
  only whether the line is followed, so I222 can add who merges.
- **Scoped views.** Places count every PR, so a place is true for whoever reads
  it. Another workspace's PR is never named: `behind a PR of another
  workspace`, and in `callboard merge`, `2nd: a PR of another workspace`. The
  developer's unscoped views name all.

### 5. Left open for later

A later step can have Callboard merge from the line: it would act on the one PR
whose state is "merging next, ready to merge". Stages with the time spent in
each are not built.

## Implementation

One PR, in this order of commits, each with its tests first:

1. The pure rules, the two columns and their schema fixture, and the read.
   `merge_place_by` can hold an agent's name, so it goes in the list
   `test/workspace-rename.test.ts` checks.
2. `callboard merge`, `merge first`, the delegate's gate, the access table, the
   help, and the preference.
3. Status, attention, the delegated list, and the board, which computes each
   line once for a view.
4. Retests and auto-merge take the line's order.
5. The console: the row, the task's pane, `:merge first`, Tab completion, help.
6. Docs: `docs/design-m1.md`, the code map, the guide (`delegation.md`,
   `publication.md`, `schedules.md`), and "Before merging" in
   `docs/agents/checks.md`, which tells the lead to merge the one shown as next.

## Tests

- `test/mergeline.test.ts` (unit): the order, over every acyclic set of links
  among four PRs; a move; ties; places kept by one that is out; every state.
- `test/cli-merge-line.test.ts`: the command as developer, as delegate within
  and beyond its limits, and as a launched session; refusals; the log; two
  workspaces on one repository; a fork; `merge.order none`; merged out of order,
  closed, and reopened; a lapsed approval approved again. Moving the upper of two
  stacked PRs that are otherwise ready: the answer shows the lower one merging
  next and the moved one behind it, as `callboard merge` and status then do.
- The refusal, in `test/cli-merge-line.test.ts`: A passed on an old main, and
  GitHub refused a run for a third task. A is held up, B, green on the current
  main, is merging next, and once a run on demand is asked for, A is next again.
- `test/cli-merge-moves.test.ts` (moving, who may, other workspaces, an
  auto-merge run) and `test/retest.test.ts`: the line's order decides.
- Status, attention, and board built from one database agree (criterion 1), and
  the text before approval is unchanged (criterion 3).
- `test/console-page.test.ts`: the row, the link, the command, its completion.

The schema changes, so the full check is needed. CI runs it on the draft PR.

## Outcome

Built as planned: the order and states (`src/core/mergeline.ts`), the facts and
moves (`src/mergeline.ts`), `callboard merge` and `merge first`, the delegate's
gate, `merge.order`, and the texts in status, attention, the delegated list, and
the console. CI's retests and auto-merge runs take the same order.

| Criterion | Result |
| --- | --- |
| 1. One order | Held, after the fix of the implementation's first review (below). Status, the `[converged]` item, the board, and `callboard merge` read one function; a test compares all four from one database. Retests and auto-merge follow a move. |
| 2. Never ahead of one it is stacked on | Held over all 543 acyclic sets of links among four PRs, in each of 24 stored orders. |
| 3. Nothing changes before approval, or with the line off | Held for status, by test; the existing tests of those texts pass unchanged. |
| 4. No other workspace's names | Held for `callboard merge` as `--workspace` and as a launched session, and, after a fix, for a move from a console of one workspace. The task's log counts another workspace's PR without its ID. |
| 5. First approved goes first | Held. `test/cli-ci-retest*.test.ts` pass unchanged. |
| 6. Agrees with the `Check` line | Held in the cases tested: CI passed, CI on an older base, a read of GitHub under way, and another check running or cancelled. They are two readings of the same polls: the line uses `mergeLacks` and `leadMayReuse`, and `mergeCheck` in `src/scope.ts` builds the `Check` line. So a change to one needs a look at the other. |

What differs from the plan:

- A delegate's later move does not clear the record that the developer moved a
  PR. Otherwise a delegate could move it again and then pass it.
- Asking for a PR that is first already still records that the developer wants
  it there, so a delegate cannot pass it afterwards.
- A commit that Callboard pushed since it last read the PR shows `GitHub is to be
  read again`. `test/e2e-followup.test.ts` found it still said to be pushed.
- The refusal test shows B merging next, not an actual merge of B. The
  auto-merge test shows that such a run merges once it is next.

The first review of the implementation found five faults, each fixed with a test
that failed before:

- A console with `--workspace` ran the move unscoped, and its reply named other
  workspaces' PRs. It now passes its workspace to `merge first --workspace`.
- A move was worked out with PRs whose approval had lapsed in the order. One of
  them could pull a PR ahead, so a delegate passed another's PR unseen, and CI
  tested in an order nobody saw. One function (`ordered` in
  `src/mergeline.ts`) now decides who is in a line and where, for every reader.
- PRs out of the line, closed ones too, get a new place with each move, after
  the last one they were behind. Before, a closed PR kept an old number and
  came back ahead of one moved to the front meanwhile. A delegate may not pass
  one of these either, if it does not cover it or the developer moved it.
- `ready to merge` ignored a pending read of GitHub and checks besides CI. The
  poll now keeps whether such a check runs (`prs.others_pending`).
- CI tested the second PR after a first that somebody had to act on. Such a PR
  is now tested only by itself, and the pair is the first two that are not held
  up. A first PR that only waits, as for its journal's close, is still passed
  over for the pair until it is ready, as before this change.

The second review found two more:

- The delegate's limits were checked before the move took its lock, so a move of
  the developer's in between was overridden. The gate and the write now ask the
  same function, `beyondMerge`, and the write asks it under the lock.
- After an upgrade the new column is empty until the next read, and a running
  check was missed. Until then, any check that runs counts as another's.

After convergence, the developer's advisor found two PRs that read as merging
next for good, and so kept scheduled ones behind them waiting. Each now has a
test that failed before:

- GitHub refused an auto-merge run's merge. Callboard does not try that head
  again, so the PR is now held up.
- Someone else moved a PR's branch after Callboard pushed it. The line waited
  for a read that had come already. Callboard pushes a commit only once, with
  delivery on too, so the PR is now held up once a later read shows another head.

The review of these fixes found that the second went too far. A PR recorded by
hand in place of the one Callboard pushed to gets the commit pushed again, so it
only waits. The line now asks publishing's own `pushed`. The test of that showed
one more fault: the line held a PR up when delivery was off, as its commit would
not be pushed. Delivery stops a push only before the text is approved, so this
hold, which the plan asked for, is gone. It stays for CI, which Callboard asks
for only with delivery on.

## Appendix: Skills Invoked

- `superpowers:using-superpowers`: loaded at the session's start.
- `engineering-journal`: this entry's shape.
- `review-exchange`: the rounds of the plan's review.
- `superpowers:receiving-code-review`: the plan's two findings, each checked
  against the code before it was accepted.
