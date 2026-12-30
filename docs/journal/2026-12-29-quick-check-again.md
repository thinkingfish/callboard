---
status: shipped
opened: 2026-12-29
updated: 2026-12-29
prs: [202]
beta_skills: [pr-guide]
---

# Make the quick check quick again

`npm run check:quick` ran every unit and CLI file for any change: 137
files, about 2,050 s of test time in all as each last passed. A one-line
docs fix waited for the drafts of PRs and the test queue's own tests. This
is `callboard.226`, on the branch `quick-again`.

## What changed

- **A docs-only change runs only the tests that read docs.** The class
  `docs` in `check-scope.json` names them (`tests`): three today.
- **The test tools' tests run only when what they cover changes.** Two sets
  under `apart` in `check-scope.json` name twelve test files and all they
  read. They took about a fifth of the unit and CLI time.
- **Docs added to a commit whose full check passed need only the docs
  check.** The developer added this rule during the task: three PRs that
  day each queued two full runs, 16 to 40 minutes each, for 16 to 32
  journal lines. The Check line, `submit`, and the review request name the
  full run they build on. It does not hold once the base moves or anything
  but docs changes.
- **A run fails when a test reads what the declaration does not say.**
  Every run records the project files each unit and CLI test opens, lists,
  or loads, its child processes too (`test/reads-preload.ts`).
- **What was left out is on record.** The output, the check record, and the
  scope's words name it with the reason. A run covers a change only when
  the change needs none of the files the run left out. An older Callboard
  does not count such a record at all.
- **A unit or CLI file may use so much CPU time and no more**
  (`test/cpu-limits.json`).
- **The slowest files are trimmed** (below).

CI is as it was: `npm test` runs every file. A change that cannot be read,
or touches a path in no class, leaves nothing out.

## Why the coverage map does not choose the tool tests

The brief asked for the map if it could. It cannot today:

- It records the end-to-end tier only.
- About half of the last 25 commits on main have a map.
- 28 of the last 33 merges that touched `src/` change top-level code, which
  selects every test that loaded the module. Nearly every test loads all
  of `src/` through `test/helpers.ts`.
- It sees functions that ran, not files read as text.

So the sets are written down, and the recorder checks them on every run.
To keep the sets small, the tool tests import `test/base.ts`, which loads
nothing of Callboard's, and the runner reads its queue files through
`src/testqueuefiles.ts`, which does not load the database. Of the last 33
merges that touched `src/`, 23 would have left the runner's tests out; it
was 15 before that split.

## What the recorder does not see

- A file another program opens by a name that was not on its command line.
- A process started with its environment cleared by another program
  (`env -i`).

Its first runs of the whole suite named a dozen files that read nothing of
the kind: `git init` or a clone elsewhere, an empty path, a hook payload
whose text mentions `git checkout`, `--kind docs`, `command -v git`. It now
splits only what a shell runs, and leaves Node and `callboard` to record
what they read themselves. The cases are in
`test/cli-check-scope.test.ts`.

The first review found two more:

- An end-to-end test that read docs was told to add its name to the class,
  which silenced the check and still ran no end-to-end file for docs. It is
  now refused, named or not, and told to read a fixture.
- `node -e 1 <word>` failed when the word was too long for a file's name,
  and counted as a read when it was a file's name. The word is now ignored.

Fixing the second showed a third: a word too long for a name in a shell's
script dropped every read of that command. It now drops only the word.

## Docs after a full check, for this branch

The rule reads the declaration at the merge base, whose `docs` class names
no tests until this branch merges. So this branch cannot use its own rule:
its last docs-only commit still needs the full check.

## The limit on CPU time

`test/cpu-limits.json` allows a file 75 s, and six files more, each with
its reason. On a run of the whole tier at a load average near 30, the
largest file without a limit of its own used 49 s. The time on the clock
doubles under load; CPU time moved little: `cli-slow-github` used 74.8 s in
one run and 71.2 s in another. The limits leave about half as much again
over what was measured. `cli-draft-pr` used 187 s, and has another task.

A run past a limit fails on a developer's machine. In CI, whose processors
differ, it only says so. The author shares the file's setup, splits it, or
raises its limit with a reason the reviewer weighs.

## What made the slow files slow

Seconds on the clock, main's version and this branch's run side by side on
a machine whose load average was above 30:

| File | Before | After | What went |
| --- | --- | --- | --- |
| `cli-slow-github` | 243 | 159 | converging, and opening a PR, for each of 20 tests, now once |
| `cli-publish-briefing` | 176 | 116 | the same for each of 16 tests |
| `typing-release` | 146 | 36 | a Node process for each hook and command |
| `speakers` | 75 | 23 | the same |
| `typed-hold` | 47 | 29 | the same |
| `message` | 30 | 16 | the same |
| `waiting` | 54 | 44 | the same |

