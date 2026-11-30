---
status: shipped
opened: 2026-11-29
updated: 2026-11-29
prs: [25]
---

# Judge shadow predictions in the console, one workstream at a time

## Goal

Make judging shadow predictions easy enough to keep doing. This is
Callboard task `callboard.20`, requested by the developer on 2026-11-29:
"The shadow review workflow feels hard to me. I'd like to have that also
being part of the console, and I'd like to review them by workstream
instead of interleaved." Also: "a :<shortcut> to jump between the
different views that's already numbered: 1 for workstreams, 2 for
attention, etc."

`callboard shadow review` (`src/review.ts`) asked about one prediction at a
time, `[y/n/s/q]`. To judge one, the developer had to remember what was
happening in that exchange, and a card said only which prediction came
next, not what happened. The developer reviews by exchange: one task's
predictions in order, with what actually happened next beside each one.

Mode: single-PR. The entry opens and closes in the implementation PR.

## Decision Criteria

From the task brief, written before the work. The change ships when:

- in the console, `:4` opens the shadow view and lists tasks with
  unmarked predictions; `Enter` shows one task's predictions in order,
  each with what happened next and a suggestion; and `y`, `n` with a
  reason, and `Enter` on a suggestion save marks that `callboard shadow
  report` counts;
- `:1` to `:3` switch views, and bare `1`–`9` still move focus;
- `callboard shadow review` groups cards by task and shows the same
  evidence and suggestion; `--task T` reviews one;
- the evidence and suggestion come from one pure function in
  `src/core/`, unit-tested for a right prediction, a missed pause, a wrong
  role, and a task whose next step hasn't happened (no suggestion, no
  card);
- with `--client`, no other client's predictions reach the console;
- `npm run check` passes with no new dependency.

## Scope

In: `src/core/shadow.ts` (`judge`, `predictedText`, the wrong-mark
reasons); the evidence readers in `src/review.ts` (`observedEvents`,
`carriedTurns`, `evidenceFor`) and the card's `happened`, `carried`, and
`suggests` lines; task headings and `--task` in `shadow review`;
`shadow unmark`; `shadowTasks` and `shadowDetail` in `src/board.ts`; the
board's `shadow` list and `counts.shadow`; `GET /api/shadow?task=T` and
the `shadow` action in `src/console.ts`; the shadow view, numbered views,
and `:1`–`:4` in `src/console.html`; `docs/design-m1.md` and
`docs/design.html`.

Out: changing how predictions are made or recorded; accepting a
suggestion from the CLI loop (`Enter` there still skips, as before).

## Evidence

- Before this change the CLI already ordered cards by task ID
  (`ORDER BY p.task_id, p.id` in `src/cli.ts`), so cards of one task were
  adjacent, but nothing marked where a task began, and string order put
  `callboard.10` before `callboard.2`. The review now orders by the task's
  creation time and prints a heading per task.
- The tables already hold every event the evidence needs: `rounds` (agent,
  role, verdict, written time), `submissions`, `questions` (raised and
  answered times), `reports`, `handoffs` (`sent_at`), and `events` for the
  developer's own actions (`verdict`, `cap`, `docs-verdict`, `typed`,
  `released`, `ack`, `close`, `reopen`, `relayed`). No schema change.
- The engine records a prediction before it delivers in the same pass
  (`recordPrediction` then `deliverPending` in `src/engine.ts`), so a
  handoff that carries a turn is sent at or after its prediction's time.

## Design and Implementation

**One pure judgment.** `judge(p, later, events, carried)` in
`src/core/shadow.ts` takes a prediction, the one that replaced it, and the
task's events. A prediction is judgeable once a later one exists or it
ended the exchange (converged, finished), the same rule the CLI loop
already used. What happened next is the first event between the two
predictions: a round counts when its number is above `p.rounds` and at
most `later.rounds`, anything else by time. Bounding it by the next
prediction keeps an event that belongs to the next prediction from being
read as evidence for this one.

