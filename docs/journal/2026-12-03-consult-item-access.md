---
status: open
opened: 2026-12-03
updated: 2026-12-03
---

# Finding a consult item after a lane setting change

“Reads without the database” used to open its item guidance with “Outside
a lane.” An advisor could take that as an instruction to run the command
even when the prompt named a file. The revised example follows one question
on the task the advisor is already serving, from assignment through a
delayed delivery. It also covers the reverse setting change, when the
running advisor cannot use the command in the prompt.

## Evidence

- Callboard chooses the serving advisor and writes the item before it composes the prompt. The C4 prompt test names the briefing and its file. See `callboard@4482f98:src/advisor.ts:961`, `callboard@4482f98:src/advisor.ts:1074`, and `callboard@4482f98:test/advisor.test.ts:176`.
- The prompt names the file when supplied and otherwise includes the item command. Delivery uses the prompt stored at assignment. See `callboard@4482f98:src/core/advisor.ts:635`, `callboard@4482f98:src/advisor.ts:1424`, and `callboard@4482f98:src/engine.ts:1712`.
- Launch sets the filesystem binds. The CLI checks the running process's lane before allowing a database read. See `callboard@4482f98:src/lanes.ts:632` and `callboard@4482f98:src/cli.ts:1223`.

## Appendix: Skills Invoked

- `technical-prose` — ordered the example around the advisor's prompt and the developer's edit.
- `engineering-journal` — recorded the evidence for the example.
