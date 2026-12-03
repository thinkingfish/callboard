---
status: open
opened: 2026-12-03
updated: 2026-12-03
---

# Read session names in Demo 2

Demo 2 now shows operators how to match the review turn to a participant
row and how to identify who still owes a handoff note when two sessions
share a name. The parked example uses excerpts so operators can continue
the live review. This entry follows the single-PR lifecycle for Callboard
task `callboard.80`.

## Evidence

- The first submission gives the reviewer the turn. The prediction checks
  for another participant with the same name on the task and adds the
  underlying role when names match. See `callboard@bacb8c3:src/core/predict.ts:293`,
  `callboard@bacb8c3:src/engine.ts:986`, and `callboard@bacb8c3:src/engine.ts:1116`.
- Status prints the prediction and the role-labelled rows. The client
  profile appears in the launch preview. See `callboard@bacb8c3:src/view.ts:141`,
  `callboard@bacb8c3:src/view.ts:207`, `callboard@bacb8c3:src/view.ts:228`,
  and `callboard@bacb8c3:src/launch.ts:329`.
- Attention distinguishes a shared name with the template's role label.
  See `callboard@bacb8c3:src/view.ts:601` and the naming case at
  `callboard@bacb8c3:test/speakers.test.ts:238`.
- Both parking messages list the sessions whose notes are missing.
  See `callboard@bacb8c3:src/park.ts:586`, `callboard@bacb8c3:src/park.ts:619`,
  and the two-session example at `callboard@bacb8c3:test/park-shutdown.test.ts:169`.

## Appendix: Skills Invoked

- `technical-prose` for the operator examples.
- `engineering-journal` for the source record.
