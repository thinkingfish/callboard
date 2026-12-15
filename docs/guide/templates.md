---
id: "templates"
kind: "extension"
requires: ["first-pair"]
teaches: ["template list", "template set", "task add", "plan", "start"]
for: ["operator"]
---

# Save roles in a template

## Steps

1. Read `callboard template list`. The built-ins are pair (author and reviewer), solo (worker), and docs (author and editor).
2. To reuse a Codex author and Claude reviewer, run `callboard template set peer --author codex --reviewer claude`. For one worker use `callboard template set inventory --worker codex`. Templates are shared within your Callboard home. To override the author defaults, add `--author-model MODEL` or `--author-permission MODE` with a value the harness supports. Replace `author` with `reviewer` or `worker` for those roles.
3. In an existing initiative, run `callboard task add harvest --template peer --title "Explain repository setup" --brief "Document the prerequisites and submit the edit for review."`. Run `callboard plan harvest.2` with the printed ID, inspect each role and run `callboard start harvest.2` when ready. Once a participant starts the task keeps its shape.

Source evidence · [callboard@17ba149:src/cli.ts:172](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L172) · [callboard@17ba149:src/launch.ts:72](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/launch.ts#L72) · [callboard@17ba149:src/launch.ts:100](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/launch.ts#L100) · [callboard@17ba149:src/cli.ts:203](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L203)
