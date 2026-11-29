---
status: shipped
opened: 2026-11-29
updated: 2026-11-29
prs: [13]
---

# Solo reports: explicit outcome, labeled evidence, skills used

## Goal

Give a solo task's report an explicit outcome and a stated contract. A
worker whose build failed could only `callboard ask`, and nothing
recorded the result. The developer compared the solo report from
[Solo tasks](2026-11-29-solo-tasks.md) (#6) with the
`engineering-journal` skill on 2026-11-29 and decided: solo chores get no
journal entry, because the journal is for non-trivial efforts, but the
report borrows three of the journal's disciplines. Those are an explicit
outcome with the mechanism of a no-go, evidence labeled by who observed
it, and a roster of the skills used with beta-skill feedback. This is
Callboard task `callboard.13`. Lifecycle mode: single-PR.

## Decision Criteria

From the task brief, written before the work (kept outside the
repository; copied here):

- `callboard done --task T --outcome done|no-go --note-file <report>`,
  with `done` as the default. `attention` shows `[finished]` for `done`
  and `[no-go]` for `no-go`, with the report's first line. `close`
  records the outcome.
- The worker's briefing (`src/core/prompts.ts`) states the report's
  contract: what the worker did, with commits, paths, and hashes; evidence
  labeled as run and observed by the worker, or reported by someone else;
  what it did not do, and why; for a no-go, the mechanism and what would
  reopen it; and skills invoked, only those used, with each beta skill
  marked and given concrete friction or a confirmation.
- `callboard done` validates only that the report is present and within
  size, not its content. The reviewer checks the briefing.
- Reports from before this change show as `done`.
- End-to-end tests with the fake harness cover a `no-go` report shown as
  `[no-go]` and closed with that outcome, and a report from a `done`
  without `--outcome`. `npm run check` passes.

## Scope

The `done` signal and its validation, the `reports` table, the solo
prediction's reason, `status`, `attention`, `report show`, `close`, the
web console's view of tasks, the worker briefing, and the docs that
describe them. The prediction's turn
state stays `finished` for both outcomes: the worker has stopped either
way, and the prediction key names the report, which carries the outcome.

## Evidence

- **Tests** (`test/e2e-solo.test.ts`): `a worker that could not do the
  chore reports a no-go: attention shows [no-go] with the first line, and
  close records no-go` covers status, attention, the pushed `no-go` kind,
  `report show`, the refused `--abandon`, `close --all`, and the task's
  recorded outcome. `a solo task needs no bridge: the worker signals done
  without --outcome, the developer reads the report, and close ends it`
  now also checks that the report's outcome is `done`. `done is refused
  unless the task's worker sends a report; …` checks that `--outcome
  failed` exits with status 2.
- **Unit tests.** `a database created by any earlier version upgrades to
  the current schema and keeps its rows` (`test/migration.test.ts`) now
  puts a report into every historical schema that has a `reports` table
  and checks that it upgrades with the outcome `done`. Its shape
  comparison also fails if the upgrade does not add the column; the
  author checked this by disabling the `addColumn` call. `a no-go solo
  report shows as no-go, not finished: …` (`test/board.test.ts`) covers
  the console's task state, who moves, the thread row, and the attention
  item. In `test/solo.test.ts`, `a report finishes a solo task, whatever
  its outcome; …` covers the no-go prediction, and `the worker briefing
  names the signals, the developer preferences, the report contract, and
  the guardrails, and no review` checks each clause of the contract and
  that the Developer preferences section comes before it.
- **`npm run check`** after rebasing onto `main` at 2342417: typecheck and
  119 tests passed, twice (measured by the author). One earlier full run
  failed `a prompt the harness submits by itself does not hold delivery`
  (`test/e2e-typed-internal.test.ts`, from #7), which this change does
  not touch; it passed three times when run alone afterward.

## Design and Implementation

- **Outcome.** `reports.outcome` is `TEXT NOT NULL DEFAULT 'done'`. The
  `addColumn` upgrade gives every existing row `done`, so a report from
  before this change reads as it did. `REPORT_OUTCOMES` and
  `isReportOutcome` live in `src/core/predict.ts`. Both the CLI and the
  ingest pass check the outcome, because a spool file can be written by
  hand. A spool signal without an outcome means `done`.
- **Showing it.** `attention` shows a `[no-go]` item, keyed
  `no-go:<task>:R<report>`, in place of `[finished]`. `status` says
  `solo: no-go` and `no-go: could not do the chore`. `report show` prints
  the outcome in its header. `close` records `no-go` as the task outcome
  and needs no `--abandon`, because the task ended. `close --all`
  includes it, as it includes finished tasks.
- **First line.** The attention item and the `done` log event now carry
  the report's first non-empty line, with Markdown heading marks removed.
  Before, they flattened the report's opening into one line, so a report
  starting with a `# Report` heading ran the heading into the text. The
  briefing asks for a first line that states the result, which makes the
  first line a useful summary. This changes the text of `[finished]`
  items too, including for reports recorded before this change.
- **Briefing.** The contract is in `workerBriefing`, after the Developer
  preferences section that #11 added to every briefing. It names the
  `pr-guide` skill as beta, as the brief asked. Callboard checks none of
  it.
- **Web console.** `src/board.ts` has a `no-go` task state, reports
  `no-go` as who moves next, labels a no-go report's thread row
  `no-go report` with the `bad` tone, and maps the `[no-go]` item to
  `:ack`. `src/console.html` draws the state as `⊘` in red, distinct
  from the dimmed `✓` of a finished task.
- **Schema fixtures.** `test/fixtures/schemas/` stopped at #10. Running
  `generate.ts` on `origin/main` added the two schemas from #11
  (`13-37fd2f2.sql`, `14-155e838.sql`), and the upgrade test now expects
  at least 14. This branch's schema gets its fixture once it merges,
  as `generate.ts` reads `main`. Until then, the test covers it as the
  fresh schema that every fixture must upgrade to.

## Outcome

Shipped on branch `solo-report-outcome`: `--outcome done|no-go`, the
`[no-go]` attention item, the recorded outcome on `close`, the report
contract in the worker briefing, and the upgrade that makes earlier
reports `done`. The web console shows a no-go apart from a finished
task. Opened as #13 (`solo-report-outcome` into `main`). No real solo
task has signalled a `no-go` yet.

## Derived Documents

- `docs/design-m1.md`: "Signals from agents", "Solo tasks", "Converged
  and finished tasks, and pushes", and "Closing a task".
- `docs/design-m1.md`, "The web console".
- `docs/design.html`, the solo-task and attention lists.
- `docs/demo-m1.md`, the test map.

## Deferred or Reopen Items

- **The report's content is unchecked.** A worker can omit the evidence
  labels or the skills roster, and Callboard accepts the report. The
  brief chose this: only the briefing carries the contract.

## Appendix: Skills Invoked

- `engineering-journal`: this entry, the entry for #7, and the catch-up
  for #8.
- `technical-prose`: word choice in the entries.
