---
status: shipped
opened: 2026-12-08
updated: 2026-12-08
prs: [125]
beta_skills: [pr-guide]
---

# Start task branches from the remote base, and fix conflicts by merging it

## Goal

Two bugs cost a merge round and a catch-up review on most PRs opened after
main moved (ideas I238 and I106):

- **I238.** `src/launch.ts` made a new task branch with
  `git worktree add -b <branch> <path> <task.base>`, so the branch started
  from the local base, which may be far behind origin. Seen on
  callboard.141 (callboard.cc's local main three merged PRs behind
  `origin/main`, so PR #7 opened conflicting) and on callboard.138 (PR #123
  conflicted with two PRs merged since it started).
- **I106.** When a task's open PR conflicted with its base, Callboard told
  the author to rebase and submit with `--rebase-of`; the rebased branch
  then needed a force push that Callboard never makes, so it fell to the
  developer. Merging the base in resolves the same conflict without
  rewriting history, and the callboard repository squash-merges, so the
  merge commit leaves no trace.

## Decision Criteria

Written at the start, from the brief:

1. A repository whose local base is behind origin, started as a task: the
   new branch contains origin's tip, and the local base has not moved.
2. A conflicting PR's prompt says merge, and the merged branch is pushed
   by Callboard without force.
3. A repository that requires linear history still gets the rebase prompt.

## Scope

In: where a new branch starts, what the plan and the start line say about
it, the conflict prompt and how Callboard picks merge or rebase. Also the
two places that measured a change from the local base alone (scope, and
the docs behavior-change check), since a branch that starts ahead of a
stale local base would otherwise count origin's merged commits as its own.

Out: the follow-up's kind and key stay `rebase` / `rebase:<head>`, so a
conflict already told before this change is not told again.

## Evidence

- `src/launch.ts` (before): `git(task.repo, ['worktree', 'add', '-b', task.branch, p.worktree, task.base])`.
- `src/core/prompts.ts` (before): `rebasePrompt` said
  `git rebase origin/<base>` and `--rebase-of`, whatever the repository.
- The callboard repository on GitHub, read with `gh api` on 2026-12-08: no
  ruleset on main (`[]`), main unprotected, and only squash merges allowed.
  It gets the merge prompt.

## Design and Implementation

**Where a branch starts** (`branchStart` in `src/launch.ts`). Before it
makes a new branch, the start fetches
`+refs/heads/<base>:refs/remotes/origin/<base>` from origin, with
`GIT_TERMINAL_PROMPT=0` and a 60-second limit. The branch starts from
origin's tip when the local base is behind it, the same, or missing;
otherwise (the local base has commits origin lacks, or origin has no such
branch) from the local base. A failed fetch is said in the start line, and
origin's base as last fetched stands in. The branch is made from the
commit, not from `origin/<base>`, so git sets up no tracking. Nothing
writes `refs/heads/<base>`, and no checkout is touched.

`callboard plan` says where the branch would start, as origin was last
fetched, with how far behind the local base is; the start line (and the
event log, `branch-started`) says where it started. A reviewer that starts
before the branch exists is detached at the same commit.

**Measuring from the right base.** `forkPoint` in `src/privacy.ts` already
took the newer of the merge bases with `<base>` and `origin/<base>`, so the
privacy scan, the journal follow-ups, and `hasCommits` were right.
`scopeFor` (`src/scope.ts`) now passes both refs to `git merge-base`, and
the docs behavior-change check (`forkPoint` in `src/docs.ts`) calls the
privacy one. A PR's scope measured from its polled base commit is unchanged.

**The conflict prompt** (`conflictPrompt` in `src/core/prompts.ts`). By
default the author merges `origin/<base>` in one merge commit, reruns the
checks, and submits a normal revision with a note pointing the reviewer at
`git show --remerge-diff HEAD`; the push that follows convergence is the
ordinary one, which `src/publish.ts` already makes for a commit that
descends from the PR's head. Rebase stays for a repository that keeps the
base's history linear. The watcher (`linearHistory` in `src/prwatch.ts`)
reads that with `gh api` once each time a PR begins to conflict, and keeps
the reason in `prs.linear_history`:

