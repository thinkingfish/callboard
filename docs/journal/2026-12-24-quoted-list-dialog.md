---
status: shipped
opened: 2026-12-24
updated: 2026-12-24
prs: [167]
beta_skills: [pr-guide]
---

# Read a quoted list, menu, or dialog text as text, not as a permission dialog

Callboard task `callboard.192`, from idea I293. Single-PR lifecycle: the
branch `quoted-list` merges it, as PR #167.

## Goal

A session whose screen showed a quoted numbered list (`  >   1. …`) read as
showing a dialog. Attention listed a false `[permission]` item, and every
handoff to the session was held, though its hooks said idle. Read the quote as
text without missing a real menu: a missed menu would let Callboard type into
it.

The first revision (36de8ac) fixed the quoted list alone. The author's own
summary of it then quoted a menu marker and a cancel footer, and Callboard took
that session for one showing a dialog (09:37 on 2026-12-24). The lead widened
the task: no text above an idle input box counts as a dialog.

## Decision Criteria

Written after the cause was known, before the fix. A screen with a quoted list
above an idle input box reads idle. Every numbered menu captured from or
recorded for Claude Code, Codex, and agy still reads as a dialog, also with a
quoted list above it.

## Scope

In: how `src/adapters/tmux.ts` finds a dialog on the screen. Out: the busy
markers, and the engine's order of hooks and screen.

## Evidence

The dialog patterns matched anywhere on the screen. Screens captured on
2026-12-24, in tmux, are the tests' fixtures (`test/fixtures/`):

- Claude Code 2.1.358 draws a quote in a reply with `▎`, which never matched,
  but shows one in a submitted prompt as `  > 1. …` (`claude-quoted-list.txt`).
- The author's reply at 09:37 (`claude-quoted-dialog.txt`). It was captured
  minutes later: its input box is the one drawn then, and the mode line is
  written without its interrupt hint.
- Claude Code's permission menu and question menu are indented by one and two
  spaces and end `esc to cancel` (`claude-permission.txt`,
  `claude-question.txt`).
- Codex 0.179.0, against a local server with scripted replies: it draws a quote
  as `  > 1. …` and a code block with no marks, so a quoted menu looks real
  (`codex-quoted-dialog.txt`). Its update and command menus start at column 0
  (`codex-update-menu.txt`, `codex-command.txt`).
- Codex draws a notes box, `› Add notes` with dim text between two rules, under
  a question's options (`codex-question-notes.txt`). It looks like an empty
  input box, but is indented by two spaces.

agy's dialogs were not captured again; their tests use the text recorded in
`docs/agent-harnesses.md`.

## Design and Implementation

All three harnesses draw a dialog in place of the input box. So the patterns
are matched from the input box down (`dialogPart`). The input box is the last
marked line, when it starts at column 0. Between two rules, as all three
harnesses draw it, its text is a draft and is skipped too. Without rules, a
numbered line may be a menu option, so the whole screen counts. It counts too
when the last marked line is indented, as Codex's notes box is.

Review round 2 found that 81d91f6 read a draft such as `2. revise the plan` as
a dialog, which raises a false `[permission]` item. The rules fixed that.

Round 4 found that skipping the box's text let a draft with a blank first line
read as idle, because `composerDraft` read only the marker's line. Claude Code
2.1.358 and Codex 0.179.0, given such a paste, both draw it that way. Main had
the same gap for a draft with no dialog text in it. `composerDraft` now returns
the first line that is not blank, up to the closing rule.

The menu pattern now takes the cursor on any option, not only the first. With
Codex's notes box open under its second option, the screen read as idle before.

Not done, from the report:

- No indentation before the marker: Claude Code's real menus are indented.
- A cancel footer: the Codex update menu has none.
- A second option nearby: a quoted list has one too.
- Trusting `idle_prompt` over the screen: not needed, and the screen is the
  only sign of a dialog no hook reports.

The first revision kept menus marked `❯` or `›` strict even above an input box,
for fear of the notes box. The capture replaced that with the column test.

## Outcome

Shipped in PR #167. Text quoted above an input box no longer reads as a dialog,
and every dialog captured or recorded here still does. A draft with a blank
first line, which main could take for an empty input box, now reads as unsent
text.

- The tests for quoted text, drafts, and the notes box failed before their
  changes and pass after them. The test of the real menus passed throughout.
- `callboard check` passed at 24e86d3: `npm run check` on a clean tree, in
  30m 18s. The review converged on that commit in round 6.

## Deferred or Reopen Items

- A numbered draft in an input box drawn without rules still reads as a menu
  option. No harness version checked here draws one.
- The busy markers still match anywhere on the screen, so a reply that quotes
  the interrupt hint reads as working.
- A harness that draws an input box at column 0 below a dialog would be read as
  idle. Recheck this when a harness updates.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: its rule to put a material limitation in the opening moved
  the assumption about where harnesses draw dialogs to the body's second
  paragraph.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging` — the cause, and the captures.
- `superpowers:test-driven-development` — the failing test first.
- `pr-guide` (beta) — the PR body.
- `receiving-code-review` (superpowers), `review-exchange` — review rounds 2 and 4.
- `engineering-journal` — this entry.
