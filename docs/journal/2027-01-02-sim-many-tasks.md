---
status: open
opened: 2027-01-02
updated: 2027-01-02
prs: []
---

# Grow the simulator, part 5: several tasks and workspaces

Callboard task `callboard.298`, branch `sim-many-tasks`, for idea I396. Single-PR
lifecycle. The plan comes first, as its review left it. What was built, and where it
differs, starts at [What was built](#what-was-built). Part 1 and the split into
parts are in [2026-12-29-sim-close.md](2026-12-29-sim-close.md).

## Goal

The simulator runs one task in one workspace. After this it runs three or four
tasks in two or three workspaces, in an order a seed chooses, and fails a run when:

- one workspace sees or touches another's work;
- an agent's command changes what only the developer may change;
- a close, a park, or a launch given up ends another task's session;
- a limit keeps a workspace, or the launch that waited longest, from its turn.

It is also the base for I482 (linked tasks), which builds on this branch.

## What is checked now

| Rule | Now |
| --- | --- |
| Right recipient (3) | For each handoff, with one task, so no delivery can go to another task |
| Lanes (4) | Not in the simulator. `test/cli-lanes.test.ts` runs every read once, in one fixed state |
| Closes (5) | Only the one task's sessions are known to the checks |
| Session limit | `test/launch-waits.test.ts`, in fixed states. The simulator sets no limit |

Most past leaks were not a missing filter. They were a sentence put together from
another task: what a task waits for, why a signal was refused, why standby
waits. Such a sentence appears only in some states, which is what random runs reach.

Measured on 2027-01-02 at `3ba97de3`, load average about 7:

- One seed takes about 3.5 s of CPU (seeds 9 and 33).
- One agent running 30 reads once, on an open task, takes 0.58 s. So reads
  cannot all run after every event.

## How `World` holds several tasks

This is the first commit. It changes no run of any old seed.

| Record | Holds |
| --- | --- |
| `SimWorkspace` | Name, profiles, initiative, session limit, and its private words (below) |
| `SimRepo` | Folder, bare origin, GitHub name, and its PRs by branch |
| `SimTask` | ID, workspace, repository, branch, base, title; its thread; and what the checks remember for one task: the last prediction judged, the commits accepted for publishing, the last pass over it, its `Closing` record |

- `World` has a list of each. Actors stay one list, since a launch belongs to one
  participant. An actor is found by participant, so by task and role, or by
  workspace for its advisors and memory-maker.
- A rule about one task takes the `SimTask`, and `checkInvariants` runs it for each.
  Global rules (at most once, typed hold) stay as they are.
- An event gets an optional `on`: the number of its task, or of its workspace for an
  advisor or the memory-maker. Without it, it is the first one's. So old logs and the
  three saved regressions read as before.
- The scheduler adds each task's choices to one weighted list, in task order. With
  one task, the list and the random draws are the ones of today. In the fair
  part, tasks take turns.
- The scripted `gh` answers by repository and branch, where it now has
  `feat/demo` built in. Each PR has its own file, head, and base.
- A run is over when every task is.

What I482 needs is there: `base` may name another task's branch, a repository
holds several PRs, and a task may wait for another.

These records go in `test/sim/tasks.ts`. `SimGh` stays in `scheduler.ts`, and edits to
shared files stay small, because callboard.297 changes `World` at the same time.
`scheduler.ts` has room for 85 more lines. If that is not enough, `SimGh` moves
to a file of its own, in a commit that only moves it.

**Proof that old runs are unchanged.** Before and after this commit, the event log
and everything Callboard printed are compared for 30 seeds of each option
(plain, `--closing`, `--drafts`, `--journal`, `--advice`), every seed `npm test`
runs, and the saved regressions.

## A run with several tasks

`manyFor(seed)` in `test/sim/many.ts` takes `configFor(seed)` and adds `many`, drawn
from a random stream of its own. `npm run sim -- --many` explores with it, and
it combines with the other options.

Drawn for each seed:

- Two or three workspaces, and three or four tasks. At least one workspace has two.
- A repository for each workspace, or one that two workspaces share. Sharing is
  allowed, and is where PR numbers and branches are closest to another's.
- A session limit for each workspace: none, two, or three. A pair needs two.
- Whether a task waits for a task of another workspace (`task after`).
- Each task's harnesses and misbehavior, as `configFor` draws them.

New events:

| Event | What happens |
| --- | --- |
| Start | The developer starts a planned task, now and then with `--force` |
| Read | A session runs one read, drawn from every read in `LANES` |
| Try | A session runs something it may not: a developer's command, a read that names another workspace's work, or a signal for another task |
| Memory | Available memory falls below the threshold, or comes back |
| No start | A launched session shows nothing, so its launch goes unconfirmed. The developer abandons it and retries |
| Close, park, reopen | Those of part 1, on any task |

Some tries set `CALLBOARD_TASK` to the task they name. The command then lets the signal
through, and only the next pass can refuse it.

## The rules

Each is judged from the world's own record, not by the functions under test
(`launchGate`, `heldLaunches`, the scopes in `src/cli/access.ts`).

### Invariant 4: lanes

**Nothing of another workspace is shown.** Each workspace has private words that
appear nowhere else: its name, its initiative, and its tasks' IDs, branches, titles,
briefs, commits, PR numbers, questions, and review text. Its repository's name is one
when it is not shared. No session is given another workspace's words in:

- what a read or a refused command prints;
- a briefing, a prompt, or a file either one names, an advisor's case included;
- the title, body, or comment Callboard writes on a PR of its task.

Every read in `LANES` also runs once for one session of each workspace, when the
random part of a run ends. A read added to `LANES` and not to the simulator fails
a test, as in `test/cli-lanes.test.ts`.

**A guess tells nothing.** A session that names another workspace's work must learn
nothing, not even whether it exists. A leak of this kind may hold no private word: an
attention item that appears only when the name is real, or a notice that is missing
(round 1 of the review). So two whole runs are compared, not two lines:

- A seed is either a *guessing* seed, whose sessions name other workspaces' work, or
  one whose sessions never do. Without guesses, "nothing is shown" has no exception.
- A guessing seed runs twice. The second run replays the first one's event log from
  the start, and each guessed name is one nobody has, of the same length. So each
  guess is made from the same state, with the same refusals counted before it.
- Everything the sessions of the guessing workspace could observe must be the same in
  both, in the same order: each command's output and exit status, each text typed
  and into which session, each briefing and the files it names, and each
  session started or ended. Something in one run only, either one, is a failure.
- Only the guessed name is replaced before comparing. The counters need nothing, since
  the two runs count alike. Times may differ by a second, as the two paths may read
  the clock a different number of times.
- The developer's views are not compared: there the two must differ (I466).

In a guessing run, the word a session wrote itself may come back to it, and the
comparison is what judges it. Any other private word still fails.

Some guesses arrive as a signal in the workspace's lane directory of the spool, as a
session in a lane sends them. Those go through a check of their own
(`ownWorkspaceOnly`), where the missing notice was. No lane is started for this.

Numbers counted across workspaces (launches, handoffs, questions) are no private
words. A session can tell from a gap that something else ran. That is known and accepted in
[2026-12-29-false-and-missing-alerts.md](2026-12-29-false-and-missing-alerts.md).

**Only the developer changes the developer's state.** After each event that is not
the developer's, these are unchanged: workspaces, initiatives and delivery,
preferences, delegations, roles and assignments, answers and approvals, verdicts set
by hand, and round caps. A pass may close or park a task only for a cause from the
developer, as part 1 judges it. An agent's command changes no row at all: it leaves a
signal, and the next pass may change only its own task for it.

### Invariant 3: the right recipient

Today's rule stays. Added, for everything typed into a session:

- The handoff's task is the session's own task. An advisor's or memory-maker's
  is of its own workspace.
- An answer goes to the session that asked, and the question is of its task.
- The session runs in that task's worktree, and no two tasks' live sessions share one.
- The branch and round in a review prompt are the task's.

### Only its own sessions

Each `/exit`, each confirmation pressed, each session killed, and each worktree
removed must have a cause in the same task: a close or a park under way, a merge
acknowledged, an abandoned or replaced launch, or a session that had already
exited. Advisors are left out, because one on standby is ended when any
workspace's launch is short of memory. For them, only the workspace of what they
work on is judged.

Invariant 5 runs for every task, so a close of one that waits never excuses a
fault in another.

### The shared limits

The world counts live sessions and waiting launches by itself. It counts only the
sessions `resources.max-sessions` limits: authors, reviewers, and workers. Standing
sessions (advisors, memory-makers, the writer) take no place under that limit and need
none, so they are in none of the three rules' counts, nor in the line of launches
the last two judge. Only memory, and the one launch at a time, hold them. The `pool`
invariant already limits the advisors.

- **Every workspace gets its turn.** A waiting launch is ready when its workspace is
  below its limit (for a standing session, always), memory is there, and its task is
  not parked. No launch stays ready
  for more passes than there are ready launches ahead of it, plus two. Passes
  while another launch still waits for its confirmation do not count, as Callboard
  starts one at a time.
- **A kept place is not taken.** When a session starts without `--force`, each older
  waiting launch of its workspace that could have started just before can still start.
- **The limit holds.** Without `--force`, a start of a session the limit counts never
  puts its workspace above it.

A named scenario holds the standing sessions to this. In a workspace with a limit of
two, an advisor starts beside a running pair, which must be allowed. A third task's
launch waits. Once the pair's task closes, it must start while the advisor still
runs.

I568, an open idea, is about limits that differ between initiatives of one
workspace. Random runs give each workspace one limit, so they do not meet it. A
named scenario covers two initiatives with different limits, as #264's review found.

## Bugs to put back

Each is put back in a scratch copy, and must fail by the rule named. The first
twelve happened. The rest are made up, for rules with no recorded bug.

| Bug | Found in | Rule that must fail |
| --- | --- | --- |
| A task that waits for another workspace's task names it in `status` and `attention` | `agent-lanes`, round 1 | Nothing is shown |
| `status <task>` ignores the task and prints every workspace | #163 | Nothing is shown |
| `resources --workspace` from a session is obeyed | `resource-manager`, round 1 | Nothing is shown |
| A refused signal's reason differs when the name it gave exists | #199, round 1 | A guess tells nothing |
| Refused reads of another workspace's task raise an item in the session's own attention, which names nothing; those of a task nobody has do not | `quiet-alarms` (I466) | A guess tells nothing |
| A lane's signal that names another workspace's participant is told to nobody; one that names nobody's is told to its sender | #199, round 3 | A guess tells nothing |
| Why standby waits names another workspace's launch | #214 | Nothing is shown |
| A question from another task's session is accepted, and its answer typed there | `m1-core`, round 1 | Right recipient |
| One workspace at its limit holds every other's launches | #214 | Every workspace gets its turn |
| A start takes the place kept for an older launch | #264 (I464) | A kept place is not taken |
| The same, where the older launch has a lower limit of its own | #264, round 1 | The same, in its scenario |
| Two branches share worktree directories (`docs-x`, `docs/x`) | #264 (I562) | No two tasks share a worktree |
| A read added without a scope | made up | Nothing is shown |
| A developer's command let through to a session | made up | Only the developer changes it |
| A PR compared with other workspaces' PRs in a shared repository | made up | Nothing is shown |
| A close, and a park, that take the initiative's sessions | made up | Only its own sessions |
| An abandoned launch that ends the role's session in another task | made up | Only its own sessions |
| A start that does not look at the limit | made up | The limit holds |
| Advisors counted under the session limit | made up | Every workspace gets its turn, in its scenario |

The `docs-x` bug needs a derived task, which random runs do not make. It gets a named
scenario. A random run must also find at least four of the first ten by itself,
so the events and their weights are shown to reach such states.

Two recorded bugs are left where they are tested. A workspace named so that its
advisor's ID meets another's memory-maker stays in `test/advisor-memory.test.ts`:
the name would be one of its private words. The test queue's leaks need real runs.

## Files

- `test/sim/tasks.ts` (new): the three records, and the setup of several.
- `test/sim/many.ts` (new): `manyFor`, the new events, and the limits' rules.
- `test/sim/lanes.ts` (new): private words, reads, tries, and invariant 4.
- `test/sim/scheduler.ts`, `world.ts`, `developer.ts`, `invariants.ts`, `closing.ts`,
  `drive.ts`, `main.ts`: a task where there was the one, and the new option.
- `test/sim-many.test.ts` (new): named scenarios.
- `test/sim-many-seeds.test.ts` (new): the fixed seeds.
- `test/areas.json`, `docs/agents/tests.md`: the new files and the option.

Nothing in `src/` changes, unless a run finds a bug whose fix is small. That gets
a commit of its own, with the shrunk run as its test.

## Time

- A seed is expected to take 12 to 20 s of CPU: up to four times today's 3.5 s, and
  a read sweep for each workspace. A guessing seed costs twice that.
- `npm test` gets at most 60 s of CPU more: about 25 s of scenarios, one of them
  a short guessing run with its second, and one or two seeds that do not guess. A whole
  guessing seed joins them only if it fits. Both files stay under 75 s each.
- 300 seeds of `--many` are explored before the review of the code, one in three of
  them guessing. The entry will say
  how many ran and how long they took.

## End-to-end tests

One candidate: the only test of `test/e2e-lanes.test.ts`. It runs a pair to
convergence beside another workspace and looks for that workspace's words in every
prompt. It goes only if a scenario makes each of its assertions and the entry says
where. `test/e2e-namespace.test.ts` stays: what bubblewrap hides is not simulated.

## Decision Criteria

1. The first commit changes no old run, by the comparison above.
2. Each bug in the table fails by the rule named beside it, and four of the first
   ten also in random runs.
3. 300 seeds of `--many` finish with no failure but known issues. A new bug in
   Callboard is fixed here if the fix is small. Otherwise it is listed in
   `test/sim/known.ts` with its regression, and proposed as an idea.
4. The same seed gives the same run twice, and on replay.
5. The new tests use at most 60 s of CPU in `npm test`.

## Tests first

The first commit has no failing test, since it must change nothing; the comparison
stands in for one. Each rule is written before the bug it must catch is put back, and
the failing output goes in the submission. A bug found in Callboard gets a failing run
before its fix.

## Risks

- **A word that is not private.** A short word such as a PR number could turn up by
  chance. Each is made long and distinct: PRs of the other tasks count from 4101.
- **The world's count of sessions may differ from Callboard's** for a pass, when a
  session has just died. That is why a launch must be passed over more than once.
- **One process.** All agents run in the simulator's process, so a leak through a
  file another session could open is not seen. That is bubblewrap's to stop.
- **Two stacks change `World` at once.** Whichever merges second takes the conflict.

## Review of the plan

Round 1 had two findings, both right:

- Comparing only the lines that hold the guessed name missed a leak with no name in it.
  Two whole runs are now compared, and two recorded bugs of that kind are put back.
- The limits' rules counted advisors, which the session limit does not. They are now
  left out, with a scenario and a bug for it.

## What was built

- `test/sim/many.ts`: the option, its events, and "only its own sessions".
  `npm run sim -- --many` explores with it.
- `test/sim/lanes.ts`: invariant 4. `test/sim/limits.ts`: the shared limits.
- `test/sim/tasks.ts` and `setup.ts`: the records, and the setup of every task.
  `test/sim/github.ts`: the scripted GitHub, moved out of `scheduler.ts` in a commit that
  only moves it.
- `test/sim-many.test.ts` (9 tests), `test/sim-many-rules.test.ts` (6 tests, one of them with 6 parts, that
  give a rule something wrong and expect it to object), and
  `test/sim-many-seeds.test.ts` (seed 52).
- Each world has its own directory for the test queue. Before, `callboard tests` in a
  simulated session read the machine's real queue.

For I482: `world.tasks` holds the tasks, each with its repository, base, and PRs, and
`task after` links two of them. Still missing is an author who rebases. Callboard tells the
author of a linked task to rebase, and the simulated one does not, so such a run stalls.
The rules on publishing would have to allow the branch to be replaced first. Both are
callboard.302's.

### Where it differs from the plan

- **A guessing run's second begins each event at the time the first began it.** Otherwise the
  two clocks drift, since each reads the clock a different number of times. Ages
  ("8s ago") are left out of the comparison for the same reason.
- **Who waits, and since when, is read from the `launch_waits` table.** The world counts the
  sessions and knows the limits by itself.
- **A turn may take one pass more for each workspace.** A memory-maker starts outside the
  line, and each workspace has one.
- **No run with several tasks has a private name** (`cfg.privateName`). Those are tested
  with one task.
- **Random runs have no derived task.** The scenario on `docs-x` makes one.

## Bugs found in Callboard

Each is fixed in a commit of its own, with a test that failed before it.

| Bug | Found by | Effect |
| --- | --- | --- |
| A refused signal sent again was listed in the session's attention only when nobody has the name it gave | Seed 42, guessing | A session could learn whether another workspace's task exists |
| `callboard advisor status`, run by a session, wrote which launch serves a slot | Seed 48 | A session's command changed the database |
| A handoff pending when its task closed was never sent after a reopen | Seeds 102, 153, 162, and 169, stalled | The review waited on a reviewer nobody had asked |
| A catch-up review counted as received because its reader was past the round it is about, a round it had signed itself | Seeds 20 and 154, stalled | If its Enter was lost, the newer commits were never reviewed |
| `status` showed any one of several handoffs that wait, not the oldest; which one depended on how refusals were numbered | Two scenarios joined into one, guessing | A session could learn whether a name it guessed exists |
| Each close after a reopen logged the end of a given-up launch again | Seed 15 | The task's log said one session ended several times |

The first is the kind of leak the comparison of two runs was added for in round 1 of the
plan's review: no private word is shown, and only an item is missing.

Two are left, each proposed as an idea:

- Under a session limit of two, two tasks can each hold one place and wait for the other's
  (seeds 8, 126, 141, 157, and 213). It breaks no rule here, and how to avoid it is a choice.
- A park note made while its reader works counts as received if the reader signs a round
  before the note is typed (seed 18). The fix also touches how a park ends.

## Results

**Old runs.** 158 runs were compared before and after the groundwork commit: 30 seeds of each
option, every seed in `npm test`, and the saved regressions. Event logs, outcomes, and
what Callboard printed are the same, once random IDs are replaced. One run, drafts
seed 13, differed in one cleanup event that depends on files on the machine. Run again, it
gave the same result on both trees.

**Exploration.** Seeds 1 to 340 of `--many` ran in 65 minutes with 9 jobs, on a machine
busy with other work: 281 closed every task, 24 converged, 35 stalled, and none failed. That was
after round 4 of the review, with the first five fixes and the rules of that time. The rules
on prompts, drafts, and journals changed later, and a sixth fix came; the runs made then are given
with rounds 6, 8, and 10 below. An earlier run of seeds 1 to 300 had found the bugs
above. Its memory rules checked nothing (see the review below), so its
counts are not given here.

**Stalls.** 35 in 340 is more than with one task (1 in 80). A stall fails no run, so each was
run again to see what stopped it:

| Seeds | What stopped the task |
| --- | --- |
| 12 | A hook was lost, as the simulator makes happen |
| 2 | A prompt's hook landed after the turn's last one, which it also makes happen |
| 8 | The simulated author sits idle with its work undone, after a park and resume. A gap in the simulated author, which one task has too |
| 5 | A linked task must be rebased, which the simulated author cannot do |
| 5 | The limit of two, above |
| 1 | The park note, above |
| 2 | The run ended too early: one while a reviewer was starting again after a crash, one while the developer retried a close and an unconfirmed prompt had not yet been reported |

**The older options.** 30 seeds each of plain, `--closing`, `--drafts`, and `--advice` ran at
the same stage, after round 4. All 120 closed, and none failed.

**Repeats.** Seeds 4, 52, and 148 gave the same run twice, and on replay.

**Bugs put back.** All 19 failed by the rule named in the table, with the rules as they were
after round 4. After round 10, 17 were put back again: 16 caught by a scenario and one by
random runs. The other two, a developer's command let through and a PR compared with other
workspaces', were not. Random runs (seeds 1 to 18) found
nine of the first ten by themselves. The one they missed, a task that waits for another
workspace's, is caught by its scenario.

**Time.** A seed costs more than the plan expected: 8 to 50 s of CPU, where it said 12 to 20.
Most of it is Callboard's own git commands, 4,000 to 7,000 in a run. So `npm test` gets one
seed, and the tests are short. Tests with the same setup share a world, which took the three
files from 72 s of CPU to 56: 36 s for the scenarios, 12 s for the rules, and 9 s for the seed.
That is with a load of about 10 on 16 cores; with other tasks' runs beside them it was 70 s.
The processes they start, which do not depend on the load, went from 8,016 to 5,854. Seed 52 replaced seed 4, which takes 13 s.

## Review of the implementation

Round 4 had six findings, all right. Each fix has a test in `test/sim-many-rules.test.ts` that
fails on the code reviewed.

- Two queries of the memory rules were never given the workspace, so they returned nothing and
  the rules passed everything, with one task too. This mattered most: 340 seeds and the older
  options were run again with the rules working.
- The rule on the number of advisors looked only for a workspace named `acme`, which no run
  with several tasks has.
- A park that had ended, or was called off, still excused the end of a session later.
- The comparison of two runs skipped `resources` and `tests` entirely. Now it leaves out only
  what they say about the machine. A file shown to one workspace also counted as read for
  every other.
- A run was judged by its first open task. Now one that has not converged makes the run
  stalled, and the report names it. No run counted as converged before had hidden a stall.
- A session started in another task's checkout, and a prompt that names another task's round
  or commit, were not noticed.

Round 6 had two, both right, on that last rule. It read a prompt's first lines and not its steps, and
only asked that a round exist. But the simulated reviewer acts on the commit in `git checkout`, and
the simulated author replies to the round in the first line, so a wrong step next to a right line
would have been hidden. What a prompt should say now follows from what its handoff was made for:
a submission's commit, a round's, or the tip a round recorded. Each step is held to
it alone: the checkout, `--commit`, the range to read, `--replies-to`, and the earlier
rounds listed.
Seeds 1 to 120 of `--many` ran again with it in 21 minutes with 10 jobs: none failed, and
the same seeds stalled as before.

Round 8 had one, right: that rule failed a correct prompt. An author who replies and then submits
another commit has a review made for the submission, and the prompt still names the
reply. The rule took the submission's number for the round's. It now takes the commit from the
submission and the round from the thread. No random run had met the case: only
`--drafts` has the developer ask for a revision, and `--many` did not pass that on to its
tasks. It does now, each task drawing its own.

Runs of `--many` with `--drafts` and with `--journal`, which had not been made before, then
failed on two rules written for one task or one repository. Callboard was right both times:

- With drafts on, Callboard moves the draft of a task that waits for another onto that
  task's branch, before any approval. The command sets the base and no text, as
  `2026-12-30-stacked-work.md` intends. The rule on publishing now allows that call, and
  a draft opened into that branch, and no other. The scripted GitHub also forgot the base
  it was given; it keeps it now.
- Two workspaces can share a repository. Once one merges its journal entry, `callboard journal`
  shows the other the PR number written in it. That is a file both have. The rule now allows a
  number an entry names itself, and still objects to one only Callboard has on record.

Then seeds 1 to 60 ran with each of `--many --drafts`, `--many --journal`, and `--many`, in
36 minutes with 9 jobs: none of the 180 failed. Seed 18 with `--drafts` has a review made for a
submission that followed a reply, round 8's case. 40 runs converged with a task left open, 25 of them with
`--journal`. In 27 of the 40 a task waits for another. Six of those were run again: three were held by
that link, two for a rebase the simulated author does not do and one for the lower branch to reach
GitHub. Why the other three, and the 21 not run again, stayed open was not traced. The other 13 were all run again. In five a session is never seen to finish, so the close is refused. In the rest
the developer had merged an early revision into the local main by hand. The branch then no longer changes
its entry, Callboard does not ask its author to close it, and the simulated developer waits for
that before merging. That is proposed as an idea.

Round 10 had two, both right:

- The rule on publishing allowed a draft into the branch of a task in another workspace, if the
  two share a repository and one waits for the other. Callboard stacks only tasks of one
  workspace, repository, and base. The rule now asks the same of the simulated tasks, both for
  that branch and for changing the base at all.
- The new tests used 72 s of CPU, where the plan said 60 at most. Scenarios and rules with the
  same setup now share a world. The 16 bugs that a scenario catches were put back again,
  with three of the fixes to Callboard undone and the old rule on stalled runs: each is still caught.

Joining two scenarios that guess also found the last leak in the table above. Seeds 1 to 40
of `--many --drafts` ran again in 12 minutes with 6 jobs, and none failed.

Round 12 had two, both right. In the shared world the check on the journal needed a PR that the
check before it had made, so it failed when that one was skipped. The PRs are now made for
all, and each of the six parts passes alone and with any other left out. This entry also
gave results from after round 4 as if they were for the last revision; it now says which is which.

## Decisions

- **`test/e2e-lanes.test.ts` stays.** It also looks for another workspace's preferences and
  goal in the prompts. The simulator has no private words for those.
- **A handoff that may have arrived stays cancelled after a reopen.** Sending it again could
  deliver it twice.
- **The simulated author does not rebase.** It was tried: the rules on publishing then
  failed, because they take a replaced branch for a fault.

## Appendix: Skills Invoked

| Skill | Used for |
| --- | --- |
| `review-exchange` | The rounds of the review |
| `superpowers:receiving-code-review` | The findings on the plan and on the implementation |

No feedback on either.
