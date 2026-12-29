---
status: shipped
opened: 2026-12-26
updated: 2026-12-27
prs: [176]
---

# Close and reopen a task the way the developer said, and say what blocks it

Callboard task `callboard.198`. Single-PR lifecycle on the branch
`close-answers`. Fixes reports I354, I340, and I344.

## Goal

An answer that means "close it" closes the task, a refused close names what
blocks it, and a reopened task starts unparked.

## Evidence

Each report was reproduced on `255f9c7` by a test that failed there.

- **I354.** With the author's question open, "close it" was recorded, the
  close was refused, and the next pass wrote the author a handoff: "The
  developer sent task demo.1 back … Their words: close it … Next: do the
  work they describe". A working session led to the same refusal. A second
  route reached the same handoff: "close it" closed the task at once, and
  after `callboard reopen` the next pass sent the old answer.
  Which refusal callboard.195 met is not known: an agent cannot read its log.
- **I340.** An open question replaces the task's prediction, so every check
  for "converged" failed and said "has not converged". `[merged]` said it
  waited on "its review to converge".
- **I344.** A task closed while being parked came back as "being parked",
  waiting for notes from the fresh sessions.

## Decisions

- **The pending close is derived, not stored.** The answered question, the
  round it was asked for, and the last reopen already say whether the close
  is still wanted, so there is no new column to keep in step.
- **The answer marks the close as under way in the transaction that records
  it.** `close` ends sessions without the tick lock, so a pass could
  otherwise start a second close beside it.
- **`[close-waits]` is a new item**, in place of `[converged]`. It is not
  shown while sessions are only finishing a turn, for up to `park-timeout`,
  the rule `[close-left]` follows.
- **A newer submission wins over "close it".** The answer was about one
  converged round, as before. The item says that nothing was closed.
- **Unsubmitted commits hold the close.** The converged commit stays empty
  when the author commits without submitting, so the branch's tip is read
  too, at the answer and on each pass (review round 1).
- **An old queued answer is cancelled on upgrade.** An earlier Callboard may
  have left "close it" pending for a busy author (review round 1).
- **No command withdraws a question.** That is the developer's decision, and
  is proposed as an idea.
- **`[merged]` is the developer's while a question is open**, since only they
  can answer it. It returns to the delegate with the answer, and its
  `delegate-stale` time counts from then.

## Tests

`test/cli-close-answers.test.ts` covers the three reports with no session.
`test/e2e-publish.test.ts` answers "close it" while the author works, then
while the developer is typing in its session. `test/e2e-park.test.ts`
reopens and starts a task closed while being parked.

## Outcome

Shipped by PR #176, which merges the branch `close-answers`. An author no
longer receives "close it" as work: the watcher closes the task once nothing
blocks it, and `[close-waits]` says what does. Refusals of `ack` and `close`
name the open question and who can answer it, and `callboard reopen` ends a
park.

Review converged at round 3 on `b6fbc36`. `callboard check` passed there on a
clean tree: the type check, 1,272 unit and CLI tests, 170 end-to-end tests,
and the leftovers check.

Not covered: no test pauses an answer's close and the watcher's at the same
point. The author and the reviewer checked that interaction by reading the
code.

## Appendix: Skills Invoked

The author's first session ended before this entry was closed and left no
handoff note, so this list is incomplete.

- `engineering-journal` — closing this entry.
