---
status: open
opened: 2027-01-02
updated: 2027-01-02
prs: []
---

# Grow the simulator, part 3: a task that stops must say so

Callboard task `callboard.299`, branch `sim-progress`, for idea I394.
Single-PR lifecycle. Part 1 and the split into parts are in
`2026-12-29-sim-close.md`; part 2, on which this branch stands, is in
`2027-01-02-sim-silence.md`. The sections up to “Review of the plan” are the
plan as its review accepted it. “As built” says what changed and what came of it.

## Goal

A simulator run fails when its task comes to rest and nothing tells the
developer. Today such a run ends `stalled`, which fails nothing.

## Evidence

Measured on 2027-01-02 at a load average of 5 to 18, with a throwaway probe in
a scratch copy of `5c5e2fc1`. Nothing of it is on this branch. When a run went
quiet, the probe moved the clock 31 minutes three times, with passes after each,
and then read attention.

| Runs | Number | At rest with the task open |
| --- | --- | --- |
| Ordinary seeds (plain, `--advice`, `--drafts`, `--closing`) | 172 | 1 |
| Harsh: 5% of hooks lost or 3% of steps a crash in most of them, and a developer who, once the run is fair, acts only on what attention lists | 79 | 8 |

What those nine runs waited for:

| What | Runs | Does attention say it? |
| --- | --- | --- |
| A session that is idle at its prompt and that Callboard holds to be working. Its turn's last hook was lost, or its prompt hook landed after the turn's end. Each prompt for it waits. | 7 | No |
| A Codex session whose first notify was lost. Its state is unknown. | 1 | Yes, `[handoff-blocked]` |
| A park's request for a note, pasted but not submitted. Callboard counts it as received, because the reviewer “signed round 1”, which was long before the request. | 1 | No |

- **The crash in the middle of a turn is settled.** `[session-ended]` lists it,
  and `callboard resume` sends again what the session had not finished. No
  harsh run with crashes stopped for that reason.
- **The lost `Stop` hook is not settled**, and is most of what is left. Codex's
  rollout gives a lost turn end since I541, but the simulated rollout does not
  record turn ends, so that code never runs in the simulator.
- **The third row is a new bug.** `askForNote` (`src/park.ts`) records the
  request with `base_round` 0, so any earlier round of the recipient's counts as
  an answer to it.
- **I574 shows on this commit** without a session: answer a point with a commit,
  submit, move main, rebase, submit, converge, ask again. The question stays
  `waiting` for the author, who has answered everything.
- **The simulated developer hides stalls.** In the fair part they retry, resume,
  and run `callboard briefing skip` whether or not anything asks them to. The
  last would hide I574.

## The rule

A run is judged once it is at rest. The fair part is over, every fault has
cleared, and the clock has passed every limit Callboard sets itself (the longest
is 30 minutes), with passes and the sessions' steps after each jump. By then no
session works, GitHub has answered, and no time is still to run out. So whatever
an open task waits for, somebody has to be told.

The rule has four parts, each with its own failure message:

1. **Submissions** (invariant 8). The author's latest submission has a review
   round after it, or an item says what keeps it from the reviewer.
2. **Questions** (invariant 9). Every question a session asked that is not
   answered or withdrawn is before the developer as `[decision]`, or waits for
   something that part 4 accepts.
3. **Converged tasks** (invariant 10). The task's PR is ready for review on the
   converged commit, or merged, or an item waits on the developer. A draft
   with placeholder text is not enough, and neither is the news that the review
   converged.
4. **A wait that names somebody is real.** When Callboard waits for a session
   (its turn, the answers to the advisor's points, a new PR text, a rewrite, a
   prompt it has yet to send), an item names that session and asks the developer
   to look. At rest nobody else can move it. The message says whether the session
   was asked: whether the prompt reached it, by the world's own record.

**An item excuses only what it is about.** One unrelated item must not hide a
stall, as `[merged]` did in one harsh run.

| Waiting for | Items that excuse it |
| --- | --- |
| A session | Those that name that participant, or a prompt to it, and ask for an action |
| A question | `[decision]` for that question |
| The PR | `[decision]` for its text or its close, `[publish]`, `[pr-closed]`, `[ci]`, `[converged]` when it says what it waits for from the developer |
| A session that ended | `[session-ended]`, for the participants whose own session is over by the world's record |
| The review turn | `hold-*`, or `[decision]` for an open question, which holds the turn |
| Anything, in a task the developer parked | The park itself: it was their command |

`[session-ended]` names a task, not a participant, and is listed just when
another session of the task runs on. So a reviewer that exited after its last
round does not excuse an author who waits for a prompt that never came.

