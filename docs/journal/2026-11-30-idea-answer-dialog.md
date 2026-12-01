---
status: shipped
opened: 2026-11-30
updated: 2026-12-01
prs: [46]
---

# Answer or drop an idea that needs the developer, in one dialog

## Goal

An idea can wait on the developer (`blocker_kind = decision`, shown as
"needs you: …"). Until now the console offered no way to answer it: the
developer edited the blocker by hand (`e`), queued the idea with the
blocker still in place (`q`), or dropped it (`x`), and none of these kept
the answer. This effort gives such an idea a dialog, built like the
PR-body approval dialog, that answers it, answers and queues it, or drops
it; keeps each answer on the idea with the question it answered; and adds
`callboard idea answer` so the CLI does the same. This is Callboard task
`callboard.50`, asked for by the developer on 2026-11-30. Lifecycle mode:
single-PR.

## Decision Criteria

From the task brief, written before the work:

1. In the ideas view, `a` on an open idea whose blocker is a decision opens
   the dialog: the idea's ID and question as its heading; its title,
   source, first discussed day, labels, brief (rendered, or the
   document's path), and tasks; an answer box; Answer, Answer and queue,
   Drop (the box's text is the reason, which it needs), and Cancel.
   Drafts survive closing; Esc and the dialog's keys behave as in the
   PR-body dialog. `a` still accepts a proposed idea.
2. Each answer is kept with its time and the question it answered, and
   shows in the idea's pane and in `callboard idea show`.
3. `callboard idea answer I<n> "<text>" [--queue <task add options>]` does
   what the dialog does.
4. The ideas tab counts the ideas that need the developer;
   `:filter blocker=decision` still works.
5. An idea blocked on a task, another idea, or something outside gets no
   dialog.
6. Tests cover each of these, and the lanes: the console answers no idea
   of a client outside its `--client`. `npm run check` passes.

## Scope

In: an `idea_answers` table, `answerIdea` in `src/ideas.ts`, the answers on
`IdeaView` and in `idea show`, the CLI command, the console's `idea answer`
action, the dialog, the tab's count, the help, and the design notes.
Out: answering a proposed idea (accept it first, as for queue), and
changing `idea drop`.

## Evidence

The developer, on 2026-11-30, after finding no way to address a blocker
from the console: "I don't like the UX for this one. I think we need to
build more of an answer-or-drop type of popup, similar to PR body review."

## Design and Implementation

- Schema (`src/db.ts`): `idea_answers (id, idea_id, at, question,
  answer)`. `CREATE TABLE IF NOT EXISTS` adds it to an older database;
  `test/ideas.test.ts` answers an idea in a database upgraded from main's
  latest fixture.
- Store (`src/ideas.ts`): `unanswerable(row)` says why an idea takes no
  answer (proposed: accept first; done or dropped: reopen first; blocked
  on nothing, a task, an idea, or something outside: no question).
  `answerIdea` keeps the answer with the blocker's text and clears the
  blocker in one transaction, and logs an `idea` event. Every `IdeaView`
  carries `answers` (time, local time, question, answer), so the board,
  the pane, and `idea show` read the same list.
- CLI (`src/cli.ts`): `idea answer I<n> "<text>" | --answer-file F
  [--queue [task add options]]`. The `idea queue` body moved into
  `queueFromIdea`, which both commands use. With `--queue`, the task is
  added first and the answer recorded after it, so a refused `task add`
  (which exits) leaves the idea as it was and the same command can run
  again. `idea answer` is the developer's lane (`other: DEV`).
- The question it answers (review round 1): `idea answer` and `idea drop`
  take `--question "<text>"` and refuse, changing nothing, once the idea
  no longer asks it (`staleQuestion` in `src/ideas.ts`). The dialog sends
  the question it shows, so an answer typed for one question is never
  kept against another, and a board push that shows the idea answered,
  edited, or dropped elsewhere disables its three buttons. With
  `--queue`, every check on the answer (the question, the idea's state,
  the answer's size, through `checkedAnswer`) runs before the task is
  added; if answering still fails after that, which only a change between
  the check and the write could cause, the task is discarded.
- One transaction (review round 3): `answerIdea` and `dropIdea` read the
  idea, check the expected question and its state, and write, all inside
  one `BEGIN IMMEDIATE` transaction, so another process's change to the
  question between the read and the write is seen and refused.
  `test/ideas.test.ts` lands that change from a second connection just
  before the transaction begins; the test fails against 65baa6c.
- Console server (`src/console.ts`): the `idea answer` action sends the
  text on stdin (`--answer-file -`), as an edited brief goes, so the
  command line the console echoes stays short. The target check refuses
  another client's idea with the same 404 as a missing one.
- Board (`src/board.ts`): `counts.needsYou`, the open ideas whose blocker
  is a decision; the tab reads "5 ideas (1 proposed · 2 need you)".
- Console page (`src/console.html`): `a` on an open idea that needs the
  developer opens `openIdeaAnswer`, after the brief is read (as `e`
  waits). It reuses `showDialog`, `Editor` with a per-idea draft key
  (`callboard.answer.I3`, beside a question's `callboard.answer.Q7`),
  `dialogKey` for Esc, and the dialog styles; `i` or `c` returns to the
  box. Answer, Answer and queue, and Drop are disabled until the box has
  text and check again on submit. Answer and queue opens `queueIdea`
  after the answer succeeds. A board push that shows the idea answered,
  edited, or dropped elsewhere, or its question changed, says so in the
  dialog. The pane lists the answers and names `a` beside the blocker.

## Outcome

Shipped on branch `idea-answer-dialog`, which merges this entry. Review
converged at round 5 (codex-reviewer, commit fd58bfe), after findings in
rounds 1 and 3.

Against the criteria:

1. The dialog: met. `a` opens it only on an open idea whose blocker is a
   decision, with the question as its heading, the idea's title, source,
   first discussed day, labels, tasks so far, earlier answers, and brief
   (rendered, or the document's path), and Answer, Answer and queue, Drop,
   and Cancel. Drafts survive Esc and Cancel; `i` and `c` return to the
   box; `a` still accepts a proposed idea. `test/console-page.test.ts`.
2. Answers kept: met. `idea_answers` keeps each answer with its time and
   the question it answered; the pane and `idea show` list them.
   `test/ideas.test.ts`, `test/e2e-ideas.test.ts`.
3. CLI parity: met. `callboard idea answer I<n> "<text>" | --answer-file F
   [--question Q] [--queue ...]`; `idea drop` gained only `--question`,
   which it ignores unless given. `test/e2e-ideas.test.ts`.
4. The tab's count: met. "(1 proposed · 2 need you)"; `:filter
   blocker=decision` unchanged. `test/console-page.test.ts`.
5. No dialog for other blockers: met. An idea waiting on a task, an idea,
   or something outside gets the key hint instead; the CLI refuses it.
6. Tests and lanes: met, with one end-to-end failure outside this change.
   The console refuses another client's idea (404), and an agent cannot
   run `idea answer`. At fd58bfe, `npm run check` passed typecheck, 331 of
   331 unit tests, and 118 of 119 end-to-end tests. The failure, in
   `test/e2e-agents.test.ts`, depends on the time of day: run before
   midnight (23:33 and 23:46), the test's clock, advanced 32 minutes,
   crossed midnight, so `clock()` in `src/view.ts` printed the date before
   the time, which the test's pattern (`at \S+ after`) refuses. This
   branch touches neither file. *Refuted:* "It failed the same way
   alone." That rerun used `node --test`, which this test refuses because
   it advances Callboard's clock (it must run as `npm test -- <file>`), so
   it showed nothing about the clock. Replaced by: after merging main at
   ffef263, `npm run check`, started before midnight, passed typecheck,
   335 of 335 unit tests, and 121 of 122 end-to-end tests, the one failure
   this test at "2026-11-30 23:59"; `npm test -- test/e2e-agents.test.ts`,
   run at 00:05, passed 1 of 1. Earlier, at 814861e, the one failure was a
   30 s wait in `test/runner.test.ts`, which passed 15 of 15 alone.

Review round 1 found that the dialog kept an answer against a question
changed since it opened, and that `idea answer --queue` added the task
before checking the answer's size. Round 3 found that the question check
and the write were in separate transactions. Each is fixed as described
under Design and Implementation, with a test: the page, the CLI, and the
console action refuse a stale question; an oversized answer adds no
task; and a change from a second connection between the read and the
write is refused (that test fails against 65baa6c).

## Deferred or Reopen Items

- Answer and queue starts the new task's brief from the idea's brief, as
  `q` does; the answer is not added to it. The developer can add it in the
  form. Reopen if authors queued this way miss the decision.
- A proposed idea is accepted before it is answered, as before it is
  queued.
- The time-of-day failure in `test/e2e-agents.test.ts` is proposed as an
  idea from this task.

## Appendix: Skills Invoked

- `engineering-journal` — this entry, opened and closed.
- `review-exchange` — answering review rounds 1 and 3.
