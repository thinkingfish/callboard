---
status: shipped
opened: 2026-12-30
updated: 2026-12-31
prs: [237]
---

# Ask the advisor only where it helps, and send its points to the author first

Callboard task `callboard.258`. Single-PR lifecycle: the branch
`advisor-routing` merges it. The plan below is built; [Outcome](#outcome) says
where the code differs from it.

## Goal

Today the advisor reads every converged change (the *briefing*) and then the
PR's text (the *look*). The developer gets its points together with the
question whether to approve the text, and carries them to the author by hand.

After this change:

- the advisor reads a change only where a rule, or the reviewer, says that it
  is likely to help;
- its points go to the author first, once;
- the developer gets one question, with each point and what became of it.

In the developer's words (2026-12-30), what they are glad to hear from the
advisor is "overstated claims, bug, or how one changes relates to another".

## Evidence

From one workspace's database and Git history, 2026-12-22 to 2026-12-30. The
161 written briefings cover 77 tasks. The 21 latest, on 12 tasks, have the short
form of [#220](2026-12-30-short-briefing.md), which records whether a briefing
disagrees.

### Repeat reads are more than half of all reads

| Read of the same task | Written | Short form | Of those, with something to say |
|---|---|---|---|
| First | 77 | 12 | 10 |
| Second | 64 | 7 | 4 |
| Third or later | 20 | 2 | 0 |

- So "often it has nothing to add" holds for repeats and for small changes. It
  does not hold for first reads: 10 of 12 disagreed.
- At least two of the four second reads that said something found a fault in
  what the author had just changed in answer to the first (`callboard.238`
  round 15, `callboard.254` round 13).
- 19 looks ended, and 7 of them found something.

### The rules, replayed on the first read of each task

The rules are in [section 1](#1-which-changes-the-advisor-reads). Links and
shared files count only where the other task was open at that moment.

| Rule that decides | Tasks | What the briefing said |
|---|---|---|
| Path | 37 | 7 of 7 short ones disagreed; 11 of 30 older ones reported a mistake or bug |
| Linked to an open task | 9 | 2 of 9 reported a mistake or bug |
| Shares a file with an open task | 6 | 2 of 2 short ones disagreed; 2 of 4 older ones reported a mistake or bug |
| Many review rounds | 0 | Every such task was decided by an earlier rule |
| Skipped by kind | 19 | 1 short one had nothing to add; 2 of 18 older ones reported a mistake |
| No rule: the reviewer decides | 6 | 1 of 2 short ones disagreed; none of 4 older ones reported a mistake |

- The two mistakes in skipped changes were small: test citations a few lines
  off (`callboard.217`), and a count of 153 that should be 154
  (`callboard.219`).
- The rules skip 38 of the 161 briefings by kind.
- The limits of this replay: I wrote the path rule after I had read these
  briefings, so it fits them better than it will fit new ones. Older briefings
  had other sections, and "reported a mistake or bug" is read from their
  headings.

### The PR text's wording does not predict a finding

I counted figures, comparisons, and words such as "never" and "all" in the 19
texts that were looked at.

- 18 of 19 texts have such a word, so that rule would skip nothing.
- Figures with a unit are in 4 of the 7 texts with a finding, and in 7 of the 12
  without.
- One text stands out, with 16 figures (`callboard.248`). Both findings there
  were about measurements.

### Time

- A look ended 0.9 to 61 minutes after the question was asked, 6.8 at the
  median. 17 of 19 ended within 15 minutes, and 13 within 10.
- Three texts were approved before their look ended. One of those looks then
  found two overstated claims, 3.5 minutes too late (`callboard.248`).

## Decision Criteria

Written before the work. Over the first 20 tasks that converge after the merge:

1. The advisor reads a task's change at most twice without being asked by the
   developer. A third such read refutes this.
2. Points go back to an author at most once a task.
3. No question waits for one read of the advisor longer than 15 minutes, counted
   from when neither a review nor CI holds it.
4. The developer pastes no advisor's point into an answer. One pasted point
   means that something that matters still goes along instead of going back.
5. Of the skipped changes that are read anyway, at most 1 in 5 has a point that
   leads to a change of code. More means that the rules miss something.

The share of changes skipped, and the time from convergence to question, are
reported without a target.

## Plan

### 1. Which changes the advisor reads

One pure function, `routeOf` in a new `src/core/routing.ts`, takes facts and
returns read or skip, with the reason in one line. The first rule that holds
decides:

| # | Fact | Result |
|---|---|---|
| 1 | The developer set `advisor` to `off` or `every` | off, or read |
| 2 | A changed file is in a path class the repository declares as one to read | read |
| 3 | The task builds on an open task, or an open task builds on it | read |
| 4 | It changes a code file that another open task or PR of the workspace changes | read |
| 5 | Three or more review rounds with findings on the implementation, not on a docs task | read |
| 6 | A docs task, or only files in classes the repository declares as skipped | skip |
| 7 | The reviewer said yes or no | that |
| 8 | Nothing decided | read |

- **The paths belong to the repository**, not to Callboard, which serves other
  repositories too. `check-scope.json` gets an `advisor` part with named `read`
  and `skip` classes. Like the rest of that file it is read at the merge base,
  so a change cannot exempt itself. Here, `read` is the database, publishing
  and GitHub, permissions and lanes, and the engine; `skip` is docs, tests, and
  the console page. Without a declaration, rules 2 and 6 use docs tasks alone.
- **The reviewer's word** is one line in the converging round:
  `Second opinion: yes, <why>` or `Second opinion: no, <why>`. The review
  request asks for it every time. It needs no new bridge format. A missing or
  unreadable line falls to rule 8, so forgetting it costs a read, not a miss.
- **When it is decided:** at each convergence of an implementation until the
  first read. A change that was skipped and then grew is judged again.
- **The look follows the briefing.** The session has the change in its context,
  and wording predicts nothing. One exception: a skipped change whose text gives
  a figure with a unit gets a look alone.
- **One skipped change in five is read anyway**, picked by a hash of the task's
  ID, so that a test and the simulator can repeat it. Its points are treated
  like any others.
- **What the developer sees:** "No briefing: it changes only the console page.
  To have one: `callboard briefing ask <task>`", on the task and beside the
  question. The digest gives the day's count of skipped changes, and what the
  ones read anyway showed.

### 2. The points go to the author first

A *point* is one item under "Where I disagree", or one finding of the look.
`briefing submit` will require a list there, so that each point has a name:
`B459.1`, `K24.2`. "The bigger picture" is no point: it is context for the
developer.

1. At the convergence, the briefing and the author's writing of the text start
   side by side, as today.
2. When the author asks for approval, the question waits for the advisor. It is
   the existing `waiting` state, with its reason shown. The 15 minutes start
   when nothing else holds the question: neither a review nor CI.
3. **The batch closes** as soon as the briefing and the look have both ended,
   by a result, a failure, or a call-off, and at the 15 minutes in any case. It
   holds every point received by then. A bug the briefing reported at minute 3
   goes to the author even if the look times out or fails.
4. An empty batch opens the question at once. Otherwise the question now waits
   for the author, who gets the whole batch in one prompt.
5. The author answers each point with
   `callboard advisor settle --task T --file F`, one line each:
   - `B459.1 fixed in <commit>: <how>`, a commit of the branch that the point
     was not made on;
   - `K24.1 fixed in text: <how>`, the next text the author asks with;
   - `B459.2 fixed in <commit> and text: <how>`, when it takes both;
   - `B459.3 kept: <why>`.

   An answer that leaves a point out is refused. The prompt tells
   them to check each point in the code first, to change code only for a fault
   that someone would meet, and to propose the rest as an idea.
6. What happens then depends on the answers:
   - **All kept:** the question opens, with both sides of each point.
   - **Only the text changed:** the author asks again with the new text, which
     replaces the question.
   - **Code changed:** the author submits it, and the question waits for the
     review. Once that converges, Callboard asks the author to renew the text,
     as it does for any text the change moved past
     (`2026-12-30-stale-texts.md`). The new question replaces the old one, and
     the advisor reads only that. If only the journal or the base changed, the
     same question goes on.

A closed batch never opens again. What comes later goes along with the question
and is not sent to the author.

**`fixed` is a claim until its own replacement carries it.** Each point is
judged by itself, against the question it would be shown beside:

| The author said | It counts as fixed when |
|---|---|
| fixed in a commit | the question's commit contains that commit |
| fixed in text | the question was asked after the batch was sent, and its text differs from the one the point was made on |
| fixed in both | both hold |

- So a new text on the old commit fixes no point that needs code, and a new
  commit with the old text fixes none that needs wording.
- While any claim is not carried yet, the author still owes a text or a
  submission, and the question goes on waiting for them. The order of `settle`
  and a new text does not matter.
- If a question opens anyway, because the author's session ended or the
  developer called the wait off, each point not carried shows as open, with
  "the author says it is fixed, but not in this text", or "commit". It also
  counts as open for the PR comment and for `[advisor]`.
- Once a point has counted as fixed, a later rebase, which replaces its commit,
  does not open it again.
- Callboard checks that the named replacement is there, not that it is right.
  The second read checks that. Without one, the question says so.

**The look during the wait.** Today a look is asked for only when the question
is `open`, starts only after a written briefing, and is dropped without one
(`requestLooks`, `waitingUnits`, and `driveAdvisor` in `src/advisor.ts`). It
becomes due as well when the question waits for the advisor, but not while it
waits for a review or CI. A look alone, on a skipped change whose text has a
figure, needs no briefing: a session gets the change's case and then the text.

### 3. When it stops

| | Holds the question | Goes along with it |
|---|---|---|
| Points in the batch | until each is answered, and each claimed fix is carried | then shown with the answer |
| Points of the second read | no | yes |
| Anything after the batch closed | no | yes, or as an `[advisor]` item once approved |
| The bigger picture | no | yes |

- **The second read** happens only once every claimed fix is carried.
  It is narrow: is each fixed point fixed, and is anything wrong in what changed
  since? The new question waits for it, with 15 minutes of its own, but its
  points never go back by themselves. If it does not end in time, the question
  says that the fixes were not checked.
- **There is no third.** After a comment by the developer, a merge of main, or
  a rebase, the question says which round the advisor read and how many files
  changed since. `briefing ask` gets another read.
- **A point the author rejects** is settled by the developer, who sees the
  point and the reason. The advisor does not argue back.

### 4. When the advisor or the author cannot answer

- No session, a used-up quota, a failed or called-off briefing: that read has
  ended, so the batch closes with what was received. With nothing received, the
  question opens in the same pass and says that nobody read the change.
- The author's session is gone, the task is parked, or delivery is off: the
  question opens, with its points shown as open.
- `callboard briefing skip <task>` opens a waiting question now, whether it
  waits for the advisor or for the author's answers. The waiting task's line
  names the command.

### 5. What else this touches

- **The PR comment** stays within the bounds #220 set:
  - Only a briefing goes on the PR, and only when the approval names it with
    `--briefing`. An approval without it posts nothing.
  - Findings of the look are never posted, whatever the author answered.
  - The author's reasons are never posted either: they were written for the
    developer and can hold what does not belong in public.
  - What changes is that points of that briefing which count as fixed are left
    out. The approval shows the comment as it would be posted. That text is
    stored with the question when the briefing is first offered there: at the
    opening, or when a late briefing arrives. It is what goes out, so nothing
    that comes later can change it. With nothing left, no comment is offered.
- **`[advisor]` items.** A point that counts as fixed raises none.
- **`advisor briefings`** shows why each change was read or skipped, and how
  many points were fixed or kept: the evidence for the criteria.
- **Notes for the docs.** 44 of the 161 briefings left one. Six of those were on
  the 19 tasks the rules skip: two became docs changes, one is still a
  proposal, and three were dropped because another change covered them. So
  skipping loses about one useful note in ten skipped tasks. The writer's drift
  check finds only docs that cite a changed file. For the rest, the review
  request gets one sentence: when readers need docs that this change leaves
  out, propose them with `callboard idea propose`, which reviewers can
  already do.

## The developer's choices

| # | Choice | Recommendation |
|---|---|---|
| 1 | Do points go to the author first, or does the approval get a button that sends them back? | The author first. The button still leaves the developer to read and send each time. Add it later if criterion 4 fails. |
| 2 | May the question wait for the advisor? This reverses a choice of #220, where nothing waits. | Yes, for at most 15 minutes, and only for a change it reads. |
| 3 | Does `on`, the default, mean these rules, with `every` for a read of each change? | Yes. `every` can be set for a workspace or an initiative. |
| 4 | One skipped change in five read anyway? | Yes, until 20 of them were read; then decide again. |
| 5 | Are docs tasks skipped? They are 14 of the 19 skipped. | Yes. An editor and a trial reader have read them already. |
| 6 | Does this go before `callboard.239`? | Yes; see below. |

The developer took all six recommendations on 2026-12-30 (Q369: "as
recommended").

## Other tasks

**`callboard.238` (#230, stacked work)** should merge before the code here.

- Rule 3 uses its `waitsOpen` and `waitingFor`.
- A stacked task's files are measured from its cut (`measuredFrom`), or the
  files of the task below would count as its own.
- A clean rebase that keeps its review makes no new convergence, so no read.

**`callboard.239` (the advisor explains the whole stack)** changes some of the
same parts:

| Part | Here | There |
|---|---|---|
| The briefing's form and prompt | a list of points | the PR's place in the stack |
| The question's advisor pane | points with answers | the overview and its diagram |
| What is posted on the PR | leaves out a briefing's fixed points | what of the overview may go public |

This task should go first. It decides when a briefing exists and what a point
is. `callboard.239` can then say that a PR which no longer matches the overview
is a point, and that the place in the stack is context. Its overview page and
the reading of a whole stack do not depend on this task. In the other order,
the new section would be built into a flow that this task then replaces.

**I402** (a text that returns after the change moved on) is fixed here only
where the author's own fix of a point moves the change. The rest stays an idea.

## Schema

- `advisor_points`: the point's name, its task, its text, the question and commit
  it was made on, `kept` or what fixes it (a commit, the text, or both), the
  author's answer, and the times it was sent, answered, and counted as fixed.
- `questions` gains when its wait for the advisor began, when its batch closed,
  and the briefing's comment that its approval offers.
- `briefings` gains why it was read or skipped, whether it was picked at random,
  and whether it is a first or a second read. A skipped change gets a row too,
  with a new status `skipped`.
- One new schema fixture.

## Tests first

Each fails before its change; the output goes with the first submission of the
implementation.

- **Unit:** `routeOf` in every combination of its facts, with each rule taken
  out in turn, as `test/publish-decision.test.ts` does; the reviewer's line; the
  list of points; the `advisor` part of `check-scope.json`.
- **CLI, the batch:** a briefing's point in time with a look that times out, and
  with one that fails; a late point that goes along and restarts nothing; a look
  that starts and ends while the question waits; a look alone on a skipped
  change whose text has a figure; no look while a review or CI holds the
  question; opening when a briefing fails or is called off.
- **CLI, the answers:** kept, fixed in the text, and fixed in code; a refused
  answer that leaves a point out; no third read. For both kinds of fix, the
  author's session ends, or the developer calls the wait off, between `settle`
  and the new text or submission: the old question shows the point as open.
- **CLI, a mixed batch:** one point needs code and one needs wording. With only
  the new text, and with only the new commit, the question waits. Once the
  author's session ends and no second read can run, it opens with the other
  point as open, in the comment and in `[advisor]` too.
- **CLI, the comment:** a batch with kept points of a briefing and of a look,
  where only the briefing's is offered and no reason is; an approval without
  `--briefing`, which posts nothing; a point that comes after the question
  opened, which changes no comment.
- **CLI, the digest:** the count of skipped changes.
- **End to end:** points reach the author's session, and the question opens with
  the answers.
- **Simulator:** authors that fix, keep, and ignore points. New invariants: at
  most two reads by themselves and one return a task, and no question waits for
  the advisor past its limit, and no point is shown as fixed beside a question
  that lacks the commit, or the new text, its author named for it.

The guide's pages `advisor.md`, `review.md`, `publication.md`, and
`attention.md` change with it, as do `AGENTS.md` and `docs/design-m1.md`.

## Risks

- **The question comes later** for a change that is read: by the rest of the
  advisor's read, and by a review and a CI run when code changes. The developer
  waited for those already when they sent the points back by hand.
- **An author may fix everything**, however small, and start a review each time.
  The prompt argues against it, and `advisor briefings` will show the share.
- **A change can share a file with an open task nearly always** when many tasks
  are open, since most touch `src/cli.ts` or `src/view.ts`. Rule 4 decided 6 of
  77 in the replay, but the path rule had taken 37 before it.

## Outcome

Built as planned on `advisor-routing`. The [decision criteria](#decision-criteria)
are about the first 20 tasks after the merge, so none has a verdict yet.
`callboard advisor briefings` and the digest show what they need.

### Where the code differs from the plan

- **The second read is a look, not a second briefing.** It is an
  `advisor_checks` row with `second = 1`, since it reports findings and is never
  posted. So `briefings` has no column for first or second.
- **The look may report two more kinds of finding,** `[not fixed]` and `[wrong]`,
  for the second read's two questions.
- **A close deletes the points' texts** and the author's answers with the
  briefing they quote. A briefing kept because the developer has not read it
  keeps its points until it goes. The plan did not say what a close does.
- **A skipped change with no look leaves its batch open.** My first version
  closed it, so a change that grew was read, but its question did not wait.

- **What comes after the 15 minutes never goes to the author,** by when the
  advisor sent it, not by when a pass takes it in.
- **The author's answers stand once the check of the fixes begins.** Callboard
  refuses a later `advisor settle`; a later commit goes through review.
- **A fix in the text counts only beside a text that has it.** A text that goes
  back to the wording the point was made on shows the point as open, but waits
  for no new answer. Only the commit of a fix outlasts a rebase.
- **One rule for a text the change moved past.** At first a submission after
  the points withdrew the question. #236 landed meanwhile with a rule for every
  such text, and it is the better one: it leaves alone a text the developer
  edited, and brings a text back at once when only the journal or the base
  changed. The withdrawal was dropped for it. Its renewal comes before the wait
  for the advisor.
- **The sample ends at 20 in a workspace,** counting reads on their way and
  giving back the place of one that failed. The first digest after the last of
  them says so, once, with the figure of criterion 5. It gives a verdict only
  when no point still open could change it; `callboard advisor briefings` has
  the figure as it stands. The first version read on
  without end, which was not what the developer agreed to.
- **Only what the sampled briefing held counts for criterion 5.** A skipped
  change whose text gives a figure gets the check of its text without the
  sample too, so what that check found is no evidence against the rules. The
  digest names those changes apart. The advisor found this in its own read of
  the change. Known limit: the count also leaves out what that check found
  where it ran only because of the sample, though there it does show something
  the rules missed. The case is narrow, and the digest names those tasks, so
  no code handles it.
- **A finding that came too late for the author follows the PR's text.** When
  another text replaces the one it was made on, the developer still sees it,
  with the question it was about, until they read it.
- **A close also deletes the copies** of the points: the comment kept with the
  question, and the prompts that quote them.

### What shows that it holds

| Behavior | Shown by |
|---|---|
| The rules, one after another | `test/routing.test.ts` checks every combination of the facts, and takes out each rule in turn |
| Which changes are read, in a repository | `test/cli-routing.test.ts` |
| The batch, the answers, and the comment | `test/cli-advice.test.ts` |
| Points reach the author's session and come back | `test/e2e-advisor.test.ts` |
| The digest's count | `test/cli-digest.test.ts` |
| At most two reads and one return, no wait past 15 minutes, no fix shown that is not carried | the `advice` invariant in `test/sim/invariants.ts`, with `test/sim-advice-seeds.test.ts` |

I checked that the invariant can fail, with three faults put into a copy of the
code:

| Fault | Result |
|---|---|
| A point counts as fixed when the author says so | caught by the invariant in seed 1 |
| A question waits 45 minutes | not caught at first, since random runs rarely let 15 minutes pass. With a jump of 16 minutes added, caught in seeds 6 and 10 |
| A closed batch opens again | the run never closes. So the seeds in `npm test` also check that the task closes |

I also explored 53 seeds with an author who fixes, keeps, or ignores points, and
16 that close and reopen the task as well. No invariant failed but for the known
issue I399, in two of the 16. Seed 122 stalled in its third review round, after a
lost hook, before the advisor had any part; it does so without this option too.

### Tests first

The tests of the rules and the points, `test/cli-advice.test.ts`, and
`test/cli-routing.test.ts` failed before the code they test was written, on their
assertions. So did seven tests of the faults that review round 6 found, and four of
those of round 8. The output goes with the first submission. The simulator, its seeds,
the digest test, and the console's test came after the code. The three faults
above stand in for a failing run of the simulator's.

## Appendix: Skills Invoked

- `superpowers:brainstorming`: explored the design. The task's own steps
  replaced its approval gates.
- `engineering-journal`: opened this entry.
- `technical-prose`: word pass over the plan.
- `superpowers:receiving-code-review`, `review-exchange`: review rounds 1, 3, 6,
  and 8.
- `superpowers:test-driven-development`: the implementation's tests.