`[converged]` and `[advisor]` as news excuse nothing. Nor does a sentence in
`[converged]` that the author still has something to bring: that is the wait
part 4 judges.

**What it reads.** Submissions, rounds, questions, arrivals, and GitHub's state
come from the world's record. The items come from `attention` and `idleTurns`,
since what the developer sees is what is judged. Whose turn it is comes from the
prediction, which invariant 6 already checks against history.

**Which runs.** Every run that ends with its task open, old seeds and replays
included. The clock jumps and the verdict come after the event log, as
`finish()` does for closing, so the logs of old seeds do not change. `stalled`
then no longer exists as a silent result: a run is `closed`, `converged` with its
PR ready, `told` (with the item), or failed.

## The model

`withProgress(cfg)` and `npm run sim -- --progress`, drawn from a stream of its
own. It can be combined with `--closing`, `--drafts`, and `--silence`.

| Added | What happens |
| --- | --- |
| Main moves on | A commit in another file lands on main, and origin's main has it |
| The author rebases | The developer asks for it in the author's session. The author rebases onto main and submits with `--rebase-of`. Only while no commit of the branch is on origin, since Callboard never forces a push there |
| More points fixed by a commit | So that a rebase often comes between the answer and the count |
| More lost hooks and crashes | In some of the runs |
| Codex's rollout records turn ends | As the real one does, so the code of I541 runs |
| A developer who needs to be told | In the fair part they do only what an item asks for. They never skip the advisor there |
| Looking at a session | When an idle turn is listed, they type into the session, and release it once it has answered |

The last row is what shows that the item's advice works: after it, the prompt
that waited must go out.

## Changes in `src/`

Each is a commit of its own, and starts with its failing test.

1. **A session held as working that is idle at its prompt is listed.**
   `quietTurns` skips every session that is not `idle` by its hooks. It will
   also list, as an idle turn, a session that
   - is `working` by its hooks, with none for `idle-after` (30 minutes),
   - shows an empty input prompt and no sign of work on its screen, and
   - has the task's turn, or a prompt waiting for it.

   The text says what waits, and the action is to look, type into the session if
   it is idle, and then `callboard release`. Callboard does not change the
   session's state by itself: the hooks stay the evidence, and a screen only
   decides what to ask the developer. The screen is read only after the 30
   minutes.
2. **I574.** When the question's commit does not contain the commit F that the
   author named, one of four things holds:

   | What git shows | What happens |
   | --- | --- |
   | The change is there: a commit of the question's own has F's patch ID, or Callboard itself checked that the rebase changed nothing (`carry`) from a commit that has F | The point counts as fixed, as today |
   | F is still on the task's branch | The wait stands, as today: the author has yet to submit it |
   | F is proven gone from the branch, the author has submitted since their answer, and nothing shows the change | The point stays open and holds the question no longer. The developer gets it with “the author says it is fixed, but not in this commit” |
   | Git could not say | Nothing is concluded, and the next pass asks again. 15 minutes after the question was asked, the developer gets it with the point open |

   So a fix is never certified because its commit went missing, and the question
   never waits for good. `fixed_at` is set only in the first case. The third
   case comes from a rebase that resolved a conflict or squashed, and equally
   from a fix that was dropped: Callboard cannot tell them apart, and says so
   rather than guess. It uses what exists: a question already goes to the
   developer with points open when the author's session has gone.

   `isAncestor` (`src/followup.ts`) gives the same `false` for “no” and for a
   failed read. The new code reads git's exit status: 1 is a proven no, and
   anything else is no answer. A commit git no longer has counts as gone.
3. **A park's request for a note** records the last round signed, as every
   other prompt does.

The `advice` invariant gains the world's record of each rebase (old commit, new
commit), and accepts a fix only where the question's commit has the one that
replaced it. The author's rebase sometimes drops the fix in the model, so the
invariant also catches a point that counts when its fix is not there.

I577 (a prompt that a close cancelled is not sent again after a reopen whose
sessions still run) breaks part 1 of the rule as the code stands. It has an idea
of its own. It goes into `test/sim/known.ts` with its shrunk run, unless the fix
proves as small as those above.

## Tests

- **`test/sim-progress.test.ts`**: driven scenarios, one for each bug below
  that `npm test` can afford.
- **`test/sim-progress-seeds.test.ts`**: two or three seeds of `--progress`,
  which between them take every new event, one of them with a rebase between an
  answer and its count.
- Unit or CLI tests of the three changes in `src/`. For I574: a clean rebase
  counts; a rebase that dropped the fix leaves the point open and the question
  before the developer, with the advisor at work and with none to be had; a fix
  still on the branch goes on waiting; a git read that fails concludes nothing.
