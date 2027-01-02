---
status: shipped
opened: 2027-01-02
updated: 2027-01-02
prs: [269]
---

# Check the original tmux server before resuming work

Callboard task `callboard.296` uses the single-PR lifecycle. The branch
`session-recovery` merges this entry and the guide updates for
[Small faults in sessions and tasks](2027-01-01-small-sessions.md).

## Goal and evidence

An operator upgrading the watcher or a lead seeing an unexpected exit
needs to rule out a live conversation before starting another. I traced
both orders at `callboard@871fd4d` with the original server still running.

- Both cases in `test/tmux-unreachable.test.ts:278` refresh on the original
  server first. Once the watcher learns the socket, the adapter checks
  there for missing sessions even if a different server answers locally
  (`src/adapters/tmux.ts:568`).
- Switch first and a launch with no recorded socket is absent from
  `src/store.ts:432`. Whether the new path has no server or answers
  without the session, a missing session can go offline in
  `src/engine.ts:1695`. The watcher has no original path to check.

## Decisions and outcome

[Attention](../guide/attention.md#check-the-tmux-session-list) puts the
server check before the first upgraded pass and repeats it before resume
or retry. The editor reproduced a live role returning to a task still
parked as lost. Only a deliberate park triggers shutdown
(`src/park.ts:416`). The guide warns against waiting for that shutdown
and explains when to save the conversation before a fresh start.
The remaining decisions use the pinned examples linked in each
page. [Writer](../guide/writer.md) and [Waiting](../guide/waiting.md)
show how to verify a Codex rejection, including a delayed result.
Waiting explains whose limit protects a place. [Delegation](../guide/delegation.md)
saves answers before the last grant goes away. The [design](../design-m1.md)
covers replacing a pending proposal when worktree names collide.
These edits change no commands or recovery behavior.

## Appendix: Skills Invoked

- `technical-prose` for the actions and the limits of each alert.
- `review-exchange` for the editor’s findings and the author’s reply.
- `engineering-journal` for the two upgrade orders and their consequences.

Both skills fit the repository conventions without changes.
