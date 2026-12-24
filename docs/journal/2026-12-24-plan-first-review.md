---
status: open
opened: 2026-12-24
updated: 2026-12-24
prs: []
---

# Follow a plan through implementation review

Task `callboard.196` on `plan-first-review` uses the single-PR lifecycle.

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

## Appendix: Skills Invoked

- `technical-prose` for the operator steps and role instructions.
- `architecture-diagram` for the review flow in Figure 1.
- `engineering-journal` for this entry.