- Unit tests of the table of excuses. Each row has a case that excuses and one
  that does not. For `[session-ended]`: the recipient itself ended, and a
  bystander ended while the live author waits for a missing prompt.

Bugs put back, each in a scratch copy, and the part that must fail:

| Bug | Part |
| --- | --- |
| I574, as the code stands | 2 and 4: the question waits for an author who was asked and has answered |
| A point counts as fixed once its commit has gone from the branch, which this plan first proposed | The `advice` invariant, when the rebase dropped the fix |
| A session held as working is not listed, as the code stands | 1, and 4 in a converged task |
| The park's request counts as received, as the code stands | 4 |
| I577, as the code stands | 1 |
| A resumed session does not get what its predecessor had not finished (`resumeFor`) | 1 |
| `[session-ended]` is not listed | 1 |
| An uncertain prompt is not listed | 1 |
| A question taken back by a newer revision is not raised again after its review | 2 |
| The question for the PR's text is never asked for | 3 |
| A failed publish gets neither a next try nor `[publish]` | 3 |
| A draft is never marked ready after the approval | 3 |
| A prompt the session never took is not listed once its receipt is overdue | 4 |

No end-to-end test goes.

### Time

| What | CPU, estimated |
| --- | --- |
| About 9 scenarios, at 2 to 3 s | 25 s |
| Three seeds, at about 5 s | 15 s |
| The verdict on runs already in `npm test` | under 5 s: nearly all of them close |
| Total | 45 s, of the 60 s allowed |

Seeds go first if it comes to more. Neither file may pass 75 s.

### Files

New: `test/sim/progress.ts` (the option, the rest, the rule, and main moving)
and the two test files. `test/sim/scheduler.ts` has 970 lines of 1,000, so it
gets only the event, the field, and the call. Small edits go to `developer.ts`,
`harness.ts`, `invariants.ts`, `drive.ts`, `known.ts`, `main.ts`, and
`workers.ts`, and `docs/agents/tests.md` gets the option.

## Decision Criteria

Written before the implementation.

1. Each bug in the table, put back or as it stands, fails by the part named. A
   part that no bug breaks is not done.
2. I574 is found by a seed of `--progress` with its fix taken out, not only by
   its scenario.
3. At least 500 seeds end with no failure but known issues: 200 of `--progress`,
   100 each with `--closing` and `--silence`, and 100 of the options from before.
   A new bug is fixed here if the fix is small, or goes in `known.ts` with its
   run and an idea.
4. The seeds and regressions `npm test` runs today give the same event logs as
   before, and a seed of `--progress` gives the same log twice and on replay.
5. The files added to `npm test` use at most 60 s of CPU.

## Risks

- **The table of excuses is where the rule can go soft.** An item that excuses
  too much hides stalls. So the table is short, each row ties an item to what it
  is about, and unit tests hold each row to that, and news to excusing nothing.
- **A conflicted rebase brings an open point to the developer** even where the fix
  survived. That costs them a look, and is better than a false “fixed”.
- **The model may be wrong instead of Callboard**, as in parts 1 and 2. Each
  failure is traced in the code before it is called a bug.
- **A false idle turn.** A session whose screen looks idle while it works would be
  listed after 30 minutes. The screen check is the one Callboard already trusts
  before it types, and the item only asks the developer to look.

## Not covered

- Failing checks, conflicts, and PRs closed without a merge: I395.
- A rebase of a stacked task, which Callboard asks for and carries over: I482.
  The fix for I574 is in the code both share, and a CLI test covers a carried
  rebase.
- Delegates: an item of a delegate's counts as told.

## Review of the plan

Round 1 found two faults.

- The first fix for I574 counted any fix whose commit had gone from the branch,
  and left a dropped fix to the advisor's check. That check is no backstop: the
  point is stamped as fixed before the check is asked for, and the question goes
  on without it when it fails or runs out of time. A point now counts only on
  evidence of the change.
- `[session-ended]` excused every wait of the task. It now excuses only waits for
  the sessions that ended.

## As built

### Bugs found in Callboard

Each is fixed here, in a commit of its own with its failing test.

