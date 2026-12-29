---
status: shipped
opened: 2026-12-27
updated: 2026-12-28
prs: [183]
---

# Show a stuck tmux in attention, and never read it as an ended session

Callboard task `callboard.203`, from ideas I160 and I210. Single-PR lifecycle:
the branch `tmux-timeouts` merges it. The plan converged in review round 5, and
the implementation in round 8. "As Built" says where the two differ.

## Goal

A tmux server that does not answer holds a watcher pass, and the tick lock,
for as long as it is stuck. Bound each tmux call, name the problem in
attention within a pass or two, and carry on with the work that needs no
tmux. In the same commands, read tmux's output correctly without a UTF-8
locale.

The rule everything below serves: **no answer is not an answer**. A timeout
never makes Callboard treat a session as ended, start another in its place,
remove what it uses, or send a prompt again.

## Decision Criteria

Written before the implementation. Each is a test that fails on main first.

1. With the server stopped, `inspect`, `status`, `sessions`, and `kill` throw
   `TmuxTimeout` within the limit, `inspectAsync` rejects with it, and
   `absent` is false.
2. A pass with a stuck tmux ends, changes no launch or participant, removes no
   scratch or session log, and lists `[tmux]`. The item clears on the first
   pass tmux answers.
3. A prompt whose paste or Enter timed out is `uncertain` and is not typed
   again by itself. If it did arrive, its receipt settles it.
4. A launch whose tmux command timed out stays `requested`. Once tmux answers
   there is one session for the role, never two.
5. `/exit` that timed out is typed once per launch, whichever automatic path
   comes back to the session: a merged close, a left close, or a park.
6. With no UTF-8 locale and `$TMUX` unset, the adapter reads the session's tag,
   launch, and path.

## Evidence

Measured on 2026-12-27 on `cc047c7`, tmux 3.6, against scratch servers stopped
with SIGSTOP.

- **I160 happens.** `inspect` against a server stopped for 4 s took 4,011 ms.
- **I210 happens**, when `$TMUX` is unset too. The tag read
  `1798393408_1_0__200__` and the launch `null`; `tmux -u` gave the tabs.
  Inside tmux the client assumes UTF-8, which hides the bug from a watcher
  started in a tmux pane.
- **Node's default SIGTERM hides a timeout.** The tmux client catches it and
  exits 0 with no output. `spawnSync` then reports `status: 0` beside
  `error: ETIMEDOUT`, which `absent` would read as "tmux lists no such
  session". SIGKILL reports `status: null`.
- **`inspectAsync` has that bug now.** On a live session with the server
  stopped it returned `null` (no session), not `TmuxTimeout`: `execFile` sees
  exit 0 and reports no error. So the console says the session is gone.
- **A timed-out command still runs.** The client had already sent it, and the
  server runs it on recovery. This held for `send-keys`, `paste-buffer`,
  `new-session`, and `kill-session`. `load-buffer` left no buffer.
- **In order.** An `inspect` sent after a timed-out `new-session` found the
  session 40 times out of 40.

## Design

### Adapter (`src/adapters/tmux.ts`)

- Every call, synchronous or not, runs `tmux -u [-L server] …` with
  `INSPECT_TIMEOUT_MS` (10 s) and `killSignal: 'SIGKILL'`, and throws
  `TmuxTimeout` when it runs out. The attach and read commands shown to people
  stay as they are.
- `inspect`, `status`, `settledIdle`, `sessions`, and `kill` let `TmuxTimeout`
  through. `null` keeps its meaning: tmux answered, or failed at once.
  `absent` returns false on a timeout.
- **Fail fast.** After a timeout, the adapter's synchronous calls throw
  `TmuxTimeout` at once for the next 10 s. Otherwise a pass over 30 sessions
  would hold the tick lock for 5 minutes. It also keeps more commands from
  queueing at the stuck server.
- `deliver` reports three outcomes, with a new `unsure` flag on
  `DeliveryResult`:
  - `load-buffer` timed out: refused, since nothing was typed.
  - `paste-buffer`, or anything after it, timed out: `unsure`. It sends
    nothing more. The text may be in the input box or submitted.
- `launch` does not clean up after a timeout, since the session may be coming
  up.

### The pass (`src/engine.ts`)

It asks tmux once, before the steps that use sessions (one `sessions()`). If
tmux does not answer, or any later call times out, the pass records when that
began (setting `tmux_stuck_since`) and skips what is left that needs a session.
The adapter counts its timeouts and the pass compares the count, since
some callers below handle the exception themselves. A pass where tmux answers
throughout clears the record.

