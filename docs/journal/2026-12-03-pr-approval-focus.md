---
status: shipped
opened: 2026-12-03
updated: 2026-12-03
prs: [65]
beta_skills: [sharable-artifact]
---

# Keyboard review of a proposed PR body

## Goal and scope

Correct “Questions answered in a dialog” in the design notes for developers
reviewing a PR body from Attention. This single-PR documentation change follows
[the approval dialog change](2026-12-02-briefing-above-body.md).

## Decision criteria

A reviewer can find the first reading position and the key to edit in either
opening state. A reviewer who starts early can tell what happens to their draft
when the briefing arrives.

## Evidence

- Opening focus, scrolling and the edit key are covered at
  `callboard@bacb8c3:test/console-page.test.ts:2785`. The briefing's scroll
  rules are at `callboard@bacb8c3:src/console.html:209` and line 215.
- The fallback explanation, skipped status and late briefing are covered at
  `callboard@bacb8c3:test/console-page.test.ts:2836`.
- Draft continuity follows from the implementation. The dialog creates the
  body editor at `callboard@bacb8c3:src/console.html:2678`. The board update
  at `callboard@bacb8c3:src/console.html:4573` calls the refresh handler at
  line 2739. It redraws the advisor content in place. Focus is set when the
  dialog opens at line 2749.
- The production status text comes from `callboard@bacb8c3:src/advisor.ts:1966`.
  The skipped example in the test uses different wording.
- Esc moves focus from the body to the dialog at
  `callboard@bacb8c3:src/console.html:2898`. The briefing is a tab stop at
  line 2696, and the editor retains its cursor when refocused at line 670.
- In headless Chromium, the author opened the pinned console with a test board,
  typed in the PR body, and applied a board update carrying a long briefing.
  The text, cursor position, and focused text box survived the update. Esc
  then Tab reached the briefing. The up and down arrows and both Page keys
  scrolled it. Pressing `i` returned to the same text and cursor position.

## Outcome

The `pr-approval-focus` branch merges the revised design entry. It explains
where keyboard review starts with or without a briefing and how to read a
briefing that arrives mid-edit, then resume typing at the same cursor.
Editorial review converged in round 5 at `78fee74`. On that revision,
`npm run check` passed all 694 tests.

## Skill feedback

### sharable-artifact (beta)

The page already has a section for the console. Revising one list entry kept
its navigation intact. Pinned source references fit in the journal alongside
the evidence for the editing claim.

## Appendix: Skills Invoked

- `technical-prose` for the keyboard instructions.
- `sharable-artifact` (beta) for the existing HTML entry.
- `engineering-journal` for this record.
- `review-exchange` for the editorial findings and their dispositions.