| Bug | What the developer saw | Found by |
| --- | --- | --- |
| I574: a question waits for a fix whose commit a rebase replaced | The approval of the PR's text never comes | Known before; seeds 1, 7, and 8 |
| A session whose last hook was lost counts as working for good, and its prompts wait | Nothing | The plan's probe |
| A park's request for a note counts as answered by a round signed long before it | Nothing: the request was never submitted | The plan's probe |
| The author ends its turn without answering the advisor's points, and the developer has typed into its session since. `[stopped]` goes, and nobody has the turn. | The question waits for good, and only the news of `[converged]` mentions it | 14 of 200 seeds of `--progress` |
| A catch-up request counts as received at once: signing the round it follows had moved the reviewer's read position past it. A request that is pasted and not submitted is then never reported. | Nothing, and nobody reviews the newest commits | Seed 321 with `--closing` |

The last two were not in the plan. For the fourth, an author idle for
`idle-after` while the question waits for it is now listed as an idle turn, and
the item offers `callboard briefing skip`.

### Each bug put back

Each in a scratch copy, with a scenario that runs clean without it.

| Bug put back | Result |
| --- | --- |
| I574 | Part 4, in seeds 1, 7, and 8 |
| A point counts as fixed once its commit is gone | The `advice` invariant, in seed 8 |
| A session held as working is not listed | Part 4 on the author's turn, part 2 in a converged task |
| The park's request counts as received | Part 4 |
| An uncertain prompt is not listed | Part 1 |
| A prompt whose receipt is overdue is not listed | Part 1 |
| A waiting question is never raised | Part 2 |
| The PR's text is never asked for | Part 3 |
| A prompt counts as taken and was never typed | Part 4 |
| A failed publish is not listed | Part 3 |
| A draft is never marked ready | Part 3 |
| `resumeFor` sends nothing again | **Does not fail.** `[idle]` names the reviewer, and the run ends `told` |
| `[session-ended]` is not listed | **Does not fail.** `[idle]` says the session is offline |
| I577, not put back: the code as it stands | **Does not fail.** `[idle]` names the reviewer |

Of the 13 put back, 11 fail. The last three rows are not as planned. After
`idle-after` (30 minutes), or `waiting-after` (two hours) while background work
of its own still moves, `[idle]` lists any session that has the turn and does
nothing, and it is true and asks for a look. So the
rule holds: the developer is told, if late and without the cause. These bugs
cost the developer time, not the task, and a rule about silence does not see
them. I577 therefore needs no entry in `known.ts`. Seeds 28, 47, 65, and 158 of
`--closing --silence`, which stalled on it in part 2, now end `told`. It keeps
its own idea.

### Differences from the plan

- **`[converged]` excuses less.** It can say that Callboard itself will mark the
  draft ready. With the code for that broken, the item went on saying so, and
  the rule took it for telling the developer. It now counts only when they are to
  approve the text or to mark the draft ready (see the review below).
- **The park's request takes no review round as its answer.** The plan had it
  record the last round signed. See the review below.
- **The developer may skip the advice in the fair part** when an item says so.
- **One seed in `npm test`, not three,** for the time. Seed 8 finds both I574 and
  the dropped fix. Its replay was compared by hand.
- **The model was wrong too**, as the plan feared: a rebase that dropped a commit
  could leave an empty one; the developer's own look could stay in the input box;
  and main could move on, and be published, with a draft that the developer had
  merged by hand.

### Review of the implementation

Round 4 found five faults. Each has a test that fails on the code it reviewed.

| Fault | Now |
| --- | --- |
| `git patch-id --stable` leaves out whitespace, so a fix that makes a label `"a b"` passed for one that makes it `"ab"`, and a disagreement could vanish | `--verbatim`. Tests: whitespace in a string, an indent, and a binary file are no match, and a clean rebase is |
| An author that ignored the points and whose last hook was lost was in neither new item: no prompt waited for it, and it was not idle | A session held as working is listed as well when that question waits for it, or when it has sent nothing since the prompt that asked it to |
| A round signed between two passes, or while the park's request waited, still counted as the answer to the request: the record it was compared with was behind | No review round answers such a request. The note does, or its own marker in the session |
| A draft marked ready with its placeholder text passed for a published PR, and the simulated developer merged it | The PR's title and body on GitHub must be the approved ones, and its head is read from origin itself. The developer merges no text they never approved |
| The rule judged only the questions that Callboard had kept | Each `callboard ask` is recorded when it is made. After every event, one that was taken in must have been kept or refused |

The fourth also showed that `[converged]` excused too much still: it asks for
“your merge of PR #1”, which is no help for a PR that must not be merged. With the
edit of the text really taken out of Callboard, and its check before `gh pr
ready`, the rule as reviewed let the task close, and the rule as it stands fails.

