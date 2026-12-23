---
status: shipped
opened: 2026-12-22
updated: 2026-12-23
prs: [159]
---

# Explain session log retention and cleanup

## Goal

Help operators choose a quiet time for cleanup and developers account for
files and usage after a sweep.

## Evidence and design

The [collector design](2026-12-18-session-log-gc.md) describes the lifecycle
rules. At callboard@d718245, `src/cli.ts:3683` takes the tick lock even for
preview, and `src/sessionlogs.ts:609` lets the watcher resume between passes.
The [guide](../guide/usage.md#manage-session-logs) puts that scheduling
choice before the preview and separates launches that wait from those a
sweep finishes without deleting a file.

## Outcome

PR #159 on `session-log-retention` adds a direct route from the guide to
the cleanup procedure. Operators can estimate which tasks a shorter
retention period would affect. Developers can diagnose waiting launches
and compare token counts before and after cleanup. Cleanup behavior is
unchanged.

At `638a4c5`, `npm run check:quick` passed typechecking, 88 unit files
and 33 CLI files. We checked the examples against callboard@d718245 and
verified the retention date calculation with its code. No live sweep ran.

## Skills invoked

technical-prose, engineering-journal
