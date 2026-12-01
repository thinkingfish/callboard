---
status: shipped
opened: 2026-12-01
updated: 2026-12-01
prs: [50]
---

# Read a solo task's report rendered, in the console and the terminal

## Goal

A solo task's worker ends with a report (`callboard done --note-file`).
Until now the developer read it in two poor ways: `callboard report show`
printed the stored Markdown between two rules, and the console showed it
only as a clipped line in the task's timeline, with the `[finished]`
attention item sending the developer to the CLI. This effort renders the
report in a console dialog that also acknowledges it or closes the task,
and renders it for the terminal in `report show`. This is Callboard task
`callboard.58`, asked for by the developer on 2026-12-01. Lifecycle mode:
single-PR.

## Decision Criteria

From the task brief, written before the work:

1. In the console, `a` on a `[finished]` or `[no-go]` attention item, and
   the report row (`R<n>`) in the task's timeline, open a dialog: the
   report's header (task, worker, outcome, when, acknowledged or not), the
   report rendered as Markdown, and Acknowledge (`callboard ack`), Close
   the task (`callboard close`), and Cancel. The attention item's action
   names the console first and the CLI second.
2. When stdout is a terminal, `callboard report show` renders the
   Markdown: headings bold, list bullets and numbers, block quotes
   indented, code dimmed, links as their text and then the URL,
   paragraphs wrapped to the terminal's width; through `$PAGER` (else
   `less -R`) when taller than the terminal. With `--raw`, or when stdout
   is not a terminal, it prints the source as before.
3. One terminal renderer in `src/core/`, pure and without dependencies,
   built on the console's Markdown subset.
4. Tests cover the renderer's constructs and wrapping, `--raw` and a piped
   stdout, and the dialog: opened from attention and from the timeline,
   the report rendered, its buttons running ack and close. `npm run check`
   passes.

## Scope

In: the shared Markdown parser, the terminal renderer, `report show`'s
rendering and pager, the board's report view, the console dialog, and the
attention item's action text. Out: rendering other documents (rounds,
briefs) in the terminal.

## Evidence

The developer, on 2026-12-01: "callboard report show dumps a markdown into
terminal, which isn't exactly accessible to users."

## Design and Implementation

- One parser (`src/core/markdown.ts`). The console's Markdown reader,
  which built DOM elements as it parsed, is split in two: `parseMarkdown`
  turns the text into a tree (`MdBlock`, `MdInline`), and `MD.render` in
  `src/console.html` draws the tree. The parser is the old reader's
  logic, moved: the same regular expressions, the same bounded searches,
  the same depth limit, and the same rule that only http(s) and mailto
  targets are links (now a `safe` flag on the link). `pageSource` in
  `src/console.ts` puts `parseMarkdown.toString()` into the page at a
  mark, as it already did for `layoutPanes`, so the function holds every
  helper it uses. The page tests that feed hostile Markdown and time
  pathological inputs pass unchanged on the split reader.
- Terminal renderer (`terminalLines(text, width, color)` in the same
  file): headings bold, emphasis italic, code spans and blocks dim, rules
  dim across the width, bullets `•` `◦` `▪` by depth, numbers
  right-aligned, quotes behind a dim bar, links as their text and then
  `(URL)` unless the text is the URL, tables aligned when they fit and
  otherwise one `header: value` line per cell. Paragraphs wrap at spaces;
  a word wider than the line (a long URL) is cut; widths count code
  points; lines are at least ten columns. Each line turns its styles off
  at its end, so a pager can show any line alone. `textLines` wraps
  plain text for the header.
- Line breaks. A first version reflowed each paragraph, joining its
  source lines, as GitHub does. The solo-task fixture's report gives one
  fact per line ("Verified: …" then "Not done: …"), which reflow ran
  together; the console keeps such breaks (`<br>`), so the terminal now
  does too and wraps each line to the width.
- `report show` (`src/cli.ts`): with stdout a terminal and no `--raw`,
  the header (dim, wrapped), a dim rule, and the rendered report; through
  `page()` when the lines reach the terminal's height. `page()` runs
  `$PAGER`, else `less -R`, through `sh -c`, with `LESS=R` when `LESS` is
  unset, and falls back to printing when no pager runs (exit 126 or 127,
  or a spawn error). `NO_COLOR` turns the styles off. Piped or with
  `--raw`, the output is byte for byte what it was. The report's state
  wording (`reportState`, `ackVia`) moved to `src/view.ts`, so the CLI
  and the board say the same thing.
