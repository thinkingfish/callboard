---
status: shipped
opened: 2026-11-29
updated: 2026-11-29
prs: [10]
---

# No false close-left while a close is running; show each task's template

## Goal

Stop `callboard close` from raising a false `[close-left]` while it is
still ending sessions, and show on each task line the template the task was
planned with. This is Callboard task `callboard.11`, in single-PR mode.

`close` records the task as closed first and ends its sessions afterwards,
which takes seconds (`/exit`, then waiting for the pane to die). A watcher
pass in between saw a closed task with a live session and raised
`[close-left]`. The developer saw it live twice on 2026-11-29 (from the
task brief, not re-measured here): closing `callboard.4` at 08:38:56,
flagged at 08:38:59, reviewer ended at 08:39:00; closing `callboard.5` at
08:54:35, flagged before its reviewer ended at 08:54:39. With
`notify-command` set, each would have pushed a false alert that `notified`
keys never retract.

Separately, `status` did not name a task's template, so a pair task titled
"Solo template: …" read as a solo task.

## Decision Criteria

From the task brief, written before the work:

- An end-to-end test with the fake harness: a session that takes a while
  to exit, a tick during the close, and no `[close-left]` item and no
  notify push from that tick.
- A close that really leaves a session running (the fake harness ignores
  `/exit`, no `--force`) still raises `[close-left]` after the close
  finishes.
- `close --all` and `initiative archive --close-tasks` behave the same.
- A close whose process dies midway is treated as in progress for at most
  `close-grace` plus a margin, then reported as left over.

## Scope

`src/close.ts` (close start, progress, and finish; `closeInProgress`;
`leftoverSessions`), the task columns in `src/db.ts`, the template record
in `planTask` (`src/launch.ts`), the task lines in `status`
(`src/view.ts`), an `exit-delay` option in `test/fake-agent.ts`, and
`docs/design-m1.md`.

## Evidence

- **Tests** (`test/e2e-close-race.test.ts`): `a tick while close waits on
  a slow session raises no [close-left] and pushes nothing` (through
  `close <task>`); `initiative archive --close-tasks: a tick during its
  close raises no [close-left]`; and `close --all that leaves a session
  running raises [close-left] once it finishes; so does a close that died`.
  The slow session is the fake author with a 4 s `exit-delay`; each test
  checks that the tmux session is still alive when its tick runs, and that
  `notified` holds no `close-left` key.
- **The tests catch the bug** (measured by the author). With the
  `closeInProgress` check in `leftoverSessions` commented out, all three
  tests failed on `attention` matching `close-left` during the close. With
  it, they pass.
- **Template** (`test/migration.test.ts`): `openDb fills in the template
  of a task planned before it was stored`. Status lines are checked in
  `test/e2e-exchange.test.ts` (`template fakepair, bridge v3`) and
  `test/e2e-solo.test.ts` (`template fakesolo`, no bridge).
- `npm run check` passed with 90 tests (measured by the author).
- **Review result.** Converged at round 1 on bae1fd7 with no findings or
  open questions. The reviewer's full `npm run check` ran 90 tests with 89
  passing: `a close leaves alone the tick lock a watcher took while it
  waited` (`test/e2e-close.test.ts`) timed out waiting for the close to be
  recorded, then passed when rerun alone; its cause is unconfirmed. The
  reviewer noted that crash expiry is tested by editing stored timestamps,
  not by killing a live close, and that real Claude and Codex exits were
  not exercised.

## Design and Implementation

- **Record the close, not a later close.** The brief allowed either
  recording when a close starts and finishes, or recording the task as
  closed only after its sessions end. This effort records start and
  finish. Recording the close last would keep the watcher ticking the task
  while `/exit` is typed, so with delivery on it could type a handoff into
  an exiting session. A crash midway would leave an open task with some
  sessions ended and nothing stored saying a close had begun. Recording
  start and finish keeps the task closed the moment the developer decides,
  and a crash leaves a start without a finish, which is what happened.
- **Columns.** `tasks.close_started_at`, `close_progress_at`, and
  `close_finished_at`. `closeTask` sets the start (and clears the finish)
  after the refusal check and before it records the outcome, so no window
  shows a closed task without a running close. It writes progress before
  each session it ends and before the worktree step, and writes the finish
  in a `finally`, so a close that throws also finishes; a throw is logged
  as a `close-failed` event. The finish is written only while the start is
  still this close's own, so a second close of the same task that began
  meanwhile stays in progress.
- **In progress.** `closeInProgress` is true when the close started, has
  not finished, and its last progress is within `close-grace` plus 30 s
  (`CLOSE_STALL_MARGIN_S`). Progress is per session rather than per close
  because a close of a pair waits up to `close-grace` for each session in
  turn, so a bound on the whole close would be too short for two slow
  sessions. `leftoverSessions` skips a task whose close is in progress, so
  `attention` and the notify pass see nothing left over. `status --all`
  adds "its sessions are being ended" to the Closed line.
- **Every entry point.** `close <task>`, `close --all`, and `initiative
  archive --close-tasks` all close through `closeTask`, so they share the
  record.
- **Template.** `tasks.template` is set by `planTask` to the template
  name. `openDb` fills it in for tasks planned before it was stored, from
  the latest `plan` event, which has always named the template; a task
  never planned has none. The task line reads `(callboard, branch X,
  template pair, bridge v3)`; a task with a worker has no bridge part. A
  task with no recorded template keeps the old `, solo` or bridge text.
  The task's shape still comes from its participants, not this column.

## Outcome

Shipped on branch `close-left-race`: `[close-left]` waits for the close to
finish, through `close`, `close --all`, and `initiative archive
--close-tasks`, and `status` names each task's template. Opened as #10
(`close-left-race` into `main`).

## Derived Documents

- `docs/design-m1.md`, "Solo tasks" (Planning) and "Closing a task".

## Deferred or Reopen Items

- A close stopped by Ctrl-C or a kill does not run its `finally`. Its
  sessions show as `[close-left]` only after `close-grace` plus 30 s from
  its last progress, not at once. Recording the closing process's pid
  would shorten that; it was not needed for the brief.
- The tick-lock test's timeout in the reviewer's full run (see Evidence)
  did not reproduce alone. Reopen if it recurs in a full run.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
