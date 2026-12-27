---
status: open
opened: 2026-12-27
updated: 2026-12-27
---

# Follow a pending close and restart after a park

Callboard task `callboard.208`, single PR on `pending-closes-and-reopening`.

[The close changes in PR #176](2026-12-26-close-answers.md) leave two gaps
in what an operator can infer from a list. A developer can see convergence
disappear before close, and a lead can lose sight of merged work while
only the developer can act.

The publication guide separates waiting for close from cleanup after close.
The delegation guide follows the question back to the developer and the
remaining work back to the lead. The Attention guide pairs reopening with
the start command for participants planned again.

Checked against callboard@7536c5e, including the quiet period in
`test/e2e-publish.test.ts:650`, the merged item in
`test/cli-close-answers.test.ts:127` and fresh sessions in
`test/e2e-park.test.ts:625`. Each guide links to its evidence.