The suggestion:

- right when the predicted agent acted in its role, when you acted after
  a predicted pause, or when nothing (or only you) followed convergence;
- wrong, `missed-pause`, when an agent was predicted and the next event
  was an answer, verdict, cap, or docs decision of yours;
- wrong, `wrong-role`, when the other role acted, or an agent acted after
  a predicted pause;
- otherwise no suggestion, with the reason: another agent name in the
  role, your typing or a close next, nothing before the next prediction,
  or a round after convergence.

Callboard's handoffs and the developer's shadow relays are shown as what
carried the turn, never as the next event: a relay is the developer
passing the turn on, and counting it would make every relayed agent turn
a missed pause.

**Console.** The board carries a summary per task with predictions to
judge (`shadowTasks`), ordered with delivery-off workstreams first; the
second level fetches one task's timeline from `/api/shadow` when opened,
after each mark, and on each board push. Keeping the timelines out of the
pushed board keeps every push small. Marks go through the `ACTIONS`
allowlist as `shadow mark P<id> right|wrong --reason=R --note=TEXT` and
`shadow unmark P<id>`, scoped by a new `prediction` target kind, so they
run the CLI's code and an agent cannot send them. The page's views live
in one `VIEWS` list that numbers the tabs, `:N`, and the `Tab` cycle.

## Outcome

Shipped on branch `console-shadow-review`, which merges it, rebased onto
`main` at `2857ea7` (#26, the test clock; before it #24, which dropped
the journal index this entry first had a row in). Opened as #25 (`console-shadow-review` into `main`). Agent review converged at round 3 on `6a7a509`.
Round 1 raised two P2 findings in the page, both fixed in `6a7a509`:
`j`, `k`, and `s` moved focus to a prediction scrolled out of view, and a
background refresh of the open timeline scrolled the pane and replaced
a text selection in it. Focus is now scrolled into view after an
explicit key, open, mark, or undo, and a background refresh never
scrolls and waits while text is selected.

Every decision criterion holds:

- An end-to-end test against a running console (`test/e2e-console.test.ts`)
  shows the board listing the task with 4 predictions to judge, the
  timeline with what happened next and a suggestion for each, and marks
  sent as `y`, as `n` with a reason and note, and as the suggestion
  taken, which `callboard shadow report` then counts. Page tests
  (`test/console-page.test.ts`) drive the same keys, plus `s`, `u`, and
  `j`/`k`, in the page's own script.
- Page tests show `:1` to `:4` switching views, `Tab` cycling all four,
  and a bare digit still moving focus.
- `test/e2e-restart.test.ts` shows `shadow review` grouping cards under
  a heading per task, with `happened` and `suggests` lines, and `--task`
  reviewing one.
- `judge` in `src/core/shadow.ts` is pure; `test/shadow.test.ts` covers
  a right prediction, a missed pause, a wrong role, and a prediction
  whose next step has not happened (no suggestion, not judgeable).
- With `--client`, another client's task is absent from the board, and
  its timeline and marks get the same 404 as a task that does not exist.
- `npm run check` passed on `cdc02bc` (251 tests, no new dependency). On
  `6a7a509`, 161 unit tests and 90 of 91 end-to-end tests passed; the
  one failure was `database is locked` in `e2e-converged.test.ts`'s
  notify test, which this change does not touch, and that file passed
  alone (measured 2026-11-29).

A scratch script outside the suite drove the view in headless Chromium
with real key events (`:4`, Enter, `y`, `n` with reason 4 and a typed
note, Esc at both steps) and found the marks sent and focus as
expected.

## Derived Documents

- `docs/design-m1.md`: "Judging predictions", and the shadow view under
  "The web console".
- `docs/design.html`: "Judging predictions" and the console's views.

## Deferred or Reopen Items

- The CLI loop could take the suggestion with a key, as the console does.
  Not done: `Enter` skips there today, and changing it would change what
  a piped answer means.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
