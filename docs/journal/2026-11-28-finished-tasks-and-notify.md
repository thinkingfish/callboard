---
status: shipped
opened: 2026-11-28
updated: 2026-11-29
prs: [2]
---

# Report converged tasks and push new attention items

## Goal

Tell the developer when a task finishes without them. With delivery on, an
exchange can run from submission to convergence with no input from the
developer. `callboard attention` listed only items that needed a decision,
so a converged task never appeared, and anything new had to be found by
polling. This was Callboard task `callboard.4`.

## Decision Criteria

From the task brief, written before the work (kept outside the
repository; copied here):

- A converged task shows an item until acknowledged, and shows it again
  after it reopens and converges again.
- A configured notify command receives exactly one call per new item
  across watcher restarts.
- Items listed before the command is set are recorded as already notified,
  not pushed.

## Scope

An attention item for converged tasks, `callboard ack <task>`, and an
optional `notify-command`. No notification service is part of Callboard;
the developer supplies the command.

## Evidence

- **Tests** (`test/e2e-done.test.ts`): `a converged task shows [converged]
  until acked, and again after it reopens and converges` (named with
  `[done]` until #6 renamed the item) and `notify-command pushes each new
  item once across restarts, never the backlog, and survives a bad
  command`. End-to-end tests use a notify command that appends to a file.
- **Review finding (round 1, P2, at 7a5337b).** When the command started a
  background process and its shell exited, the runner cleared the timeout
  and exited, leaving that process running. The reviewer reproduced it
  with `sleep 30 &` and a 0.3 s timeout: the `sleep` was still alive after
  931 ms (measured by the reviewer). Fixed in 5ba8af1: the runner polls
  the command's process group every 100 ms until it is empty and kills the
  whole group at the timeout. Test: `the notify timeout also stops
  processes the command left running after its shell exited`, which the
  author reports failing at 7a5337b.
- **Review result.** Converged at round 3 on 5ba8af1. `npm run check`
  passed with 56 tests (measured by the reviewer and the author).

## Design and Implementation

- **The item.** One item per converged task the developer has not
  acknowledged. It names the reviewer, the round and commit, the number of
  reviewer rounds, and the developer's input (questions, verdicts,
  relays). It sorts after items that need a decision.
- **`ack`** records the acknowledgment against the converged round, not
  the task, so a task that reopens and converges again is listed again
  (`ackedAt` in `src/view.ts`).
- **Push.** The command runs under `sh -c '<command> "$@"'` with the
  one-line summary as a positional argument and in
  `CALLBOARD_NOTIFY_TEXT`, never spliced into the command text. A
  `[decision]` summary leaves out the question's words. The detached runner
  (`callboard notify-run`) has a timeout, so a slow command cannot stall a
  watcher pass. Pushed item keys are stored in the `notified` table before
  the command starts, so a restarted watcher never pushes twice; a crash
  between the two loses that push rather than repeating it.

Commits 7a5337b and 5ba8af1. #2 merged on 2026-11-29 as 82240a2.

## Outcome

Shipped in #2. #6 later renamed the item from `[done]` to `[converged]`,
because a converged task still has to be read, opened as a PR, merged, and
closed, and carried the stored `done:` keys over to `converged:` keys.

## Derived Documents

- `docs/design-m1.md`, "Converged and finished tasks, and pushes".
- `docs/design.html`, the attention part of "Shadow mode and delivery".

## Deferred or Reopen Items

- A command that moves its children into a new session or process group
  (`setsid`, a double fork) escapes the timeout. The author left this out
  of scope: the timeout stops a slow command, not one that escapes on
  purpose.
- No real desktop or phone notification service was tested. On the
  developer's machine the watcher's tmux session has no display, so
  `notify-send` from the watcher may not reach the desktop (PR #2 body;
  not tested).

## Appendix: Skills Invoked

- The record is incomplete: this entry was written on 2026-11-29 from Git
  history, PR #2, and the `done-notify` review thread, and none of them
  names a skill invoked during the effort.
