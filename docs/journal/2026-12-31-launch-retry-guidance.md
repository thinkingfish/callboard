---
status: shipped
opened: 2026-12-31
updated: 2026-12-31
prs: [241]
---

# Recover a failed reviewer while the author works

## Goal

Help developers and operators decide when to wait and when to retry a
task launch, even when Attention is quiet.

## Scope

This single-PR update covers Demo 4, blocked messages and interrupted
task launches in the guides and both design pages (`design-m1.md` and
`design.html`). It changes only documentation.

## Evidence

- At callboard@7abde91:src/engine.ts:1618 a delivery hold names the
  recipient’s state. A failed state can coexist with a scheduled retry
  (callboard@7abde91:src/startagain.ts:29). Status shows the time while
  Attention suppresses the alert (callboard@7abde91:src/view.ts:185
  and callboard@7abde91:src/view.ts:1162).
- The schedule and prompt boundary are covered at
  callboard@7abde91:test/start-again.test.ts:40 and
  callboard@7abde91:test/start-again.test.ts:91. The manual retry under
  memory pressure at callboard@7abde91:test/start-again.test.ts:101
  shows why a reset can still leave the launch waiting.
- The fake reviewer test at callboard@7abde91:test/e2e-launch.test.ts:54
  removes a model error. The live example depends on passing the sandbox
  mode to Codex outside a lane (callboard@7abde91:src/adapters/harness.ts:241
  and callboard@7abde91:src/adapters/harness.ts:327).

## Design and Implementation

Demo 4 replans only the failed reviewer and retries by participant ID
(callboard@7abde91:src/launch.ts:369 and callboard@7abde91:src/launch.ts:991).
The guides share one schedule in Attention step 6. Waiting keeps the
session identity check separate because a mismatched session may still
be doing work. Both design pages now distinguish a missing session
from a mismatched launch stamp (callboard@7abde91:src/engine.ts:1397).

## Outcome

On `launch-retry-guidance`, Demo 4 checks the new reviewer launch against
the unchanged author launch. Operators can use the recipient’s status to
choose between waiting and an early retry. Verification used the pinned
source and test cases. The live Codex example was not run.

## Appendix: Skills Invoked

- `technical-prose` — recovery instructions for developers and operators.
- `engineering-journal` — evidence and scope of the guide changes.
- `review-exchange` — checked the editor’s finding against the launch code.
- `sharable-artifact` — checked the HTML recovery paragraph against the Markdown version.
