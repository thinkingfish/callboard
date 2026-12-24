---
status: open
opened: 2026-12-24
updated: 2026-12-24
---

# Inspect one task and recover from rejected filters

Callboard task `callboard.188` uses the single-PR lifecycle on `scoped-cli-views`.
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
