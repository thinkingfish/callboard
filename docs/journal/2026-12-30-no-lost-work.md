---
status: shipped
opened: 2026-12-30
updated: 2026-12-30
prs: [228]
---

# Keep work from getting lost or stuck when GitHub is slow

Callboard task `callboard.255`, branch `no-lost-work`. Five faults (ideas I445,
I431, I415, I440, I156) in which something was sent or approved, and Callboard
dropped it or waited for the developer. Each was first reproduced by a failing
test on main at `2751a14`; none was fixed already.

## What changed

- **A submission followed by an author round (I445).** A submission no review
  has covered counts while the latest round is on its commit, and the first
  review request names the round to read (`predict`, `firstReviewPrompt`). When
  the round is on a commit nobody submitted, the author is told in their session
  to submit it. `[handoff-blocked]` reaches the developer only when the author
  cannot be told, or ended the turn without submitting (`submissionOwed`).
- **A signal that waits for origin (I431).** `writer-task` asks origin whether
  its branch exists. A late answer no longer refuses it: the signal stays in the
  spool, the same session's later ones wait behind it, and each pass tries it
  again. After 10 minutes it is refused, with the command to send it again.
- **A publish GitHub could not be reached for (I415).** It is tried again by
  itself after 1, 2, 4, 8, 16, then every 30 minutes. The writes keep their
  guards: an open looks for a PR an earlier try made, and an edit goes only over
  the text known before it. Attention shows one `[github]` item that names
  every publish and PR read that waits, in place of one item for each.
- **Reads brought forward (I415).** A read or write GitHub answers makes the
  reads that could not reach it due at once. Waiting publishes come forward
  only when a read or a publish that had failed so succeeds.
- **The guard of a second approval (I440).** An open takes the number of the
  latest failed open that found one, whichever approval it was for
  (`newestFound`).
- **A body set by hand (I156).** The watcher's read of the approved title and
  body on the PR counts as set, on any PR and not only a draft. The `[publish]`
  item goes with no `pr retry`, and no `[pr-body-edited]` appears.

## Choices

- **What counts as unreachable** is a list of what gh, git, and ssh print when no
  connection was made or it broke, and Callboard's own time limits
  (`unreachable`). An HTTP error, a 502 among them, is an answer, and still asks
  the developer: the idea asked for outages, and a refusal must not be retried.
- **An edit that read nothing** keeps the PR's text as the watcher last read it.
  The later try writes over that text alone, so an edit someone made during the
  outage stops it, and `[pr-body-edited]` asks. Before the first read, that is the
  text Callboard opened the PR with. A PR recorded by hand and never read has
  none, so its edit is not tried again by itself: `[publish]` asks.
- **Origin gave no answer** (its read ran out of time, or could not connect) is
  not "origin does not have the branch". The docs task waits, that one answer is
  dropped, and a later pass asks afresh. An error origin or git gave of its own
  still falls back on the branches last fetched, as everywhere else.
- **No schema change.** `publishes.retry_at` holds the time of the next try, and
  `before_json` how many tries in a row failed and since when. A signal's wait is
  a row in `settings`.
- **A write that keeps failing while reads work** keeps its growing pauses. If
  any answered read brought it forward, it would be tried at every poll.
- **Which signals wait.** Every kind was read for a call to GitHub. `submit`
  catches a late answer itself; `derive`, `ask`, and `pr` read nothing from
  GitHub as they are taken in; schedules handled it already. Only
  `writer-task` was affected. Session hooks and `notify-failed` pass a waiting
  signal, since they report what a session did and depend on no earlier one.
- **A PR an earlier approval's lost open made** is not opened again, but
  Callboard does not know it for its own by its text, so `[publish]` offers the
  command that records it. Proposed as an idea.

## What the tests show

Before the fixes, each on the code before its commit:

- I445: `test/predict.test.ts` and `test/cli-restart.test.ts`, 3 tests failed:
  the review waited with "the first review needs an explicit author submission",
  and the author got no prompt.
- I431: `test/writer.test.ts`, refused with "GitHub has not answered yet: git
  ls-remote --heads". On `035e626`, the test of the 10-minute limit was refused
  at once, with the same words.
- I415: `test/cli-outage.test.ts`, a `[publish]` item where none should be, and
  no next try.
- I440: the same file, two `gh pr create` where one is allowed (`2 !== 1`).
- I156: the same file, the item still there after 120 s of passes.

`test/publish-sequences.test.ts` now allows a second approval at any time: 7152
states, and no second PR. With the number kept by approval, as before, it
finds the sequence that opens one. `test/ghwrites.test.ts` holds the errors
that count as an outage beside those that do not.

Review round 1 found four faults, each now with a test that failed first: an
edit tried again over someone's text on a PR never read; a branch origin has
given to the writer when origin's read ran out of time; `pr retry` offered for
reads, where it does nothing; and a signal with an object for its sender, which
stopped the spool.

A later reading of the PR found two more, fixed the same way: `writer task
--branch`, run outside a lane, failed in the command itself when origin could
not be reached (the request is now spooled, and the pass waits); and a publish
that got through after an outage left the others to wait out their pauses when no
read had failed.

Review round 4 found that a command's own read of origin that ran out of time in
silence was not known as unanswered, so the writer was not told that its request
waits. A read that times out outside a pass now says so as one in a pass does.

## Outcome

It merges from the branch `no-lost-work`. The full check is CI's.

## Deferred or Reopen Items

- Recognize a PR that an earlier approval's lost open made (above).
- A briefing's post still stops after four failed tries, about two and a half
  hours, also in an outage. It looks for its own comment first, so none is
  posted twice.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging`: where each piece of work was dropped.
- `superpowers:test-driven-development`: a failing test before each fix.
- `superpowers:receiving-code-review`: each finding of round 1 checked in the code before its fix.
- `engineering-journal`: this entry.
