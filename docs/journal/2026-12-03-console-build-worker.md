---
status: shipped
opened: 2026-12-03
updated: 2026-12-04
prs: [82]
beta_skills: [pr-guide]
---

# The console builds its board in a worker thread

## Goal

No console request waits on a board build. Before this change the console
built the board on the thread that serves every request, so one slow build
made the page, the usage pane, and every action wait, and left the
console's finished child processes unreaped.

## Decision Criteria

Written from the task brief (callboard.100) before the work started:

1. While a build is held and does not finish, `GET /`, `GET /api/usage`, and
   `POST /api/action` answer.
2. The board updates once the held build finishes.
3. Changes made while a build runs lead to one more build after it, not a
   queue of builds.
4. After a build has run longer than a few seconds, after a build fails, or
   after the worker stops, the page says how old its board is and why.
5. A usage read that runs too long answers with an error.
6. While a build is held, the console leaves no unreaped child process.

## Scope

In scope: the board build and the usage pivot, the page's banner, and the
tests. Out of scope: the other request handlers that still run synchronous
work on the main thread (`/api/diff` reads the review thread, `/api/repos`
runs `git`, `/api/screen` runs `tmux`). Each of those does one bounded piece
of work per request, and none runs on a timer. Also out of scope: making the
build cheaper. callboard.88 does that.

## Evidence

- The lead's report of 2026-12-03 (in the task brief): `current()` in
  `src/console.ts` called `buildBoard` synchronously each time
  `PRAGMA data_version` changed, from a 1 s `setInterval`. One client's build
  took 10 to 21 s at a load of about 19 on 16 cores (measured by the lead).
  `GET /` gave no answer within 300 s, `GET /api/usage` timed out, and the
  `gh` children stayed `<defunct>` for minutes.
- The developer chose a worker thread over making the build async on
  2026-12-03 ("we can go with 2"). The build's `git`, `tmux`, and `gh` calls
  are synchronous deep in code the watcher's pass shares (`src/engine.ts`,
  `src/core/thread.ts`).

## Design and Implementation

- `src/consoleworker.ts` holds the worker and the main thread's handle to it
  (`helper`). The console keeps one worker per role. The `board` worker runs
  `buildBoard` unchanged and the `usage` worker runs `usageReport`. Each
  worker opens its own read-only connection (`openDbReadOnly`). An answer
  comes back as a message, so the main thread never blocks on one. A worker
  that stops rejects its pending calls, and the next call starts a new one.
- The pull request cache stays on the main thread, because `gh` runs there
  on the event loop. `readPrs` and `PrSource` in `src/board.ts` replace the
  console's own `prSection` and `prs` functions, and both threads use them.
  A board job carries a copy of the cache, and its answer lists the sections
  that are missing or stale. The main thread then fetches them as before.
- Each worker job runs in one read transaction (`inSnapshot`), so every
  read in a build sees the database as it was at the first. Before, a pass
  committing between the build's read of attention and its read of the
  sessions could produce a board showing a session's typed hold without
  its attention item (found in review round 6, in the full run). The
  build did these reads the same way on the main thread before this
  change. The snapshot holds back a WAL checkpoint for as long as a build
  runs, which is no longer than the reads themselves took.
- `src/console.ts` now has `build()`, `refresh()`, and `fresh()` instead of
  `current()`. The console counts the changes it has seen (`changes`): each
  move of `data_version`, and each action, typed message, pull request
  fetch, or worker stop. A build covers the count when it started, and the
  board records the count its build covered. Only one build runs at a time.
  `refresh()` starts a build when a page or request is waiting and changes
  were seen after the last build started (or 10 s have passed). When a build
  finishes, `refresh()` runs again, so changes made during the build start
  exactly one more build. A failed build is retried under the same rules (on a change,
  or after 10 s), not right away, so a build that always fails does not
  spin. If the worker stops, the console waits 1 s before starting a new
  one. Each stop in a row doubles the wait, up to 60 s.
