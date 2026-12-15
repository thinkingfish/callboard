---
status: shipped
opened: 2026-12-15
updated: 2026-12-15
prs: [138]
beta_skills: [pr-guide]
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
check run. Under the new rule, the run defines its own jobs, and the head's
checks show them only as far as the run has got. A job that waits on
another (`needs:`) may not be among them until it is queued. That is
unverified here, since neither repository's workflow has `needs:`. Two jobs
can also share a name.

The first revision (6e94f0b) asked gh only whether the run had ended, and
then trusted the jobs the poll had already seen, deduplicated by name.
Review round 1 found two ways that let CI stand in wrongly. Both were
reproduced against that commit:

- If a dependent job finished between the poll's read of the checks and its
  read of the run, the run's end marked the earlier subset as complete,
  even when the run concluded `failure`.
- With two jobs named `build`, one without a notice, the dedup by name kept
  only the job with the higher id.

Now, once every job the head's checks show of the latest run has finished,
the poll asks `gh api repos/<o>/<r>/actions/runs/<run>` whether the run
ended. Once it has, the poll reads all its jobs, of every attempt
(`.../jobs?filter=all&per_page=100 --paginate --slurp`).

`readEndedRun` accepts the list only when it is whole:
- every page gives the same `total_count`, and that equals the number of
  distinct job ids across the pages;
- every job is finished;
- no job is of a later attempt than the run's, and at least one is of the
  run's attempt.

Otherwise the list is not all of the run, or an attempt started in
between, and it is read again.

A job counts unless a later attempt ran a job of the same name again. So
a run re-run in part keeps each job that was not re-run, and that job's
notice still decides. A first version of this revision (f481974) read
`filter=latest` and required every job to be of the run's latest attempt.
Review round 3 found that a partial re-run then either dropped the job
that was not re-run (if `latest` lists only the re-run jobs), or was
refused forever (if it lists both attempts). GitHub's documentation does
not say which, and neither repository has a re-run to look at, so this
revision reads every attempt and decides by itself, which works with
either. Where the latest attempt to run a name ran fewer jobs of that name
than an earlier attempt had (two `build` jobs, one re-run), which of them
it re-ran is unclear. The run then does not stand in, and says so, rather
than guessing.

`withEndedRun` then makes the jobs that count, each by its id, the run's
jobs. Each carries the run's conclusion (`runConclusion` in `prs.ci_json`):
- A job the checks left out is added, and its notice is read.
- A job a later attempt ran again drops out.

The run stands in only when it concluded `success` and every listed job
passed and names the polled head merged with the polled base.

Until then, the line says `CI passed on ... so far (...), but run <n> has
not ended as last polled, and a job of it may yet start, so it does not
stand in`. A run that ended otherwise says `CI's run <n> on ... ended
<conclusion> (...)`. A run not ended yet, or a read gh refuses, is asked
about again on the next poll, even of an unchanged PR, as an unread job's
annotations already are.

Once the run's jobs are listed, the poll does not ask about it again. A job
newer than every listed one belongs to an attempt started since, so the run
is asked about again once that attempt's jobs finish. Before the run ends,
the line shows each name's latest attempt, as before, but that view never
stands in.

GitHub may mark a run completed a little after its last job finishes
(expected, not measured here). Then the first read finds it `in_progress`,
which costs one more read on the next poll.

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
- Round 1's findings, against 6e94f0b's `src/` with the revised tests,
  failed for the reasons the review names (measured):
  - "a job of an ended run that the head's checks left out ..." stood in on
    `build` alone (`(run 9030: build passed in 3m 00s), so it stands in`).
  - "a run that ended in failure does not stand in ..." stood in.
  - A probe of `ciSentence` with two passed `build` jobs, id 1 without a
    notice, gave `(run 10: build passed), so it stands in`.
- Round 3's partial re-run, against f481974's `src/`: "a run run again in
  part counts each job no later attempt ran again ..." failed with the run
  read as `has not ended` forever, since the list held both attempts
  (measured). The short-page case was accepted there: `readEndedRun` gave
  `{ conclusion: 'success', jobs: [ ... ] }` where null was expected
  (measured).
- Round 5: when a poll rebuilt the jobs from what it kept (any change to
  the PR, such as a review), it dropped the unclear-re-run mark, and the
  run stood in. Against 4150d70, "a run whose partial re-run is unclear
  still does not stand in when a later poll rebuilds its jobs ..." failed at
  the second poll with `(run 9035: build passed in 3m 00s), so it stands in`
  (measured). The poll now keeps everything it read of a job, not a list of
  fields.
- After the fix, `test/ci.test.ts` and `test/cli-ci.test.ts` pass (measured).
- The full check (`callboard check --task callboard.156`) passed on a clean
  tree at each revision: 6e94f0b, f481974, 4150d70, and 34ecaab (17m 18s;
  82 unit, 26 CLI, and 39 end-to-end files) (measured). Every run used
  Node 26.14.0. Under this machine's Node 24.22.1, 9 tests in
  `test/ticklock.test.ts` fail every time, on `main` (99057a7) as well,
  so the failure predates this change (measured).

## Outcome

Shipped in PR #138, on the branch `ci-jobs-per-repo`, which merges it:
6e94f0b, f481974, 4150d70, and 34ecaab, and this entry's close. The
review converged at round 7 on 34ecaab, signed by codex-reviewer.

All three decision criteria hold in tests (measured):
1. One job named `check` stands in.
2. Callboard's own two-job run reads as before.
3. The line refuses to stand in for a failed, unfinished, missing, or
   mismatched job, and for a run that has not ended, ended otherwise, or
   was re-run unclearly.

Two GitHub behaviors are simulated in `test/fake-gh.ts`, not observed,
since neither repository has the case to look at:
- whether a job that waits on `needs:` is absent from the head's checks
  until it is queued;
- what the `filter=all` job list holds after a partial re-run.

The design reads both conservatively, so a wrong guess keeps CI from
standing in. It does not let CI stand in wrongly.

## Deferred or Reopen Items

- The tick-lock tests that fail under Node 24 went to the developer's
  ideas from this task, not into this change.

## Skill Feedback

### pr-guide (beta)

- **Friction**: the skill sets no word count, while the developer's
  standing preference for this repository is a body under about 400
  words. The body ran 422 words. It kept the three decisions first and
  left the review rounds and the evidence to this entry.
- **Confirmation**: leading with the decisions and then the places to
  review (`src/core/ci.ts:146`, `:101`, `src/prwatch.ts:229`) held. The
  developer approved the first draft unchanged.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: tests first, for the core rule
  and the poll.
- `engineering-journal`: this entry.
- `pr-guide` (beta): the PR body.
