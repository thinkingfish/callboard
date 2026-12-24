---
status: open
opened: 2026-12-24
updated: 2026-12-24
---

# Read a quoted numbered list as text, not as a permission dialog

Callboard task `callboard.192`, from idea I293. Single-PR lifecycle: the
branch `quoted-list` merges it.

## Goal

A session whose screen showed a quoted numbered list (`  >   1. …`) read as
showing a dialog. Attention listed a false `[permission]` item, and every
handoff to the session was held, though its hooks said idle. Read the quote as
text without missing a real menu: a missed menu would let Callboard type into
it.

## Decision Criteria

Written after the cause was known, before the fix. A screen with a quoted list
above an idle input box reads idle. Every numbered menu captured from or
recorded for Claude Code, Codex, and agy still reads as a dialog, also with a
quoted list above it.

## Scope

In: the numbered-menu pattern in `src/adapters/tmux.ts`. Out: the dialogs known
by their words, and the engine's order of hooks and screen.

## Evidence

The pattern `/^\s*[❯›>]\s*1\.\s/m` matched any such line on the screen. Screens
captured on 2026-12-24, in tmux:

- Claude Code 2.1.358 draws a quote in a reply with `▎`, which never matched.
  It still shows a quote in a submitted prompt as `  > 1. …`, so the bug
  remained (`test/fixtures/claude-quoted-list.txt`).
- Its permission menu is ` ❯ 1. Yes`, with the footer `esc to cancel` in lower
  case (`test/fixtures/claude-permission.txt`). Its exit confirmation, captured
  earlier from 2.1.332, indents `❯ 1.` by two spaces.
- Codex 0.179.0's update menu is `› 1. Update now …` with the footer `enter
  continue · esc skip` (`test/fixtures/codex-update-menu.txt`). Only the
  numbered-menu pattern recognizes it.
- agy marks its menus with `>` (`docs/agent-harnesses.md`), and draws them in
  place of its input box.

Codex's and agy's command dialogs were not captured again; their tests use the
text already recorded in this repository. How Codex and agy draw a quote was
not observed either.

## Design and Implementation

`❯ 1.` and `› 1.` are a dialog wherever they are, as before. `> 1.` is a dialog
only when no input box is below it (`plainMenu`). `composerDraft` and
`plainMenu` find the input box with the same function.

The report's other proposals:

- No indentation before the marker: real menus are indented.
- A cancel footer: the Codex update menu has none.
- A second option nearby: a quoted list has one too.
- Trusting `idle_prompt` over the screen: not needed for this case, and the
  screen is the only sign of a dialog no hook reports.

`❯ 1.` and `› 1.` stay strict even above an input box, because Codex may draw a
notes box, itself marked `›`, under a question's options. That Codex layout was
not captured. The cost is that a menu copied into a reply still reads as a
dialog.

## Outcome

Open until the PR merges. The new test failed before the fix with `harness
shows a dialog or permission prompt` and passes after it; the test of the real
menus passed before and after.

## Deferred or Reopen Items

- A reply that quotes a dialog's words, such as "Do you want to proceed?" or
  "Esc to cancel", or a copied `❯ 1.` menu, still reads as a dialog. Proposed
  as an idea.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging` — the cause, and the captures.
- `superpowers:test-driven-development` — the failing test first.
- `engineering-journal` — this entry.
