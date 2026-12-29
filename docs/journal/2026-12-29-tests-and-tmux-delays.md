---
status: open
opened: 2026-12-29
updated: 2026-12-29
prs: []
---

# Diagnose delays after a test passes or a watcher pass finishes

On `tests-and-tmux-delays`, task `callboard.216` updates the operator
guide after PRs #186 and #187. The guide links to the implementation
and regression tests at `callboard@6265166`.

## Decisions

The first question for a delayed test run is whether the file’s process
exited. The runner can end a detached child that kept output open without
failing the file. A child still in the run’s process group can exhaust the file budget
even after the file exits. That fails the check. Waiting step 11 separates
both messages from the final check for leftovers. Steps 12 and 13 cover
refused connections and date failures.

A recent watcher pass can leave work pending. The advisor, schedules and
waiting guides point to the same tmux check at the point of delay.
Waiting step 4 also explains why a launch request can outlive a timeout
and why the operator should check its outcome before retrying.

## Verification

Compared the messages and decisions with the pinned runner and watcher
code and their tests. This change affects documentation only.
