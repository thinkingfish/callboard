---
status: shipped
opened: 2026-12-02
updated: 2026-12-02
prs: [63]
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
4. A resumed session's briefing carries its predecessor's note, and every
   prompt that predecessor received and never finished is delivered to it
   again. Refuted by a fresh session that gets neither (idea I9's gap, for
   this path), or by a resume launch that fails to start and loses them.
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
- `src/core/prompts.ts`: `parkNotePrompt` (the note on standard input) and
  `resumeSection`; a resumed briefing names the unfinished prompts and says
  they come next, in place of the reviewer's "reply only with ready".
- `src/engine.ts`: `handoff-note` ingestion into `handoff_notes`; the park
  pass before each task's processing; handoffs to a parking or parked task
  held as deferred.
- `src/view.ts`, `src/board.ts`, `src/console.html`, `src/console.ts`,
  `src/cli.ts`, `src/delegate.ts`: views, commands, and the delegation.
- `src/adapters/tmux.ts`: `inspect` reports a session with no creation time
  as absent.
- `src/advisor.ts`: an exited advisor session frees its slot, and its work
  is requeued.
- `src/close.ts`: `clearDeadPane` kills the tmux session an exited harness
  left, when a relaunch replaces it or the task is parked as lost.
- `test/sim/`: the developer can resume; a resumed agent waits for the
  prompts its briefing says come next; invariant 2 (at most once) holds per session, since a
  relaunch may now get what the session it replaces never finished.

### Review round 1 (codex-reviewer)

Ten findings, all fixed. The two that changed the design:

- The first version quoted the unfinished prompts in the resume briefing
  and marked them received by the new launch inside the launch
  transaction. A launch that then failed to start lost them, and a quoted
  review request skipped delivery's check that it was still current. Now
  they go back to pending, and delivery sends or cancels them as it does
  any other.
- The note went to a file beside the worktree, which a sandboxed harness
  cannot write. It now comes on standard input.

The rest: `park --now` during a park ends it; park and resume decide the
step into shutdown with one conditional write each; a start or retry of a
parked role ends the park instead of reverting to parking; a role waiting
for memory waits for the resume; the note is recorded against the launch
that sent it; a closed PR the developer saw no longer hides the parked
line; dead tmux sessions are killed.

### Review round 3 (codex-reviewer)

Six findings, all fixed. Round 1's split of park into one conditional
write and then the shutdown left two gaps: a watcher stopped after the
write left sessions running with nothing to end them, and a session typed
into during the shutdown was killed. Shutdown is now taken up again on
each pass, and each session is read afresh before it is ended. The other
four: a park called off no longer loses a role's place in the memory
queue (the watcher skips it instead of the park dropping it); delivery's
claim on a handoff is conditional on its still being pending, which also
settles a note request against a park called off; a note counts only for
the park it was written for; the here-document's closing marker starts
its line.

### Review round 5 (codex-reviewer)

Four findings, all fixed, each a narrower interleaving than round 3's:
a typed prompt still in the spool while another session was being ended;
two shutdowns of the same launch, the later one marking the participant's
replacement ended; a note request created by a pass that read the task
before a resume called the park off; and an offline role's dead pane left
by an explicit park. `test/park-shutdown.test.ts` drives these with rows
written directly and a recording adapter, since tmux cannot be paused at
those points.

### Review round 7 (codex-reviewer)

One finding, fixed: a Codex session working on a prompt the developer
typed has neither a typed hold nor a queued hook until its turn ends, so
shutdown could kill it. Shutdown now leaves a session alone whose screen
is busy while its hooks say it is idle, until that turn ends.

### Review round 9 (codex-reviewer)

One finding, fixed: the `park-busy` event quoted the adapter's reason,
which for a draft in the input box includes the start of the draft. The
stored reasons (that event, and close's causes for a session it kills or
leaves) now say only that the input box holds unsent text.

### Review round 11 (codex-reviewer)

One finding, fixed: the same quoted draft reached a held note request's
`hold_reason` and its `handoff-held` event, through delivery's hold. The
fix moved to the source: the tmux adapter's reason for a draft no longer
quotes it, so no hold, event, or cause can store it.

## Outcome

Shipped on branch `park-resume`, which merges this entry. Review converged
at round 13 (codex-reviewer, commit `b64dc36`), after six author rounds
answering 23 findings, all fixed. The last full `npm run check` on
`b64dc36` passed 432 unit and 153 end-to-end tests. The last simulator run
(`npm run sim -- --seeds 300`, on `5e294ec`) had no failures. Its four
stalled seeds (76, 88, 122, 147) stall the same way on main.

Against the decision criteria:

1. Met. `test/e2e-park.test.ts` covers notes in, the park-timeout without
   a note, the sessions ended, and the worktrees kept. A session the
   developer typed into, or one busy with work Callboard did not send, is
   left running until released or idle (`test/e2e-park.test.ts`,
   `test/park-shutdown.test.ts`).
2. Met. The first e2e test asserts that the `[parked]` item is the task's
   only attention item, including while a PR review arrives. Only the
   kinds the design note lists stay beside it, such as `[decision]` for an
   open question.
3. Met. An answer given while parked waits as deferred and reaches the
   resumed author once it is idle (second e2e test).
4. Met, with a changed mechanism. The briefing carries the note and names
   the unfinished prompts, and those prompts are delivered again as
   pending handoffs, not quoted (review round 1). A resume launch that
   fails to start loses neither (first e2e test).
5. Met. Sessions that all end are parked as lost after `lost-grace`, their
   dead panes are killed, and resume starts them without notes (second
   e2e test).

## Derived Documents

- `docs/design-m1.md`, "Parking and resuming a task", and the paragraph on
  sessions that no longer exist under "Closing a task".

## Deferred or Reopen Items

- `callboard park` of several tasks at once, or of every task of an
  initiative.
- Typing that reaches a session in the moment between shutdown's last
  check and its `/exit` keystroke can still be lost, as with `close`.
  Reopen if a developer loses typing that way.

## Appendix: Skills Invoked

- `engineering-journal` — this entry, opened, updated each review round,
  and closed.
- `review-exchange` — the review rounds with codex-reviewer.

The record before a context compaction in this session may be
incomplete.
