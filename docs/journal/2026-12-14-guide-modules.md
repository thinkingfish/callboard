---
status: shipped
opened: 2026-12-14
updated: 2026-12-14
prs: [131]
beta_skills: [sharable-artifact, pr-guide]
---

# Consolidate the user guide into modules

## Goal

Give a new user one path from login to a merged task. Give a future workspace lead a way to select the same steps by reader, prerequisite and command. This is a single-PR documentation change on `guide-modules`.

## Evidence and decisions

The [guide index](../guide/README.md) groups modules by the decision facing the reader. Each module cites the implementation at `17ba149`. The setup path uses an existing GitHub repository so that the reader can actually open and merge a PR. The first pair walkthrough verifies the binding twice, in the plan before launch and in the running session afterward.

Operator decisions from the docs ideas sit with the task that raises them. A contributor reproducing M1 still has the live demo, fault injections and coverage table. The independent writer walkthrough now lives with the other operating instructions.

The first reader trials exposed a circular setup path and missing decisions at review and close. The evaluator can now assess costs from the workspace module alone. The first pair introduces session inspection, and recovery steps start with the symptom.

## Outcome

PR #131 merges `guide-modules` into `main`. The guide organizes 18 modules by reader goal and prerequisite. It covers delegation today and leaves automated lead onboarding to future work.

We checked the modules against `callboard@17ba149` and verified their prerequisite order, local links and source references. A sandboxed newcomer trial and documentation-only reader trials informed the revisions. At `6a34f4a`, editorial review converged and `npm run check:quick` passed typechecking and 983 unit and CLI tests. The trials did not exercise live agent sessions, publication or merging.

## Skill Feedback

### sharable-artifact (beta)

The existing HTML page already supplies theme tokens and a stable section for post-merge behavior. A link from that section keeps the recovery instructions in one place. The skill’s publication steps extend beyond a repository-only edit; this change updates the source page.

### pr-guide (beta)

The instruction to highlight consequential choices led the PR body to point readers to the order of account setup. Existing sessions keep their original access, so isolation can matter before a second login. The body also distinguishes the sandboxed trial from the documentation-only trials.

## Appendix: Skills Invoked

- `technical-prose` for a cold read from each named reader’s perspective.
- `engineering-journal` for the single-PR record.
- `dataflow-diagram` for the task, review and writer flows.
- `review-exchange` for the responses to editorial findings.
- `sharable-artifact` (beta) for the design page correction.
- `pr-guide` (beta) for the PR body.