- The page receives a `state` event beside each board. It carries how long
  a slow build has run (after 3 s), how old the board is, the error from a
  failed build, and why a worker stopped (shown for 60 s). `staleText()` in
  `src/console.html` turns the event into a banner. The banner does not dim
  the board, because an old board is still correct as far as it goes. A
  board that is itself an error now shows the error in the empty panes:
  `panesNow` returns none, and `applyBoard` returns early, before any step
  that needs a whole board (such as the saved open workstreams and
  repositories). Before this change, `applyBoard` threw on such a board.
  The first revision fixed only `panesNow`, so a returning viewer with saved
  open workstreams still hit the error (found in review round 2).
- `/api/usage` runs in the usage worker with a 20 s deadline on Callboard's
  clock, which the console checks every second. When the deadline passes,
  the request answers 504 and the worker is replaced. A synchronous SQLite
  read cannot be interrupted, so replacing the worker stops the next read
  from waiting behind the slow one.
- `GET /api/board` is used by scripts and tests, not by the page. It
  answers with a board that covers every change seen when the request came,
  and joins the build that runs if that build covers them. It waits without
  blocking the event loop. If the covering build fails, or none finishes
  within 15 s, it answers 503 and says why. This keeps the existing tests,
  which read the board right after an action, correct. The first revision
  compared against the version a build saw when it started. A request made
  while that build ran then got the board from before the action (found in
  review round 2). A board, or a failed build, at least 10 s old answers no
  request. The request then needs a newer build, which is the one already
  running if there is one; each build covers a change count of its own, so
  the two can be told apart. The second revision answered from a board of
  any age when the database had not changed. A caller with no event stream
  then never caused a rebuild, so it kept seeing a board that missed
  changes outside the database, such as a new git origin (found in review
  round 4).
- Test hook: with `CALLBOARD_TEST_WORKER_GATE=<dir>` set, and only for a
  home inside a test run, each job waits until `<dir>/<role>` exists, then
  appends a line to `<role>.passed`. The file `<role>.waiting` is present
  while the job waits, and the file `<role>.exit` makes the worker exit.
  While `<role>.held` exists, a job that has its answer waits before sending
  it.
  This follows the fake agent's gates and markers, so no test sleeps.

## Outcome

Shipped on branch `console-build-worker` in PR #82. Review converged in
round 8 at 41ab95c. The reviewer's `npm run check` on that commit exited 0
(549 unit and 201 end-to-end tests).

Criteria 1 to 6 are met as tested. The end-to-end test in
`test/e2e-console.test.ts` ("a board build that does not finish holds up
no request") holds the board worker at its gate and covers them all. For
criterion 3 it holds a build after it has its answer, makes three changes,
and checks that exactly one more build follows and shows the last of them.
The first revision checked this across a worker restart, so it would have
passed even if changes made during a build were dropped (found in review
round 2). The test also checks that `GET /api/board` joins a build that
covers the request, and answers 503 when no build covers it in time.

A second test ("a script that only asks GET /api/board") adds a git origin
and moves the clock 11 s, then checks that a caller with no event stream
sees the new origin. `test/consoleworker.test.ts` checks that a commit
between two of a job's reads shows only after the job, and that the
transaction ends whether the job returns or throws.
`test/console-page.test.ts` checks the banner's wording, and that a board
which is only an error renders for a viewer with saved open workstreams.

Not measured: the console on the loaded machine where the problem was
reported. Neither before-and-after response times nor build times were
taken, so this entry makes no claim about speed.

## Deferred or Reopen Items

- The other request handlers listed under Scope still run synchronously on
  the main thread.
- `watch --console` runs the watcher's pass on the same thread as the
  console, so the console is unresponsive during each pass. This change does
  not affect that.

## Skill Feedback

### pr-guide (beta)

- **Friction**: asked to draft the PR body for #82. The developer's
  standing preference is under about 400 words, and the skill says "Do not
  impose a fixed word count". The first draft was 468 words. I trimmed the
  validation list to one paragraph, which brought it to 450, and left it
  there instead of cutting the "Where to look closely" section.
- **Confirmation**: "Report validation at its actual strength", with its
  split between an author report and an observed check, led me to read the
  reviewer's round-8 record before writing that the full check passed. I
  did not infer it from the convergence notice. The record gave the exact
  commit and counts the body cites.

## Appendix: Skills Invoked

- `engineering-journal` — opened, updated across review rounds 2 to 6, and
  closed this entry.
- `pr-guide` (beta) — drafted the body of PR #82.
