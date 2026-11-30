---
status: shipped
opened: 2026-11-29
updated: 2026-11-29
prs: [22]
---

# Console panes in a grid, folded quiet workstreams, and one URL across restarts

## Goal

Lay out the web console's panes so each stays readable: inside a
comfortable range of widths and above a minimum height, as a grid when
side-by-side columns get too narrow or too wide. This is Callboard task
`callboard.17`, requested by the developer on 2026-11-29. The same day the
developer added two items to it: fold workstreams with no open task in the
workstreams view, and keep the console's URL across restarts, after an
open tab kept showing a `[ready]` item that had already cleared because
its event stream was refused with the old token.

Mode: single-PR. The entry opens and closes in the implementation PR.

After the first submission the developer reported a bug for this task:
zooming out after answering a question in the attention view did not
work. In the attention view `-` and Backspace only said "attention has one
level", and the conversation pane #17 puts in a question's place after an
answer went away only when the developer left the view or the task's
stage changed, so nothing led back to the list, and `-` did not even turn
off `o`.

## Decision Criteria

From the task brief, written before the work (kept outside the repository;
summarized here). The change ships when:

- at a laptop size three panes sit side by side, six form a 3×2 grid,
  thirteen attention items form a scrolling grid with no column narrower
  than `minCol` (60), and one pane on a wide screen is capped at `maxCol`
  (120), or fills the space with `:layout columns`;
- the layout is a pure function in `src/core/layout.ts`, with unit tests at
  1440×900, 4K, and phone width for 1, 2, 3, 4, 6, 9, and 13 panes;
- a page test shows `:layout` and `=` changing the grid;
- a page test shows a quiet initiative folded, `zo` opening it, and a new
  task unfolding it, and the layout counts the fold as one pane;
- a test shows a restart keeping the token, and one shows a refused stream
  putting up the banner;
- `npm run check` passes with no new dependency.

An optional Chromium check outside the suite measures real pane rectangles
at two window sizes.

## Scope

In: `src/core/layout.ts`; the CSS grid in `src/console.html`; `:layout
auto|columns|rows|grid`, `=`, `j`/`k`; the layout in the status line;
folding (`zo`, `zc`, `za`, `zR`, `zM`, `:fold`, `:unfold`) and the board's
`quiet`, `closed`, `last`, and `lastAgo` per stream; the token and port in
`<home>/console.json` and `--new-token`; the connection banner; the tmux
pane's width in `SessionInfo` and `/api/screen`.

Out: the tmux-pane board itself, which will call `layoutPanes`; manual
resizing of single panes (so `=` equalizes per-kind widths, not sizes the
developer set).

## Evidence

- `test/layout.test.ts` (12 tests). Window sizes become characters of the
  13px font (7.83 by 18.85 px) less the page's chrome: laptop 1440×900 is
  181×40, 4K 3840×2160 is 488×107, a 390×844 phone 47×37. Laptop: 1 pane
  `one pane` at width 120, 2 and 3 `columns`, 4 `grid 2×2`, 6 `grid 3×2`,
  9 `grid 3×3` and 13 `grid 3×5` scrolling with 16-line rows, no column
  under 60, the thirteenth pane across the full width. 4K: one pane 120
  wide, three `columns 3` at 360 (not 3×162), up to six in columns, nine
  `grid 5×2`, thirteen `grid 7×2` without scrolling. Phone: one column the
  screen's width at every count, scrolling from two panes. Sessions: two
  200-column mirrors and the thread fit in one row on 4K; 230-column ones
  push the thread to a full-width second row; on a laptop each mirror gets
  a row; `equal` gives `columns 3`. A scrollbar of 2 cells turns thirteen
  panes on a laptop into `grid 2×7`. The function's source runs alone in a
  VM with the same result.
- `test/console-page.test.ts`, four new tests: six items as `grid 3×2`,
  `j`/`k` between rows, `:layout columns` (sideways scrolling, 6 tracks no
  narrower than 60 characters), `rows`, an invalid rule (`E475`), sessions
  as `rows 3` then `columns 3` after `=`, 80-column terminals as `grid
  2×2`, one pane capped and then filling with `columns`, the choice in
  `localStorage` and read by a second page, and the page working with
  storage blocked; thirteen items scrolling with 301.6 px rows; folding
  (fold pane last and counted as one pane, `zo`, `zc`, a busy workstream
  refusing to fold, `zM`, `zR`, `za`, `:fold`, `:unfold`, `:fold all`, a
  new task and an attention item each unfolding a workstream); the banner
  on a refused stream (token check returns 403), the board dimmed, a retry
  that clears it on open, and the reconnecting text when the stream drops.
