---
status: shipped
opened: 2026-11-29
updated: 2026-11-29
prs: [12]
---

# A local web console with vim-style panes, attention, and repositories

## Goal

Let the developer watch and steer concurrent work in one place: workstreams
(initiatives), their tasks, and each task's sessions and thread side by
side, plus everything that needs the developer and a view by repository.
`status` and `attention` print text that has to be re-run; the console is
live. This is Callboard task `callboard.12`, decided with the developer on
2026-11-29. The interaction spec is the clickable mock
`docs/board-mock.html`; the developer added the repository tab the same
day. A later task adds a tmux-pane fallback for when a web server is not an
option, so the view model must not depend on HTML.

## Decision Criteria

From the task brief, written before the work (kept outside the
repository; summarized here). The change ships when:

- unit tests cover the view model, including a repository with tasks from
  two initiatives and a worktree left over after a close;
- end-to-end tests start the console against a fake-harness setup and
  show the token and Origin rules, an update pushed over Server-Sent
  Events after a tick, a developer action (answering a question), and
  that typing into a session engages the typed-prompt hold;
- the page's script passes `node --check`; no browser is required;
- the views agree with `status` and `attention` by reusing their code;
- `npm run check` passes, with no new dependency.

## Scope

In: `callboard console [--port N] [--client C]` and `callboard watch
--console`; the view model `src/board.ts`; the page `src/console.html`
and server `src/console.ts`; three modes (workstreams, attention,
repositories) with zoom levels; normal and command modes; session
mirrors and typing; developer actions `answer`, `answered`, `verdict`,
`cap`, `ack`, `release`, `delivery on|off`, and `close`.

Out: the brief and PR-body editor (item 5 of the brief) waits for the
change-brief feature, which does not exist yet; there is no
`callboard brief edit` to share code with. Agents' signals (`submit`,
`ask`, `done`, `derive`) are not console actions, by the brief.

## Evidence

- `test/board.test.ts` (6 tests): the repository view of one repository
  with tasks `one.1` and `two.1` from two initiatives of one client and
  `hush.1` of another; worktrees in use, left over after `one.2` closed
  (kept for one uncommitted path, then "close would remove it now" once
  clean and merged), made by hand, and the other client's; the dirty
  primary checkout; the `--client` filter leaving no trace of the other
  client in the board's JSON; and agreement with `statusText` (stage,
  next step, both session lines) and `attention` (the same item keys).
