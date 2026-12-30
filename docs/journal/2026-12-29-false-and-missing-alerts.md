---
status: shipped
opened: 2026-12-29
updated: 2026-12-29
prs: [199]
beta_skills: [pr-guide]
---

# No false idle or stopped alerts, and a refused signal reaches whoever can act on it

Callboard task `callboard.221`, for ideas I359, I360, I366, I16, I85, and
I303. Single-PR lifecycle: the branch `alerts` merges it.

## Goal

The developer's list raised items that needed nothing, and left out signals
that Callboard had dropped. Fix the causes, not the display.

## What was found, at 63f0dd2

Each was reproduced by a failing test before it was fixed.

| Idea | Cause |
| --- | --- |
| I359 | `quietTurns` took the turn from the thread as it is, and its start from the last row of `predictions`, which only a pass writes: until the next pass, a new turn carried the start of the one before it. |
| I360 | A question asked before a relaunch is older than the briefing, so `unsignalledStop` did not count it, and with the review converged nobody held the turn. |
| I366 | `mergedCloseWaits` did not look for a reopen. |
| I16, I85, I303 | A `rejected_signals` row kept no sender, task, or workspace, so its item named no task, a view narrowed to a workspace left it out, and nothing told the sender. |

Already fixed on main before this task: a command the CLI refuses to a
session (a `lane-refused` refusal) named its task and showed in its
workspace's view. Nothing else of the three reports was.

## Decisions

- **A turn counts from the pass that saw it begin** (`turnBegan`). Until a
  pass has recorded the turn, nobody is idle on it. The round's own time was
  the other choice, but not every turn begins with a round: an answer or a
  verdict moves it too, with the same false item.
- **`[stopped]` had the same lag.** An author resumed during the review was
  listed the moment the reviewer's findings landed, before Callboard had
  prompted it. Its stop on its own turn now counts from that turn's start.
- **A question exempts a session only while nobody holds the turn.** An
  author with an open PR-body question that is then given findings still
  owes a round, so it is still listed.
- **The sender is told by a handoff** of kind `signal-rejected`. No turn of
  the review supersedes it, and it asks for no signal, so what the session
  owed before is still owed, and `[stopped]` still catches one that does
  nothing.
- **The developer's list leaves out what the sender was told,** unless the
  same refusal comes again after that. With delivery off, the session over,
  or the task closed, the item is listed as before, under its task.
- **An advisor's or the writer's refusal stays the developer's.** Their
  sessions change with the work they are given, so a notice could reach one
  that did not send the signal. A handoff note's stays too: the park that
  asked for it ends the session.
- **No leak between workspaces.** Agent sessions read the narrowed view, and
  now the refusal itself. A reason that names another workspace's task or
  session is kept whole for the developer's full view, and the workspace
  reads what it would for a name nobody has (`SignalRefused`). Review round 1
  found that the first version, which searched each reason for other
  workspaces' task names, gave them away: it also matched names the sender
  had written, so a guess that was right read differently. Leaving out what
  the sender wrote would not do either: a sender could write a guess to
  uncover a real conflict. So the code that looks up another task marks the
  refusal (`conflictWith`), and nothing searches the text.
- **A lane's signal is its own workspace's,** whatever task or participant it
  claims, so a claim cannot make Callboard type into another workspace.
- **Who is told gives nothing away either.** A lane's signal that named
  another workspace's participant was told to nobody, while one naming
  nobody's went to the session whose launch sent it (review round 3). Both
  go to that session now: a participant the lane may not name is dropped
  before Callboard looks for the sender.
- **A reopen in the second of the merge counts as after it.** GitHub gives
  whole seconds, and the two times were compared as text, which put
  12:00:00.999Z before 12:00:00Z (review round 1).
- **I366's second part** is done too: with the close left to the developer,
  `[merged]` names the question that would refuse it.

## Validation

- Failing first, then passing: `test/cli-alerts.test.ts` (I359, I16, I85,
  and the workspace boundary), `test/speakers.test.ts` (I360, and I260's
  test extended), `test/cli-close-merged.test.ts` (I366, both parts), and
  `test/message.test.ts` (I303).
- `test/e2e-submit.test.ts` changed its expectation: a refused submission of
  a running author is told to it, and is not on the developer's list.
- `npm run check` passed on `5d8ee09`, on a clean tree: 1,521 unit and CLI
  tests and 176 end-to-end tests, none skipped. The end-to-end tests use a
  fake harness; no live agent was used.
- After the merge with main at `5ae002c` (#197, #201): #197's scenario of a
  reopened task whose PR merged, a `todo` for I366 there, passes as a plain
  test, and its entry in `test/sim/known.ts` is gone. Random runs reopen such
  a task again: 56 closing seeds (1 to 56) found nothing new, and 10 stopped
  at I399 or I400, which are known.

## Outcome

Shipped by the branch `alerts`,
[PR #199](https://github.com/thinkingfish/callboard/pull/199): all six ideas,
with I366's second part. The review converged at round 5 on `5d8ee09`; its
three findings are under Decisions.

`rejected_signals` gained five columns. #201 changed the schema too, so one new
fixture, `87-78e4f2b.sql`, holds both changes and replaces each side's 86.
`85-02f5f0b.sql` stays: it is the one that takes #201's two upgrade steps.

Left as it is:

- A launch number of another workspace still reads differently, in a
  refusal, from one never made.
- The wording a workspace reads for a conflict over a PR draft or a writer
  task has no test of its own. The reviewer checked those paths by reading.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: its rule to report validation at its actual strength put
  both limits above, and the fake harness, in the PR body.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging`, `superpowers:test-driven-development`,
  `superpowers:receiving-code-review`, `review-exchange`, `pr-guide` (beta),
  `engineering-journal`.
