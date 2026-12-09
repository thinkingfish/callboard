---
status: shipped
opened: 2026-12-08
updated: 2026-12-08
prs: [126]
beta_skills: [pr-guide]
---

# Auto-close waits for an idle author, and finishes a close it left

The watcher's close of a merged task no longer records the close and
leaves a busy session running when that session turned busy after the
readiness check. A close that left a session running is now finished by
the watcher once that session exits. Callboard task `callboard.148`, the
developer's idea I233. Single-PR lifecycle on the branch `autoclose-wait`.

## Goal

Auto-close (#114) closed callboard.133 about 30 seconds after its merge
while the author was still writing its reply to the "work is done" prompt.
The close reported "claude-author: screen still changing; left running",
raised a `[close-left]` item, and only the developer could finish it. Even
after the developer's /exit, the item said the tmux session and worktree
"wait for close to finish", and a second manual close was needed.

Goal: the watcher closes a merged task only with every session taking
/exit, and finishes on its own a close whose left sessions have exited.

## Decision Criteria

1. Auto-close never leaves a working session running: one not ready for
   /exit when its turn comes leaves the task open, and a later pass closes
   it once the session is idle.
2. A close that left sessions running is finished by the next pass once
   one has exited or is gone and none still runs: the dead tmux session is
   killed and a worktree removed when that loses nothing. Only those
   sessions' shutdowns are finished.
3. Nothing new removes a dirty worktree or ends a working session: both go
   through the checks the developer's close already makes.

## Evidence

The close checks readiness twice: once for every session before it
starts (`closeRefusals`, settling each screen), then again for each
session right before typing /exit (`endSession`). Between the two, the
close recorded the task closed. In callboard.133 the first check passed
and the second found the screen changing, so the task was closed with the
author running. The hooks had said idle throughout, so `mergedCloseWaits`
had nothing to wait on.

A `[close-left]` session that exited stayed until someone ran
`callboard close` again: nothing in the pass looked at closed tasks.

## Decisions

- **Record the watcher's close last, not first.** Under `waitReady` (only
  `closeMerged` passes it), the close ends each session before it records
  the task closed. A session not ready for /exit at its own check stops
  the close with nothing typed, no `session-left` event, and the task
  open; a `close-waits` event says why, once per reason in a row. An
  adapter that refuses the /exit itself (tmux could not take it) counts as
  not ready too: nothing reached the session. Sessions ended before it stay
  ended, so the next pass has fewer to wait on. A developer's close keeps
  recording first, so one that dies part way is still recorded. A second
  check before recording would only narrow the window; moving the record
  after the per-session check closes it.
- **A session that takes /exit and does not exit still records the
  close.** That is a harness ignoring /exit, not a busy session: the
  developer gets the `[close-left]` item as before, and criterion 2
  finishes it once it exits.
- **Finish only once no left session runs, and only the left sessions.**
  `finishLeftCloses` runs the developer's close on the closed task (its
  refusal checks and worktree verdicts unchanged) only when at least one
  left session is dead or gone and none is live, so the watcher never types
  /exit into a session the developer was asked to deal with. A gone session
  counts: once tmux loses it (a server restart), nothing else would ever
  finish it, and attention stops listing it. The close is limited
  (`CloseOpts.only`) to the participants it left: a participant the first
  close ended had its worktree judged then, and its path may since hold
  another checkout, which a second verdict, read against the old
  participant's records, could remove (review round 1). The `[close-left]` item for an exited session
  now says Callboard finishes the close on its next pass, or once the
  named sessions exit too.
- **A session tmux cannot be asked about is unknown, never gone.**
  `TmuxAdapter.status` and `inspect` return null for any tmux error (a
  socket it may not open as well as no session), and close read null as
  gone: it ended the participant and removed the worktree of a session
  that still ran (review round 3; the developer's close had the same
  exposure). `absent(ref)` now asks tmux whether the session is missing:
  its server answers without it, or no server runs any longer. tmux cannot
  tell the second from a server whose socket file was moved or removed
  (both are "No such file or directory", and the server and its panes run
  on), so a failed connection proves no server only when no process still
  listens on the socket's path, as `/proc/net/unix` lists it under the path
  it was bound to (review round 5). Any other failure, or no
  `/proc/net/unix` to read, leaves the session `unknown`. Then close leaves it and its worktree, the
  watcher's close waits for a later pass, `finishLeftCloses` does nothing,
  and a look after /exit that gets no answer is no news, so the close goes
  on watching until close-grace runs out.
