---
status: shipped
opened: 2026-12-03
updated: 2026-12-03
prs: [76]
beta_skills: [pr-guide]
---

# Group attention by what it asks of you, and give its panes room

## Goal

The developer, 2026-12-03: "panes on the attention tab look crammed when
there are a lot of decisions to be made. a bit more space (especially
vertical buffer) would be nice." Later that day: "I think it's probably
helpful to group the attention tab content by nature of the question (PR
body? decision? signal anomaly?)"

Callboard task `callboard.85`. Lifecycle mode: single-PR.

## Scope

- The console's attention view: real space between panes and inside them,
  a taller shortest pane so a long list scrolls, and section headings.
- `callboard attention` groups the same way.
- The other views keep their density.

## Design and Implementation

### Sections

`src/core/attention.ts` holds the sections, in order, and
`attentionSection(kind, prBody)`. `attention()` and `idleTurns()`
(`src/view.ts`) set each item's `section`; the board carries it, and the
page gets `ATTENTION_SECTIONS` put in beside `layoutPanes` and `VIEWS`.
Within a section, attention's own order is kept (its rank, then oldest
first); idle turns come after the other items of their section.

Which kind went where:

| Section | Kinds |
| --- | --- |
| PR bodies to approve | `decision` whose question has kind `pr-body`, `pr-body-edited` |
| Questions for you | other `decision`, `derive`, `hold-*` (no verdict, round cap, missing role), `behavior-change`, `skills`, `docs-scope`, `permission`, `private-name`, `pr-review`, `pr-closed`, and any kind not named |
| Finished work to read | `converged`, `finished`, `no-go`, `merged` |
| Something looks wrong | `watcher`, `stopped`, `idle`, `signal-rejected`, `launch-*`, `profile`, `handoff-*`, `advisor-waiting`, `advisor-full`, `session-ended`, `submission-warning`, `round-changed`, `close-left`, `memory`, `waiting: memory`, `pr-watch`, `writer-failed`, `writer-repo`, `writer-waiting`, `publish` |
| Housekeeping | `cleanup`, `typed`, `relay`, `ready`, `parked` |

Judgment calls: `pr-review` and `pr-closed` ask the developer to decide
what happens next, so they are questions. `round-changed` says what the
next agent reads may differ from what was seen, so it looks wrong. `relay`,
`typed`, `ready`, and `parked` are routine steps of delivery, a hold, the
queue, and parking, so they are housekeeping. Two kinds arrived from main after review
(#71): `publish`, Callboard failing to push or open a PR, looks wrong;
`pr-body-edited`, a PR body edited on GitHub, asks which body stands
(`callboard pr restore` or `pr keep`), so it goes with the PR bodies. A new kind lands under
questions until placed; `test/attention-sections.test.ts` scans `src/` for
the kinds attention makes and fails on one it does not place.

### Layout

`layoutPanes` (`src/core/layout.ts`) takes an optional `group` per pane: a
group starts a new row, and a group's short row keeps its panes as wide as
a full row's instead of stretching them across, so every section's panes
line up. Without groups nothing changes. The page puts a heading row in
the grid above each section's first row ("PR BODIES TO APPROVE (2)"), takes
two lines per heading from the height the layout gets, and asks for 18
lines at the shortest instead of 16. Under `:layout columns` each section
is a row of columns, so those rows keep the minimum too, and scroll down
as well as sideways when a section is also too wide (`scroll: 'both'`).

### Spacing

`.panes.spaced`, on the attention view only: no 1px rule between panes; a
6px margin on each pane (12px between neighbours, 4px on a phone), with its
own border; 12px by 14px padding in the body, 6px between its lines, 12px
around its separators. The margin sits inside each grid cell, so the
layout's widths stand: a laptop (1440 px) keeps three panes across, each
cell about 60 characters, the pane's text about 58. The console has one
dark theme; the change uses only its color variables.

### Keys

`}` and `{` go to the first item of the next or previous section. `j` and
`k` move across sections as across rows; moving onto a section's first row
brings its heading into view too. `o` shows one pane without a heading.

## Evidence

- `node test/layout.chromium.ts`: every check passes, with pane widths
  measured including their margin and the items under their section's
  heading, which each check asserts (laptop: three across at 60.4, six as
  3×2; 4K: thirteen fit without scrolling).
- Screenshots in headless Chromium of thirteen items in four sections at
  1440×900, 390×844, and 3840×2160, read by eye: headings, gaps, the
  focused pane brought into view, one column on a phone.
- `npm run check` at f9cd572: typecheck clean; 178 of 178 end-to-end
  tests pass; 530 of 531 unit tests pass. The failure was
  `test/runner.test.ts` "two runs started at once on an idle machine both
  run", where one run waited 0.5 s behind the other: an admission timing
  race in a file this branch does not change. Rerun alone, it passes 15
  of 15.
- Review: codex-reviewer converged in round 3 at f9cd572. Round 1 found
  three defects, fixed in f9cd572: a kept conversation moved ahead of
  its section's other panes when its question left the board (now
  sorted before it goes back, with a page test of the case); grouped
  columns ignored the minimum row height (now kept, with
  `scroll: 'both'` when a section is also too wide); and the Chromium
  check's items had no section, so it never drew a heading.

## Outcome

Shipped on branch `attention-spacing`, which merges it through PR #76.
Attention lists its items under five headed sections, in the console and
in `callboard attention`; its panes are spaced and at least 18 lines tall,
and a long list scrolls with the focused pane in view. The other views
keep their density. One consequence the PR names for the developer:
section order overrides the old rank, so `[watcher]`, once first, now
comes under "Something looks wrong".

## Deferred or Reopen Items

None.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — "Open with the concrete change" and the rule to make
  a consequence findable near the opening led the body to name the one
  ordering change a returning user would notice (`[watcher]` no longer
  first) and invite the developer to overrule it, rather than leave it
  to the diff.

## Appendix: Skills Invoked

The session's context was compacted once; this roster lists the skills
whose use is on record.

- `engineering-journal` — this entry.
- `review-exchange` — answering the reviewer's round 1.
- `pr-guide` (beta) — the PR body.
