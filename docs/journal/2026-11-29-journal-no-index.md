---
status: shipped
opened: 2026-11-29
updated: 2026-11-29
prs: [24]
---

# Drop the journal's index table, and list entries with `callboard journal`

## Goal

Stop concurrent PRs from conflicting on `docs/journal/README.md`. Every PR
added or changed a row in its index table, so any two open PRs conflicted
there even when their code did not. On 2026-11-29 that cost a rebase or
merge, a catch-up review, and a fresh test run after nearly every merge; #23's
code merged cleanly with `main`, but its index row conflicted.

The developer decided on 2026-11-29 to drop the table. Entries are already
named by date, and each entry's frontmatter holds its status, so the table
repeated what the files say. Sequence numbers were ruled out: two concurrent
branches would take the same number.

## Decision Criteria

From the task, written before the work:

1. `docs/journal/README.md` has no table.
2. `callboard journal` lists every entry with its status.
3. No prompt or convention mentions an index row.
4. A test checks that two branches adding journal entries no longer
   conflict.

## Scope

- In: the README, `callboard journal [--status S] [--repo PATH]` with a read
  lane, the journal convention in `AGENTS.md`, and the two prompts in
  `src/core/prompts.ts` that told authors to update the README row.
- Out: the engineering-journal skill in skills-mcp. It gains a no-index mode
  in a separate task; until then `AGENTS.md` says this repository keeps no
  index table, which overrides the skill's index steps.
- Merge order: after the open PRs #21, #22, and #23, which each edit the
  table. Merged first, their rows go with the rest of the table.

## Evidence

- The table held one row per entry, 22 rows as of `36073d6`, with a PR number
  in its Result column. Four entries named their PR only there or in prose:
  `2026-11-29-agent-lanes.md` (#16), `2026-11-29-resource-manager.md` (#15),
  `2026-11-29-decision-dialog.md` (#17), and `2026-11-29-convergence-prompt.md`
  (#19). The other 18 carried `prs:` in their frontmatter.
- `test/journal.test.ts` reproduces the conflict: two branches that each
  append a row to a table README conflict in `docs/journal/README.md` on the
  second merge, and two branches that each add only an entry file merge
  cleanly.

## Design and Implementation

- **The README** describes the journal, the `YYYY-MM-DD-<slug>.md` naming
  (the directory sorted by name is the chronological index), the frontmatter
  as the only source of status, and how to list entries.
- **`callboard journal`** (`src/journal.ts`) reads every file in
  `docs/journal/` named `YYYY-MM-DD-<slug>.md`, sorted by name, and prints
  its `opened` date, `status`, `prs`, and first heading as a table. It never
  writes a file. `--status` filters on `open`, `shipped`, `no-go`, or the
  skill's `superseded`; `--repo` names another checkout, and the journal is
  found under that checkout's git top level, so the command works from any
  subdirectory. An entry with no status, an unknown status, or no `opened`
  date shows `?` where the field is missing, is named on stderr, and makes
  the command exit 1.
- **The PR column reads only `prs:` frontmatter.** A PR number in the body
  is not used: `2026-11-29-convergence-prompt.md` names #7 and #19 in prose,
  and only #19 is its own. The four entries without `prs:` gained it, from
  the numbers the table gave them, so no PR number is lost with the table.
  The PR-number prompt now tells the author to add the number to `prs:`.
- **Lane:** `journal` is a read with `scope: 'none'`. It reads a
  repository's files, never Callboard's database, so it shows no client's
  data, and it runs before the database is opened, so it needs no Callboard
  home.
- **Convention:** `AGENTS.md` says "Close the entry (`shipped` or `no-go`)"
  and that this repository keeps no index table, which overrides the skill's
  index steps.
- **Prompts:** the journal-close prompt no longer asks for a README row, and
  the PR-number prompt names the entry's `prs:` frontmatter. A test in
  `test/followup.test.ts` checks that neither mentions a README, an index, or
  a row.

## Outcome

Shipped; merges from branch `journal-no-index`. All four criteria met:

1. `docs/journal/README.md` has no table.
2. `callboard journal` at `29ff249` lists all 23 entries with their status
   and exits 0 (measured).
3. Neither prompt names a README, an index, or a row (asserted in
   `test/followup.test.ts`). `AGENTS.md` states the no-index rule without
   naming an index row.
4. `test/journal.test.ts` merges two branches that each add an entry, with
   no conflict, and shows that two branches each adding a table row conflict
   in the README.

Review: codex-reviewer converged in round 3, on `29ff249`. Round 1 found
that a YAML comment was read as part of a frontmatter value. The README's
own example `status: open  # open | shipped | no-go` read as an invalid
status, and `prs: [19] # merged 2026-11-29` as four PR numbers. Fixed in
`29ff249`: a quoted value ends at its closing quote, and an unquoted one at a
`#` that starts it or follows whitespace. The regression test reads the
README's example as it stands. It fails against the `9c19d5d` reader
(measured).

Verification:

- `npm run check` at `9c19d5d`, one test slot: typecheck passed, unit
  134/134, end-to-end 87/87, leftover check passed.
- On the `29ff249` fix, with `CALLBOARD_TEST_SLOTS=2 CALLBOARD_TEST_CONCURRENCY=2`
  as the lead asked: unit 135/135. End-to-end: 85 of 87 passed. The two
  failures were timeouts, at `e2e-close.test.ts:91` (15 s for `/exit`) and
  `e2e-docs.test.ts:122` (30 s), while another suite shared the machine.
  Those two files run alone: 7/7 passed.

Merge order: #23 merged into `main` before this entry closed. Its entry
carries `prs: [23]`, so it loses no PR number, and its index row is this
branch's only conflict with `main`, in `docs/journal/README.md`, resolved
by taking this branch's README. #21 and #22 were still open when this entry
closed.

The developer later moved this PR ahead of #21, to end the index
conflicts sooner. That replaces the plan in Scope to merge after #21, #22,
and #23. #22 merged first (`be63a19`), and `main` was merged into this
branch. The README again kept this branch's version, and #22's entry
carries `prs: [22]`.

## Derived Documents

None.

## Deferred or Reopen Items

- The engineering-journal skill's no-index mode (skills-mcp), a separate
  task. When it ships, the override line in `AGENTS.md` can name the mode
  instead.
- #21 merges after this branch, so its edit to the index table will
  conflict with this branch's README. Resolve it by keeping the README with
  no table, and by giving #21's entry `prs: [21]` in its frontmatter.
  #22's and #23's entries already carry theirs.
- `src/followup.ts` keeps its own `entryStatus` reader for the convergence
  prompts; `src/journal.ts` has a second frontmatter reader. They agree on
  `status:`; merging them was left out to keep this change small.

## Appendix: Skills Invoked

- `engineering-journal` — opened and closed this entry, without an index row.
- `review-exchange` — answered codex-reviewer's round 1.
