---
status: shipped
opened: 2026-12-28
updated: 2026-12-28
prs: [185]
beta_skills: [sharable-artifact, pr-guide]
---

# Decide when to wait and when to intervene

The `callboard-recovery-guidance` branch merges the documentation for
Callboard task `callboard.209` in [PR #185](https://github.com/thinkingfish/callboard/pull/185).

## Goal and scope

Help operators avoid ending a working session or repeating a GitHub write.
Help contributors identify what a test left behind and verify cleanup.
Only the guides, design references and repository instructions change.

## Evidence and decisions

The guides pin the relevant code and regression cases at `callboard@6fc295d`.
Each procedure starts from what the reader can see. For example, a stale
watcher can still be making progress, and a missing reply can follow a
successful merge. The publication guide groups both process warnings with
the same inspection command because both require confirming the write ended.

The advisor guide separates a failed startup from a later exit. The Codex
guidance uses the time the session took each message. The shorter history
case in `callboard@6fc295d:test/typing-release.test.ts:488` exercises timestamp
reuse with repeated text. It does not simulate a live compaction.

## Reader trials

In round 1, readers searched for a generated spool filename, hesitated
over a surviving tmux session and couldn’t tell what a retry or a pool
restart would do. The revision shows how to identify the session by
path and name, separates confirmation from repeating a write and explains
which requests survive a restart.

In round 3, readers needed a next step for a quiet auto-merge wait,
a way to tell whether the lock holder was still moving and a way to
recognize a changed Codex history. The guides now point to watcher
Health, a second reading of the lock alert and the task log’s
`prompts-rejudged` event. The one-minute recheck is operator advice.

## Outcome

The [waiting guide](../guide/waiting.md) keeps the file budget procedure
and adds the runner’s four cleanup checks in assertion order. The
[publication](../guide/publication.md), [schedules](../guide/schedules.md),
[advisor](../guide/advisor.md) and [Attention](../guide/attention.md)
guides give the recovery steps. Both design references summarize when
a developer may need to release again.

The editor ran two reader trials for each of the six troubleshooting
goals. Review converged on `3c5ca4e` in round 9. On that revision,
`npm run check:quick` passed typechecking, 91 unit files, 39 CLI files
and the final cleanup check. The docs scope required no end-to-end files.

## Skill Feedback

### sharable-artifact (beta)

The existing HTML list can link directly to the numbered recovery procedure.
Keeping the process details there avoids duplicating a changing command
sequence in the overview.

### pr-guide (beta)

The PR body links directly to the checks before retrying a write or
ending a test session. Both decisions depend on identifying the process
or session first.

## Appendix: Skills Invoked

- review-exchange
- technical-prose
- sharable-artifact (beta)
- pr-guide (beta)
- engineering-journal