- Still done: signals and hooks taken in, PRs watched, rounds, predictions,
  receipts, and publishing.
- Skipped: `reconcileLaunches`, `refreshParticipants`, `parkPass`, and every
  later step that starts, ends, or judges a session: merged and left closes,
  schedules, advisor, writer, waiting launches, lane scratch, sweep, session
  logs, and background work.
- A `TmuxTimeout` is not logged as an error per task. Today one thrown by
  `reconcileLaunches` or `refreshParticipants` would end the watcher.

Two later steps are why `sessions` and `inspect` must throw and not return
empty: the scratch step would remove a live laned session's `/tmp`, and the
session-log step would find no session running.

### Everywhere `null` now means "gone"

| Caller | On a timeout |
|---|---|
| `reconcileLaunches`, `refreshParticipants` | Stop. Rows keep what the last answered pass wrote. |
| `deliverable` | Not ok: "tmux is not answering". Handoffs wait as `pending`; no `[handoff-blocked]` item each. |
| `sendHandoff`, `unsure` | `uncertain`, with its launch and typing time kept, as after a crash mid-send. Receipts settle it; only the developer resends it. |
| `launchIn` | The launch stays `requested`, its briefing file and scratch kept. The next answered pass adopts the session, or records that none started. `requested` already refuses a second launch. |
| `close.ts` `sessionState` | `unknown`, which close already leaves alone, worktree included. |
| `endSession` (close), `/exit` `unsure` | Logged as `exit-typed`, and left running for now, even with `--force`. See "One `/exit` per launch". |
| `endSession` (close), waiting for the exit | No news: look again until the grace runs out. |
| Any `kill` that times out | The session is not recorded as ended. The kill may still land, and names one launch's session. |
| Advisor and writer `endSession`, `abandonLaunch` | Throw before their first write. `freeAdvisor` writes first, so it asks tmux before that. |
| `parkTask --now` | The park is recorded; the watcher ends the sessions, as for a shutdown cut short. |
| `say`, `unsure` | Kept and held as typed, and reported as perhaps typed. Today's refusal invites a second send. |
| `callboard cleanup` | Refuses, and removes nothing. |
| Console's `POST /api/type`, `unsure` | 504: it may have been typed, so look before sending again. |
| Views (`board`, `view`, `gate`, `background`) | Render without the detail. `attachOf` says tmux is not answering, not that the session is gone. |

### One `/exit` per launch

`exitTyped` (`src/close.ts`) knows of an earlier attempt, but only
`finishLeftCloses` asks it. Two other automatic paths come back to a live
session and would type again. The first does so on main too, after an `/exit`
that was accepted and outlasted `close-grace`. On both, a live session whose
launch has an `exit-typed` event takes no second `/exit`. What the first one
left on screen matters too: a paste that landed with no Enter leaves `/exit`
unsubmitted in the input box, and each path has a check that stops there.

**Merged close (`closeMerged`).** The session counts as left running at once,
with no wait and no new event, and the close goes on to the next participant.
The exemption goes in `notReadyToExit`, which both checks before the close
call: `mergedCloseWaits`, without settling, and `closeRefusals`, which settles
and so sees the draft. A session under a typed hold is not exempt, so the
developer's typing still holds the close. Once the others have taken `/exit`,
the close is recorded, and `[close-left]` lists the survivor with the commands
that end it. Nothing is done to that session, so any draft in it is safe.

**Park (`shutdown`).** Each pass comes back until the session has ended. The
typed-hold and queued-prompt checks stay first. `busyUnaccounted` then lets one
more screen through, when all of this holds:

- this launch has an `exit-typed` event;
- the screen has settled, and unsent text is the only reason it is not idle, so
  no working line and no dialog;
- the input box is drawn between two rules and its whole text is `/exit`.
  `composerDraft` gives only the first line, so a new helper beside it reads
  the whole box, and answers "unknown" for a box without rules.

This does not prove who typed the `/exit`. It does not need to: the session's
only unsent text asks for what the park does next, so ending it loses nothing.

Such a session, or one that is idle, gets `close-grace` counted over passes. The
first pass that finds it so records the time (event `exit-awaited`), since the
`/exit` may have run only when tmux recovered. A pass after the grace that finds
it still live kills it, as a park does with any session that does not exit.
Because each pass makes every check again, nothing the developer typed
meanwhile is lost, and no pass blocks for the grace.

