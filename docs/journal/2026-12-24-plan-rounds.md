---
status: shipped
opened: 2026-12-24
updated: 2026-12-24
prs: [165]
beta_skills: [pr-guide]
---

# Send the author on to implement when a plan converges

Callboard task `callboard.189`. Single-PR lifecycle: the branch
`plan-rounds` merges it, as PR #165. Fixes idea I310.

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

The reviewer converged on this plan in round 3 (`8098e63`), after round 1
found that an early submission's note would be lost. It is implemented as
written; what differs or was added is under Outcome.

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
  plan's verdict, that catch-up request carries the submission's note and
  inputs, and the convergence that follows is the implementation's.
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
5. `src/core/predict.ts` and `composePrompt` in `src/engine.ts`: a catch-up
   turn names the latest submission made since the reviewer's previous
   round, when it is not of the commit reviewed. Its prompt then gives that
   submission's commit, note, and inputs. The commit to review stays the
   branch's tip, so `handoffCommit` reads a catch-up's tip before any
   submission. Today the turn carries no submission, and the note and inputs
   are lost. This holds for every catch-up, plan or not.
6. `src/core/prompts.ts`: the author's prompt, as above; the review requests
   (first, re-review, and catch-up) say when the revision is a plan and what
   converging on it does; the `implement` prompt, which also covers work the
   author has already implemented.
7. `src/view.ts` and `src/board.ts`: the author is "implementing the
   reviewed plan", and a plan's submission is labeled as one.
8. `AGENTS.md` and `docs/design-m1.md`.

### Tests, failing first

- In a CLI file, with no session: a `--plan` submission and a converged
  round queue `implement`, with no `pr-body` handoff, `[converged]` item, or
  briefing row. Then the implementation converges and gets all three.
- In the same file, the early submission: the reviewer has plan A, the
  author submits implementation B with a note and an input, and the reviewer
  signs convergence on A with the tip at B, all before the next pass. The
  catch-up request asks for a review of B and shows B's note and input, and
  convergence on B queues `pr-body`, never `implement`.
- `predict`: findings on a plan and then convergence, a catch-up with and
  without a newer submission, and an open question.
- The prompts, the flag, and the migration. The simulator's
  `converged-stays` and `turn-carries-prompt` properties cover plans.
- The change touches the engine and the schema, so it needs the full check
  before it converges.

## Outcome

Shipped on the branch `plan-rounds`, as PR #165. A plan submitted with
`--plan` that converges sends its author on to implement it, and the PR
body, `[converged]`, and the briefing wait for the implementation.

- The review converged on the implementation at `6a1cd34` in round 4, with
  no findings. `npm run check` passed there on a clean tree: 1,226 unit and
  CLI tests and 165 end-to-end tests. The reviewer also checked that a
  submission recorded before the change migrates with `plan` 0.
- No test runs a plan through live sessions: the CLI tests check the
  queued prompts.

- The tests failed before the change and pass after it: both in
  `test/cli-plan.test.ts`, four of the five added to `test/predict.test.ts`
  (an open question already held the turn), and the two added to
  `test/check-rules.test.ts`.
- The simulator's enumeration has a new event, `submit+plan`. All its
  properties hold on 2,221,862 sequences of up to 6 events. It does not
  reach the engine's simulator: its authors never submit a plan.
- The `implement` prompt tells the author to submit rather than sign an
  author round, since a round after a convergence is held.

## Deferred or Reopen Items

- `callboard usage` counts the work after the first convergence as
  follow-up, so a planned task's implementation can be counted there.
  Proposed as an idea.
- A re-review request gives a submission's inputs but not its note, with or
  without a plan. Proposed as an idea.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: its rule to report validation at its actual strength
  changed a line of the PR body from "the new tests failed before the
  change" to eight of the nine, since one guards a hold that already worked.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: the failing test before the change.
- `engineering-journal`: opening, updating, and closing this entry.
- `superpowers:receiving-code-review` and `review-exchange`: answering round 1.
- `pr-guide` (beta): the PR body.
