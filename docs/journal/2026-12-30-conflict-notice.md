---
status: open
opened: 2026-12-30
updated: 2026-12-30
---

# Tell an author which files conflict when main moves

Callboard task `callboard.253`, branch `ci-conflicts`, which merges this entry.
Single-PR lifecycle. It implements "The conflict notice", PR 4 of the plan in
`docs/journal/2026-12-30-ci-first.md` (branch `ci-first`, task `callboard.233`),
which converged there after three rounds. Implementation starts once that branch
merges, from main after it.

## Goal

An author whose branch conflicts with its base learns which files conflict, and
learns it with the reviewer's findings when a round is in progress, so that one
revision answers both.

## Decision Criteria

Written before the implementation.

1. The conflict prompt names every file `git merge-tree` reports against the
   base as fetched, and no other. Refuted by a missing or extra file.
2. Nobody is prompted about a conflict while the reviewer holds the turn.
   Refuted by a handoff created then.
3. Findings on a branch that conflicts bring the files and ask for the merge in
   the same revision, with a PR or without. Findings on one that does not
   conflict read as today.
4. A fetch that is slow, fails, or has no origin never loses or blocks a
   prompt. Refuted by a findings prompt that is never sent.
5. A conflict with another open PR prompts nobody. It shows on the `Check` line.

## Evidence

Read on `ci-first` at `8bdae89`.

- `ensureFollowUps` (`src/engine.ts`) creates the conflict prompt only once the
  review has converged and the PR's head is the converged commit, once for each
  head. So a round in progress is not interrupted today. What is missing is the
  notice with the findings.
- `composePrompt` writes the findings prompt inside `ensureHandoff`. There, a
  `GithubPending` from a fetch would end the task's whole pass as an error, so the
  fetch has to come before the handoff is made.
- `fetchBase` (`src/launch.ts`) writes only `refs/remotes/origin/<base>`, and under
  the tick lock it throws `GithubPending` while origin is slow. A call is ended
  after 60 s, and the function then says the fetch failed.
- `callboard status` alone builds the `Check` line (`src/view.ts`), so the
  comparison with other PRs costs a board build nothing.

## Design

- **One reader**, `src/conflicts.ts`: fetch the base, then
  `git merge-tree --write-tree --name-only -z` of the base and the commit. It
  gives the files, none, or unknown. Exit status 1 is a conflict. Any other
  failure is unknown, and the text then names no file.
- **The conflict prompt** lists the files. When git finds no conflict or cannot
  tell, it reads as today, since GitHub said there is one.
- **The findings prompt** gains a step when the branch conflicts: main moved,
  these files conflict, merge it in this revision. The base is the PR's as
  polled, else the task's. The prompt waits for a slow fetch for later passes,
  at most the 60 s limit. After a failed fetch, the base as last fetched stands.
- **Where the base's history is linear**, the findings prompt names the files but asks
  for no merge: the rebase prompt follows the convergence, as today.
- **The `Check` line** compares the PR's head with the head of each other open PR
  of the same workspace, repository, and base. It skips a pair when either PR
  conflicts with the base itself, as that is told already, or when a head is not
  in the repository.

File names are data from the branch: they are cleaned of control characters, and
a long list is cut with a count.

**A reading of the plan.** "A branch with no PR yet is covered the same way":
findings name the conflict before there is a PR. After a convergence, the
conflict prompt follows once the PR is open, which with drafts on is at once.

## Tests first

- A unit test of the reader on real repositories: a conflict, none, a base only
  origin has moved, a failed fetch, no origin, and odd file names.
- CLI tests: findings with a conflict, with and without a PR; no handoff during
  the reviewer's turn; the conflict prompt after a convergence; a slow fetch; the
  `Check` line.

## Outcome

Open: nothing is implemented yet.

## Appendix: Skills Invoked

- `engineering-journal`: this entry.
