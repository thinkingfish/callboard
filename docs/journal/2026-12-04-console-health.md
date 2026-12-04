---
status: shipped
opened: 2026-12-04
updated: 2026-12-04
prs: [93]
beta_skills: [pr-guide]
---

# Console health, and an answer dialog that says what it waits on

## Goal

Let the developer see the console server itself, and make the answer
dialog say what it waits on. Idea I83. On 2026-12-03 the dialog looked
dead three times:

- With the watcher hung, Send answer did nothing visible for minutes; no
  answer was recorded until the watcher was restarted.
- Q116's approval was recorded at once (19:15:31), yet the dialog stayed
  open.
- Q119's approval was recorded at 19:28:14, at least four minutes after
  the click, with no `callboard answer` process running in between.

The developer, 2026-12-03: "having some visibility into the console
server would be nice, could be a 'console health' tab on the console
itself?"

## Decision Criteria

Written after the work started. There is no cost claim to measure; each
criterion is a test that must pass.

1. Each action is logged from its request to its command's exit, with
   what it waited on (the action ahead of it on the same item, the tick
   lock and its holder); refused actions too. `test/cli-console-health.test.ts`.
2. The dialog shows each state the console reports (sending, queued,
   waiting for the tick lock, running), closes on success even when the
   reply is lost, closes when a lost reply's answer shows recorded on the
   board, and says how to retry after a failure or a timeout.
   `test/console-page.test.ts`.
3. A page whose console restarted with another Callboard says so and
   offers to reload. Both test files.
4. The read of the code finds what can stall an action for minutes, and
   either fixes it or says here how to catch it next time.

## Scope

In: an action log, request tracking, and event-loop hold-ups in the
console server (`src/consolelog.ts`, `src/console.ts`); `GET /api/health`
and the `:7` console health view; the dialog's progress, Cancel, and
lost-reply handling; the version check; the screen polls (below). Out:
timeouts on the watcher's own tmux calls (Deferred).

## Evidence

The paths an action takes, read on 2026-12-04 at `dfdca76`:

- The console runs each action with `execFile(callboard, argv, { timeout:
  300_000 })` and answers only when it exits. Actions were never queued:
  each ran at once, so "served one at a time behind something slow"
  (I83's guess) was not the mechanism, though the console's single event
  loop can make it look that way.
- `callboard answer` takes no tick lock, except when a no-PR answer closes
  the task. `park` and `close` take it (`freshenSessions`), waiting up to
  30 s.
- The page polls `GET /api/screen` every 1.5 s for each session it
  mirrors (the asker's session after you answer, every session of an
  opened task), and sent a new poll whether or not the last had answered.
- The server answered each poll with `ownSession`, which called the tmux
  adapter's `inspect` (`display-message` and `capture-pane`, through
  `execFileSync`, with no timeout), then called `inspect` again: four
  blocking tmux calls per poll, on the event loop that serves every page
  and runs every action's exit callback.
- A browser keeps at most six HTTP/1.1 connections to one host and port.
  Each open console page holds one for its event stream.
- Measured on this machine, 2026-12-04: 20 `display-message` plus
  `capture-pane -e` pairs on one pane took 207 ms, about 10 ms each, with
  tmux healthy.

### What this explains, and what it does not

With tmux slow to answer (a busy or stuck tmux server; the watcher's
pass makes the same blocking calls and holds the tick lock meanwhile),
each screen poll held the console's event loop, and the page kept
sending more. Polls piled up two ways: in the browser, filling the
connections it keeps to the console, so a later `POST /api/action` waits
in the browser before the console receives it; and in the server, which
works through them one at a time with the loop held. Either matches
Q119 (the command started minutes late, with no `callboard answer`
running before it) and the first incident (nothing recorded until the
watcher, and with it the stuck tmux, was restarted). For Q116, the
command's exit callback waits behind the same loop, so its reply comes
late; and the page starts polling the asker's screen the moment an
answer succeeds.

This is the leading explanation, not a proven one: the watcher's output
from 2026-12-03 was lost when its session was killed, and nothing logged
the console's requests. The log this effort adds would have shown it
(next section).

## Design and Implementation

**Fixed.**

- The page sends at most one screen read per session at a time
  (`screenBusy` in `src/console.html`).
- The server reads a session once per request, without blocking:
  `TmuxAdapter.inspectAsync` (`src/adapters/tmux.ts`) runs tmux through
  `execFile` with a 10 s timeout, and a tmux that does not answer is an
  error (`TmuxTimeout`, HTTP 504), never a session that has gone. The
  synchronous `inspect` the engine uses is unchanged.

**How to catch it next time.** The console health view (`:7`, `GET
/api/health`) shows:

