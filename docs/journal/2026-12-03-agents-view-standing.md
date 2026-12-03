---
status: shipped
opened: 2026-12-03
updated: 2026-12-03
prs: [66]
---

# Open a pane for the advisor, memory-maker, and writer rows of the agents view

## Goal

The developer, 2026-12-03: "In the agent view I can only click on an
agent that is actively working on a task, this doesn't work advisors (or
memory-maker)."

Make every session row of the console's agents view open something
useful, including the standing sessions that belong to no ordinary task:
advisors (serving or on standby), the memory-maker, and the writer.
Callboard task `callboard.75`. Lifecycle mode: single-PR.

## Scope

- A click, or Enter on the focused row, on a standing session's row opens
  its pane; an ordinary task's row still opens its task, and a closed
  task's row still says it is closed.
- The row's tooltip says what a click does for each kind.
- Read only, apart from `b` (ask the advisor) on an advisor's pane, which
  opens the task it serves with the advisor beside it.

The writer was in open PR #62 when the task started. The developer chose
to wait for it to merge and then build all four kinds in this task
(question Q113), so this branch starts at `bacb8c3`, the merge of #62.

## Design and Implementation

The standing sessions' tasks (lifecycle `advisor` and `writer`) are not on
the workstreams board, so the row's click fell into its "is closed"
branch even while the session ran.

- `AgentRow` (`src/agents.ts`) gains `standing`: what the pane shows, or
  null for an ordinary session. For an advisor it comes from
  `advisorStanding` (`src/advisor.ts`), which reads the same session row
  and launch as `advisorLabel` and reuses `busyReason` and `sessionWork`,
  as `advisor status` does: the task or item served, what the session does
  there, since when; or standby since when, and a typed hold; or, for the
  memory-maker, the proposals waiting (`proposalLine`, as
  `advisor memory --log` prints them), its last five changes, and the
  counts. For the writer it names the client: the agents view already
  shows the writer's pane (`writerView`, which `writer status` shares),
  so the writer's row moves focus there rather than open a second copy.
- `src/console.html`: `openAgentRow` decides what a click or Enter does;
  `standingPane` draws the advisor and memory-maker panes beside the
  sessions, focused, and Esc closes them. Each shows the attach command.
  An advisor's pane links to the task it serves (`a` opens it, `b` reads
  it with the advisor); the memory-maker's links to the memory view. The
  writer's pane gains a "docs tasks it started" list that links to each.
  A row with no session left, from an advisor slot, says how to see the
  pool rather than that its task is closed.
- Keys: while the sessions pane is focused, j and k move a picked row
  (past the first or last row they move between panes again) and Enter
  opens it; a click picks the row too. Round 1 found that the first
  revision's focusable rows (`tabindex`) were unreachable, because the
  console takes Tab to switch views.
- Round 1 also found: an advisor whose session exited kept its launch's
  status, so its row still opened a serving pane; `advisorStanding` and
  `advisorLabel` now check the participant, as `advisor status` does. The
  standing pane moved the usage pane, which `:usage` and leaving its zoom
  found by position; they now find it by its key. The writer's started
  tasks came from its last ten decisions; `writerView` now lists every
  input it started a docs task for.
- Round 3 found that Enter on the writer's row, on a screen too small for
  both panes, scrolled the sessions table back over the writer's pane: the
  picked row was brought into view after every key. Now only j and k
  bring it into view; the pane Enter opens keeps the view.

## Evidence

- `test/console-page.test.ts`: a new test checks each kind of row's
  tooltip, the pane a click or Enter opens for an advisor serving a task,
  one on standby, the memory-maker, and the writer, Esc closing the pane,
  `a` opening the served task, j and Enter from the sessions pane,
  `:usage` and its zoom with a pane open, and the messages for an advisor
  with no session and a closed task's row. A second test, at 65 by 24
  characters, records what each key scrolls into view: j brings the
  picked row, and Enter on the writer's row only the writer's pane. The
  page fixture now records `scrollIntoView` and matches selectors of more
  than one class, such as `.pane.focus`.
- `test/advisor-memory.test.ts`: a new test checks `advisorStanding` for a
  session serving a task, one serving an idea with nothing left to do,
  one on standby, one whose launch ended, one whose participant went
  offline while its launch stayed confirmed, and the memory-maker of each
  of two clients.
- `test/writer.test.ts`: a new test checks that `writerView` lists a docs
  task started before ten later decisions.

## Outcome

Shipped; merges from branch `agents-view-standing`. Every row of the
agents view now opens something: an advisor serving a task, one on
standby, and the memory-maker each open a pane of their own beside the
sessions, the writer's row moves to the writer's pane, an ordinary task's
row opens its task, and a closed task's row says it is closed. Each row's
tooltip says which. The review converged in round 5 at `3436420`, after
round 1 (four findings) and round 3 (one finding) were fixed in
`70ec149` and `3436420`; `npm run check` passed at each (178 test files,
0 failures).

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
