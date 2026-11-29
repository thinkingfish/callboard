---
status: shipped
opened: 2026-11-29
updated: 2026-11-29
prs: [8]
---

# Adopt the engineering journal

## Goal

Give Callboard one durable, repository-local record per non-trivial
effort. Its history was spread across `docs/report-m1.md`,
`docs/design-m1.md`, PR bodies, and review threads under
`.git/review-feedback/`. The review threads are lost on a fresh clone, and
nothing recorded an effort that ended in a no-go. This is Callboard task
`callboard.9`, decided with the developer on 2026-11-29. Lifecycle mode:
single-PR.

## Decision Criteria

Set by the developer in the task brief before the work:

- `docs/journal/README.md` and one entry per non-trivial effort so far,
  each grounded in commits, PR numbers, test names, and the review
  findings, with every figure tagged as measured or derived and its
  source given.
- Skill rosters are not backfilled: each says the record is incomplete and
  lists only skills the PR bodies or threads show were used.
- The developer decides what happens to `docs/report-m1.md`, the status
  report the kickoff letter named as a deliverable, after a proposal
  raised with `callboard ask`.
- `AGENTS.md` makes the journal the convention for each non-trivial
  change.
- Docs only, and `npm run check` still passes.

## Scope

Entries for the efforts from the start of the repository through #6. No
source changes.

## Evidence

- Searched the repository and Git history: no journal, backlog, or roadmap
  existed. Efforts were identified from merge commits, PRs #1 to #6, and
  the seven review threads (`m1-core`, `typed-prompt-hold`, `done-notify`,
  `close-task`, `ack-close-all`, `migration-race`, `solo-template`), read
  with `git review-feedback --as journal-writer --branch <branch> --all
  --peek`.
- Every test name an entry cites was checked against the test files at
  c9f9825.
- `npm run check` at c9f9825, before this change: typecheck and 81 tests
  passed (measured).
- `npm run check` with this change: typecheck and 81 tests passed
  (measured). The change touches no source or test file.

## Design and Implementation

- **One entry per effort.** The typed-prompt hold gets its own entry
  although it shipped inside #1, because it was a separate task with its
  own review. Derived tasks, the design explainer, and the board mock are
  recorded inside the M1 core entry: they were commits on `m1-core`, with
  no separate review.
- **Dates.** For entries written at adoption, `opened` is the date of the
  effort's first commit in the developer's time zone (UTC−8), and
  `updated` is the date the entry was written.
- **Decision criteria.** Each entry says who set its criteria and when.
  Most come from the task brief Callboard handed the author. Those briefs
  are kept outside the repository, so each entry copies the criteria. The
  migration race had none before the work; its entry says so.
- **Findings.** Each entry copies the substance of its review findings:
  severity, round, mechanism, fixing commit, and regression test.
- **Documents kept as they are.** `docs/design-m1.md` and
  `docs/design.html` are the current design reference, and every PR so far
  has updated them. `docs/demo-m1.md` holds the reproduction commands and
  the test-to-demo map. `docs/adapter-evaluation.md`, `docs/kickoff-m1.md`,
  and `docs/requirements-m1.md` are historical records. Entries link to
  them.
- **`docs/report-m1.md` reduced to a pointer** (the developer's answer to
  Q4). Its durable content moved into the M1 core, Paseo, and close
  entries, which cite it at a named commit. The rest duplicated
  `README.md` and `docs/design-m1.md`, and the file had gone stale in
  places although every PR edited it. A pointer, not a deletion, keeps the
  link in the PR #1 body working and leaves the kickoff deliverable
  findable. The `docs/design.html` footer no longer names it.
- **When an entry closes** (also Q4). The author closes it in the revision
  that merges, naming the branch, so `main` never shows an open entry for
  merged work. The PR number follows in one docs-only commit after the PR
  opens, which the reviewer gets as a catch-up. `AGENTS.md` states this.

## Outcome

Shipped in #8 from branch `adopt-journal`, merged on 2026-11-29 as
0eb25e9: the index, nine entries, the pointer in `docs/report-m1.md`, and
the `AGENTS.md` section. #7 merged before #8, so this entry's set ends at
#6; #7 got its entry with the next change
([Ignore harness-internal prompts in the typed-prompt hold](2026-11-29-typed-hold-internal.md)).

## Derived Documents

- `docs/journal/README.md`, the index.
- `AGENTS.md`, "Engineering journal".
- `docs/report-m1.md`, now a pointer to the entries.

## Deferred or Reopen Items

None.

## Appendix: Skills Invoked

- `engineering-journal`: the journal's structure, lifecycle, and rules for
  evidence and rosters.
- `technical-prose`: word choice and the cold read of each entry.