- `test/layout.test.ts`, after review round 1: the session-plus-thread
  pair on 4K (area 325, mirror at least 205, thread at most 120), two
  mirrors and a thread on 4K, and a sweep of 7 widths × 6 mixes × 3
  rules in which no pane is under its minimum and every row fills the
  width.
- `test/console-page.test.ts`, for the zoom-out bug: after an answer the
  conversation spans its row with both other items still placed, and `k`
  and `j` move between them; with `o` on, `-` turns it off and keeps the
  conversation; `-` then closes it and focuses the item after the
  answered question, which stays an item until the next board; `-` on an
  item says there is nothing to zoom out of; once the board has the
  answer, Backspace closes the conversation and focuses the item that took
  its place; a conversation last in the list leaves focus on the last
  item.
- `test/board.test.ts`, one new test: an initiative whose only task is
  closed is `quiet`, with `closed` 1 and `last` the close time; one with
  an open task is not; a new task makes the quiet one busy and its last
  activity.
- `test/e2e-console.test.ts`, one new test: a restarted console serves
  the same port and token; `console.json` is mode 0600; a console with
  `--client acme` takes its own port and the same token; `--new-token`
  keeps the port, changes the token, and refuses the old one with 403.
- `node test/layout.chromium.ts /usr/bin/chromium-browser` (measured
  2026-11-29, headless Chromium, real rectangles). Laptop: three panes
  60.5 characters each in one row; six as 3×2; thirteen as `grid 2×7` at
  89.8, scrolling 2117 px in a 761 px area; one pane 120. 4K: one pane
  120, or 488.3 with `columns`; three at 119.9 each; thirteen as `grid
  7×2` at 69.7 and 81.3, no scrolling. Its first run found thirteen
  laptop panes at 59.8 characters: the vertical scrollbar (15 px) came out
  of the width after the layout chose three columns. `layoutPanes` now
  takes the scrollbar's width and lays out again in what is left when the
  area scrolls down.

## Design and Implementation

- **The rule.** For each count of column tracks, panes span enough tracks
  for their minimum width, packed in order into rows. The console takes
  the fewest rows, then the fewest tracks. Finer tracks than panes let a
  mix of widths share a row (a 204-character mirror and two items in 330
  characters). Then the width the panes take is fixed: the area, or, when
  no row's maxima add up to it, the widest row's maxima, centred. Each
  pane gets its minimum; what is left goes to panes below their maximum,
  in proportion to their room, and after that equally, so a short row
  stretches across the width. The tracks are the fewest that give every
  pane its width to within a cell and never under its minimum (a track
  per cell always does). Rows share the height at 16 lines or more;
  otherwise each gets 16 and the area scrolls.
- **Review round 1 (P2).** The first version chose spans at the full
  width and then capped the area, shrinking every track alike: a
  205-column session beside its thread on 4K came out 162.5 and 162.5,
  wrapping the mirror and widening the thread past 120. Fixed by sharing
  the widths out at the capped width, as above: 205.3 and 119.7, over 19
  tracks.
- **Rules.** `columns` keeps the old side-by-side arrangement, filling the
  width; past six 60-character columns on a laptop it scrolls sideways
  instead of going narrower. `rows` stacks panes, capped at 120. `grid`
  is auto with at most ⌈√n⌉ panes in a row. `=` toggles equal sizes, which
  ignore session and document widths. There was no manual pane resizing
  to undo, so this is what equalizing means here.
- **Sharing the function with the page.** The page has no build step and
  cannot import TypeScript. `pageSource()` in `src/console.ts` puts
  `layoutPanes.toString()` into the page's script at a marker: Node runs
  `.ts` files with the types stripped, so the function's source is plain
  JavaScript. The function keeps every helper and default inside itself.
  `module.stripTypeScriptTypes` would also work but prints an experimental
  warning in Node 22.
