---
status: shipped
opened: 2027-01-01
updated: 2027-01-01
prs: [254]
beta_skills: [sharable-artifact]
---

# Check the session path before cleanup

Branch `session-temp-cleanup` merges this documentation change for
`callboard.281`. An operator freeing disk space needs to know which
directory a cleanup command will remove.

## What the sweep proves

At `callboard@3252ac2:test/delegate.test.ts:149`, three directories clear
the size threshold. Only the ended launch’s directory gets a command.
The sweep matches the recorded path and assigns the launch’s workspace
(`callboard@3252ac2:src/gate.ts:773`). The developer can still remove
an unlisted path recursively (`callboard@3252ac2:src/cli.ts:1067`).
A delegate needs a listed path and a workspace grant
(`callboard@3252ac2:src/delegate.ts:839`).

## Outcome

Both design references separate the session directory from the test
total. The [Attention guide](../guide/attention.md) explains how to match
the participant and launch, compare the paths and inspect the contents.
The first reader needed to know how the item tied a path to a launch.
The guide now distinguishes what Callboard matched at the last sweep
from what the operator must check today. Review exposed a gap in the live path check.
It protects the recorded directory and its parents, but a child path can
still pass. The guide now warns about that gap and gives inspection
commands. Both found a hidden file held open in a scratch subdirectory.
No software changed.

## Skill Feedback

### sharable-artifact (beta)

- **Confirmation** — The cleanup text fit at a 390-pixel viewport in
  both themes using the page’s existing styles.

## Appendix: Skills Invoked

- `technical-prose` for the operator instructions.
- `sharable-artifact` (beta) for the design page.
- `engineering-journal` for this entry.
- `review-exchange` for the response to the editor.
