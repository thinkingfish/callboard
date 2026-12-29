---
status: shipped
opened: 2026-12-29
updated: 2026-12-29
prs: [192]
---

# Diagnose delays after a test passes or a watcher pass finishes

The `tests-and-tmux-delays` branch merges the guide updates for
`callboard.216` in [PR #192](https://github.com/thinkingfish/callboard/pull/192).
The guide covers PRs #186 and #187, with links to the implementation
and regression tests at `callboard@6265166`. After the merge from main,
it also covers partial passes from PR #190 and the list of open test
files from PR #191, both documented against `callboard@63f0dd2`.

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

## Outcome and verification

The guide now explains which cleanup warnings can accompany a passing
check and how to avoid starting a second agent after a tmux timeout.
The changes affect documentation only.

I checked the guidance against the pinned runner and watcher code and
their tests. On `43dab6f`, `npm run check:quick` passed typechecking,
all 95 unit files and all 39 CLI files. The runner found no leftovers.