- `test/e2e-console.test.ts` (4 tests, fake harness in tmux): 403 for a
  missing or wrong token on the page, the event stream, and the board,
  and for a foreign `Host` (DNS rebinding); 403 for a foreign `Origin`
  and 415 for a non-JSON post, with the initiative's delivery unchanged;
  the page's script extracted from the served page passes `node
  --check` and contains no `innerHTML`; `--client` hides another client's
  initiative and answers "no task hush.1 for client acme" exactly as for
  a task that does not exist; a question appears in a pushed board only
  after `callboard tick` ingests the `ask`; `:answer` runs `callboard
  answer` and the decision leaves the next board; text typed through
  `/api/type` reaches the fake reviewer, its `UserPromptSubmit` carries no
  nonce, the next tick sets the typed hold, the board shows it with
  `release <participant>`, and `release` clears it; `watch --console`
  serves the board while the watcher holds the tick lock and ticks.
- `test/console-page.test.ts` (3 tests) runs the page's own script in a
  `node:vm` context with a small DOM stand-in and checks command
  dispatch. Review round 1 found two bugs there: a command with no
  target used a task opened earlier at session level instead of the
  attention item in view, and the `:close` a `[close-left]` item offers
  for a closed task never left the page, because the page took a target
  only if it was an open task it knew. Both tests failed on `26e8418`
  and pass on the fix.
- `npm run check` on `26e8418`: 96 tests, 96 pass (measured,
  2026-11-29). Two earlier full runs each had two timeouts in other e2e
  tests (`e2e-exchange`, `e2e-typed`, `e2e-typed-internal`) while the
  machine's load average was about 12; each passed alone, and two more
  full runs passed. `main` passed twice in the same period. The same
  load-timing flakes were seen on `callboard.7`.
- Driven in headless Chrome over the DevTools protocol against a live
  fake-harness exchange (not committed; a check by hand): mode cycling,
  zooming, `:e` with Tab completion, `E492` for an unknown command,
  `a` → `:answer Q1 ` → Enter, typing into the reviewer in INSERT mode
  across live re-renders, the hold with its release button, `:delivery
  off` behind its `y/n`, and HTML in a question and a round shown as
  text.
- After convergence, Yao found that a redraw in a zoomed-in task made
  every pane but the rightmost jump up. The page restored each pane's
  `scrollTop` right after appending it, while it was still wider than its
  final width, so its wrapped text was shorter and the browser clamped the
  position. The fix restores positions after every pane is appended, and a
  pane that was at the end stays at the end. Measured in headless Chromium
  on `callboard.12` (author, reviewer) after one `l`: 685 of 1306 and 1062
  of 1495 before the fix, 1306 of 1306 and 1495 of 1495 after. A fourth
  test in `test/console-page.test.ts` models the narrowing panes; it fails
  on the old page and passes on the fix. That fix counted a pane whose
  content fit as "at the end", so expanding a round in the thread pane
  scrolled it from 0 to the new bottom (407) and out of view; now only a
  pane that overflowed and was at the bottom stays at the end. A fifth
  test fails on the first fix and passes on this one.
- Yao also found that text could not be selected in a pane. The click
  that ends a drag redrew every pane, which cleared the selection, and the
  screen mirror replaced its text every 1.5 s even when unchanged, which
  moved a held drag's anchor to the start of the pane. Now that click does
  nothing, a click on the pane already focused redraws nothing, an
  unchanged screen is left alone, and while a drag or a selection is in a
  pane its screen updates and board redraws wait until the selection
  clears. In headless Chromium a real mouse drag over one line of the
  author's mirror keeps that one line after release, both after 100 ms
  and after a 2 s hold across a poll. A sixth page test covers the click,
  a board event held by a selection or a drag, and the redraw when it
  clears.

## Design and Implementation

- **View model.** `src/board.ts` `buildBoard(ctx, { client, prs })`
  returns streams, tasks (stage, next step, sessions, thread rows),
  attention items with idle turns, repositories, and counts. It reuses
  `stage`, `waitingFor`, `sessionLine`, `openHandoffs`, `attention`, and
  `idleTurns` from `src/view.ts` (the first four newly exported or
  extracted from `statusText`, which now calls them), `taskSnapshot` and
  `describePrediction` from the engine, `worktreeVerdict` from
  `src/close.ts`, and `remoteOf`, `scopeOf` from `src/derive.ts`. It
  never writes. `consoleAct` maps an attention item to the console
  command `a` puts on the command line, or to the shell command it needs.
- **Template.** The board shows `tasks.template`, the column `status`
  reads since PR #10, and falls back to the task's shape for a task never
  planned from a template. Before the rebase onto #10 it parsed the last
  `plan` event instead.
- **Rebased onto #9, #10, and #11.** Besides the template, the board
  carries #9's `[submission-warning]` attention items like any other (its
  action is prose, so the console shows it to read, not as a command),
  and a warned submission's thread row shows the warning. #11's
  preferences touch no console action. `test/board.test.ts` checks the
  template against `status` and the warning item against `attention`.
- **Actions run the CLI.** The server runs `bin/callboard <command>` as a
  child process for each developer action, after checking its arguments
  and that its target belongs to the console's client. This shares the
  command's code, checks, and messages without moving them out of
  `cli.ts`, keeps a long `close` from blocking the server, and means a
  `die()` cannot end the console.
- **Typing.** `/api/type` checks that the session is the one Callboard
  launched (tag and launch ID), refuses text the hook would not judge
  typed (`judgePrompts`), and calls the adapter's `deliver`, the same
  bracketed paste and Enter Callboard uses.
- **Live updates.** The board is rebuilt when `PRAGMA data_version` shows
  a commit from another connection, after an action, and every 10 s, and
  pushed over SSE only when it changed. `gh pr list` runs in the
  background, cached 60 s per remote.
- **watch.** `callboard watch` now waits between passes with `setTimeout`
  instead of `Atomics.wait`, so `--console` can serve between passes.
  It takes the lock the same way and releases it on exit.
- **Security.** 127.0.0.1 only; a 24-byte random token per start, checked
  with `timingSafeEqual` on every request; `Host` must be the server;
  POST must be JSON with no foreign `Origin`; a CSP with a per-response
  script nonce, `connect-src 'self'`, and `frame-ancestors 'none'`;
  `Referrer-Policy: no-referrer`. The page builds every piece of data as
  text nodes.

## Outcome

Shipped on branch `console-web`. Agent review converged at round 3 on
`145f0a3`, after round 1 found the two command-dispatch bugs described
under Evidence. Every decision criterion holds: unit tests for the view
model including the shared repository and the left-over worktree; end-to-end
tests for the token and Origin rules, an SSE update after a tick, answering
a question, and the typed-prompt hold; `node --check` on the page's
script; agreement with `status` and `attention` through shared code; and
`npm run check` passing (99 of 99 on `145f0a3`) with no new dependency.
The brief editor (item 5 of the brief) is deferred, as listed below.
Opened as #12 (`console-web` into `main`).

## Derived Documents

- `docs/design-m1.md`: new section "The web console (decided with Yao)";
  "Not in M1" now names the terminal board as later work.
- `docs/design.html`: new section "The web console" with a static figure
  in the console's dark terminal look; the same update to "Outside
  milestone 1".
- `docs/report-m1.md` is a pointer to the journal and is unchanged.

## Deferred or Reopen Items

- The brief and PR-body editor (a `<textarea>` with vim-style normal and
  insert modes, Save as the developer's version, diff against the last
  seen version, Accept and Feedback buttons and commands) lands with or
  after the change-brief feature.
- The tmux-pane fallback renders `buildBoard` as text (a later task).
- A board is built in one synchronous pass that reads each task's thread
  three times (status, attention, idle turns). With many tasks that may
  be slow; caching snapshots within a build would fix it if measured.
- Inside `watch --console`, a pass blocks the server while it runs.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
