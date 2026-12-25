---
status: shipped
opened: 2026-12-24
updated: 2026-12-25
prs: [170]
---

# Inspect one task and recover from rejected filters

Callboard task `callboard.188` uses the single-PR lifecycle.
Branch `scoped-cli-views` merges the guide changes in PR #170.
[PR #163](2026-12-23-scoped-views.md) changed what the CLI accepts.
Removing a rejected filter can expose more workspaces than the reader intended.

[Attention](../guide/attention.md) puts the single-task lookup beside **Next**
and explains how to read a closed task. [Delegation](../guide/delegation.md)
pairs the lead’s workspace check with a log preview and collects corrections
by rejected argument. The guides cite the handlers and CLI tests at `386f12f`.

In review, a reader mistook an empty result for a validated workspace.
With an unknown workspace in a temporary home, four list views returned
success and four rejected it. Delegation now distinguishes those outcomes
and warns terminal leads that dropping both preview flags can delete logs.

## Outcome

[Usage](../guide/usage.md#manage-session-logs) and Delegation now give leads
the same command to preview logs in one workspace. In a two-workspace test
home, the preview showed due and upcoming logs for the selected workspace
and omitted open tasks and the other workspace’s logs. Failed task lookups
exited with code 2 in both a developer terminal and a simulated launched
session. The quick check passed typechecking, 88 unit files and 35 CLI files.
