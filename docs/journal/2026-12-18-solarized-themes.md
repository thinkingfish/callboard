---
status: shipped
opened: 2026-12-18
updated: 2026-12-18
prs: [152]
beta_skills: [pr-guide]
---

# Solarized Light and Dark themes for the web console

Callboard task `callboard.178`. Single-PR lifecycle: the branch
`solarized-themes` merges it, as PR #152.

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

## Outcome

Shipped in PR #152 on the branch `solarized-themes`, reviewed commit
0d64582. All four decision criteria hold:

1. The theme blocks are the only place colors are written. A test fails
   on a color literal anywhere else.
2. Every text color in both Solarized themes is at least 4.5:1, unrounded,
   on every surface it is drawn on, `--sel` included. The lowest pair is
   4.601:1 in each theme. The default palette is unchanged, and its one
   existing shortfall (`--dim` on `--sel`, 3.97:1) is the only exception the
   test names.
3. `T` and `:theme` are in the help. The choice is kept in
   `localStorage` (`callboard.theme`) and set on `<html>` before `<body>`
   exists (observed in headless Chromium).
4. The diff touches only `src/console.html`, `test/console-page.test.ts`
   and this entry. The scope rule gave the quick check with no end-to-end
   file, which passed on 0d64582 on a clean tree, as recorded by
   `callboard check --quick`.

The reviewer, `codex-reviewer`, raised two findings on the plan in round 1:
`--sel` contrast and the second script. Both were fixed, and the review
converged in round 3 on 0d64582.

## Deferred or Reopen Items

- The default palette's `--dim` on `--sel` (3.97:1) stays as it is. It
  would need its own change if the default palette is ever brought up to
  the same rule.
- Following the OS's light or dark setting (`:theme auto`) was left out.
  Add it if the developer asks.
- Checked in headless Chromium only, with synthetic boards. Not checked in
  other browsers.

## Skill Feedback

### pr-guide (beta)

- **Friction:** the developer prefers PR bodies under about 400 words,
  and the guide says not to impose a fixed word count. The first draft
  came to 544 words. I trimmed it to 450 by cutting the explanation that
  repeated the journal and keeping the decisions and the place to check.
- **Confirmation:** "Direct review attention" put the script's move into
  `<head>` near the opening as the part most worth checking, with
  commit-pinned line references. That is the change with the widest reach
  in the diff.

## Appendix: Skills Invoked

- `pr-guide` (beta): drafted the PR body.
- `engineering-journal`: closed this entry.
