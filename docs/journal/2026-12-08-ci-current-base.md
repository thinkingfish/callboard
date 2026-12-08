---
status: open
opened: 2026-12-08
updated: 2026-12-08
---

# Judge a PR's check on its base branch's tip, not on baseRefOid

The PR poll now reads the tip of a PR's base branch from GitHub on each
poll of an open PR, and stores that as the PR's base, in place of `gh`'s
`baseRefOid`. So `callboard status`'s `Check` line accepts a CI pass on
the PR's head merged with the base branch as it is now, and the commands
the line gives the lead confirm that same tip. Callboard task
`callboard.146`, idea I226. Single-PR lifecycle: branch `ci-current-base`.

## Goal

GitHub does not move a PR's `baseRefOid` when its base branch moves. The
`Check` line compared CI's notice ("head X merged with base Y") with that
stale commit. So it refused a CI run on the PR merged with current main,
and the lead had to read each run's log to see what it checked. Seen on
PR #116: CI ran merged with main at fe95ae2, `baseRefOid` still said
452ace6, and the line said the pass was "not on its base as polled" (the
idea's record; not re-measured here). Since the lead merges on CI, every
PR opened before the latest merge to main needed a local check or a fresh
push.

## Decision Criteria

From the task's brief, written before the work:

- A PR whose `baseRefOid` is stale, but whose CI ran merged with the base
  branch's current tip, is accepted.
- One whose CI ran on an older tip is not.
- The confirm command the line gives checks the same thing.
- Every other decision that reads the PR's base as polled is either
  moved to the tip or said not to need it.

## Scope

In: the PR poll (`src/prwatch.ts`), the `Check` line's CI part
(`src/core/ci.ts`) and its reuse-a-recorded-run part (`src/core/check.ts`,
`src/scope.ts`). Out: how CI itself runs (`.github/workflows/check.yml`
already checks the PR merged with its base at the time of the run).

## Evidence

- `src/prwatch.ts` read `baseRefOid` into `prs.base_oid`, and
  `src/scope.ts`'s `mergeCheck` used that one value for three things: the
  commit CI's notice must name, the commit a recorded run's head must
  contain to be reused, and the base a quick scope is measured from.
- The confirm commands read `baseRefOid` too (`gh pr view --json
  headRefOid,baseRefOid`), so even a lead who checked them by hand
  compared against the stale commit.
- `src/publish.ts` already read a branch head from GitHub with `gh api
  repos/<repo>/git/ref/heads/<branch> --jq .object.sha`, and the fake
  `gh` already answers it from the repository standing in for GitHub.

## Design and Implementation

- **One value, moved at its source.** The poll reads the base branch's
  tip with that same `gh api` call (`githubHead`, moved from
  `src/publish.ts` to `src/privacy.ts` beside `gh`) and stores it as
  `Polled.base`; `baseRefOid` is no longer asked for. Since all three
  uses above take the base from the poll, all three now follow the tip.
  They should: a merge merges with the tip, so CI's pass, a reused run's
  containment, and a quick scope's measurement are all about the tree a
  merge makes only when measured from the tip. A head that contains the
  stale `baseRefOid` but not current main was reusable before; it is not
  now.
- **Read only for an open PR.** A merged or closed PR gets no tip read,
  and its base is null; nothing reads the base of a PR that is not open.
- **A failed read fails the poll.** A tip read that `gh` refuses (other
  than a 404) fails the poll as a whole, reported once with the step named
  (`gh api's read of main's tip failed: ...`) and backed off, as a failing
  `gh pr view` is. Falling back on `baseRefOid` would bring back the stale
  judgment silently. A 404 (no such branch) leaves the base null, and the
  line says nothing is reusable.
- **The base moving is news.** The tip is part of what the poll
  fingerprints, so a poll after main moves records the new tip.
- **The branch the PR targets, not the task's base.** The poll reads the
  tip of the branch the PR targets (`baseRefName`), and status now names
  that branch too (`PolledPr.baseRef`); before, it named the task's
  configured base, so a PR into release told the lead to read main's tip
  (review round 1).
- **Confirm commands.** The line now tells the lead to confirm the head
  and the branch the PR targets with `gh pr view <n> --json
  headRefOid,baseRefName` (`confirmPr`), since a PR retargeted after the
  poll keeps its head, and the base with `gh api
  repos/<repo>/git/ref/heads/<base> --jq .object.sha` (`tipCommand` in
  `src/core/check.ts`): the same read the poll made. The branch name is
  percent-encoded a segment at a time in that path (`githubRefPath`, which
  the poll and publish's head read use too): gh reads a `#` as a fragment,
  so `release#1` was asked for as `release` (review round 3). What the
  encoding leaves that a shell would read (a quote, a parenthesis, `*`) is
  shell-quoted in the printed command (review round 1). For a full-scope reuse it asks for `git merge-base
  --is-ancestor` with the commit that command shows.
- **Conflicts need nothing.** Conflict follow-ups read GitHub's
  `mergeable`, which GitHub computes against the current base, keyed by
  the head; they never read `base_oid`.

## Outcome

Open: under review.

## Deferred or Reopen Items

None.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`
- `engineering-journal`
