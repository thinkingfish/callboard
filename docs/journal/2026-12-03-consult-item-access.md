---
status: shipped
opened: 2026-12-03
updated: 2026-12-04
prs: [92]
beta_skills: [pr-guide]
---

# Finding a consult item after a lane setting change

“Reads without the database” used to open its item guidance with “Outside
a lane.” An advisor could take that as an instruction to run the command
even when the prompt named a file. The revised example follows one question
on the task the advisor is already serving, from assignment through a
delayed delivery. It also covers the reverse setting change, when the
running advisor cannot use the command in the prompt.

## Evidence

- Callboard chooses the serving advisor and writes the item before it composes the prompt. The C4 prompt test names the briefing and its file. See `callboard@4482f98:src/advisor.ts:961`, `callboard@4482f98:src/advisor.ts:1083`, and `callboard@4482f98:test/advisor.test.ts:176`.
- The prompt names the file when supplied and otherwise includes the item command. Delivery uses the prompt stored at assignment. See `callboard@4482f98:src/core/advisor.ts:635`, `callboard@4482f98:src/advisor.ts:1424`, and `callboard@4482f98:src/engine.ts:1712`.
- Launch determines whether the session runs in a lane. The session keeps that lane until relaunch, and the CLI refuses database reads inside it. See `callboard@4482f98:src/launch.ts:561`, `callboard@4482f98:src/cli.ts:2525`, and `callboard@4482f98:src/cli.ts:1223`.
- The item command reads the current item and its questions. A later question can change that output while the assigned copy stays the same. See `callboard@4482f98:src/advisor.ts:2496` and `callboard@4482f98:src/advisor.ts:2507`.
- Restarting the client's advisors releases waiting questions for reassignment. See `callboard@4482f98:src/advisor.ts:2299` and `callboard@4482f98:src/advisor.ts:2317`.
- The handoff list identifies consults, and the handoff detail shows the trigger, timestamps, and prompt. See `callboard@4482f98:src/cli.ts:3366` and `callboard@4482f98:src/cli.ts:3377`.

## Outcome

The merge branch for [PR #92](https://github.com/thinkingfish/callboard/pull/92)
is `consult-item-access`. The “Reads without the database” section of
`docs/design-m1.md` now shows advisors which input to open and developers
how to date a saved copy from the handoff. Review converged on
`122a171`. Its clean-tree check passed typechecking, 523 unit tests,
198 end-to-end tests, and cleanup.

## Skill Feedback

### pr-guide (beta)

Opening the PR body with the later question made the effect of a delayed
handoff concrete. The reviewer could see what the saved file would omit.

## Appendix: Skills Invoked

- `technical-prose` — ordered the example around the advisor's prompt and the developer's later question.
- `engineering-journal` — recorded the evidence for the example.
- `review-exchange` — checked the editor's findings against the implementation.
- `pr-guide` (beta) — drafted the PR body around the advisor's and developer's actions.