Any other text, a box Callboard cannot read whole, or a busy screen is left
alone, with no promise to end it by itself. The task's `[parked]` item and
`status` then say that Callboard typed `/exit` into the session, that tmux did
not confirm it, and that the session shows something Callboard did not send. The
action is to exit it in its attach command, or to clear the box, after which
the watcher ends it. `callboard resume` works once it has ended. Today that item
says "nothing: the watcher ends them", which would be wrong here.

A dead or gone session is dealt with before any of this, so cleanup is
unchanged. `callboard close`, run by the developer, may type `/exit` again:
that is their retry, and it still needs an idle session and an empty input box.

### Launches while tmux is stuck

`callboard start` and `retry` are not refused while tmux is stuck. Their launch
is recorded and settled as above.

### Attention

`[tmux]` sits beside `[lock]`, first, under "Something looks wrong", in every
workspace's view. It says since when tmux has not answered, that nothing is
typed into, started, or ended meanwhile, and that no session is taken as ended.
Its action is to run `tmux ls` on that server, with a warning that killing the
server ends every session on it. While it is listed, `[stopped]` and idle turns
are not raised, because their background-work check needs tmux.

### Locale

`-u` goes in the one function that builds the adapter's arguments, and in the
test helpers that read tab-separated formats. CI keeps `LANG`: other tests may
rely on it, and dropping it cannot be tried before a push. The new test unsets
the locale itself.

## Tests

- Unit, with a real tmux server of the test's own, stopped with SIGSTOP and
  always continued in cleanup: criteria 1 and 6, `deliver`'s outcomes, and one
  session after a timed-out `new-session`. The adapter takes its limit as a
  constructor argument, so these are quick.
- Unit, with the stub adapter of `test/engine-refusals.test.ts`: each row of
  the table that writes to the database.
- Unit, on `pair()` from `test/close-left.test.ts`. Its `settledIdle` always
  says idle, which hides these paths, so it gets a scripted screen judged by the
  real `screenLooksIdle`.
  - Merged pair, the reviewer refusing first and then recovering, with the
    author's screen idle and with `/exit` unsubmitted: one `exit-typed` event
    for the author, the reviewer ended, the close recorded, the author in
    `[close-left]`. The same after an accepted `/exit`, which fails on main. A
    typed hold on the author still holds the close.
  - Parked pair, idle and with `/exit` unsubmitted: one `exit-typed`, no kill
    before the grace, one kill after it.
  - Parked pair left alone, with the `[parked]` item naming the action: another
    draft, `/exit` with a second line, a box without rules, a working screen, a
    queued prompt, and a typed hold. Two of these arrive during the grace.
  - Both paths with the session dead by the retry.
- Fixtures of `/exit` unsubmitted in Claude Code, Codex, and agy, captured as
  the other screens were. A harness may draw a command menu there; if its screen
  does not meet the rule above, its session is left to the developer.
- End to end: the server stopped under a running exchange. `[tmux]` appears,
  nothing is failed or resent, and the handoff goes once after recovery. It
  sets the limit through `CALLBOARD_TMUX_TIMEOUT_MS`, a test-only variable.

The change touches the engine and the adapter, so it needs the full check.

## As Built

Where the code differs from the plan above, or settles what it left open:

- **The record clears at the end of a pass tmux answered throughout**, not at
  its first answer. A tmux that answers one call and hangs on the next would
  otherwise restart the time in `[tmux]` on every pass.
- **An exact `/exit` in the box gets its own second look.** `settledIdle`
  returns at once when the box holds text, so a park waits the session's
  settle time and compares the screen again before it takes `/exit` for a
  leftover.
- **A session's screen that is still changing is no news** to a park's grace:
  it neither starts nor stops it. Anything else Callboard did not send does
  stop it (event `exit-blocked`), and the grace starts over once that is gone.
- **The advisor's, writer's, and schedules' own error handlers let a timeout
  through.** They would log it for each workspace, and the advisor's would mark
  the briefing it was placing as failed.
- **The command line has one handler for a timeout** no command caught: it says
  tmux did not answer, and exits, in place of a stack trace.

- **After a timeout, the rest of the pass types nothing**, even if tmux
  answers again. The pass skipped looking at the sessions, so what it knows of
  them is old. Handoffs are still made, and wait for the next pass.
- **Work leaves an advisor's session only once the session is killed.**
  Freeing one, or restarting them all, does its tmux calls before it writes
  anything. A close that cannot end the advisor's session leaves it, with its
  checkout, and says so.

Unsubmitted `/exit`, captured from each harness and kept in `test/fixtures/`:

