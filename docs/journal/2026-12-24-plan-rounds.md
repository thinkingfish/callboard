---
status: open
opened: 2026-12-24
updated: 2026-12-24
---

# Send the author on to implement when a plan converges

Callboard task `callboard.189`. Single-PR lifecycle: the branch
`plan-rounds` carries this entry and the change. Fixes idea I310.

## Goal

Feature tasks here are plan-first: the author submits a plan, and the
reviewer reviews it before any code. Callboard takes a converged plan for a
converged change: it asks the author for a PR body, lists the task as
`[converged]`, and briefs the developer. Instead, a converged plan sends the
author on to implement it, and those steps wait for the implementation.

## Scope

The author's `submit --plan` is the only signal that a revision is a plan.
Templates get no plan step, and Callboard does not guess from the diff.

## Evidence

- On 2026-12-18 `callboard.177`'s reviewer converged on its plan in round 3
  (`2be50d5`, journal and plan commits only). Callboard raised `[converged]`,
  queued a PR-body handoff (H2565), and had the advisor brief the developer
  (B278).
- `predict()` (`src/core/predict.ts`) returns `converged` for every accepted
  converged round. The PR-body request, the attention item, the briefing,
  and publishing all follow from that, and nothing records that a
  submission is a plan.
- Reproduced on `main` at `7dcc662`, before any change, with a draft of the
  first test below: one plan commit, submitted without the flag that does
  not exist yet, and a converged round. It expected an `implement` handoff,
  no `[converged]` item, and no briefing. It got a `pr-body` handoff,
  `[converged]`, and one briefing row.
- On 2026-12-24 this task's own author first put its plan in its harness's
  plan view, which nobody reads, and stopped until the lead said to submit
  it. Nothing in the author's prompt said where a plan goes.

## Design and Implementation

This section is the plan, under review; nothing is implemented yet.

### Behavior

- `callboard submit --plan` marks the revision as a plan. A submission
  without it behaves as today.
- The latest submission made before a reviewer round says what that round
  reviewed, so an author's answer to findings on a plan needs no flag.
- When the reviewer converges on a plan, the author gets the turn, with a
  new `implement` handoff. There is no PR-body request, `[converged]` item,
  briefing, or push.
- The author submits the implementation without `--plan`. When it
  converges, everything goes as today.
- If the branch moved during the plan's review, the catch-up review comes
  first, as today. If the author submitted the implementation before the
  plan's verdict, the convergence that follows is the implementation's.
- The author's prompt says that a plan goes to the reviewer through
  `callboard submit --plan`, never the harness's own plan view, and that
  the author does not wait for the developer to approve it.

### Changes

1. `src/db.ts`: `submissions.plan`, 0 by default, in the schema and through
   `addColumn`. Submissions recorded before it are not plans.
2. `src/cli.ts` and `ingestSubmit` in `src/engine.ts`: `--plan` goes through
   the spool, and the help and the event log name it.
3. `src/core/predict.ts`: `SubmissionRef` carries `plan`. An accepted
   convergence on a plan is the author's turn, kind `implement`, trigger
   `round:N:implement`. Docs checks still hold first.
4. `src/core/predict.ts`: the first submission after a converged plan is a
   `first-review`. Today it would be a `re-review`, whose prompt says "the
   author answered in round 0" and leaves out the `--note`, which is where
   the failing-first evidence goes.
5. `src/core/prompts.ts`: the author's prompt, as above; the review requests
   (first, re-review, and catch-up) say when the revision is a plan and what
   converging on it does; the `implement` prompt, which also covers work the
   author has already implemented.
6. `src/view.ts` and `src/board.ts`: the author is "implementing the
   reviewed plan", and a plan's submission is labeled as one.
7. `AGENTS.md` and `docs/design-m1.md`.

### Tests, failing first

- In a CLI file, with no session: a `--plan` submission and a converged
  round queue `implement`, with no `pr-body` handoff, `[converged]` item, or
  briefing row. Then the implementation converges and gets all three.
- `predict`: findings on a plan and then convergence, a catch-up, an open
  question, and an implementation submitted before the plan's verdict.
- The prompts, the flag, and the migration. The simulator's
  `converged-stays` and `turn-carries-prompt` properties cover plans.
- The change touches the engine and the schema, so it needs the full check
  before it converges.

## Outcome

Open: the plan is under review.

## Deferred or Reopen Items

- `callboard usage` counts the work after the first convergence as
  follow-up, so a planned task's implementation can be counted there. To be
  proposed as an idea.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: the failing test before the change.
- `engineering-journal`: opening this entry.
