---
status: shipped
opened: 2026-12-29
updated: 2026-12-29
prs: [191]
beta_skills: [pr-guide]
---

# Show what a quiet test run waits on, and keep the schema fixtures current

Callboard task `callboard.214`, branch `runner-small`, for reports I364,
I237, and I13. Single-PR lifecycle: the branch `runner-small` merges it.

## Goal

- While a test run is quiet, show which files it is still running, how much
  of its budget each has used, and the budget (I364).
- A change to the license files takes the quick check (I237).
- Every schema in main's history is tested as an upgrade, and a schema change
  without a fixture is noticed in the PR that makes it (I13).

## What was found

**The missing fixtures hid a bug.** `writer_inputs` gained `reopens`
(5d0f14f) and `cancelled` (02f9951) on 2026-12-02 in `CREATE TABLE` alone.
All three commits, from 3041958, which made the table, are on the writer's
branch: they reached main together, so no home opened on main alone is
affected. A home opened by 3041958 or 5d0f14f before the merge kept a table
without the columns, and the writer's queue, which reads `reopens` and
writes both, would fail there. `setUp` in `src/db.ts` now adds them. No
other schema in main's history fails to upgrade.

**The generator no longer ran.** `src/db.ts` now imports `./core/document.ts`
and `./colors.ts`, whose own imports the generator did not copy. It now
extracts all of `src/` at each commit.

**The upgrade test spent its time on disk.** `openDb` commits each added
column on its own. With 84 fixtures, in two alternating runs on a machine at
load 17 to 34:

| Databases | Run 1 | Run 2 |
| --- | --- | --- |
| On disk, as before | 67 s | 88 s |
| In memory | 3.6 s | 5.1 s |

The test now runs `setUp`, exported for it, on databases in memory. It no
longer closes and reopens the file between its two passes; other tests in
the same file still do.

## Decisions

- **A test compares schemas, with no git.** `test/migration.test.ts` fails
  while the schema `openDb` creates matches no fixture, and names the
  command that adds one. It reads only the checkout, so a shallow one is
  enough. Looking for commits that lack a fixture needs history, and would
  notice only after the merge.
- **The change that alters the schema adds its fixture.** The commit it will
  have on main is not known yet, so the file is named by the schema's hash.
  Two PRs that both change the schema each add a file, and the second to
  merge adds one for the two together: CI, which checks the merge with the
  base, asks for it.
- **Comments and spacing do not count**, except inside quotes: a default's
  spaces are its value (review round 1). Main's history, the commits of
  merged branches included as before, has 90 texts but 82 schemas.
  The 29 older files stay as they are (`test/ideas.test.ts` names one), so
  there were 84, and 85 with the schema of #188, which merged during this
  task: the new test failed on the merge until its fixture was added.
- **The generator only adds.** It never renames or removes a file.
- **Both places show open files.** `callboard tests` answers at any time, but
  is refused in a lane, where only the run's output can be read. There a file
  is named at a quarter, half, and three quarters of its budget. A quarter is
  at least five minutes. The recorded times have one file near that,
  `test/cli-draft-pr.test.ts` (290 s), and the rest under three minutes. The
  full check on 34463bd passed and named that file once; most passing runs
  add no line.
- **The console's board leaves open files out.** It is pushed when it
  changes, and these times change every few seconds.
- `NOTICE*` and `AUTHORS*` join `LICENSE*` in the docs class, at the top
  directory only. `package.json` stays in no class.

## Validation

Each test failed first, for the missing behavior:

- Upgrade: `57-3041958.sql, open 1`, without `cancelled` and `reopens`.
- Current schema: `no file in test/fixtures/schemas has the schema
  src/db.ts creates now`, with the 29 old fixtures.
- License files: `kind: 'full'` where `kind: 'quick'` was expected.
- Open files: `none said yet ... undefined !== []`, and empty lists from
  stubs of the watch; the runner test timed out `waiting until the open file
  has used some of its budget`.

A column added to `CREATE TABLE` alone, as a trial, failed the current-schema
test until the generator ran, and the upgrade test after it.

## Outcome

[PR #191](https://github.com/thinkingfish/callboard/pull/191) carries the
change on `runner-small`, and the three goals hold:

- `callboard tests` lists the files each run is still running, with the time
  used and the budget, and the run's output names a file at each quarter of
  its budget.
- License files at the top of the repository take the quick check.
- All 85 fixtures upgrade to the current schema, and the migration test fails
  while the current schema has none.

`callboard check` ran the full check on `1f73cef` with a clean tree, and it
passed in 15m 45s: 95 unit, 40 CLI, and 42 end-to-end files. The review
converged on that commit in round 3. Round 1 found that the schema comparison
collapsed spaces inside quotes, which `1f73cef` fixes; its test failed first,
with `'a b'` and `'a  b'` read as the same.

## Limits

- Open files are read from `/proc`, so only Linux shows them.
- `test/cli-draft-pr.test.ts` is the one file slow enough to be named in some
  passing runs. Shortening it is proposed as an idea.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: ranking what needs judgment put one choice first, that
  each schema change now commits a fixture, ahead of the code to read. The
  developer approved the body as written.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: each part's tests.
- `superpowers:receiving-code-review`: the finding of review round 1.
- `review-exchange`: the author's review round.
- `pr-guide` (beta): the PR body.
- `engineering-journal`: this entry's close.
