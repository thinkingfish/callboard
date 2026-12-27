---
status: shipped
opened: 2026-12-26
updated: 2026-12-27
prs: [174]
---

# Read a quoted working line as text, not as a session at work

Callboard task `callboard.199`, from idea I345, which `callboard.192` (PR #167)
left out. Single-PR lifecycle: the branch `quoted-working` merges it.

## Goal

A session whose reply quoted "esc to interrupt" read as working while the text
was on screen, so Callboard held handoffs to it and did not list it as idle.
Read the quote as text. The worse mistake is the other one, typing into a
session at work, so an ambiguous screen keeps reading as working.

## Decision Criteria

Written after the captures, before the fix. An idle screen of each harness
whose reply quotes the hint and the spinner line reads idle. Every captured
screen of a harness at work that main reads as working still does.

## Scope

In: the working check of `screenLooksIdle` in `src/adapters/tmux.ts`. Out: the
dialog patterns, and windows too narrow to show the hint.

## Evidence

Captured on 2026-12-26 in tmux. Claude Code 2.1.358 and Codex 0.179.0 ran
against a local server with scripted replies; agy 1.6.4 ran on its account,
with two harmless prompts. The fixtures are `test/fixtures/*-working.txt`.

- Claude Code shows `esc to interrupt` in the mode line below the input box.
  Its spinner line above the box has no hint. With a draft in the box, the hint
  is gone.
- Codex draws `• Working (5s • esc to interrupt)` at column 0 above the box.
  A background terminal adds text after it, and queued messages go between it
  and the box. Without a network the line says `Reconnecting...`.
- agy draws its spinner at column 0 above the box, with a tip below it.
- All three indent what a reply or a prompt quotes, code blocks too.
- agy 1.6.4 puts a timer on the line (`⣟ Running command... 2s`). Main's
  pattern wanted the line to end in dots, so main read agy running a command
  as idle. Only the check that the screen holds still for 800 ms stood between
  that and typing into it.

## Design and Implementation

The dialog check's part of the screen, from the input box down, does not fit
alone: Codex and agy draw their line above the box. So there are two checks:

- The hint, anywhere from the input box down (`belowTranscript`, which was
  `dialogPart`).
- A working line on the whole screen, only at column 0: the hint in
  parentheses, or a braille spinner and its phase, whatever follows.

Rejected: only looking at the lines next to the box. Queued messages, tips,
and checklists go between, and a new kind would make a working session read as
idle.

A dialog below such a quote now reads as a dialog too, where the harness's
dialog takes the place of an input box (agy's command dialog, captured).

## Outcome

Shipped in PR #174, which merges the branch `quoted-working`. Both criteria
hold on the captured screens: each harness's idle screen that quotes the hint
and the spinner line reads idle, and each working screen still reads working.
agy running a command, which main read as idle, now reads working too.

`npm run check` passed on `5efa754` with a clean tree, and the review converged
on that commit in round 1 with no findings. The tests read captured screens;
no run of the changed check against a live harness is recorded.

## Deferred or Reopen Items

- A reply whose first line has the hint in parentheses (`● It shows Working
  (esc to interrupt)`) has the harness's own marker at column 0, and still
  reads as working.
- In a window under about 33 columns, Codex cuts the hint, as Claude Code did
  at 30, and the session reads as idle, as on main. Callboard starts windows at
  200 columns. Proposed as an idea.
- Recheck column 0 and the indentation when a harness updates.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging` — the cause, and the captures.
- `superpowers:test-driven-development` — the failing tests first.
- `engineering-journal` — closing this entry.

A second session closed the entry, so this list may be incomplete.
