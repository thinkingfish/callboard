---
status: shipped
opened: 2026-12-30
updated: 2026-12-30
prs: [216]
---

# Tell an author which files conflict when main moves

Callboard task `callboard.253`, branch `ci-conflicts`, which merges this entry.
Single-PR lifecycle. It implements "The conflict notice", PR 4 of the plan in
`docs/journal/2026-12-30-ci-first.md` (task `callboard.233`, merged as PR #215),
which converged there after three rounds. This branch builds on main after it.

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

Read on `ci-first` at `8bdae89`, and checked again on main at `bde7fcd`.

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

- **One reader**, `src/conflicts.ts`: `git merge-tree --write-tree --name-only -z`
  of the base and the commit, once the engine has fetched the base. It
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

## Decisions made while implementing

- **The branch's tip is tried, not the commit reviewed.** An author may merge the
  base in while the review goes on, and must not then be told of a conflict that is
  gone. The conflict prompt still reads the PR's head, which it names.
- **The rule for a linear history is read with the findings.** A poll reads it only
  once GitHub reports the conflict, and there may be no PR yet. So the findings prompt
  asks GitHub itself, only when the branch conflicts. If GitHub cannot say, the
  author merges, as in the conflict prompt.
- **`ensureHandoff` may now wait for a fetch.** Only new findings do. The rest of the
  pass goes on, and nothing is written before the answer. `callboard relay show`
  fetches and waits too, since with delivery off it is the author's only prompt. A
  prompt not sent yet that is made anew does not fetch, and says that the rule for a
  linear history was not checked.
- **The `Check` line says "may conflict".** Two heads that conflict can still merge one
  after the other when they left the base at different points. Review round 1 showed it.
  Only tasks still watched are compared: a closed one keeps its PR as last polled.
- **Names are quoted**, on one line each, at most 30 in a prompt and 5 on the `Check`
  line, then a count.

This follows the plan of `callboard.233`. It adds the linear-history case for
findings, which that plan does not mention.

## Outcome

Done on `ci-conflicts`.

| Criterion | Shown by |
| --- | --- |
| 1. Every file and no other | `test/conflicts.test.ts`, and the conflict prompt in `test/cli-conflicts.test.ts` |
| 2. Nobody interrupted | The first case of `test/cli-conflicts.test.ts`: main moves, three passes, no new handoff |
| 3. Findings bring the files | The same case, without a PR; the retargeted PR's case; the two controls without a conflict |
| 4. No fetch blocks a prompt | The failed and the slow fetch there. The tests of the reader cover a repository with no origin |
| 5. Another PR is only a note | The two cases of another open PR there, one with a closed task |

The review's round 1 had three findings, all fixed: manual relay did not fetch or read the
rule for a linear history, the `Check` line promised a conflict that may not come, and a closed task's
PR was still compared.

CI's first run on the draft PR failed one new test, the slow fetch's, and only there. The test
moved origin's main with a push to its URL. From git 2.56, which the runner has, such a push also
moves `origin/main`, so the test's base was not behind. Origin now takes the commit
itself. The code did not change.

Not shown: a conflict on a real PR. Two costs are not measured: a findings
prompt now makes one fetch, and `callboard status` tries one merge for each pair
of open PRs into one base. `git merge-tree` also writes objects, which git's own cleanup
removes.

Open: an author sent on to implement a converged plan is not told of a conflict then.
The findings on the implementation, or the conflict prompt after it converges, are the
first to say so. The plan does not ask for more.

## Appendix: Skills Invoked

- `engineering-journal`: this entry.
- `superpowers:test-driven-development`: the tests, seen failing first against a reader that knew nothing.