- each action, newest first: when the console received it, when its
  command started and ended, how it ended, and its waits. A late
  `received` means the delay was before the console (the browser, or the
  loop held); a late `started` means it queued behind another action on
  the same item; an open tick-lock wait names the holder.
- the event loop's hold-ups: any second or more in which the console
  answered nothing (`monitorEventLoopDelay`, which a test clock does not
  move), with the requests that ran in it.
- requests in flight and the slow ones lately; how many pages are
  connected, with a note at four or more about the browser's six
  connections.
- the watcher's last pass and pid, and the tick lock's holder.

**Actions.** The page names each action (`id`); the server keeps the last
300 in memory (`actionLog`), and pushes each change on the event stream
(`action` events). An action on the same item as one in flight waits
for it (a queue per target), so a retry cannot run beside the first try.
While a command runs, the server reads `tick.waiters/` every 250 ms for
its pid (`tickWaiters`), and names the holder while it waits. It stops a
command that has run 5 min on Callboard's clock, so a test can advance
to it, and `POST /api/cancel` drops a queued action or stops a running
one; a cancel for an id the console has not received yet makes it
refuse that id when it comes.

**Dialog.** Approve and Send answer show "Sending…", then what the
console reports, with the seconds so far; Cancel cancels the answer
while it goes. Each attempt settles once, by whichever comes first of
the console's reply and its `action` event saying the action ended
(done, failed, refused, cancelled, timed out); a late reply or event for
an earlier attempt changes nothing. When the reply is lost, or its body
cannot be read, the dialog keeps listening for that event, and closes
once the board shows the question answered (question rows in a task's
timeline now carry their `status`). Only that counts: a task that left
the board leaves the outcome unknown, and the drafts stay. A cancel
counts only once the console confirms it; one it does not confirm leaves
the dialog saying the answer may still go. A failure or a timeout says
what failed and how to send it again.

Review round 1 found the first version of the dialog taking an
unconfirmed cancel, and a task gone from the board, for outcomes;
leaving a failure event unheeded; treating an unreadable reply as a
reply; releasing a screen read's guard before its body was read; and
keeping every tab's action events. Each has a test in
`test/console-page.test.ts` that fails on the first version. Round 3
found three more: a cancel the console answered with how the action
had already ended, or confirmed after the request had already failed,
left the dialog waiting; a refusal reached the page as two events, the
first without its reason; and an attempt the board confirmed, or whose
dialog was closed, stayed followed. The console now answers such a cancel
with the action's outcome, which settles the dialog; a confirmed early
cancel settles it directly; a refusal is one event with its reason; and
every way a dialog stops following an attempt lets it go.

**Version.** The console reads its commit (and whether `src/` or `bin/`
has changes not committed) and hashes its page at start. The page
carries that version (`PAGE_VERSION`); the event stream's `hello` event
carries the console's. When they differ, a banner says to reload, and
the health tab shows ⚠.

## Outcome

Shipped on branch `console-health`, which merges it, in PR #93, at
commit `84fbc46`. The review converged at round 5 (codex-reviewer), after
findings in rounds 1 and 3, all on how the dialog settles (above). The
full `npm run check` passed on that commit on a clean tree, recorded
through `callboard check` by the reviewer: 702 unit and CLI tests, 153
end-to-end tests, and the leftovers check. Against the criteria:

1. Met: `test/cli-console-health.test.ts` and `test/consolelog.test.ts`.
2. Met: `test/console-page.test.ts`, including each network ordering the
   review raised.
3. Met: the `hello` event and the page's version in
   `test/cli-console-health.test.ts`; the banner and the tab's ⚠ in
   `test/console-page.test.ts`.
4. Met by a fix and a way to catch the rest: the screen-poll pile-up is
   fixed, and a slow tmux at its source shows in the health view. The
   2026-12-03 hang itself was not reproduced, so the explanation above
   stays the leading one, not a proven one.

## Deferred or Reopen Items

- The watcher's tmux calls have no timeout either, so a stuck tmux holds
  its pass, and the tick lock, for as long as tmux does. A timeout there
  needs care: the adapter's `inspect` takes any tmux error for a session
  that is not there, which the engine acts on. Proposed as an idea.

## Skill Feedback

### pr-guide (beta)

- **Friction** — The guide says not to impose a fixed word count. The
  developer's standing preference is a PR body under about 400 words,
  decisions first. The first draft ran 489 words; I trimmed it to 439
  by tightening the opening and validation, and kept the review pointers
  and the two behaviour changes whole.
- **Confirmation** — "Report validation at its actual strength" held:
  the body says the hang's explanation is the leading one, not a
  reproduced one, and names the full check's revision.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
- `pr-guide` (beta) — the body of PR #93.