- **Session widths.** A mirrored session asks for its terminal's width plus
  5 for the pane's padding and the screen's border. The tmux adapter now
  reads `#{pane_width}` with the facts it already reads, and `/api/screen`
  returns it as `cols`. Until the first screen arrives the page uses
  `SESSION_COLS` (200), the width Callboard starts tmux at, put in by the
  server beside the function.
- **Measuring.** The page measures `0` × 100 in its font for the character
  width, the computed line height, and a scrollbar's width, and sets the
  grid in pixels from the layout. The page's side padding went from 16 to
  8 px, so a 1440-pixel window holds 181 characters and three columns of
  60 (with 16 px it held 179.6).
- **Kinds.** The brief names five kinds; task panes at the tasks level got
  a sixth, `task`. The fold pane is a `stream`.
- **Folds.** The board marks a stream `quiet` when it has no open task and
  no attention item for any of its tasks, open or closed. The page folds
  quiet streams unless the viewer opened them. An opened one is forgotten
  once it is busy, so it folds again the next time it is quiet. `zc`
  refuses a busy workstream. `zo` on the fold opens every workstream in
  it; `:unfold NAME` opens one.
- **One URL.** `console.json` holds the token and a port per `--client`
  key (`*` for all). A start reuses both; when the remembered port is
  taken it takes any free one. The state is written after the server
  listens, through a temporary file and a rename, with mode 0600.
- **Zooming out of attention.** `-` and Backspace there turn off `o`
  first; otherwise, on a conversation pane, they drop the conversation and
  focus the item that follows it, or the last one. Until the next board
  the answered question is still an item in the conversation's place, so
  focus skips it. On any other pane they say there is nothing to zoom out
  of. Esc in the conversation's input box still only leaves the box.
- **Banner.** An `EventSource` that loses the server retries by itself;
  the page shows the banner while it does. A refused stream closes it, so
  the page asks `/api/board` for the status: 403 means the token changed
  (`--new-token`), and the page says so. It tries the stream again every
  10 s after a refusal and 2 s otherwise.

## Outcome

Shipped on branch `pane-geometry`, which merges it, rebased onto `main` at
`ca98dc6` (#18). Opened as #22 (`pane-geometry` into `main`). Agent review converged at round 4 on `bde77f7`. Rounds
1 and 2 raised one finding, the same P2 both times: capping the grid's
width shrank every track alike, so a 205-column session beside its
thread on 4K came out 162.5 wide. It was fixed in `298f3b7`. The
developer's zoom-out bug in the attention view was fixed in `bde08b3`,
and round 2 found nothing more in it.

Every decision criterion holds:

- In headless Chromium on a laptop (1440×900), three panes sit side by
  side at 60.5 characters each and six form a 3×2 grid. Thirteen form a
  scrolling 2×7 grid at 89.8 characters, none under 60. One pane on 4K
  is 120 wide, or 488.3 with `:layout columns`.
- `src/core/layout.ts` is pure. Its unit tests cover the laptop, 4K, and
  phone sizes for 1, 2, 3, 4, 6, 9, and 13 panes.
- Page tests cover `:layout` and `=` changing the grid. They also cover
  folding (a quiet initiative folded, `zo`, a new task unfolding it, the
  fold counted as one pane) and the banner on a refused stream.
- An end-to-end test covers a restart keeping the token.
- `npm run check` passes on `298f3b7`, with no new dependency: 134 unit
  and 77 end-to-end tests (measured 2026-11-29).

One full run on `bde08b3` failed once, with `database is locked` in
`e2e-converged.test.ts`'s notify test, which this change does not touch.
That file passed twice alone, and the next full run passed.

## Derived Documents

- `docs/design-m1.md`: "The web console" gains "Pane geometry", "Quiet
  workstreams fold", and "One URL across restarts"; the keys paragraph and
  the security paragraph follow.
- `docs/design.html`: the console section's lead and its bullets on the
  grid, folds, the token, and restarts.

## Deferred or Reopen Items

- The starting values (60, 120, 16, session width + 5, documents 100) are
  to be tuned in use. On a laptop the session level now stacks the author,
  the reviewer, and the thread in 16-line rows, because a 200-column
  mirror does not fit beside anything in 181 characters; `=` restores
  three columns.
- The tmux-pane board, which will call `layoutPanes` with the terminal's
  size and no scrollbar.

## Appendix: Skills Invoked

- `engineering-journal` — this entry and its index row.
