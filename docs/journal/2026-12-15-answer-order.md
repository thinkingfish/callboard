---
status: shipped
opened: 2026-12-15
updated: 2026-12-15
prs: [135]
---

# Deliver the answer to a session's question before prompts that waited on it

When a pass has both the answer to a session's question and other prompts
for that session, the answer now goes first, and the other prompts wait
until the session is free after it. Callboard task `callboard.158`, idea
I225. Single-PR lifecycle: branch `answer-order`.

## Goal

On 2026-12-07 (callboard.135) the author asked Q195 while its review was
converging. When the developer answered it, one pass made two handoffs for
the author: H1957, the PR-body prompt for converged round 2, and H1958, the
answer. H1957 went at once, and H1958 waited ("claude-author is working")
behind it. Had the answer asked for a code change, the author would have
drafted, and asked the developer to approve, a body for a revision about to
be replaced.

## Evidence

- `processTask` makes the follow-ups (`ensureFollowUps`) before the answers
  (`ensureAnswerHandoffs`). While a question is open the prediction holds on
  it, so the PR-body follow-up is made only in the pass that takes in the
  answer, and gets the lower id.
- `deliverPending` sent pending handoffs in id order, so the follow-up went
  first. The session was then working, and the answer waited for it.
- Reproduced in `test/e2e-followup.test.ts` ("the answer to a session's
  question reaches it before the prompt that waited on the question"): on
  main the first prompt delivered after the answer was the PR-body prompt,
  with the answer still pending.

## Decisions

- **Order at delivery, not at creation.** `deliverPending` takes answers
  before every other pending handoff, and a prompt for a session whose
  answer did not go in this pass waits, with the hold "waiting: the answer
  to Q<n> (H<id>) goes first". Once the answer is sent, the session is
  working, so the next prompt waits for it to be idle again, as any prompt
  does. Reordering the `ensure*` calls instead would fix only this pass's
  ids and not an answer held for another reason (a refused paste, a park).
- **An interrupted answer holds the rest too.** Review round 1: a watcher
  that stopped after claiming the answer, before typing it, left it
  `uncertain` on restart, and the prompt behind it went to the idle
  session. An answer that is `sending` or `uncertain` now holds the
  session's other prompts as an unsent one does. It is never resent
  without the developer: `handoff resolve --resend` puts it back to
  pending, where it goes first, and `--delivered`, or evidence that it
  arrived, releases the rest. `CALLBOARD_CRASH_AT=before-send` reproduces
  the interruption.
- **The prompt is still made, not withheld.** The idea's stronger form,
  not making the PR-body prompt until the answer is delivered, adds a rule
  to `ensureFollowUps` for the same effect: a prompt that waits behind the
  answer is sent only once the session is idle after it. If the answer
  leads to a new submission, the converged round's follow-up is no longer
  current, and `deliverPending` cancels it, as it did before.
- **Attention does not list a prompt held behind an answer.** The answer's
  own item says what holds it, so a second `[handoff-blocked]` item would
  ask nothing more of the developer.

## Outcome

Shipped in PR #135, merged from branch `answer-order`: an answer now
reaches its session before the prompts that waited on it, including an
answer whose send was interrupted.

Verification:

- Two end-to-end tests in `test/e2e-followup.test.ts`, each seen failing
  first. "the answer to a session's question reaches it before the prompt
  that waited on the question" failed on main with the PR-body prompt sent
  and the answer pending. "an answer whose send was interrupted before it
  was typed" failed on 880fce9 with the PR-body prompt sent while the answer
  was uncertain. Both pass at e9b2e2f.
- Review round 3: the order assertions could fail when the fake agent wrote
  its prompt marker late. A 200 ms delay injected before that marker made
  both fail; each test now waits for both markers first.
- `callboard check --task callboard.158` (`npm run check`) passed on a clean
  tree at e9b2e2f: 82 unit, 26 CLI, and 39 end-to-end files.
- Review by codex-reviewer converged at round 5.

## Appendix: Skills Invoked

- `superpowers:test-driven-development` — each fix started from a test seen failing.
- `pr-guide` — the PR body.
- `engineering-journal` — this entry's close.
