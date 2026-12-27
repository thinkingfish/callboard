---
status: open
opened: 2026-12-27
updated: 2026-12-27
prs: []
---

# Recognize a test file the runner is already ending

Callboard task `callboard.207`, branch `test-file-budgets`.

A developer can see passing assertions while a child keeps the file’s
output open. The [runner change](2026-12-26-file-budget.md) lets the
remaining files run, so a queue place can still be in use after the
runner reports the file.

The [waiting guide](../guide/waiting.md#only-for-tasks-on-callboard-itself)
starts with the message the runner prints while ending a file, uses
the summary to confirm it, and keeps step 5 for stopping the whole run. The [design notes](../design-m1.md) explain
which processes and intervals count toward a file’s budget.

Checked against `callboard@00d4a334ac:test/runner-budget.test.ts:25`
through line 60. The next tier can pass, a clean exit can still fail a
quick check, and shutdown waits for file cleanup already underway.
