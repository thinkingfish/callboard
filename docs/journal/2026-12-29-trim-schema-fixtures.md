---
status: shipped
opened: 2026-12-29
updated: 2026-12-29
prs: [193]
beta_skills: [pr-guide]
---

# Keep only the schema fixtures the upgrade test needs

Callboard task `callboard.219`, branch `schema-trim`. Follows
[the entry of #191](2026-12-29-quiet-runs-and-schema-fixtures.md), which
filled the fixtures in. Single-PR lifecycle.

## Goal

`test/fixtures/schemas` held a file for every schema in the history of
`src/db.ts`, the commits inside merged branches included: 85 files, 53,904
lines. The task began as keeping those that main itself has had. On
2026-12-29, with that reviewed (round 1, 5601f96), the developer read the
smaller set that revision's entry described, and decided: "let's move it down to 7 files".

## What was found

For each commit that changed `src/db.ts` in main's first-parent history (66,
to 63f0dd2), the schema that commit's own `openDb` creates was compared with
each fixture by `schemaKey`, which ignores comments and spacing.

- Main has had 55 schemas, and each had a fixture.
- 29 fixtures matched none: they existed only partway through a branch.
- `22-15f44e0` and `23-5412534` are one schema that differs in comments. The
  commit 5412534 has the `src/db.ts` main had, so the first trim (5601f96)
  kept that file over the other. The second (a97d3ec) removed it with the
  other 47 whose upgrade steps the seven files take.

## What was removed

78 files. Commit 63f0dd2, main after #191, has them all:
`git show 63f0dd2:test/fixtures/schemas/<name>.sql`.

30 that main never had, or that repeat another file:

`01-f17f0c4`, `02-174dac1`, `03-4f78983`, `04-1428277`, `05-87e8ba3`,
`13-37fd2f2`, `19-16dd6a8`, `22-15f44e0`, `25-81c925d`, `27-276c7f0`,
`31-7698cea`, `32-1767101`, `36-427c9b6`, `39-814861e`, `41-e5a1bb8`,
`43-c891b6d`, `44-512bf42`, `47-b57c574`, `49-80c3c92`, `51-6d56378`,
`52-4015c51`, `53-228da79`, `55-824b6c9`, `57-3041958`, `58-5d0f14f`,
`59-02f9951`, `60-20f2b13`, `63-bf70dc9`, `64-04417c5`, `65-3e504d9`

48 that main had, whose upgrade steps the seven kept files take:

`08-e509007`, `09-3d0ae7f`, `11-f5f96a0`, `12-aa9b1a4`, `14-155e838`,
`15-d99862e`, `16-350006c`, `18-f44ec6a`, `20-3d4db93`, `21-833db15`,
`23-5412534`, `24-067ac47`, `26-1f2058c`, `28-6f99f38`, `30-8591718`,
`33-ea568b7`, `34-4461472`, `35-ca8de7d`, `37-43a032c`, `38-dde5fbc`,
`40-d374724`, `45-36dc5b4`, `46-e399a97`, `48-5b7fa02`, `50-4a41a56`,
`54-f0ab2fd`, `56-d90308d`, `61-0ab7460`, `62-b66ec66`, `66-b446296`,
`67-063a2f7`, `68-436be5a`, `69-618336d`, `70-452ace6`, `71-4db12c3`,
`72-0686c1a`, `73-e94eda4`, `74-4e9d1af`, `75-0fa341d`, `76-6d47b5d`,
`77-8bd50e3`, `78-a3f6dd9`, `79-d718245`, `80-a17e10a`, `81-045e1ae`,
`82-9a268e0`, `83-ec8b8ff`, `84-1ab9727`

## What stays

An upgrade step is a column `setUp` adds, a table it rebuilds, or a table it
creates. The seven files:

- `06-4626aa1`, main's first schema, which lacks every table made since.
- `07-7a5337b`, `10-5663742`, `17-cdbe76b`, and `42-06d25c0`. With `06`, an
  exhaustive search found no smaller set among the 55 that takes every step.
- `29-5bf2a06`, which `test/ideas.test.ts` names. The upgrade test does not
  count on it for any step, so that test may change without this one.
  Counted, it would make `17-cdbe76b` unnecessary.
- `85-02f5f0b`, the current schema.

