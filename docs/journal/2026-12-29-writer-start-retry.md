---
status: shipped
opened: 2026-12-29
updated: 2026-12-29
prs: [201]
beta_skills: [pr-guide]
---

# The docs writer recovers by itself after a failed start

Callboard task `callboard.222`, for idea I371. Single-PR lifecycle: the
branch `writer-retry` merges it.

## Goal

When the network was down, the writer's session failed to start, its input
failed for good, and `[writer-failed]` stayed in attention until the
developer retried it. Start such an input again without the developer, and
let them dismiss one they no longer want.

## Decision Criteria

From the brief:

1. Only a start that failed before the writer decided anything is retried
   by itself, with a growing pause and a small limit. Then the developer is
   asked once.
2. A failed input can be dismissed, the choice is recorded, and no
   delegation covers it.
3. This entry says whether the same retry fits launches in general, which
   is not built here.

## Evidence

- Reported in I371: W114 failed at 01:23 and W115 at 10:01 on 2026-12-27,
  with Codex's "account/read failed: workspace routing discovery timed
  out". W116 started at 10:05. The writer's own log is the developer's to
  read, so these times were not checked again here.
- Reproduced end to end (`test/e2e-writer.test.ts`): the fake harness exits
  at startup with that text. Before the change the input was `failed` on
  the pass that saw it.
- In the code, a harness that exits before it reports in leaves its launch
  `failed`. A session that reported in is `confirmed`, and one that then
  exits leaves the participant `offline`. So a failed start can be told
  from a session that ran without reading the error's text.

## Design and Implementation

- **What counts as a failed start.** The launch is `failed`, and nothing
  says its session took its first prompt (`neverStarted` in
  `src/writer.ts`). A session that took it and died before a pass confirmed
  the launch may have left notes or questions. Three things say it did: a
  hook event besides its session's start and end; for Codex, a rollout with
  the launch's prompt in it (`tookPrompt` in `src/engine.ts`); and a question
  or note recorded from it. Codex needs the rollout because it reports
  nothing before its first turn ends or asks for approval; review round 1
  found that hook events alone let such a session start again. A rollout
  that cannot say whose it is counts as taken, since asking the developer is
  the safe mistake. The error's text is not matched: harness wording
  changes, and a cause that does not pass by itself costs three starts.
- **What is not retried.** A launch blocked by a setting (no profile, a
  command too long, no lane), one refused because the last start's session
  still runs after all, one the developer abandoned, and a session that ran
  and then exited. These ask the developer at once, as before.
- **The pauses are 5 minutes, 30 minutes, and 2 hours,** those of briefing
  posts (`src/briefingpost.ts`). They span 2h 35m, within the six hours a
  digest waits for the writer.
- **A paused input holds the queue.** The next input would start the same
  harness and fail the same way, using up its own tries. The cost: in an
  outage longer than the pauses, each input in turn waits them out and
  raises an item of its own.
- **`writer retry` and `writer restart` end a pause** and count the tries
  afresh.
- **Each failed start's empty tmux session is cleared** before the next.
  Nothing else ends one once another launch replaces it: the sweep skips
  sessions the database knows, so each retry would have left one more.
- **Dismissed is a status, not a close.** `closed` means the writer or the
  idea settled the input. `dismissed` keeps the failure's reason and says
  whose choice it was, in status and in a `writer-dismissed` event. A
  dismissed drift input stays out of the digest, which would only tell the
  developer what they did.
- **Schema:** `writer_inputs` gains `start_failures` and `retry_at`
  (fixture 86).

## Would the same retry fit launches in general?

Mostly. A lead had to retry a reviewer's launch by hand on 2026-12-29
(callboard.218), after the same error. The test for a failed start names
nothing of the writer's, and a session that took no prompt left nothing to
lose. What differs:

- A task's role has no queue row to hold the pause. `launch_waits` already
  holds launches that start later, and would need a time before which one
  does not start, and a count of tries.
- The retry must keep who asked for the first launch: a delegate may retry
  or abandon only launches it started.
- The launch's attention item has to wait for the last try, and status has
  to say when the next one is.
- Closing or parking the task, or starting the role by hand, has to end the
  pause.
- The advisor already starts a briefing again when its session did not
  start (`startAgain` in `src/advisor.ts`), and would need one rule with
  this one, not two.

Filed as an idea, not built here.

## Outcome

Shipped in PR #201, which merges the branch `writer-retry`. A writer
session that failed to start is tried again after 5 minutes, 30 minutes, and
2 hours, and only then raises `[writer-failed]`; `callboard writer dismiss
W<n>` settles a failed input for good, and no delegation covers it.

The full check passed on `ab7e6ad` (98 unit, 40 CLI, and 42 end-to-end
files), and the review converged there in round 3. The end-to-end test fails
a start with the reported Codex error and sees the input recover. Not
tested: a real outage, or a live Codex session that crashes in its first
turn. The Codex session files in the tests are written by hand.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: the failing tests came first.
- `engineering-journal`: this entry.
- `receiving-code-review` and `review-exchange`: the answer to review round 1.
- `pr-guide` (beta): the PR body.
