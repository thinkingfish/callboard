---
status: open
opened: 2026-12-15
updated: 2026-12-15
---

# Read CI in repositories whose check workflow has other job names

The `Check` line now counts every job of a repository's workflow named
`check`, whatever the job is called. A run stands in for the lead's check
only once GitHub says the run ended. Before, the line counted only
Callboard's own two jobs, `unit and CLI` and `end-to-end`. Callboard task
`callboard.156`, continued from `callboard.154`, which adds CI to
callboard.cc. Single-PR lifecycle: branch `ci-jobs-per-repo`.

## Goal

callboard.cc's CI (callboard.154, branch `cc-ci`) is a workflow named
`check` with one job, `check`, that prints the same `callboard check`
notice as Callboard's `.github/name-checked.sh`. `src/core/ci.ts` held
Callboard's job names as a constant (`CI_JOBS`). The poll kept only jobs
with those names (`isCiJob` in `src/prwatch.ts`), so a callboard.cc PR got
no CI sentence, and the lead could never merge on its CI. Naming
callboard.cc's job `unit and CLI` would not have helped: the line would then
have reported the `end-to-end` job as missing.

## Decision Criteria

Written after the work started, from the task's brief:

1. A PR whose CI run has one passed job named `check`, which names the
   polled head merged with the polled base, gets the stand-in sentence
   (`test/cli-ci.test.ts`, `test/ci.test.ts`).
2. Callboard's own two-job run reads exactly as before.
3. The line still refuses to stand in when a job of the run failed, has not
   finished, names different commits or none, or may not have started yet.

## Scope

In: which jobs count as the CI check's, and how the poll knows a run's jobs
are all present. Out: a check workflow with a name other than `check`. Both
repositories name it `check`, so the name stays a constant (`CI_WORKFLOW`).

## Design and Implementation

The brief offered three rules. This change takes the first:

- **Count every job of the `check` workflow (taken).** It needs nothing
  from the repository beyond the workflow's name and the notice, both of
  which callboard.cc already has. A job that writes no notice still keeps
  the run from standing in, as before.
- **Read the job names from `.github/workflows/check.yml` at the head.**
  Rejected: it takes a contents read per head and a YAML parser, and a
  matrix job's check runs are named after its matrix values, which the file
  does not spell out.
- **A Callboard config file that declares the jobs.** Rejected: a second
  record of what the workflow already says, and it would have to change
  beside every edit to the workflow.

**Missing jobs.** Under the old rule, "missing" meant a listed name with no
check run. Under the new rule, the run defines its own jobs. But a job that
waits on another (`needs:`) may not be among the head's checks until it is
queued. That is unverified here, since neither repository's workflow has
`needs:`. If it holds, a run whose first job passed would look complete. So once every job seen in the latest run has finished,
the poll asks `gh api repos/<o>/<r>/actions/runs/<run>` whether the run
ended (`runToRead`, `runEndedIn`), and marks the run's jobs `runEnded`, kept
in `prs.ci_json` with the rest. Until then the line says `CI passed on ...
so far (...), but run <n> has not ended as last polled, and a job of it may
yet start, so it does not stand in`. A run that is still going, or a read gh
refuses, is asked about again on the next poll, even of an unchanged PR, as
an unread job's annotations already are. Once the run has ended, the poll
does not ask about it again. A job run again in an ended run is a new check
run without the mark, so the run is asked about again once that job
finishes.

GitHub marks a run completed a little after its last job finishes, so the
first read often finds it `in_progress`. That costs at most one more read on
the next poll.

The old test that pinned `CI_JOBS` to `check.yml` now checks that every job
of Callboard's `check.yml` runs `.github/name-checked.sh`. A job without it
would keep Callboard's own CI from ever standing in. The user guide's
merge step (`docs/guide/checks.md`) says the same rule.

## Evidence

- Before the fix, against the old `src/`, `npm test -- test/cli-ci.test.ts`
  failed the new test "a repository whose check workflow runs one job of
  another name has CI stand in on that job": the line ended
  `... The check before merging runs in full.`, with no CI sentence
  (measured).
- After it, `test/ci.test.ts` and `test/cli-ci.test.ts` pass (measured).

## Outcome

Open until the PR merges.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: tests first, for the core rule
  and the poll.
- `engineering-journal`: this entry.
