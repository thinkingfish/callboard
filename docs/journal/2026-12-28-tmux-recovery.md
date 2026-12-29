---
status: shipped
opened: 2026-12-28
updated: 2026-12-28
prs: [186]
beta_skills: [pr-guide]
---

# Check what reached tmux before retrying

Callboard task `callboard.210` follows the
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

## Outcome

[PR #186](https://github.com/thinkingfish/callboard/pull/186) merges the
guides and this entry from `tmux-recovery`. The guides now cover a server
that disappears as well as one that stops answering. On disposable tmux
servers, a pane process that ignored hangups survived both normal and
forced server shutdown. That result led to the checks for surviving work
before resuming a task.

The quick check passed on `ffe53c5` with typechecking, 92 unit files and
39 CLI files. The docs-only scope required no end-to-end files. The
recovery trials used disposable processes and no live agents.

## Skill Feedback

### pr-guide (beta)

Opening with a late paste explained why repeating a command can duplicate
work. The developer approved the PR body as written.

## Appendix: Skills Invoked

- `technical-prose` — guide wording and journal edits.
- `review-exchange` — review rounds and responses to findings.
- `engineering-journal` — opening and closing this entry.
- `pr-guide` (beta) — the description for PR #186.
