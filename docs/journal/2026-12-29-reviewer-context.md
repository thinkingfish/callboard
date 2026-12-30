---
status: shipped
opened: 2026-12-29
updated: 2026-12-29
prs: [203]
beta_skills: [pr-guide]
---

# Tell the reviewer everything the author sent, and count a plan's implementation

Callboard task `callboard.224`, from ideas I337, I343, and I336. Single-PR
lifecycle: the branch `reviewer-context` merges it. It closes two gaps that
[plan rounds](2026-12-24-plan-rounds.md) left open.

## Goal

- I337 and I343: every request for review carries the note and the inputs of
  each submission it covers, and says when a plan's implementation is what is
  now under review.
- I336: `callboard usage` counts the work after a plan converges as
  implementation, for tasks already recorded too.

## Evidence

All three were reproduced on `b2dc4a3` with the tests below, before any change:

- A re-review request printed a later submission's inputs, never its note.
- With the author's round after the submission, or the submission made while
  the reviewer was still on the plan, it printed neither. A turn made by a
  round carries no submission.
- A plan that converged with no findings after it started the follow-up, so the
  implementation, its review, and its answers were all counted there.

The same cause lost two more: a submission of the commit the author's round
already put up for review, whose request was not sent yet; and an earlier
submission that a newer one replaced before any review.

## Design and Implementation

- `predict` gives each request `covers`: the submissions no reviewer round has
  covered. A round covers those made up to the commit it names (`--commit`). It
  replaces `submittedMeanwhile`, which served catch-ups alone.
- A round that names no commit, or one never handed over, covers only up to the
  earliest submission or author round it could have been handed. A request may
  then repeat a submission; it does not lose one.
- `composePrompt` prints them the same way in every request. A request still
  pending is written again when a covered submission's note or inputs are
  missing from it.
- `phaseTimeline` reads each submission's `plan` and commit. A round that
  converges on a plan leaves work to review, as findings do, so the follow-up
  starts at the implementation's convergence. No stored row changes.

### Found in review

Round 1 found three faults in the first version (`53a3317`), all reproduced:

- A plan's implementation submitted at the commit of the author's round, with
  no note or input, left the request saying "This revision is a plan". It now
  gets a request of its own, so a request already sent is corrected too. A
  `--rebase-of` alone is now added to the pending request.
- Usage did not know a plan commit that only an author's round names, so a
  convergence there, with the implementation waiting, started the follow-up.
- The first review after a converged plan did not say that the implementation
  is under review.

Round 3 followed the first of these further. With the plan's request already
sent, its verdict named the same commit as the implementation, so the task
converged with the code unreviewed and the new request was cancelled. The
thread cannot tell the two reviews apart. `planVerdicts` reads which request was
last sent before the round, and places the implementation after it. Usage uses
the same rule. With delivery off there is no such record, and the verdict is
taken as before.

Round 5 found that the kept request still counted its answer from the round
before the plan's verdict, so that verdict marked a send of unknown outcome as
received. A pending request that a round has passed is now made anew: its kind,
round, baseline, and text. The same holds for one cancelled and made current
again, as when the developer gives the plan's round its verdict later.

### Rejected

- Recording in the database which submissions each sent request carried. It
  would avoid the repeats, at the price of a schema change, and the thread and
  the submissions already say enough not to lose one.

## Validation

- Failing first: the tests of `test/cli-review-context.test.ts`, three in
  `test/predict.test.ts`, and two in `test/usage.test.ts` for plans.
- The simulator's `turn-carries-prompt` property now fails on a request that
  leaves out a submission no review has covered, or repeats one that an accepted
  convergence covers.

## Outcome

[PR #203](https://github.com/thinkingfish/callboard/pull/203) carries the
change on `reviewer-context`, the branch that merges it:

- Every review request lists the submissions no review has covered, with their
  notes and inputs, and says when a plan's implementation is under review.
- A plan's verdict no longer settles an implementation submitted at the same
  commit, when Callboard has a record of the request the verdict answered.
- `callboard usage` counts the work after a plan converges as implementation,
  for recorded tasks too.

`callboard check` ran the full check on `291f70d` with a clean tree, and it
passed: 1,526 unit and CLI tests and 176 end-to-end tests. The review converged
on that commit in round 7. The tests set delivery states in the database; no
live session received one of these requests.

## Deferred or Reopen Items

- A submission of a commit whose request was already sent reaches the reviewer
  only with the next request, if there is one. Proposed as an idea.
- A re-review made by a submission alone still opens "answered in round 0".
  Proposed as an idea.
- A pending request that a rebase was added to loses that line when an author's
  round or a catch-up follows. Proposed as an idea.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: pointing the reader at the places where a missed defect
  costs most put `planVerdicts` and `remake` first, the two that review had
  found wrong. The developer approved the body as written.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: the failing tests first.
- `superpowers:receiving-code-review`: the findings of rounds 1, 3, and 5.
- `pr-guide` (beta): the PR body.
- `engineering-journal`: this entry.
