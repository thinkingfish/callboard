---
status: open
opened: 2027-01-01
updated: 2027-01-01
prs: []
---

# Move publishing into directories of its own

Callboard task `callboard.287`, idea I556. Single-PR lifecycle for the branch
`move-publishing`, which merges this entry. It builds on
[nested tests](2027-01-01-nested-tests.md) (`callboard.286`).

## Goal

The code and tests of publishing are in `src/publishing/` and `test/publishing/`, and
nothing behaves differently. It is the first workflow to move, so it also shows
how the next ones should.

## Decision criteria

Written before any file moves.

1. Every test file runs in the tier it had, locally and in CI.
2. A change to a moved file picks the tests it picked before, or the difference is
   explained.
3. `git diff -M` shows each moved file as a rename. In it, only import lines, and
   comments or strings that name a moved path, change.
4. Each path's class, its covering sets, and whether the advisor reads it are as before.
5. No file is left at an old path.

## Plan

### What decides where a file goes

Almost every file here is imported from outside publishing, so imports alone do not
decide. The question is: **would another workflow need this file if Callboard
published nothing?** If so, it is a shared helper and stays. If others only ask
publishing to act, or how a publish stands, it moves.

### Files that move

Names stay the same, so the tier in a test's name does too.

| To `src/publishing/` | What it does |
| --- | --- |
| `publish.ts` | Pushes, opens the PR, and sets its text |
| `briefingpost.ts` | Posts the advisor's briefing on the PR |
| `ghwrite.ts`, `guardedwrite.ts` | The child that reads, checks, and writes to a PR |
| `codediff.ts` | The change a PR body describes. Only the approval dialog uses it |

To `test/publishing/`, 11 files:

- Unit: `codediff`, `publish-decision`, `publish-pass`, `publish-sequences`.
- CLI: `cli-draft-pr`, `cli-outage`, `cli-outage-left`, `cli-publish`,
  `cli-publish-briefing`, `cli-stale-text`.
- End-to-end: `e2e-publish`.

`cli-outage` and `cli-outage-left` move although `outage.ts` stays: they test what
becomes of an approved publish.

### Files that stay

| In `src/` | Who else uses it | Its tests, which stay in `test/` |
| --- | --- | --- |
| `github.ts` | Launching, CI runs, schedules, tasks, the writer | `cli-slow-github` |
| `outage.ts` | Starting a session again, the advisor, the writer, `github.ts` | `ghwrites`, for the rules under it |
| `privacy.ts` | Reviews, docs, CI runs, the advisor, schedules | `cli-private-range` |
| `prwatch.ts` | Checks, closing, parking, reviews, schedules, stacks. They need a PR's state also when its author opened it | `cli-prwatch`, `e2e-prwatch` |
| `conflicts.ts` | Reviews, stacks, speakers | `conflicts`, `cli-conflicts` |
| `documents.ts` | Questions, and the files of a delegate's question (`standing.ts`) | `documents` |

- **`src/core/`** stays whole, by the task's rule. `publish-decision` tests only
  `src/core/publish.ts`. It moves, since no other workflow uses that file.
- **`src/cli/publishing.ts`** stays with the other commands.
- **`test/fake-gh.ts` and `test/gh-here.ts`** stay: `test/helpers.ts` gives them to the
  tests of every workflow. So does `cli-gh-here`, their test.

### What else changes

- **`test/areas.json`**: the area keeps every file it has, at its new path. It also
  keeps the helpers that stay. An area is what a change picks, a directory is where
  code is, and changing the area would change the picks.
- **`check-scope.json`**: the four files the advisor reads, by name. A glob would add
  `codediff.ts`, which it does not read today.
- **`test/cpu-limits.json`, `test/size-limits.json`, `test/ci-times.json`**: new keys,
  same values.
- **Paths in code**: `test/gh-here.ts` and `test/cli-gh-here.test.ts` name
  `ghwrite.ts`, and `test/routing.test.ts` names three
  moved files.
- **Docs**: `docs/agents/code-map.md`, `docs/agents/tests.md`, and `docs/design-m1.md`.
  Links in the guide to a file at a fixed commit stay right, and older journal entries
  are records, so neither changes.

### How I will show that nothing else changed

1. **Tiers and CI**: the list of test files, each one's tier, and `node test/parts.ts N 6`
   for the six parts, before and after, with new paths mapped to old ones. The lists must
   have the same files. With equal times the order in a part may follow the path.
2. **Picks**: for each moved source file, and each helper that stays, I run the pick
   rule on a change to each recorded line, before and after, with the records' paths
   mapped. The picks must be the same.
3. **Code**: for each moved file, I resolve each import to a file, map the old paths to
   the new, and compare. All other lines must be equal but for those that name a path,
   and I list these.
4. **Scope**: the class, covering sets, and advisor lists of every path, before and after.
5. **Runs**: the type check, the quick check with `e2e-publish` and `e2e-prwatch`, and CI's full check.

No test fails first, since nothing behaves differently. These comparisons and the
existing tests stand in for one.

### Risks

- **A watcher that runs while its checkout is updated.** It starts
  `src/ghwrite.ts` by its path for each write to a PR, and that path will be gone. From
  reading the code, until it is restarted each open or edit fails, writes nothing to GitHub, and waits for
  `callboard pr retry`. So the watcher has to be restarted right after the merge is
  pulled. The PR body will say so.
- **No records for the new paths.** Until a moved test has passed once, its time and the
  blocks it ran are unknown. Until then a change in a moved file can pick fewer
  tests, and CI still runs them all.
- **Open branches that change a moved file.** Git follows a rename when it merges, but a
  new import in such a branch keeps its old path. The type check names each one.

## Appendix: Skills Invoked

- `engineering-journal`: this entry.
- `technical-prose`: its wording.
