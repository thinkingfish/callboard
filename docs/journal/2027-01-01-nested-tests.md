---
status: shipped
opened: 2027-01-01
updated: 2027-01-01
prs: [260]
---

# Find tests and apply path rules in subdirectories

Callboard task `callboard.286`, idea I556. Single-PR lifecycle for the branch
`nested-tests`, which merges this entry.

## Goal

The code and tests of each workflow are to get directories of their own. Before
any file moves, a test in a subdirectory of `test/` must run, and be picked, as
one at the top level is. This change moves no file.

## The order of the work

This replaces the order in [the plan to split the big
files](2027-01-01-split-files.md), by the developer's answer to Q433 on
`callboard.274`.

1. This change.
2. Publishing moves to directories of its own, in `src/` and in `test/`. It is the
   second task of I556.
3. The other workflows follow, each in a task of its own.

Layers 2 to 6 of that plan (`engine.ts`, `view.ts`, the console page, its test,
and `advisor.ts`) are on hold. They are looked at again after publishing has moved.

## Decision criteria

From the task's brief, before the implementation.

1. A test in a subdirectory runs locally and in CI, in the tier its name gives. It
   is picked by area, by changed files, and by quick checks.
2. A directory named `fixtures` is not searched for tests.
3. Two tests with the same name in different directories keep separate times and
   block records.
4. For today's files, the test list, the tiers, the CI parts, and what
   `check-scope.json` says of each path do not change.

## What saw only the top level

| Where | What a nested test met |
| --- | --- |
| `test/run.ts`, `test/parts.ts` | It did not run, locally or in CI |
| `test/areas.ts` | It was taken for a source file |
| `test/changed.ts` | It was taken for code, so a change to it read as a block no test runs |
| `test/blocks.ts` | Records were named by a file's base name, so two tests with one name shared a record |
| `check-scope.json` | It was of the class "code", and neither a unit nor an end-to-end file |
| `test/attention-sections.test.ts`, `test/workspace-rename.test.ts` | They read only the top of `src/`, so a file that moved was no longer checked |
| `test/prompt-rules.test.ts` | It read only the top of `test/`, with the same result |

Times were kept by path already. The other tests that search `src/` or `test/`
(`clock`, `cli-db-lock`, `sandbox-io`, `areas`, and `sizes`) read every directory.

## Design

- **One rule, in `test/suite.ts`.** A test is a file under `test/` whose name ends in
  `.test.ts`, unless a directory named `fixtures` is on its path. The runner, CI's
  parts, the areas, the pick, and the tests that read tests all use it.
- **`check-scope.json` says the same in globs**, since Callboard reads it without
  this repository's code. `test/scope.test.ts` fails when the two differ on any test
  file there is, or on sample paths.
- **Block records are named by the path under `test/`.** A name at the top level does
  not change, so the records there are stay in use.
- **A missing helper now fails.** `test/prompt-rules.test.ts` names the two helpers it
  reads, where it used to filter a listing for them.
- **The test tools' sets still cover only the top level's helpers.** Their `covers`
  lists keep `test/*.ts`. They name what those tests read, and no tool's test
  reads a helper in a subdirectory: `test/sim/` is left out today for the same reason.
  With `test/**/*.ts`, every change to the simulator would run them. If a tool's test
  comes to read such a helper, the run fails and names it (`test/reads.ts`). The
  search lists each directory, so the lists name every listing under `test/`, as
  `test/**/`. That covers a directory's listing, and no file in it.
- **Fixtures are never opened.** The search skips a directory named `fixtures` without
  reading it, so one that cannot be read stops no run. A glob given to `npm test`
  skips them the same way (`globbed` in `test/suite.ts`), and takes in no fixture, as
  some fail on purpose. A path may still name one.
- **`test/parts.ts` reads `CALLBOARD_TEST_PROJECT`**, as the runner does, so its
  test can use a project of its own.

## Results

### Today's files, before and after

Compared at `e978dff0`, by running the old and the new code on the same tree.

| | Before | After |
| --- | --- | --- |
| Test files | 272 | the same 272, in the same order |
| End-to-end, CLI, unit | 46, 89, 137 | the same |
| CI's six parts | 58, 56, 56, 56, 23, 23 files | `node test/parts.ts N 6` prints the same bytes for each |
| Class, unit file or not, covering sets, and line limit or not, of each of the 861 paths | | the same for every path |
| Names of block records | | the same for all 272 |

### Tests that failed first

| Test | How it failed before the change |
| --- | --- |
| `runner-changed`: a nested test runs in its tier, in a full run and a quick check | The nested files did not run |
| `runner-changed`: two tests by one name keep their own records | `[false, false]` for `[true, false]`: the second record had replaced the first |
| `runner-changed`: a changed nested test is picked | `picks 1 of the 4 test files`, and `changed blocks no test of theirs is known to run: 1 (test/wood/mix.test.ts:after 9)` |
| `parts`: a nested test is in one part | `part 3 holds no test file`, once the script could be given a project |
| `runner-changed`: a glob over every directory takes in no fixture (review round 1) | The glob took in the fixture's test |
| `parts`: the search opens no fixture directory (review round 1) | `EACCES: permission denied, scandir` on a closed one |
| `parts`: a glob opens no fixture directory, however it is written (the developer's answer to Q447) | The glob listed `test/fixtures`, `test/shop/fixtures`, and the directories in them |
| `scope`: a set may cover every listing (review round 1) | `test/sim/` was not covered |
| `scope`, `areas`, `sizes`: nested tests and fixtures | The class was "code"; `add "test/wood/saw.test.ts" to "source"`; the nested fixture had a limit |

The three tests that read the sources have no test of their own. I put a file with
an unknown attention kind and key in a new directory of `src/`, and an end-to-end test
with a rule no prompt matches in one of `test/`. All three tests passed before the
change. After it, each failed and named what I had added.

## What a move still has to do

- Name the new paths in `test/areas.json`, `check-scope.json` (also under
  `advisor`), `test/cpu-limits.json`, `test/size-limits.json`, and
  `test/ci-times.json`.
- Expect wider gaps in what a change picks, for a while: a test that moved has no time
  or block record until it has passed once in its new place.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: the order of tests and code.
- `engineering-journal`: this entry.
- `technical-prose`: its wording.
