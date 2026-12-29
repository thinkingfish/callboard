---
status: open
opened: 2026-12-28
updated: 2026-12-28
---

# Check what reached tmux before retrying

Callboard task `callboard.210` on `tmux-recovery` follows the
[tmux timeout changes](2026-12-27-tmux-timeouts.md). A late paste can
duplicate a prompt. An empty box after recovery can mean the agent
already took it. [Attention](../guide/attention.md) and
[Delegation](../guide/delegation.md) direct readers to check the chat
and the box, then use the handoff number or lead’s hold where applicable.

The same unsent `/exit` calls for different decisions. The
[park table](../guide/waiting.md#steps) shows when grace can begin
and when to save a draft. [Publication](../guide/publication.md#steps)
separates a pending first send from a closed task that needs inspection.
The [advisor guide](../guide/advisor.md) covers the checkout that may
outlast the session.

Checked the decisions against the implementation and regression cases at
`15832c5`, linked in each guide. This single-PR effort changes only Markdown.

In review, readers could find the alerts but had to guess whether to
repeat a command. The [guide index](../guide/README.md) now links each
recovery path. The guides distinguish a refusal before paste from a
possible send and use the park status and advisor launch numbers to
show which actions still need attention.
