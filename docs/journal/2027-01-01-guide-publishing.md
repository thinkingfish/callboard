---
status: shipped
opened: 2027-01-01
updated: 2027-01-02
prs: [266]
---

# Find a stalled publication and verify a merge

## Goal and outcome

On `guide-publishing` for main, the guide now routes developers from a
symptom to the next command and shows leads how to verify both commits
behind a CI pass. This single-PR change builds on `guide-waiting` at
`a5522fc4`. It changes only documentation.

## Audit against main at 0080f65

- **I553.** Publication step 5 already had the recovery instructions.
  Seven headings let the README link directly to each case. All pushes
  that could replace history share one entry so nobody skips the tip and
  history checks by following a link straight to a push command.
- **I465.** Publication already deferred a linear-history rebase and
  Attention covered the wait in `relay show`. Checks already described
  missing heads, target conflicts, stacks and the five-file limit. We
  clarified which tasks qualify, why findings can list files without a
  merge instruction, and which prompts skip the fetch or conflict check.
  We left out how Callboard regenerates prompts. The developer still
  needs to verify the target rule if Callboard couldn't read it.
- **I455.** Checks already covered draft prerequisites, the advisor wait,
  named quick checks, stopped runs and failure annotations. Declared
  unit and CLI files can now be named too. Attention already covered
  policy reminders. We kept the visible wording for a run that leaves
  work to CI and omitted storage labels, exit codes and a second policy
  explanation. The guide now distinguishes an unanswered question
  waiting again, a delayed CI alert and an unreachable GitHub.
- **I306.** Delegation already named the developer, `note` and the lead
  who can close after merge. Publication links there and distinguishes
  the developer's `pr seen`. First Pair already allowed a Makefile target
  or an existing record. Checks adds the npm example and the live
  commands from callboard@0080f65:test/cli-ci.test.ts:167. Attention
  now points to stopped task sessions before the standing agents step.

## Verification

Both initial docs-only readers found their next steps. The README now names
the alert group and includes the approval check in the merge route.
Pandoc rendered all seven recovery headings and the changed local
links resolved. The guide pages cite the implementation at the audited
revision.

The editor’s broader trials exposed two unsafe decisions. Readers could
rebase without knowing why the histories differed or trust a pass during
a newer read. We added explicit stops, explained stack holds, separated
a missing draft from a missing workflow run and corrected the read-error
timer. Fresh readers held both the unexplained push and the rebase,
found the CI commands and respected both merge holds. One inferred
which link matched `does not descend from`, so the README quotes it.

A follow-up check of callboard@0080f65:src/cli/questions.ts:45 showed
that an approval without `--commit` can accept a newly opened question.
Publication now directs readers to Attention to inspect the question and
distinguishes a request to refresh text from a review, CI or advisor wait.

## Skill feedback

Technical prose helped keep shared safety checks ahead of the separate
push cases. The journal kept the superseded reports out of the guide.

## Skills invoked

- technical-prose
- engineering-journal
- review-exchange
