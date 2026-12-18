---
status: open
opened: 2026-12-18
updated: 2026-12-18
prs: []
---

# Solarized Light and Dark themes for the web console

Callboard task `callboard.178`, on the branch `solarized-themes`.
Single-PR lifecycle.

## Goal

Add Solarized Light and Solarized Dark to the web console alongside
today's dark palette, which stays the default. A theme is only a set of
values for the page's CSS variables. You pick one in the page, the browser
remembers it, and it is applied before the first paint.

## Decision Criteria

From the brief:

1. Every color in the style sheet is a theme variable, including the
   three that were written out before: the banner's tint, the diff's
   strike-through and the overlay's scrim.
2. Body text is at least 4.5:1 on its background.
3. There is a key and a command to pick a theme, both listed in the help.
   The choice is stored in `localStorage` and applied before the first
   paint.
4. The change stays page-only: the quick check, with no end-to-end file.

## Decisions

**The canonical Solarized values fail the contrast rule, so text roles
moved.** Light: base01 body text is 4.39:1 on base2, base1 secondary text
is about 2.2:1, and the accents are 2.6 to 4.3:1. Dark: base01 secondary
text is about 2.6:1, and red is 2.8:1 on base02. The reviewer pointed out
that the status bar, the selected tab, a focused pane's title and picked
table rows all draw text on `--sel`. So every text color has to clear
4.5:1 on `--bg`, `--pane`, `--well` and `--sel` alike, and the "labels may
be fainter" allowance covers nothing. The themes keep Solarized's
backgrounds and hues:

- Light: body text is base02 and secondary text a shade darker than
  base01. The accents keep their hue, darkened in lightness until each is
  4.6:1 on the darkest surface (`--sel`).
- Dark: panes are base03 on a darker page, and `--sel` is base02. Body
  text is base2 and secondary text base1. No Solarized tone is legible as
  secondary text on base02 panes (base0 is 4.1:1 there), which is why the
  panes are base03. Blue, green and yellow are lifted slightly and red
  more, to a salmon close to the default theme's.

Today's dark palette is unchanged. Its one shortfall, `--dim` on `--sel`
at 3.97:1, is an exception the test names, not a fix in this change.

**One script, moved into the head.** Applying the theme before the first
paint needs script in the head. A second script would need the CSP nonce,
which the server puts only on the first `<script>`, and changing that
would take the change outside page-only scope. So, at the reviewer's
suggestion, the page's one script moves into `<head>` ahead of the
styles. It sets `data-theme` on `<html>` synchronously, and everything
that touches the document's elements runs in `init` on
`DOMContentLoaded`. Only a handful of top-level statements touched
elements. The page-test harness now runs the script with no elements
until it fires `DOMContentLoaded`, so any early access fails every test.

**Per-browser, not the OS setting or a `callboard pref`.** The brief makes
dark the default, only the page reads the choice, and a phone and a laptop
may want different themes.

## Verification

- `test/console-page.test.ts`:
  - The script is in the head, before the styles, and touches nothing
    until the document is parsed.
  - The stored theme is on `<html>` before that point.
  - `:theme`, `T`, completion, persistence and blocked storage all work.
  - The help lists `T` and `:theme`.
  - No color literal appears outside the theme blocks, and every theme
    sets the same variables.
  - The unrounded contrast of every text color on every surface is at
    least 4.5:1.
- Headless Chromium: `test/layout.chromium.ts` passes. A screenshot
  script confirmed the theme was already on `<html>` when `<body>` first
  appeared, in all three themes, with no page errors.
