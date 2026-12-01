---
status: open
opened: 2026-11-30
updated: 2026-11-30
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

Open: in review. Review round 1 (codex-reviewer, 814861e) found that the
dialog kept an answer against a question changed since it opened, and
that `idea answer --queue` added the task before checking the answer's
size; both are fixed as described above. Round 3 found that the
question check and the write were still in separate transactions; fixed
as described above. Before the first submission, `npm run check` passed
typecheck, 119 of 119 end-to-end tests, and 329 of 330 unit tests; the
failure, "a run waits while the disk is busy, and starts when it eases"
in `test/runner.test.ts` (a 30 s wait, in the test runner's admission
code this branch does not touch), passed 15 of 15 when its file ran
alone.

After the round 1 fixes, `npm run check` passed typecheck, 330 of 330
unit tests, and 118 of 119 end-to-end tests. The failure, in
`test/e2e-agents.test.ts`, depends on the time of day: run at 23:33, the
test's clock, advanced 32 minutes, crossed midnight, so `clock()` in
`src/view.ts` printed the date before the time, which the test's pattern
(`at \S+ after`) refuses. It fails the same way alone; this branch does
not touch either file, and it is proposed as an idea.

Tests for the criteria: `test/console-page.test.ts` (the dialog opens
only for an open idea that needs you, `a` still accepts a proposal,
Answer, Answer and queue into the prefilled form linked to the idea, Drop
needs a reason, a refusal keeps the dialog open, drafts survive Esc and
Cancel, the written brief rendered with tasks and earlier answers, the
pane's answers, the tab's count, a change elsewhere noticed);
`test/e2e-ideas.test.ts` (the CLI command, `--queue`, a refused task add
leaving the idea as it was, `--answer-file -`, the agent lane, and the
console action kept to `--client`); `test/ideas.test.ts` (the store's
rules, the history, and an upgraded database). After round 1, they also
cover a stale question refused by the page, the CLI, and the console
action, and an oversized answer refused before `--queue` adds a task.

## Deferred or Reopen Items

None yet.

## Appendix: Skills Invoked

- `engineering-journal` — this entry, opened.
