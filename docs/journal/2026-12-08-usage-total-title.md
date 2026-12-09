---
status: shipped
opened: 2026-12-08
updated: 2026-12-08
prs: [128]
---

# Show the usage total as a title, with each profile's part under it

The usage pivot (the console's usage pane and `callboard usage`) now
opens with its grand total as a title above the table, the measure's
figure first, then one line with each profile's part and share, then a
rule. Callboard task `callboard.149`. Single-PR lifecycle on the branch
`usage-total-title`.

## Goal

The developer, 2026-12-03, in the console's agents view: "usage and
estimated cost in the agent tab shows total as a line item, while it
should be either a title or last line with a separator from the rest."
The total was the table's first row, drawn and indented like the rows
under it, so it read as a task or model named "total". They chose a
title ("I care more about overall cost less about breakdown, so seeing
it first makes sense") and asked for the total per profile under it
("claude cost vs codex cost").

## Scope

In: the pane and the terminal rendering, the report's per-profile
totals, the zoomed cursor over the total. Out: the pivot's rules
(`src/core/usage.ts`), the export, nested subtotals.

## Design and Implementation

- **The report** (`src/usage.ts`, `usageReport`) gains `profiles`: the
  same slice pivoted by profile alone, no top, one row per profile with
  its share. For coverage across skills the profile pivot keeps skill as
  its columns, so a profile's figure is, like the grand total's, the
  share of its turns that invoked any of the skills; coverage shows no
  share, since coverages do not add.
- **The title** reads measure first: `est. cost ~$1.20 · 6 calls · 42k
  tokens`, `42k tokens · 6 calls · est. cost …`, `skill coverage 80% (4
  of 5 turns)`; a total with no price at all reads `no price · 1 call ·
  42k tokens`; a partly priced total says what its estimate leaves out,
  `est. cost ~$1.00 · 2 calls · 50k tokens (no price for 40k tokens)`,
  as the table's total row did (review round 1), and in the console its
  figure keeps the cost cell's tooltip. The profile line is `By profile: ~/.claude ~$0.12 (80%)
  · ~/.codex ~$0.03 (20%)`. Profiles are named by their directory, as
  the agents view names them; those name the harness already, so no
  separate per-harness line.
- **Across a column** (`cols=`) the title stays, and the table keeps a
  total row of the column totals, under its own rule, since the column
  totals only read in line with their columns. Its name stays "total";
  it is set apart by position, the rule, and (in the console) bold.
- **Without a column** the table has no total row, so a task or label
  named "total" is one row among the others.
- **The console**: `useLines` still puts the total first, so j and k
  reach it as before and Enter on it says, as before, that the total is
  the whole slice. Without a column the cursor's first row is the
  heading (`.use-total`, bold, 15px), whose figure takes the pick;
  across a column it is the table's `tr.use.total`.
- **The export** (`callboard usage export`) has no total row: it is one
  record per call and class, or per turn. `--json` keeps `total` as its
  own field, beside the new `profiles`.

## Evidence

Tests written first and seen failing (2026-12-08, `node --test
test/usage.test.ts test/console-page.test.ts`: six failures, on the
missing `profiles` field and the missing `.use-total` heading):

- `test/usage.test.ts`: the title line, the profile line, and the rule
  above the table, in cost, tokens across class, and coverage across
  skill; no `total` row without a column; the profiles' cost, calls,
  shares, and turns sum to the total.
- `test/console-page.test.ts`: the pane body's order (crumb, heading,
  profile line, rule, table) and their text; the cols table's rows'
  classes; a new test where a task is named `total`: the cursor starts
  on the heading, k stops there, Enter there says the total is the whole
  slice, j reaches the task named total, and Enter drills into it as
  `where=task=total`.
- `test/e2e-agents.test.ts`: `callboard usage` on a real session's reply
  prints the title, the profile line, and the rule above the rows. The
  first full check (on 3e45ec4) failed there on the old total row; that
  failure also showed the title's `est. cost no price` and `1 calls`,
  which the next revision words as `no price` and `1 call`, test first
  (`totalText` in `test/usage.test.ts`).

## Outcome

Shipped in PR #128 from the branch `usage-total-title`. Both the console's
usage pane and `callboard usage` now open with the total as a title, then
each profile's part, then a rule above the table. The table keeps a total
row only across a column. Commits: 3e45ec4 (the feature), f829bcc (the
title says `no price` and `1 call`), and 23a4772 (the title keeps the
unpriced-token count, from review round 1). The review converged in
round 3 on 23a4772. `npm run check` passed on a clean tree of that commit
(`callboard check --task callboard.149`, 5m 11s, as round 3 reports).

## Deferred or Reopen Items

None.

## Appendix: Skills Invoked

- `superpowers:test-driven-development` — tests first for both renderings.
- `engineering-journal` — this entry.

The author's session was restarted after a handoff before the close. This
roster covers the first session as it recorded it, plus the close.
