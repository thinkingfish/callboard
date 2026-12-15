---
status: shipped
opened: 2026-12-15
updated: 2026-12-15
prs: [136]
beta_skills: [pr-guide]
---

# Make [stopped] items accurate: no false ones, none missing

Callboard task `callboard.157`, on the branch `stopped-items`. Single-PR
lifecycle. Fixes ideas I260, I169, I108, and I43, each a case where
attention's `[stopped]` item ("the session stopped on its turn without a
signal") was wrong.

## Goal

`[stopped]` shows exactly when a session ended its own turn with nothing in
flight and no signal, and only when it is that session's turn. The rules
live in `unsignalledStop` (`src/speakers.ts`), which both `stoppedItem` and
`quietTurns` (`src/view.ts`) read.

## Evidence

- **I260.** After `callboard resume`, a pair task's author that had already
  submitted reads its new briefing, sees the reviewer's turn, and ends its
  turn. The briefing owes a signal and none came after it, so `[stopped]`
  was raised while the reviewer held the turn (callboard.151 and .152).
- **I169.** callboard.102's reviewer asked Q151, then signed round 15, which
  covered it. The answer's handoff arrived afterwards; the reviewer said in
  its chat that round 15 already covered it and sent nothing, and a false
  `[stopped]` was raised.
- **I108.** A session idle on its turn while its background `npm run check`
  ran was held back from `[stopped]`. The moment the command ended, the
  stop counted from when the session went idle, long before, so the item
  appeared for a pass while the agent was already reading the result.
- **I43.** callboard.48's Codex reviewer showed a provider error ("This
  content can't be shown …") and sat idle for hours while status said it
  was working. Reproduced with Codex 0.177.4 in tmux against a local server
  answering 400: Codex draws a red `■ <message>` line, writes `task_complete`
  with an `error` to the rollout, and runs no notify. Against a server that
  answers, notify reports `agent-turn-complete`. So no hook ever said the
  turn ended.

## Decisions

- **Only on its turn (I260).** `unsignalledStop` returns nothing when the
  task's prediction gives the turn to another participant. With no turn
  holder (converged, or held for the developer) the session's own prompt
  still decides, so the PR-body and close steps keep their item.
- **A superseded answer owes nothing (I169).** An answer handoff owes no
  signal when the asker sent work after asking: a round, a submission, or a
  report. A later question does not count: it moves nothing forward. A
  round counts by its bridge `written` stamp, not `seen_at`: the watcher
  reads a round on its next pass, after a question asked meanwhile (review
  round 1). The stamp has whole seconds, so a round in the question's
  second does not count; without a stamp that parses, `seen_at` stands in.
  A PR body's answer is outside this rule: approved, it owes nothing;
  commented, the author must ask again, whatever revisions came between
  (review round 1).
- **The stop counts from when background work was last live (I108).** The
  watcher's background pass stamps `participants.background_live_at` each
  pass it sees an idle session wait on work still making progress. A stop
  counts from the later of that and the idle event, so the stopped-after
  grace (2 min) starts when the work ends. Stale work is never stamped, so
  hung work still lets the item through as before. A new column, so the
  change needs the full check.
- **A failed Codex turn is read from the rollout (I43), not the screen.**
  The watcher already reads each Codex rollout for usage. A `task_complete`
  with an error becomes Callboard's own `turn-failed` hook event (like
  `delivered`), which reads as idle. The stop, and `[stopped]`, then follow
  with no special case, and the item quotes the provider's error (first 200
  characters). Reading the screen's `■` line was the alternative; the
  rollout gives the exact time and the turn, and does not depend on what
  the screen shows.

## Tests

Each failed on main (99057a7) for its bug's reason, then passed:

- `test/speakers.test.ts`: I260, a resumed author idle on the reviewer's
  turn is not listed, and is once the turn is its own; I169, no item after
  an answer whose question a later round covered, and one when nothing
  covered it; a round written before the question but read after it does
  not cover it; a commented PR body still owes a new ask after a revision
  (both from review round 1, failing first on 0e03098); I43, a rollout
  `task_complete` with an error makes the Codex session idle and listed,
  quoting the error.
- `test/waiting.test.ts`: I108, no item the moment a check that made
  progress ends; one once stopped-after has passed since.

## Outcome

Shipped in PR #136 from the branch `stopped-items`, which merges it. Review
converged at round 3 on 0e8f070, after one round of findings: the PR-body
exemption and the round's `written` stamp, both in the I169 decision. The
full check (`callboard check --task callboard.157`) passed on 0e8f070 on a
clean tree: typecheck, 82 unit files, 26 CLI files, and 39 end-to-end files.
That commit merges origin/main for #133. The full check on 7f72266, before
that merge, failed only in the coverage test's ENOTEMPTY race (I274), which
#133 fixed.

## Deferred or Reopen Items

- I43 rests on Codex 0.177.4 against a local server answering 400. No test
  drives a real provider error; the I43 test feeds a rollout line. A later
  Codex that runs notify for a failed turn, or that drops `error` from
  `task_complete`, would need `docs/agent-harnesses.md` section 4 rechecked.
- Whether Claude Code ends a turn without a `Stop` hook on a provider error
  was not checked; this change covers Codex only.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — "Open with the concrete change" and selective
  publication fit a four-bug fix: the body opened with the four symptoms
  as bullets, put one decision per bug next, and named the two places with
  unverified assumptions (`othersTurn`'s error default, the one Codex
  version behind I43) under "Where to look".
- **Friction** — the brief asked for about 400 words. The guide says "Do
  not impose a fixed word count", so it gave no help in choosing what to
  cut. The first draft ran to 477 words; I trimmed the opening and
  validation to 416 by hand.

## Appendix: Skills Invoked

- `superpowers:test-driven-development` — a failing test first for each bug
  and for each review finding.
- `pr-guide` (beta) — the PR body.
- `engineering-journal` — this entry, and its close.
