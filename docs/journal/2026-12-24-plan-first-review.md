---
status: shipped
opened: 2026-12-24
updated: 2026-12-25
prs: [172]
beta_skills: [architecture-diagram, pr-guide]
---

# Follow a plan through implementation review

PR #172 merges the guide changes for `callboard.196` from `plan-first-review`.

## Goal and evidence

The [plan rounds change](2026-12-24-plan-rounds.md) made the guide’s
single route from convergence to completion misleading. Operators could
wait for a briefing while the author was expected to implement the plan.
At `callboard@045e1ae:test/cli-plan.test.ts:22` the author gets that
handoff. At line 43 the implementation arrives before the reviewer signs,
so the reviewer checks it directly.

## Design and outcome

[Review](../guide/review.md) keeps implementation first and walks through
the optional plan on the same task. [Advisor](../guide/advisor.md) links
back at the point where a reader might expect a briefing. I traced both
cases in Figure 1 rendered with Mermaid 11.4.1 in Chromium. The plan loop
passes through submission and the catch-up loop returns to the reviewer.
Only the implementation path reaches completion. The figure reflects
`src/core/predict.ts:354–405` at the pinned revision and needs manual
review if the turn rules change.

## Reader trials

The editor’s trials exposed an exception to the usual plan reply. If the
author submitted the implementation before plan findings arrived, the
latest submission determines the review type, but the reply supplies the
commit (`callboard@045e1ae:src/engine.ts:1425–1450`). The guide now tells
the author to repeat the note and input paths. It also distinguishes
author and developer commands and qualifies the completion step in
[First pair](../guide/first-pair.md).

A second trial showed that reviewers needed a signal independent of the
author’s reply. Every plan request includes `This revision is a plan`.
The watcher’s validation delay affects when operators see a submission,
but authors can correct an omitted flag even after a verdict
(`callboard@045e1ae:src/core/predict.ts:316–345`).

## Result and verification

The guide now follows both review paths through implementation convergence
and shows delegates where to find the briefing when they hold the
`[converged]` item. The change affects documentation only.

Editorial review converged in round 17 on `62c4e82`. At that commit,
`npm run check:quick` passed typechecking, all 88 unit files and all 36
CLI files, including both paths in `test/cli-plan.test.ts`. I also checked
the guide’s prerequisites, local links and pinned source references.

## Skill Feedback

### architecture-diagram (beta)

- **Confirmation** — Tracing each arrow against the turn rules showed
  where the loops rejoin review. Only the plan path needs a new submission.

### pr-guide (beta)

- **Confirmation** — Opening with the operator’s wait for a briefing made
  it clear why the PR body needed to identify who acts after plan review.

## Appendix: Skills Invoked

- `technical-prose` for the operator steps and role instructions.
- `architecture-diagram` (beta) for the review flow in Figure 1.
- `review-exchange` for the response to the editor.
- `engineering-journal` for this entry.
- `pr-guide` (beta) for the PR body.