**The 48 other schemas main had are no longer tried whole.** Each step is
still tested, but not each combination in which a real home would meet them.
An added column checks only for itself, so the combinations that matter most
are the two table rebuilds (`questions` and `advisor_questions`), which copy
a list of columns.

## How the set stays small

One test in `test/migration.test.ts` keeps it. It asks `setUp` for every
column it can add and table it can rebuild, by telling it that each table has
no columns, and then that every column is NOT NULL. It compares those with
what each fixture's upgrade does, and fails in two cases:

- **A step has no fixture that takes it.** It names the step.
- **The other fixtures take every step of an older one.** It names the file
  to delete.

So a change to the schema adds its fixture, and the file that was current
before goes in the same change, unless the new step is on a table too recent
for the older files to have. Then it stays, as the only file that takes that
step. The file that was current always lacks a new step, so no step can
arrive without a fixture. Tried on this code: a column added to `tasks` makes
`85-02f5f0b` deletable, and one added to `digests` keeps it.

## Decisions

- **The generator reads no history.** It adds the working tree's schema when
  no file has it, and nothing else, so it cannot bring a removed file back.
  The first revision followed main's first parents for that, which would now
  bring back the 48.
- **A fixture that fails to upgrade is never named for deletion.** Without
  that, a change that forgot its upgrade step would be told to delete the
  file that shows it.
- **Created tables are not checked step by step.** `06-4626aa1` lacks every
  table made since main's first, so the test requires that file by name.
- **All the upgrade code stays**, for a home that a branch opened before it
  merged.
- **Seven columns get a test of their own, not two.** Besides
  `writer_inputs.reopens` and `cancelled`, the files main never had were the
  only ones without `tasks.derived_from`, `participants.typed_at`,
  `typed_hook`, and `released_at`, and `docs_checks.identity`. One test in
  `test/migration.test.ts` drops each from a current database and upgrades
  it.
- **The allowance for `predictions.relayed_at` is gone.** Only `04-1428277`
  had that column, so the upgrade test now accepts no column that a new
  database lacks.
- **Not by age.** The oldest files need the most steps, so every cutoff tried
  lost coverage: keeping files from 2026-12-01 on would have left at least 28
  columns and rebuilds untested, and from 2026-12-15 on, at least 64.

Three tables lose their only fixture without them (`scope`, `derivations`,
`relays`). `CREATE TABLE IF NOT EXISTS` makes them, as it does every table in
a new database, so they get no test.

## Validation

Failed first:

- `test/schema-fixtures.test.ts`: with a ref given, the generator brought
  back a fixture that had been deleted.
- The test of the upgrade steps, with 55 files, named exactly the 48 to
  delete. With any of `07`, `10`, `17`, or `42` gone as well, it names the
  steps left without a fixture; with `06` gone, that file.
- The test of the seven columns passes on the code as it was, since the
  upgrade code is unchanged. With any one of the seven left out of `setUp`,
  it fails.

After the removal, `generate.ts` adds nothing and reports 7 fixtures.

## Limits

The step test sees a step only if `setUp` adds a column with `ALTER TABLE ...
ADD COLUMN`, or rebuilds a table through `<table>_new` because a column is
NOT NULL. An upgrade of another kind needs a test of its own, as the changes
to rows already have.

## Outcome

[PR #193](https://github.com/thinkingfish/callboard/pull/193) carries the
change on `schema-trim`, the branch that merges it:

- The upgrade test runs against seven schemas, 3,310 lines, where it had 85
  and 53,904. `src/db.ts` is unchanged.
- A test fails when an upgrade step has no fixture that takes it, or when a
  fixture is no longer needed.
- The generator adds the working tree's schema only.

`callboard check` ran the full check on `aab9953` with a clean tree, and it
passed: 97 unit, 40 CLI, and 42 end-to-end files. The review converged on
that commit in round 4. Round 1 had converged on the 55 files. Round 2 found
that this entry still said `23-5412534` stays, which `aab9953` corrects.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: ranking what needs judgment put the lost coverage first,
  ahead of the code to read. The developer approved the body as written.

## Appendix: Skills Invoked

- `superpowers:receiving-code-review`: the finding of review round 2.
- `superpowers:test-driven-development`: the tests of the generator, the
  seven columns, and the upgrade steps.
- `pr-guide` (beta): the PR body.
- `engineering-journal`: this entry.
