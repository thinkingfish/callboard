---
status: open
opened: 2026-12-02
updated: 2026-12-02
---

# Park a task, and resume it warm

## Goal

The developer, 2026-12-02: "the attention tab is a mess when I close
sessions that have work that's in a hold pattern (e.g. PRs waiting to be
reviewed). I think we may want to write a temp 'handoff' doc so we can
later resume more easily. Meanwhile, I think any signal/decision that
becomes obsolete while they are closed should either be deferred, or
nulled without calling for my attention."

Let the developer end a task's sessions while its work waits, with a
handoff note from each session first, keep attention to one line for that
task, and resume it with sessions that start from the notes. Treat
sessions that end without park the same way. Callboard task
`callboard.68`. Lifecycle mode: single-PR.

## Decision Criteria

Written after the work started, from the task brief:

1. After `callboard park`, every live session writes a note or is ended at
   `park-timeout` without one; the sessions are gone, the worktrees and the
   task remain. Refuted by a session left running, a worktree removed, or a
   park that ends a session the developer typed into.
2. While a task is parked, attention lists exactly one `[parked]` item for
   it, plus only the kinds the design note lists as still shown. Refuted by
   an idle, stopped, typed, held-handoff, or cleanup item for it.
3. Handoffs created while parked are delivered after `resume`, to the fresh
   sessions, and not before. Refuted by a delivery while parked or a
   handoff left pending after the resumed session is idle.
4. A resumed session's briefing carries its predecessor's note and every
   prompt that predecessor received and never finished. Refuted by a fresh
   session that gets neither (idea I9's gap, for this path).
5. A task whose sessions all ended without park is parked as lost after
   `lost-grace`, and resumes the same way, without notes.

## Scope

In: `callboard park`, `park show`, `resume`, `handoff-note`; the `park`
delegation kind; the attention rules; status and the console; the two
settings; the simulator's developer and agents. Also, from the same
session loss: `close` of sessions that no longer exist, and an advisor
session that exits by itself. From the lead (idea I9): any relaunch puts a
handoff its previous session received and never finished back to pending,
and `handoff resolve --resend` accepts a handoff an earlier session
received.

Out: parking several tasks at once; parking a task that has not started.

## Evidence

- tmux 3.6, measured on 2026-12-02 (`test/tmux-server.test.ts`): with
  another session keeping the server up, `display-message -p -t
  '=<gone>:'` prints empty fields and exits 0. That is why `close` logged
  "carries another launch; left alone" for sessions that did not exist.
- The advisor pool kept a briefing "waiting for codex-advisor … to be
  free: codex-advisor is offline": `slotState` counted a confirmed launch
  of an offline participant as live.

## Design and Implementation

The design is in `docs/design-m1.md`, "Parking and resuming a task".
Code:

- `src/park.ts`: the park state (`parkState`), park and its watcher pass
  (notes, timeout, ending the sessions through close's `endLaunchedSession`),
  the lost pass, resume, the resume context for a launch (`resumeFor`,
  `markResumed`), the requeue on any other relaunch (`owedOnRelaunch`,
  `requeueHandoff`), and the attention and status lines.
- `src/core/prompts.ts`: `parkNotePrompt` and `resumeSection`; a reviewer's
  resumed briefing drops the "reply only with ready" line.
- `src/engine.ts`: `handoff-note` ingestion into `handoff_notes`; the park
  pass before each task's processing; handoffs to a parking or parked task
  held as deferred.
- `src/view.ts`, `src/board.ts`, `src/console.html`, `src/console.ts`,
  `src/cli.ts`, `src/delegate.ts`: views, commands, and the delegation.
- `src/adapters/tmux.ts`: `inspect` reports a session with no creation time
  as absent.
- `src/advisor.ts`: an exited advisor session frees its slot, and its work
  is requeued.
- `test/sim/`: the developer can resume; agents act on prompts quoted in a
  resume briefing; invariant 2 (at most once) holds per session, since a
  relaunch may now get what the session it replaces never finished.

## Outcome

Open: implemented, in review.

## Derived Documents

- `docs/design-m1.md`, "Parking and resuming a task", and the paragraph on
  sessions that no longer exist under "Closing a task".

## Deferred or Reopen Items

- `callboard park` of several tasks at once, or of every task of an
  initiative.

## Appendix: Skills Invoked

- `engineering-journal` — this entry. The record before a context
  compaction in this session may be incomplete.