- a ruleset on the base requires linear history (`rules/branches/<base>`);
- the base's classic protection does (`branches/<base>/protection`,
  readable by the repository's admins only; a failure reads as no);
- the repository merges pull requests only by rebase.

Anything gh cannot read counts as no requirement: merging is the default.

**Review round 1.** Four findings, all fixed with a test that failed first:

1. The start's fetch also applied origin's configured fetch mapping, so a
   mapping such as `+refs/heads/main:refs/heads/main` moved the local base.
   It now passes `--refmap=`, so only `refs/remotes/origin/<base>` is
   written.
2. The review steps and the bridge's rounds still measured from the local
   base, which may be stale or missing. `baseRefOf` (`src/privacy.ts`) gave
   the ref the branch started from, by the same rule as `branchStart`
   (round 3 replaced it with `baseRefFor`, below). `TaskCtx.baseRef` carries it, the review request names it, and every
   reviewer and author round passes it to the bridge as `--base`.
3. Submit checked a commit only against the local base, so it accepted a
   commit of origin's base as the task's work. It now checks against
   `baseRefOf`.
4. The conflict prompt named the task's base even after the PR was
   retargeted. It now names the PR's base as polled. The watcher reads the
   linear-history rule again when the base changes while the PR still
   conflicts, and the follow-up's key carries the base when it differs from
   the task's.

**Review round 3.** Two findings, both fixed with a test that failed first:

1. The private-name prompt said `git reset --soft origin/main`. Once
   another launch refreshed `origin/main` past the branch's fork, that
   reset kept the branch's old index on the newer base, so committing again
   would revert what origin merged since. The prompt now names the fork
   commit itself (`forkPoint` at the converged commit).
2. `baseRefOf` compared the two base tips without the revision, so a local
   base that gained a commit of its own after launch switched review and
   submit back to it. `baseRefFor(repo, base, revision)` replaces it: of
   the base and `origin/<base>`, the one the revision forked from latest,
   the base as named on a tie. Review prompts pass the commit under review,
   and submit passes the branch tip.

**Review round 10** (after merging main with PR #124): the linear-history
reads put the base's raw name in the rules and protection paths, so a `#`
in it (`release#1`) ended the path and read another branch's policy. Both
paths now encode each part of the name, as PR #124's `githubRefPath` does
for the tip.

## Outcome

Shipped on branch `base-and-merge`, which merges it in PR #125. All three
decision criteria are met, each by a test that failed on the code before
its fix:

1. A local base behind origin: the new branch is origin's tip, and the
   local base is unmoved (`test/cli-launch.test.ts`), also under an origin
   fetch mapping that targets the local branch.
2. A conflicting PR gets the merge prompt, and Callboard pushes the merge
   commit without force (`test/e2e-prwatch.test.ts`, "a PR that conflicts
   with main is fixed by merging main in").
3. A repository whose ruleset requires linear history still gets the
   rebase prompt (`test/e2e-prwatch.test.ts`, with the fake `gh`).

codex-reviewer converged at round 5 on e672670 after findings in rounds 1
and 3. `callboard check --task callboard.145` (`npm run check`) passed on
e672670 on a clean tree in 10m 06s.

## Deferred or Reopen Items

- The rebase path is checked against the fake `gh` only, not against a
  real repository with linear history. Reopen if a real one gets the merge
  prompt, or its rule is misread.
- Classic branch protection can be read only by the repository's admins;
  for anyone else a linear-history requirement there reads as none, and the
  author merges. Reopen if that case comes up.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — "Report validation at its actual strength" put the one
  material gap (the rebase path checked against the fake `gh` only) in the
  body beside the passing checks, rather than leaving it to this entry.

## Appendix: Skills Invoked

- `superpowers:test-driven-development` — each fix started from a test that
  failed for the reason the bug names.
- `engineering-journal` — this entry.
- `pr-guide` (beta) — the PR body of #125.
