---
status: open
opened: 2026-12-22
updated: 2026-12-22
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

The guide now routes readers directly to the procedure. This documentation
change leaves cleanup behavior unchanged.

## Skills invoked

technical-prose, engineering-journal
