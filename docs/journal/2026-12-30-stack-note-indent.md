---
status: shipped
opened: 2026-12-30
updated: 2026-12-30
prs: [225]
---

# Line up a stack's note with its tasks

Callboard task `callboard.257`. Single-PR lifecycle for the branch
`stack-foot`, which merges this entry.

## Goal

In the workstreams pane, the note under a stack, "merges from the bottom up",
started at the pane's left edge and read as a section divider. It should read
as a footnote to the tasks above it: start where their text starts, and sit
closer to the last task than to what follows the stack.

## Change

The note was a bare `div`; each task is a `.row`, whose number takes a `.k`
column measured in `ch`. The note is now a `.row` with an empty `.k`. Its
smaller font is set on the text alone: on the whole row it would shrink the
column's `ch` and the two would not line up.

The last task drops its bottom padding, so the note is nearer to it. The line
that joins the tasks leaves the note's row out, and still ends at the last
task. The note has no list-item role, as before, and its empty label has no
text to read out.

## Results

The test "a stack's note is laid out as its tasks are, so it starts where
their text starts" in `test/console-page.test.ts` failed before the change
with `a row, as each task is`, and passes after it.

Looked at in headless Chromium, with two stacks of two and a task alone, in
windows 1000 and 260 px wide. Both stacks measured the same:

| Window | Measure | Before | After |
| --- | --- | --- | --- |
| 1000 px | left edge of the tasks' text / of the note | 107.09 / 40.41 px | 107.09 / 107.09 px |
| 260 px | left edge of the tasks' text / of the note | 85.69 / 19 px | 85.69 / 85.69 px |
| both | gap above the note / below it | 9.8 / 7.9 px | 5.8 / 13.9 px |

In the narrow window the note wraps to two lines, the second under the first,
as the tasks' text does, and nothing runs past the window. The joining line
is drawn from the upper task only.

## Appendix: Skills Invoked

- `superpowers:test-driven-development` — the failing test before the change.
- `engineering-journal` — this entry.