- Board (`src/board.ts`): `ReportView` (task, title, worker, outcome,
  when, state, acknowledged, superseded, text cut at 64 KiB with the
  count cut). An attention view of a `[finished]` or `[no-go]` item
  carries its report (`report`, from the `R<id>` in the item's key); the
  timeline's `R<n>` row carries `report` in place of the clipped `body`.
- Console dialog (`openReport` in `src/console.html`): the header rows,
  the rendered report in a scrolled, focusable well, a note with the
  CLI command when the board cut it, and Acknowledge, Close the task,
  and Cancel, which run `ack` and `close` through the existing actions. A
  superseded report offers neither button (both act on the task's latest
  report); an acknowledged one offers Close only. A refusal keeps the
  dialog open with the error. `a` on the item opens it, as does a click
  on any `R<n>` row in the timeline, or `a` on the timeline (its latest
  report that is not superseded).
- Bound to the report read (review round 1, finding 1). `ack` and
  `close` acted on the task's current ending, so a dialog left open on
  R2 while the task reopened and sent R3 would acknowledge, or close
  against, R3 unread. Both commands now take `--report R<n>`, which
  `staleReport` (`src/view.ts`) refuses unless R<n> is the task's latest
  report and the task has not reopened since; the console's `ack` and
  `close` actions accept `--report=R<n>`, and the dialog sends it. On
  each board refresh the dialog updates the report's state and, when a
  later report, a reopen, or a close came, disables both buttons and
  says why.
- Code keeps its spaces (review round 1, finding 2). Wrapping rebuilt
  every gap between words as one space, so `` `printf 'a  b'` `` lost a
  space. A code span's piece is now marked to keep its text: it joins
  the word it sits in whole, so it moves to the next line rather than
  break at its spaces, and is cut only when wider than a line.
- Attention text (`finishedItem` in `src/view.ts`): "read it in the
  console, where a on this [finished] item opens it with Acknowledge and
  Close the task; or in a terminal: callboard report show …, then
  callboard ack … or callboard close …".

Tests: `test/markdown.test.ts` (each construct, wrapping, styles and
their resets, code spans' spaces, the tree and its `safe` flag);
`test/console-page.test.ts` (the dialog from attention and from the
timeline, its header and rendered report, Acknowledge and Close sending
`ack` and `close` bound to the report, a refusal, a superseded and an
acknowledged report, a board refresh that acknowledges, supersedes,
follows, or closes the report under an open dialog, a cut report);
`test/board.test.ts` (the report view on the item and the rows, the
action text, and `staleReport`); `test/e2e-console.test.ts` (the
actions pass `--report=R<n>` to the CLI and refuse other flags);
`test/e2e-solo.test.ts` (`ack` and `close` refuse a report that is not
the task's, and `close --report R1` closes; `--raw` equals the piped output,
and `report show` in a 60-column tmux pane: rendered and wrapped without
a pager when it fits, through `$PAGER` with its style escapes when the
pane is eight lines tall, and the same lines without escapes under
`NO_COLOR`). Review round 3 found the styled case failing when the
developer's own `NO_COLOR` reached the fixture through the inherited
environment; the fixture now unsets it except in the `NO_COLOR` case.

## Outcome

Shipped on branch `readable-reports`, which merges this entry. Review
converged at round 5 (codex-reviewer, commit 9bff9e0), after findings in
rounds 1 and 3, all fixed.

Against the criteria:

1. The console dialog: met. `a` on a `[finished]` or `[no-go]` item, a
   click on an `R<n>` row in the timeline, and `a` on the timeline open
   it, with the header, the report rendered by `MD.render`, and
   Acknowledge, Close the task, and Cancel, bound to the report shown
   (`--report R<n>`). The item's action names the console first and the
   CLI second. `test/console-page.test.ts`, `test/board.test.ts`,
   `test/e2e-console.test.ts`.
2. `report show` in a terminal: met. Rendered and wrapped to the
   terminal's width, through `$PAGER` (else `less -R`) when taller than
   it; the source as before when piped or with `--raw`.
   `test/e2e-solo.test.ts` runs it in tmux panes, styled, paged, and with
   `NO_COLOR`.
3. One renderer in `src/core/`: met. `terminalLines` in
   `src/core/markdown.ts`, on `parseMarkdown`, which the console page also
   uses; no dependency. `test/markdown.test.ts`.
4. Tests and `npm run check`: met. The full check passed at 3faa22c's
   content (typecheck; 359 unit and 122 end-to-end tests; nothing left
   behind); the round-3 fix changed one test, and `test/e2e-solo.test.ts`
   passed 6 of 6 with and without `NO_COLOR`.

## Deferred or Reopen Items

- A task's pane (`a` on a finished task in the workstreams view) still
  puts `:ack` on the command line without showing the report; the brief
  named the attention item and the timeline only. Proposed to the
  developer as an idea (`callboard idea propose`, 2026-12-01).

## Appendix: Skills Invoked

- `engineering-journal` — opened, updated, and closed this entry.
- `review-exchange` — answered review rounds 1 and 3.
- `pr-guide` — drafted the PR body.