| Harness | Its command menu | The box reads as |
|---|---|---|
| Claude Code 2.1.358 | above the box | `/exit` |
| Codex 0.179.0 | above the box | `/exit` |
| agy 1.6.4 | right below the box | cannot be read whole, so left to the developer |

agy serves only as an advisor, whose task is never parked, so its row changes
nothing in practice.

## Alternatives Rejected

- **Return a "no answer" value beside `null`.** Every caller that tests
  `!info` would still compile and still read it as gone. A throw is safe where
  a caller is missed.
- **Send again after a timed-out paste once the input box is empty.** An empty
  box is also what a submitted prompt leaves.
- **Undo a timed-out launch with `kill-session`.** The kill can time out as
  well, and `requested` already settles both cases.

## Risks and Limits

- A timed-out launch may leave a session still on its placeholder command, if
  only `new-session` reached the server. It is adopted, never confirms, and
  attention lists it as `unconfirmed` after the launch timeout.
- A tmux that answers each call in, say, 5 s never times out. The pass is slow,
  and `[lock]` reports it after 2 minutes, as now (changed by #181; see "Merge
  with Main").
- One 10 s stall raises `[tmux]`, and it clears by itself.
- This does not prove what hung the watcher on 2026-12-03. It bounds that
  cause and names it if it returns.

## Review of the Plan

Round 1 found that a merged close and a park would each type `/exit` a second
time; "One `/exit` per launch" answers it. It agreed that a merged close may be
recorded with an uncertain `/exit` left running, and to 10 s per call.

Round 3 found that an unsubmitted `/exit` would stop both retries: the merged
close at its settling check, and the park at its busy check. The same section
now covers that screen, and what is left to the developer.

## Review of the Implementation

Round 6 found three ways a timeout, or a look that failed at once, still led
to a wrong action. Each has a test that failed first:

- A park took a failed look for leave to kill a live session that had an
  unanswered `/exit`. Only a session seen idle, or holding just that `/exit`,
  through its grace is killed now.
- A pass that had found tmux stuck still typed prompts once the adapter's 10 s
  pause was over.
- Freeing an advisor gave its briefing to another before the calls that end
  the session. A restart, and a close, had the same order.

## Outcome

[PR #183](https://github.com/thinkingfish/callboard/pull/183) carries the change
on `tmux-timeouts`. Every call the adapter makes to tmux ends within 10 s. A
stuck tmux is listed as `[tmux]` in attention, and nothing is taken as ended,
started again, or sent again because of it. The adapter reads tmux's output
correctly without a UTF-8 locale.

`callboard check` ran the full check on `f82a2c9` with a clean tree, and it
passed: 1,311 unit and CLI tests and 169 end-to-end tests. The review converged
on that commit in round 8 with no findings. The end-to-end test of a stopped
server ran out its 60 s limit on `cc047c7`, the code before the change.

That check does not cover the merge with main (`6fc295d`), which had conflicts in
nine files. The merge is a revision of its own, with its own check and review;
see "Merge with Main".

## Merge with Main

The conflicts were changes side by side, and both were kept. Four places in
main's new code broke the rule of this entry, though Git merged them cleanly:

- **An advisor launch that did not start** (#177) was recorded as failed before
  its session was killed, so a kill tmux did not answer gave the briefing to
  another session while the first might still write it. The kill now comes first.
  If it times out and lands later, the next pass finds the session gone, and the
  briefing fails, for the developer to see, with no second try.
- **The close asked for with "close it"** (#176) waited on a session that had
  its one `/exit` and worked again. It now leaves such a session running, as a
  merged close does.
- **Its `[close-waits]` item** named such a session as what the close waits on.
- **The same item** let a timeout through. Attention then left the item out, and
  said nothing of it.

The new steps that close answered tasks run only while tmux answers. Since #181
the tick lock's holder reports its steps, so a pass that a slow tmux drags out
shows as a slow watcher, and as `[lock]` only once one step takes 2 minutes.

## Deferred or Reopen Items

- No test covers the console's 504, the writer's shutdown on a timeout, or the
  new wording of `callboard say`.
- If tmux is stuck while a task closes, the advisor's checkout may have to be
  removed by hand.
- Reopen the limit per call if passes are slow with no `[tmux]` listed: a tmux
  that answers each call in just under 10 s never times out.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging` for the reproductions and probes.
- `superpowers:test-driven-development` for the implementation.
- `review-exchange` and `superpowers:receiving-code-review` for the rounds.
- `pr-guide` for the pull request body.
- `engineering-journal` for closing this entry.

The session's context was compacted, so this list may be incomplete.