A full run on the fixture project slept 2 s before its first admission
check and 10 s between checks, as `quick()` in `test/runner-helpers.ts` did
not set the 200 ms its neighbor `runner()` sets. Set, one such run takes
1.2 s, not 3.0 s. Measured at different times, so only roughly: `runner`
went from 138 s to 91 s, and `runner-queue` from 82 s to 66 s.

No test was removed or merged, and none checks less. The tests of
`cli-slow-github` and `cli-publish-briefing` that shared a preparation are
now subtests of one test, each from a fresh copy of the saved home. Hooks
run through the CLI's `main()` in the test's process, as other CLI tests'
commands do. In `typing-release`, one test of each harness still runs
`callboard hook claude` and `callboard hook codex` through the binary, as
the harnesses do; the end-to-end tests run only `hook fake`.

## The quick check, before and after

Main at `515f097` and this branch at `2a38963`, started together in fresh
clones on a machine at a load average of 20 to 30. On main a docs-only
change and a `src/` change run the same unit and CLI files, so one run
stands for both. The docs-only run started two minutes into the others.

| Change | Before | After | Files run | Test time in all |
| --- | --- | --- | --- | --- |
| docs only | 876 s | 42 s | 136, now 3 | |
| `src/journal.ts` | 876 s | 860 s | 136, now 125 | 2,658 s, now 2,071 s |

So a docs-only change is quick again, and a `src/` change is not. It has
22% less to run, but on a machine this busy that did not show on the clock:
the CPU gate held back 124 files, down to one at once. The one-run times of
a file vary by a fifth either way at this load (`cli-draft-pr`, unchanged,
took 244 s and 288 s). That file is now the longest by far, and
`callboard.223` has it.

## Tests that failed first

Each run was on the code before the behavior, with only the types and an
empty rule stubbed, so a test failed for what it asks and not for a
missing import.

- `test/scope.test.ts`: `a docs-only change leaves out every unit and CLI
  file but those its class says read docs, and says why` failed as the need
  had no `left`; `a run that left files out covers only a need that leaves
  them out too` failed with `the need has every file run`; `tests of a set
  run only when the change touches what the set covers` failed as nothing
  was left out.
- `test/cli-check-scope.test.ts`: the tests that `check:quick` leaves files
  out and says which, that `callboard check --quick` records them, and that
  a run fails when a test reads an undeclared file: 3 failed, 0 passed.
- `test/cpu-limit.test.ts`: 3 failed, 1 passed, among them `a run fails
  when a file uses more CPU time than its limit`.
- Docs added after a full check: `a commit that adds only docs to one whose
  full check passed needs only the docs check`, `a full check is built on
  only where it passed whole on a clean tree`, and `check:quick on docs
  added to a commit whose full check passed`: 3 failed, 0 passed, each as
  the need was still the full check, or the CLI file ran.
- The recorder's false reports: `reads-nothing.test.ts reads ./, any file
  (git init)`, and then `reads docs/notes.md, any file (git show)` for text
  alone, each before its fix.
- From the first review: `an end-to-end test may not read a class's files
  even where the class names it` failed as the message said to name the
  test; `a run fails when a test reads a file of a class that does not name
  it` failed on `node -e` with `ENAMETOOLONG` and a read of
  `docs/notes.md`, and again, that fixed, on the long word in a script.

All pass after. The trims change no behavior, so they have no test of
their own: the same tests pass before and after.

## Outcome

[PR #202](https://github.com/thinkingfish/callboard/pull/202) merges the
branch `quick-again`. Checked on `eec6586`:

- `npm run check` passed on a clean tree: 97 unit, 40 CLI, and 42
  end-to-end files, in 618 s once it started. The recorder named no
  undeclared read, and no file passed its CPU limit.
- CI's two jobs, which run every file on the PR merged with its base,
  passed.
- The review converged after one round of findings, both fixed.

A docs-only quick check went from 876 s to 42 s. One for a `src/` change
did not get faster on the clock. The times were not measured again after
the docs-after-a-full-check rule and the review's fixes.

## Skill feedback

### pr-guide (beta)

- **Confirmation:** asking what the opening would mislead by leaving out put
  the `src/` result beside the docs one, not under validation.

## Appendix: skills invoked

The session's context was compacted once, so this list may be short.

- `superpowers:test-driven-development`: the rules, the recorder, the limit.
- `superpowers:receiving-code-review`: the review's two findings.
- `pr-guide` (beta): the PR's body.
- `engineering-journal`: this close.
