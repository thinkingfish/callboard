---
status: shipped
opened: 2026-12-02
updated: 2026-12-02
prs: [61]
---

# The briefing above the PR body in the approval dialog

## Goal

Show the advisor's briefing above the PR body in the console's PR-body
approval dialog, not in a column beside it. The developer, 2026-12-02: "in
PR action, show me the brief above the PR, not next to it." This is
Callboard task `callboard.69`.

## Decision Criteria

Written as the work started, from the brief:

1. With a briefing, the dialog shows its heading and the rendered briefing
   first, full width, in a box with a capped height that scrolls on its own
   and takes keyboard focus.
2. Below it, the PR body, with the advisor's hold line and the ask panel
   beside it (below it under 1000px); the panel keeps its five-line box.
3. Without a briefing, the dialog keeps today's two columns, minus the
   briefing.
4. No other dialog that uses `beside` changes.

## Scope

`openDialog` in `src/console.html`, its CSS, the help text and the
attention pane's action line for a PR-body item, and the console page
tests (`test/console-page.test.ts`).

## Design and Implementation

The briefing's heading and box sit in a `briefing-top` block placed before
the `beside` grid, so it spans the dialog. Its box is the existing
`.report` (focusable, scrolls), capped at 35vh in this dialog instead of
60vh, so the body stays in reach under a long briefing. The ask panel and
the hold line stay in the right column.

Without a briefing, `briefing-top` is hidden, and one dim line in the
right column, above the panel, says why there is none: the briefing's
status line (being written, skipped, cannot start), or that the advisor
briefs a pair task once its review converges. Before, that reason filled
the briefing box.

With a briefing, the dialog opens with the focus on the briefing's box
and the overlay scrolled to its top. Review round 1 found that focusing
the body preview, as the dialog did before, made Chromium scroll the
overlay down to the preview, past the briefing's start (reviewer's
measurement: 172 px at 1200 × 800 with a long briefing and body). The
dialog's keys still work from the briefing (`i` edits the body). Without
a briefing, the body preview takes the focus, as before.

The briefing redraw on each board refresh read the task as it was when the
dialog opened, so a briefing written while the dialog was open never
showed. The redraw now reads the board's current task.

## Evidence

- `test/console-page.test.ts`: the PR-body dialog test checks that the
  briefing block is a sibling before the `beside` grid, that its box is
  focusable, that the body is in the left column and the ask panel in the
  right, and that the dialog opens at the top with the focus on the
  briefing, from which `i` edits the body. A new test opens the dialog without a briefing, checks that
  nothing shows above the body, the reason shows beside it, and the body
  preview has the focus, then
  refreshes the board with a skipped briefing and with a written one.
- `npm run check` passed on 2026-12-02 (measured by the author): exit 0,
  461 + 146 + 1 tests, none failed.

## Outcome

Shipped: branch `briefing-above-body` merges it. All four decision
criteria are met. Review converged at round 3 on d3fcf53 with no findings
and no open questions. Round 1 found that the dialog opened scrolled past
the briefing's start, fixed in d3fcf53 (see Design and Implementation).
The reviewer checked the fix in Chromium at 1200 × 800 with a
100-paragraph briefing and body: the overlay opened at scrollTop 0, with
the briefing's heading and first lines in view and its box focused
(measured by the reviewer, round 3). Browser checks covered Chromium at
that one viewport size.

## Derived Documents

None. The console's help text (`b` row) now says the briefing shows above
the body.

## Deferred or Reopen Items

None.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
