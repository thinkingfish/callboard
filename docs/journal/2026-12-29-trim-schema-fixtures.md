---
status: open
opened: 2026-12-29
updated: 2026-12-29
---

# Keep only the database schemas main has had as upgrade fixtures

Callboard task `callboard.219`, branch `schema-trim`. Follows
[the entry of #191](2026-12-29-quiet-runs-and-schema-fixtures.md), which
filled the fixtures in. Single-PR lifecycle.

## Goal

`test/fixtures/schemas` held a file for every schema in the history of
`src/db.ts`, the commits inside merged branches included: 85 files, 53,904
lines. Keep those that main itself has had, and keep the generator from
bringing the others back.

## What was found

For each commit that changed `src/db.ts` in main's first-parent history (66,
to 63f0dd2), the schema that commit's own `openDb` creates was compared with
each fixture by `schemaKey`, which ignores comments and spacing.

- Main has had 55 schemas, and each had a fixture.
- 29 fixtures matched none: they existed only partway through a branch.
- `22-15f44e0` and `23-5412534` are one schema that differs in comments. The
  commit 5412534 has the `src/db.ts` main had, so that file stays.

## What was removed

30 files, which leaves 55 (36,767 lines). Commit 63f0dd2, main after #191,
has them all: `git show 63f0dd2:test/fixtures/schemas/<name>.sql`.

`01-f17f0c4`, `02-174dac1`, `03-4f78983`, `04-1428277`, `05-87e8ba3`,
`13-37fd2f2`, `19-16dd6a8`, `22-15f44e0`, `25-81c925d`, `27-276c7f0`,
`31-7698cea`, `32-1767101`, `36-427c9b6`, `39-814861e`, `41-e5a1bb8`,
`43-c891b6d`, `44-512bf42`, `47-b57c574`, `49-80c3c92`, `51-6d56378`,
`52-4015c51`, `53-228da79`, `55-824b6c9`, `57-3041958`, `58-5d0f14f`,
`59-02f9951`, `60-20f2b13`, `63-bf70dc9`, `64-04417c5`, `65-3e504d9`

The current schema's file (`85-02f5f0b`) and the one `test/ideas.test.ts`
names (`29-5bf2a06`) are both schemas main has had. The files that stay keep
their names, so the numbers have gaps.

## Decisions

- **The generator follows first parents.** Given `origin/main`, it reads only
  the states main has had. With no ref it still adds the working tree's
  schema, which is how a change commits its fixture before it merges.
- **All the upgrade code stays**, for a home that a branch opened before it
  merged.
- **Seven columns get a test of their own, not two.** Besides
  `writer_inputs.reopens` and `cancelled`, the removed files were the only
  ones without `tasks.derived_from`, `participants.typed_at`, `typed_hook`,
  and `released_at`, and `docs_checks.identity`. One test in
  `test/migration.test.ts` drops each from a current database and upgrades
  it.
- **The allowance for `predictions.relayed_at` is gone.** Only `04-1428277`
  had that column, so the upgrade test now accepts no column that a new
  database lacks.

Three tables also lose their only fixture without them (`scope`,
`derivations`, `relays`). `CREATE TABLE IF NOT EXISTS` makes them, as it does
every table in a new database, so they get no test.

## How small the set could get

This is for the developer to decide; nothing here is done. Each fixture was
upgraded with a record of what the upgrade did: the columns added, the tables
rebuilt, and the tables created. Over the 55 there are 153 such steps, 84 of
them added columns or rebuilds and 69 created tables.

**Seven files would lose no step.** An exhaustive search finds that five is
the fewest that take all 153: `06-4626aa1`, `07-7a5337b`, `10-5663742`,
`17-cdbe76b`, and `42-06d25c0`. The set also needs the current schema's
file, for the next change, and `29-5bf2a06`, for the ideas test. What goes is
the check of steps in combination: a database upgrades from one whole schema,
and the 48 others would no longer be tried. Each added column checks only for
itself, so the combinations that matter most are the two table rebuilds
(`questions` and `advisor_questions`), which copy a list of columns.

**Dropping by age loses coverage at every cutoff tried.** The oldest files
are the ones that need the most steps:

| Keep files dated from | Files kept | Columns and rebuilds no longer tested, of 84 |
| --- | --- | --- |
| 2026-11-29 | 52 | 5 |
| 2026-11-30 | 40 | 18 |
| 2026-12-01 | 30 | 28 |
| 2026-12-04 | 19 | 55 |
| 2026-12-15 | 11 | 64 |

The dates are those of the commits the files are named by. An age cutoff is
safe only if no home last opened by an older version will be opened again,
and then the upgrade steps it stops testing could go too. The repository
cannot show whether such a home exists.

## Validation

Failed first:

- `test/schema-fixtures.test.ts` runs the generator in a small repository
  with a merged branch. Before the change it wrote three files, one for the
  schema that existed partway through the branch, where two were expected.
- The test of the seven columns passes on the code as it was, since the
  upgrade code is unchanged. With any one of the seven left out of `setUp`,
  it fails.

After the removal, `generate.ts origin/main` and `generate.ts` each add
nothing and report 55 fixtures.

## Outcome

Open until the PR is.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: the generator's test and the test of
  the seven columns.
- `engineering-journal`: this entry.