One more fault turned up when the seeds were run again. Since the waiting question
is listed with `callboard briefing skip`, the simulated developer took that
offer, so a run with I574 put back closed, and the revision reviewed in round 4
no longer found it by a seed, though this entry said so. A wait on the author is
now judged when the developer is about to skip it: by git and the texts, the
author must have something left to bring. Seeds 1, 7, and 8 fail on I574 again.

The scenario of the lost hook goes through both new items and fails without
either, so it took the place of the one for the second item alone.

Round 6 found one more, in the fix for I574. A branch can make a change, take it
back, and make it again as the fix. Its history then has the change before the fix
is submitted, and still has it when a rebase drops the fix alone, and either way
the point counted as fixed. The change must now be made by more of the branch's
commits than made it before: on the commit the point was made on, and under the
fix. A rebase that folds such commits together leaves the point open for the
developer, which costs them a look. The model never takes a change back, so no
seed finds this. Three tests in `test/cli-advice-rebase.test.ts` do.

### What the advisor found

The developer's advisor read the change after the review converged.

- One more false match: the patches were read as UTF-8, which turns any two
  bytes that are not into the same mark, so a fix in Latin-1 text passed for
  another. They are now compared as bytes, and `test/followup-fix.test.ts` has
  the case.
- Two limits of the rule. Part 1 judges the latest submission alone, and takes
  any review signed after it for its own, whatever commit that round names. And
  a run at rest moves 31 minutes at a time, and may stop after two moves that
  change nothing: past `idle-after`, and not past `waiting-after`.

## Outcome

Done, on branch `sim-progress`, which merges as this task's one PR.

1. Met but for three rows: see the table above.
2. Met: seeds 1, 7, and 8 fail without the fix for I574, and close with it.
3. Met: 500 seeds on the code and the rule as they stand after round 4, with 5
   workers in each of two lanes at a load of 10 to 28. None fails, and none hits
   a known issue. The same seeds passed before that round too. After the fix of
   round 6 the 200 seeds of `--progress` and the 35 of `--advice` ran once more,
   and none failed. After the change to compare bytes, all 335 with an advisor
   did, those with `--progress --closing` and `--progress --silence` included:
   none failed.

   | Seeds | Runs | Time | Failed | Closed | PR ready, left open | Told |
   | --- | --- | --- | --- | --- | --- | --- |
   | `--progress`, 100 to 189 and 1000 to 1109 | 200 | 1097 s | 0 | 199 | 0 | 1 |
   | `--progress --closing`, 300 to 349 | 50 | 239 s | 0 | 49 | 0 | 1 |
   | `--progress --silence`, 1400 to 1449 | 50 | 325 s | 0 | 50 | 0 | 0 |
   | `--closing`, 700 to 749 | 50 | 173 s | 0 | 49 | 1 | 0 |
   | `--silence`, 800 to 849 | 50 | 126 s | 0 | 49 | 1 | 0 |
   | `--advice`, 500 to 534 | 35 | 124 s | 0 | 35 | 0 | 0 |
   | `--drafts`, 550 to 584 | 35 | 106 s | 0 | 35 | 0 | 0 |
   | `--journal`, 600 to 629 | 30 | 121 s | 0 | 30 | 0 | 0 |

   Both `told` runs have an author that ended its turn and never submitted.
4. Met: eight old seeds (three plain, two with advice, and one each with drafts,
   closing, and silence) give the same logs as on `5c5e2fc1`. Progress seed 8
   gave the same log twice and on replay, and seed 7 on replay.
5. Met on a machine with room, by little, and passed on a busy one. CPU of the
   four new files, run one at a time on 16 cores at a load of 6 to 8, three times:

   | File | CPU |
   | --- | --- |
   | `test/sim-progress.test.ts` (scenarios) | 34.6 to 36.4 s |
   | `test/sim-progress-seeds.test.ts` (the seed) | 8.0 to 8.4 s |
   | `test/cli-advice-rebase.test.ts` (I574 and its rebases) | 12.6 to 13.3 s |
   | `test/followup-fix.test.ts` | 1.5 to 1.6 s |
   | Total of a pass | 57.2 to 59.2 s |

   At a load of 28, the scenarios alone once took 63 s. The simulator's two
   files, which are the seeds and scenarios the brief limits, use 44 s of the
   total. The cases for I574 have a file of their own because they took
   `test/cli-advice.test.ts` past its 75 s. They share one setup: a second one,
   for the cases of round 6, cost 2 s more.

No end-to-end test was removed.

## Deferred or Reopen Items

- I577 has its own idea.

## Appendix: Skills Invoked

- `superpowers:using-superpowers`: loaded at the start of the session.
- `engineering-journal`: this entry.
- `superpowers:receiving-code-review`, `review-exchange`: the review rounds.
