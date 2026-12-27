---
status: shipped
opened: 2026-12-26
updated: 2026-12-27
prs: [180]
beta_skills: []
---

# A release during a Codex turn covers what the turn later reports

Callboard task `callboard.204`, on the branch `codex-release`. Single-PR
lifecycle. Report I292.

## Goal

`callboard release <participant>` told the developer that prompts typed
before now would not hold the session. For a Codex session in its turn they
did: Codex reports a prompt only when the turn ends, and the hold compared
that later time with the release. The release should cover those prompts, and
a prompt typed after it should still hold.

## Evidence

- **Still happens on 255f9c7.** #146 made a *delegate's* early release stick,
  through its announcement (`typing_claims.released_at`). The developer's own
  release still compared the report's time.
- **Claude Code had the same gap** for a prompt waiting in its queue, which it
  reports when the session takes it.
- **The time needed is already there.** Since #146, ingest dates each typed
  prompt from the harness's log (`takenAt`, `queuedAt`).

## Decisions

- **The developer's release covers every prompt dated before it**, not only
  every report. `noteTypedPrompt` (`src/engine.ts`) compares each prompt's own
  time.
- **A new column, `participants.dev_released_at`.** `released_at` is also set
  when a delegate releases its own hold. Reusing it would let that release
  cover what the developer typed into the running turn.
- **What cannot be covered is said.** Codex's rollout dates a message when the
  session takes it. One typed before the release but still waiting (a tool is
  running) looks the same as one typed after, which must hold. So it holds,
  and for a Codex session that was not held the command says to release
  again. The sentence does not depend on whether the session is working:
  Codex reports no turn start, so Callboard cannot tell reliably.
- **The grace for an announced prompt is unchanged** (review round 1). When the
  developer's release also ends a delegate's announcement whose prompt was not
  seen, the first prompt within 30 seconds is taken for the announced one, so
  it does not hold even if the developer typed it. The guide and the design
  say so, and the command says a message "can" hold, not "will".
- **No time in the log, no cover.** The report's time stands, which holds.

Rejected: a grace period after the release, as an announced prompt has. With
no announcement, a prompt in it may be one the developer typed after.

## Tests

`test/typing-release.test.ts`. On 255f9c7 the release during a Codex turn, the
release of a prompt in Claude's queue, the prompt typed in the turn after a
released one, and the command's text fail. Two pass there and pin what must
not change: a delegate's release does not cover the developer's typing, and a
message the rollout does not show holds.

## Outcome

Shipped in [PR #180](https://github.com/thinkingfish/callboard/pull/180),
which merges the branch `codex-release`. The developer's release now covers
every prompt the harness's log dates before it, including one Codex reports
only when its turn ends. A prompt typed after the release still holds the
session, except within the 30-second grace above.

- **Review.** Converged at round 3 on a6b826b.
- **Check (measured).** `npm run check` passed on a clean tree of a6b826b in
  6m 56s, recorded by `callboard check`: 1,270 unit and CLI tests and 168
  end-to-end tests.
- **Not verified.** The tests simulate Codex's rollout and hooks. Live Codex
  timing and compaction were not exercised.

## Deferred or Reopen Items

- When Codex compacts a thread and its messages are judged again, a released
  message can hold again, as before.

## Appendix: Skills Invoked

The author's session was replaced before the entry closed, so this list may be
incomplete.

- `superpowers:test-driven-development`
- `engineering-journal`: closing this entry.