- **A pause point to reproduce the window.** The race is inside one
  pass, between two checks a few hundred milliseconds apart.
  `CALLBOARD_PAUSE_AT=close-checked` (`src/faults.ts`, beside the crash
  points) holds a spawned pass after the readiness check until the test
  opens it; `cbPaused` in `test/helpers.ts` drives it. In that window the
  test makes the author's harness start a turn of its own, from a
  `<task-notification>` as Claude Code does when a background command
  finishes, so no typed-prompt hold is involved.

## Implementation

- `src/close.ts`: `CloseOpts.waitReady`; `recordClose` split from
  `shutDown`, which calls it after the session loop under `waitReady`;
  `endSession`'s `notReady` outcome; `closeMerged` passes `waitReady` and
  says what the close waits on; `finishLeftCloses`; `CloseOpts.only`; the
  `unknown` session state.
- `src/adapters/tmux.ts`: `absent` and `socketListening`
  (`CALLBOARD_PROC_NET_UNIX` in tests); the simulator's runtime answers it
  from its own sessions.
- `src/engine.ts`: the pass runs `finishLeftCloses` after `closeMerged`.
- `src/view.ts`: the `[close-left]` text and action for an exited session,
  and the action for a running one.
- `src/faults.ts`: `pausePoint`.
- Tests: `test/close-left.test.ts` (unit: only the left sessions'
  shutdowns, a gone session, a refused /exit, a tmux that cannot be
  asked, and `absent` against tmux itself),
  `test/e2e-prwatch.test.ts` (an author turning busy after the
  check stays open until idle, then closes) and
  `test/e2e-close-race.test.ts` (a left session that exits is cleaned up by
  the next pass).

## Outcome

Shipped on the branch `autoclose-wait`, which merges it in PR #126. All
three decision criteria held, each shown by a test that failed on the code
before its fix:

1. An author made busy between the readiness check and the /exit (the
   `close-checked` pause point) keeps the task open, with nothing left
   running, and a later pass closes it once the author is idle
   (`test/e2e-prwatch.test.ts`).
2. A session a close left running that exits is cleaned up by the next
   pass (`test/e2e-close-race.test.ts`); so is one tmux confirms gone
   (`test/close-left.test.ts`).
3. A session whose state tmux cannot give, including one whose server's
   socket was moved away for a pass, is never ended, and its worktree is
   kept (`test/close-left.test.ts`, `test/e2e-close-race.test.ts`); a
   checkout made since at an ended participant's old path is not looked
   at.

`callboard check` passed on a clean tree at d6fc184 (unit 81, CLI 24,
end-to-end 38), and the review by codex-reviewer converged at round 9 on
that commit, after findings in rounds 1, 3, 5, and 7.

Limitation: the socket check reads Linux's `/proc/net/unix`, and assumes
the watcher and the tmux server share a network namespace. Without the
listing nothing is taken for gone; across namespaces a moved socket would
read as no server.

## Unresolved

- The scheduled-run close (`src/schedule.ts`) is also the watcher's and
  has the same window; it already retries a refused close, so passing
  `waitReady` there would fix it, with a test of its own. Proposed as an
  idea.
- A test-run flake seen once in the full check (`test/cli-notify.test.ts`,
  `database is locked` at `src/db.ts`, which sets `journal_mode` before
  `busy_timeout`) is outside this change; proposed as an idea.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — "A material limitation belongs in the opening when
  omitting it would make the promised result misleading; explain it fully
  once where it is useful": the PR #126 body states the `/proc/net/unix`
  limitation once, under Validation, since the opening's promise (safe
  cleanup) holds on Linux in one namespace and degrades to doing nothing
  without the listing.

## Appendix: Skills Invoked

- `superpowers:test-driven-development` — each behavior fix began with a
  test that failed before it; the two test-only fixes (teardown of a paused
  command, and skipping the socket test on a shared server) had stand-ins
  instead, as review rounds 2 and 8 record.
- `review-exchange` — answering review rounds 1, 3, 5, and 7.
- `pr-guide` (beta) — the PR #126 body.
- `engineering-journal` — closing this entry.
