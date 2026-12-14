---
id: "templates"
kind: "extension"
requires: ["first-pair"]
teaches: ["template list", "template set", "task add", "plan"]
for: ["operator", "lead"]
---

# Save roles in a template

## Steps

1. Read `callboard template list`. The built-ins are pair (author and reviewer), solo (worker), and docs (author and editor).
2. To reuse a Codex author and Claude reviewer, run `callboard template set peer --author codex --reviewer claude`. For one worker use `callboard template set inventory --worker codex`. Supply model or permission overrides per role when needed.
3. In an existing initiative, run `callboard task add harvest --template peer --title "Explain repository setup" --brief "Document the prerequisites and submit the edit for review."`. Plan the printed ID, inspect each role and start when ready. Once a participant starts the task keeps its shape.

Source evidence · [callboard@17ba149:src/cli.ts:165](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L165) · [callboard@17ba149:src/cli.ts:203](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L203)
