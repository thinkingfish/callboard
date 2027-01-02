# Which check a change needs, and merging

Read this when the scope or the `Check` line surprises you, when you change
`check-scope.json`, and before you merge a PR. The rules for an author's and a
reviewer's round are in `AGENTS.md`, under Review exchange.

## The commands

- `npm run check:quick -- [test/<name>.test.ts ...]`: runs `tsc --noEmit`, the
  unit and CLI files, and existing end-to-end files the quick scope gives (see
  The scope, below), with any named besides, two at once
  (`CALLBOARD_TEST_CONCURRENCY`). It leaves out the unit and CLI files
  `check-scope.json` says the change cannot break: for docs alone, all but the
  tests that read docs; for a change that touches nothing they cover, the test
  tools' own tests. It names what it left out and why, and explains the scope
  in the summary. Named paths add files, even an otherwise omitted unit or CLI
  file. With unknown scope it selects all unit and CLI files and only named
  end-to-end files. Full or unknown scope still needs the full check. Socket
  omissions apply after selection. See “The unit and CLI files it leaves out”
  in `docs/design-m1.md`. It waits in the test queue like any other run, most
  often in the fast lane. Everything else is as in `npm test`: its own temp
  root, a tmux server per test home, the CPU gate (while it holds a run's
  files back, `callboard tests` says how many it runs at once), and the
  leftovers check. It ends with a summary of what it ran, and how each part
  ended and how long it took, and the change's scope and why; quote it in your
  round.

- `npm run test:changed -- [test/<name>.test.ts ...]`: the type check and the
  tests that bear on what changed since the last pass, uncommitted and
  untracked files included, with any named besides. It starts from the nearest
  commit of the branch with a passing recorded check (clean, whole, and
  containing the merge base), or else from the merge base. It picks the test
  files that changed, those that failed since, a small core, the light tests
  of each area the change touches, and for each changed block the cheapest
  test known to run it (`test/pick.ts`). Its summary names each file and why,
  the areas that ran and those that did not, and the changed blocks no test is
  known to run. `--list` prints that and runs nothing. A pick is a guess: it
  never counts as a full check.

## The declaration, `check-scope.json`

`check-scope.json` declares the scope rule's path classes and the quick
command (`src/core/scope.ts` reads it), and which unit and CLI files a quick
check may leave out: a class's `tests` are the only ones that read its paths,
and a set under `apart` runs only for a change to what it `covers`. Every run
records what each test opens (`test/reads-preload.ts`), and fails when a test
reads what the declaration does not say it reads (`test/reads.ts`). Add the
test or the path there, as the failure says. An end-to-end test may not read a
class that names its `tests`, such as docs: it reads a fixture. A test of the
test tools imports `test/base.ts`, not `test/helpers.ts`, which loads all of
`src/`. A full `npm test` that `callboard check` runs also records the
coverage map of the end-to-end files (`test/coverage-preload.ts` in each
process, merged by `test/coverage.ts`), which `callboard check` keeps under
the common git directory.

## The scope

Which check a round needs: what the change's scope gives. The scope is a rule
over the paths the change touches against its merge base with the task's base
branch, main unless the task names another (sessions get it as
`CALLBOARD_CHECK_BASE`; `check-scope.json`, `src/core/scope.ts`): docs
(`docs/`, `*.md` outside `src/` and `test/`, and the license files at the
top), the console page (`src/console.html` and `src/board.ts`, the board only
it reads), and unit and CLI tests need the quick check with no end-to-end
file; an end-to-end file runs itself; other code runs the end-to-end files
that ran the changed functions in the coverage map recorded for the merge
base's code; the test runner and its helpers, the engine, the tmux adapter,
the database schema, anything new to the map, and anything no class names need
the full check. A change with no map for its merge base needs the full check
wherever it touches code. A quick check may leave out unit and CLI files the
change cannot break (`check-scope.json`), and a run that did covers only a
change that needs none of them. `submit`, the review request, and
`callboard status`'s `Check` line say what the scope is, why, and whether a
recorded run covers it.

A commit that adds only docs to one whose full check passed needs only the
quick check of a docs-only change, whatever the rest of the branch touches: a
closed journal entry queues no second full run. The run it builds on is the
nearest earlier full run on the branch, whole and on a clean tree. One that
failed there is not built on, nor is one before the branch took in a newer
base. `submit`, the review request, and the `Check` line name that run. The
`Check` line builds on it only while the PR's head contains its base, as last
polled; otherwise the whole change's scope stands. CI runs everything either
way.

## Before merging

- `callboard merge` lists the PRs in the order they are to merge, and what each
  still needs. Merge the one that says `merging next`. To take another first,
  move it with `callboard merge first <task>`.

- Before merging, the lead runs what the `Check` line says the PR's change
  needs, measured from the PR's base as last polled, on the PR merged with
  current main, unless the line says the PR's head, as last polled, has a
  passing recorded run on a clean tree that covers it and contains the PR's
  base, as last polled. Then the lead confirms both still hold with the
  commands the line gives (for a quick scope, that the base has not moved),
  and reuses that run.

- Or the lead merges on CI, in place of any local run: GitHub Actions runs the
  full check on each PR merged with its base (`.github/workflows/check.yml`),
  and when the `Check` line says CI passed on the PR's head merged with its
  base, both as last polled, the lead confirms both still hold with the
  command the line gives, and runs nothing. A pass on an older base does not
  count. Where `check.full` is `ci`, Callboard has CI test each PR that is
  ready to merge again by itself when its base moves, and the line says what
  that waits for. It asks once for each head and base, whatever comes of it.
  To try again, the developer, or a lead with a `converged` delegation, runs
  `callboard ci run <task>`, as they do elsewhere. The latest run on the head
  and base decides. One that merges another PR first (`--after <task>`, or by
  itself for the next PR in order) is only reported, until the base's new tip
  is exactly what it merged first. Go by what the line says. CI starts only
  once the PR is open, when Callboard first pushes a pair task's branch, so a
  round's checks, in `AGENTS.md`, are unchanged.

- The merge need not wait for CI on a head that only closes the journal. CI
  still runs on it. The `Check` line says so when CI passed in full on an
  earlier commit of the PR merged with the base as polled, only files under
  `docs/journal/` changed since, and the latest check recorded for the head
  passed in full on a clean tree. The lead confirms the head and the base with
  the commands the line gives. If the base moved, the merge waits for a test
  against its new tip: CI, or a local check of the merge. A scheduled
  auto-merge always waits for CI on the head.

- A run that passed in part, as in an agent's sandbox, covers nothing for any
  of these: it is recorded with what it left out, and the commit still needs a
  run outside the sandbox. An author who cannot make one says so in the round
  and does not count the partial one.
