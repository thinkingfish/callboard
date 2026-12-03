---
status: shipped
opened: 2026-12-03
updated: 2026-12-03
prs: [72]
---

# Read session names in Demo 2

Demo 2 now shows operators how to match the review turn to a participant
row and how to identify who still owes a handoff note when two sessions
share a name. The parking example pairs an external author with a launched
reviewer. Only the reviewer owes a note. This entry follows the single-PR
lifecycle for Callboard task `callboard.80`.

## Evidence

- The first submission gives the reviewer the turn. The prediction checks
  for another participant with the same name on the task and adds the
  underlying role when names match. See `callboard@bacb8c3:src/core/predict.ts:293`,
  `callboard@bacb8c3:src/engine.ts:986`, and `callboard@bacb8c3:src/engine.ts:1116`.
- Status prints the prediction and the rows labeled by role. The client
  profile appears in the launch preview. See `callboard@bacb8c3:src/view.ts:141`,
  `callboard@bacb8c3:src/view.ts:207`, `callboard@bacb8c3:src/view.ts:228`,
  and `callboard@bacb8c3:src/launch.ts:329`.
- Attention distinguishes a shared name with the template's role label.
  See `callboard@bacb8c3:src/view.ts:601` and the naming case at
  `callboard@bacb8c3:test/speakers.test.ts:238`.
- Templates created with `template set` use the role as the row label.
  The built-in docs template labels the reviewer `editor`. See
  `callboard@bacb8c3:src/cli.ts:2420` and `callboard@bacb8c3:src/launch.ts:81`.
- Planning derives the name from the harness and role. An operator can
  choose an external session's name when assigning it. Parking requests
  notes from launched sessions and skips external ones. The parking test
  creates its shared names directly in SQLite. See
  `callboard@bacb8c3:src/launch.ts:276`, `callboard@bacb8c3:src/cli.ts:2916`,
  and `callboard@bacb8c3:src/park.ts:97`.
- The status excerpt comes from the simulator after delivery of the first
  review request. The lines beneath the rows show what each participant
  is doing. See `callboard@bacb8c3:src/view.ts:68`.
- In a simulator run with the external author assigned the name
  `codex-reviewer`, status and Attention both showed
  `waiting for handoff notes from codex-reviewer (reviewer)`.
  See `callboard@bacb8c3:src/park.ts:586`, `callboard@bacb8c3:src/park.ts:619`,
  and the two-session example at `callboard@bacb8c3:test/park-shutdown.test.ts:169`.

## Outcome

The `reading-session-names` branch carries the Demo 2 guide and its
corrected test comment for merge. The editor signed off on `e774bed` in
round 7. The CLI simulator reproduced the review turn and parking excerpts,
and `npm run check` passed.

## Appendix: Skills Invoked

- `technical-prose` for the operator examples.
- `engineering-journal` for the source record.
- `review-exchange` for checking the editor's findings.
- `sweep-comments` for correcting the naming test's setup comment.
