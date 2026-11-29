---
status: shipped
opened: 2026-11-29
updated: 2026-11-29
prs: [5]
---

# Safe schema upgrades when two processes open the database at once

## Goal

Stop a schema upgrade from failing when two Callboard processes open an
older database at the same moment. After the watcher restarted on new
code, a `callboard task add` started at the same time failed with
`duplicate column name: via` and exited. Both processes saw a new column
missing, both ran `ALTER TABLE`, and the second failed. This was Callboard
task `callboard.8`.

## Decision Criteria

No criteria were recorded before the work. The effective gate, stated in
PR #5 after the fix: a regression test that forces the failing
interleaving fails on the previous code with the same error seen live, and
passes with the fix.

## Scope

`addColumn` in `src/db.ts`. No change to the schema itself.

## Evidence

- **Regression tests** (`test/migration.test.ts`): `addColumn accepts a
  column another process added after its check` forces the interleaving
  with a connection whose schema check is stale. On the previous code it
  fails with `duplicate column name: via` (PR #5 body). `addColumn still
  adds a missing column` checks the normal path. The fixture forces the
  error path in one process; it does not run concurrent processes.
- **Concurrency run** (measured by the reviewer, not rerun by the author):
  20 databases with all nine migrated columns removed, eight simultaneous
  `openDb` processes against each. All 160 processes exited successfully,
  and the last migrated column was present on reopening. This samples
  scheduling; it does not control every interleaving.
- **Review result.** Converged at round 1 on eff364d with no findings and
  no open questions. `npm run check` passed with 70 tests (measured by the
  author, PR #5 body).

## Design and Implementation

`addColumn` rechecks the schema inside a `BEGIN IMMEDIATE` transaction
before adding a column, which serializes competing upgrades. A schema that
is already current returns before taking the lock. If the `ALTER` fails,
the transaction is rolled back. A `duplicate column name` error is
accepted; any other error is thrown again.

The author was a Claude session recorded as an external author; Callboard
launched the Codex reviewer and delivered the review request. The PR body
combines drafts by Claude and Codex. Commit eff364d. #5 merged on
2026-11-29 as 36079e8.

## Outcome

Shipped in #5.

## Derived Documents

None. Neither `docs/design-m1.md` nor `docs/design.html` describes schema
migration.

## Deferred or Reopen Items

Not verified (PR #5 body and reviewer's residual risk):

- crash recovery during an upgrade;
- a lock held longer than the existing five-second busy timeout;
- the path where `ALTER TABLE` fails for a reason other than a duplicate
  column.

## Appendix: Skills Invoked

- The record is incomplete: this entry was written on 2026-11-29 from Git
  history, PR #5, and the `migration-race` review thread, and none of them
  names a skill invoked during the effort.
