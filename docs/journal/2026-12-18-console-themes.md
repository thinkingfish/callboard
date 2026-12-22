---
status: shipped
opened: 2026-12-18
updated: 2026-12-22
prs: [157]
beta_skills: [sharable-artifact]
---

# Explain how to change and remember the console theme

Callboard task `callboard.179` on `console-themes`.

## Goal

Help a developer choose a readable theme, restore the default dark
theme, and understand why a choice might disappear on reload.

## Decisions and evidence

The illustration in `docs/design.html` shows INSERT. The caption gives
Esc first because the session input takes keystrokes until it loses
focus (`callboard@099b646:src/console.html:5408`). Leaving the text box
ends Insert mode (`callboard@099b646:src/console.html:499`). The caption
distinguishes that from releasing the session
(`callboard@099b646:src/console.html:6099`).

The example in *Modes and levels* starts with a named theme so it works
whatever the browser remembered. The command and uppercase T follow
`callboard@099b646:src/console.html:48` and
`callboard@099b646:src/console.html:5345`. Enter clears Command mode and
runs the theme command (`callboard@099b646:src/console.html:5283`).
The statusline then shows NORMAL (`callboard@099b646:src/console.html:2772`).
The command line displays the answer at
`callboard@099b646:src/console.html:2836`. Tab completes names at
`callboard@099b646:src/console.html:4995` and
`callboard@099b646:src/console.html:5291`. Both controls appear in help at
`callboard@099b646:src/console.html:6101` and
`callboard@099b646:src/console.html:6133`.

Startup and storage handling are at
`callboard@099b646:src/console.html:25` and
`callboard@099b646:src/console.html:36`. Layout uses a separate key
at `callboard@099b646:src/console.html:91`. The startup, cycle, and help
tests start at `callboard@099b646:test/console-page.test.ts:4883`,
`callboard@099b646:test/console-page.test.ts:4896` and
`callboard@099b646:test/console-page.test.ts:4933`.

## Outcome

PR #157 brings the documentation changes into main from `console-themes`.
The caption identifies dark as the default and points to uppercase `T`.
The reference shows how to choose a theme, restore dark, and tell when
the browser will remember the choice across reloads.

## Verification

The console page tests for themes passed. From Solarized Light, two
presses of T select Solarized Dark and then dark.

## Skill Feedback

### sharable-artifact (beta)

The caption fit in Chromium at 375 and 1280 pixels in both page themes.
The existing figure stayed unchanged. This journal keeps the source
citations so the caption can focus on the keys to press.

## Appendix: Skills Invoked

- `technical-prose` — walk through the example from any starting theme.
- `sharable-artifact` (beta) — check the caption alongside the figure.
- `review-exchange` — address the editor’s reader trial findings.
- `engineering-journal` — record the sources and checks for both pages.
