---
status: open
opened: 2026-12-14
updated: 2026-12-14
beta_skills: [sharable-artifact]
---

# Consolidate the user guide into modules

## Goal

Give a new user one path from login to a merged task. Give a future workspace lead a way to select the same steps by reader, prerequisite and command. This is a single-PR documentation change on `guide-modules`.

## Evidence and decisions

The [guide index](../guide/README.md) groups modules by the decision facing the reader. Each module cites the implementation at `17ba149`. The setup path uses an existing GitHub repository so that the reader can actually open and merge a PR. The first pair walkthrough verifies the binding twice, in the plan before launch and in the running session afterward.

Operator decisions from the docs ideas sit with the task that raises them. A contributor reproducing M1 still has the live demo, fault injections and coverage table. The independent writer walkthrough now lives with the other operating instructions.

The first reader trials exposed a circular setup path and missing decisions at review and close. The evaluator can now assess costs from the workspace module alone. The first pair introduces session inspection, and recovery steps start with the symptom.

## Outcome

Open for editorial review. The guide documents present-day delegation and identifies automated lead onboarding as future work.

## Skill Feedback

### sharable-artifact (beta)

The existing HTML page already supplies theme tokens and a stable section for post-merge behavior. A link from that section keeps the recovery instructions in one place. The skill’s publication steps extend beyond a repository-only edit; this change updates the source page.

## Appendix: Skills Invoked

- `technical-prose` for a cold read from each named reader’s perspective.
- `engineering-journal` for the single-PR record.
- `dataflow-diagram` for the task, review and writer flows.
- `review-exchange` for the responses to editorial findings.
- `sharable-artifact` (beta) for the design page correction.
