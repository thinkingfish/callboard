---
status: shipped
opened: 2026-11-29
updated: 2026-11-29
prs: [23]
---

# Close a Claude Code session that asks to confirm /exit

## Goal

Make `callboard close` end a Claude Code session that asks to confirm
`/exit` because background work is still running. This is Callboard task
`callboard.32`, in single-PR mode.

Closing `callboard.27` on 2026-11-29 typed `/exit` into its author's
session while a test run was still going in a background shell. Claude
Code showed a confirmation instead of exiting (from the task brief):

```
The following will stop when you exit:
shell · Wait for the check to finish
❯ 1. Exit and stop tasks
  2. Move to background and exit
  3. Stay
Enter to confirm · Esc to cancel
```

The close waited out its grace period, left the session running, kept the
worktree and branch, and raised `[close-left]`. Pressing Enter by hand
ended the session, and a second close cleaned up.

## Decision Criteria

From the task brief, written before the work:

- Closing a task whose author has a background shell running ends the
  session cleanly, with no `[close-left]`.
- The close answers only Claude Code's exit confirmation. Any screen it
  does not recognize is left alone and raises `[close-left]` as before,
  quoting what the pane shows.
- Whether Codex asks anything similar on `/exit` with work running is
  checked, and handled the same way if it does.
- A fake-harness test shows the confirmation on `/exit`; the close answers
  it, and the session exits within the grace period.

## Scope

`src/adapters/harness.ts` (the recognizer), `src/adapters/tmux.ts` (a
keystroke without paste or Enter), `src/close.ts` (answering the dialog
while waiting for the exit, and quoting the screen when a session is
left), an `exit-prompt` mode in `test/fake-agent.ts`, tests, and
`docs/design-m1.md`, "Closing a task".

## Evidence

All observations in this section were made by the author on 2026-11-29
with Claude Code 2.1.332 and Codex 0.172.0, the versions installed here.

- **Claude Code's dialog, from its bundle.** The strings are in the
  `claude` binary. The component renders the title `Background work is
  running`, the subtitle `The following will stop when you exit:`, one
  line per item (`label · detail`), and a select with options `Exit and
  stop tasks`, `Move to background and exit` (only when the session can
  move to the background), and `Stay`. Its default focus is the first
  option, except that it is `Stay` when the dialog shows an error.
- **Claude Code live.** A Haiku session in a scratch repository ran
  `sleep 900` with `run_in_background`. `/exit` then showed the dialog
  saved in `test/fixtures/claude-exit-confirm.txt`, with `❯` on
  `1. Exit and stop tasks` and the footer as the last line on the screen.
  Typing `1` alone, without Enter, ended Claude Code within 3 s, and the
  `sleep 900` was gone.
- **Codex live.** A Codex session in a scratch repository started
  `sleep 900` in a background terminal (the footer showed `1 background
  terminal running · /ps to view · /stop to close`). `/exit` exited at
  once, with no question. The `sleep 900`, under `codex-linux-sandbox`,
  was still running 2 s later, reparented to `systemd --user`. The Codex
  binary's strings hold no exit confirmation for running work; the only
  related one found is the `failed to clean background terminals:`
  error.
- **Tests.** `test/harness.test.ts`, `Claude Code's exit confirmation is
  recognized only in the shape observed, with Exit and stop tasks
  focused`: the fixture, a two-option variant with two items, and ten
  screens that must not match (focus on `Stay`, text below the footer,
  another option or title, and others). `test/e2e-close.test.ts`, `close
  confirms Claude Code's prompt to stop background work, and leaves any
  other prompt alone`: the fake author shows the dialog on `/exit` and
  exits only on `1` or Enter; the close pressed `1` after 0.4 s, and
  `SessionEnd` followed at 0.7 s, within a 4 s grace. The fake reviewer
  shows the error variant (focus on `Stay`); it gets no key, is left
  running, and both the output and `[close-left]` quote its screen.
- `npm run check` passed: 123 unit and 83 end-to-end tests, and the
  leftover check (measured by the author). In one earlier run of
  `test/e2e-close.test.ts` alone, `a close leaves alone the tick lock a
  watcher took while it waited` timed out waiting for the close to be
  recorded, as in the reviewer's run recorded in
  `2026-11-29-close-left-race.md`; it passed in the other three runs.

## Design and Implementation

- **Recognize only the observed shape.** `exitConfirmation` in
  `src/adapters/harness.ts` reads the screen from the bottom: the footer
  must be the last line, above it the options exactly `Exit and stop
  tasks`, optionally `Move to background and exit`, and `Stay`, numbered
  from 1 with `❯` on option 1 only, and above them at least one item
  under the title and subtitle. Anything else returns null. Requiring the
  focus on option 1 keeps the close away from the variant that shows an
  error, which Claude Code itself steers to `Stay`. The listed items are
  what the exit stops.
- **Press `1`, not Enter.** Option 1 is always `Exit and stop tasks`, and
  a digit picks its option directly. Enter picks the focused option,
  which is `Stay` in the error variant. `TmuxAdapter.press` types the
  key with `send-keys -l`: a paste would arrive as bracketed text, not a
  keystroke.
- **While waiting, once.** `endSession` checks each 200 ms poll of the
  wait after `/exit`. It answers the dialog at most once and keeps waiting
  within the same `close-grace` for `SessionEnd` or a dead pane. The
  result line and the `session-ended` event record that it was asked,
  after how long, that `1` was pressed, and each item it stopped.
- **Quote the screen when a session is left.** When a session does not
  exit in time, the line and the `session-left` event, which
  `[close-left]` shows, end with the last eight lines of the screen that
  have text, with rules dropped and lines joined by ` / ` (at most 600
  characters). A `--force` kill quotes it too.
- **Codex.** It asks nothing, so nothing is answered for it. The
  recognizer looks for Claude Code's wording and is not gated by
  harness. The fake harness draws the same dialog.

## Outcome

Shipped on branch `close-exit-prompt`, opened as #23 (`close-exit-prompt` into `main`). When Claude Code asks to confirm
`/exit` because background work is running, `callboard close` presses
`1` (Exit and stop tasks), records what the exit stopped, and the session
ends within the grace period. Any other screen is left alone, and a
session left running quotes its screen in the output and in
`[close-left]`. Codex 0.172.0 asks nothing, so it needed no change.

- **Review result.** Converged at round 1 on 5141131 with no findings or
  open questions. The reviewer read every changed file and the close,
  tmux, and fake-harness paths around them. They ran the typecheck,
  `test/harness.test.ts`, and `git diff --check`, all passing. The
  end-to-end tests did not run in their round: each attempt waited for
  the shared test slot and was interrupted before it started. They did
  not repeat the live Claude Code and Codex probes. As residual risk,
  they named that recognition depends on the dialog's exact wording and
  layout, so a changed or truncated dialog is not answered and times out
  visibly.

## Derived Documents

- `docs/design-m1.md`, "Closing a task", step 2.

## Deferred or Reopen Items

- **Codex leaves background terminals running after `/exit`.** Seen once
  (see Evidence); not handled here. A closed Codex session can leave a
  long-running process behind, outside tmux, that `--force` does not
  reach either. Reopen when that is confirmed and worth a task.
- The error variant of Claude Code's dialog is known only from its
  bundle; its exact screen was not seen. The close leaves it alone and
  quotes it.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
