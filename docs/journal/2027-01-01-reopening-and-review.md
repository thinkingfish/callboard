---
status: shipped
opened: 2027-01-01
updated: 2027-01-01
prs: [255]
---

# Check who has the session before resuming handoffs

Callboard task `callboard.280`. The branch `reopening-and-review` merges this
documentation update in one PR.

## Goal

An operator reopening a task should know which participant needs a start
and which conversation to inspect. The same operator can see a pause
after interrupting Codex, before a typing hold appears.

## Evidence and decisions

At `callboard@eda5656:src/close.ts:996`, reopening plans ended participants
again and rechecks reports for running or offline ones. A report could
even be the exit command itself (`callboard@eda5656:src/engine.ts:570`).
Attention now walks through a surviving author and an ended reviewer.
The interruption example relies on constructed logs
(`callboard@eda5656:test/typed-hold.test.ts:452`).

I checked three workspace choices against `callboard@eda5656:src/cli.ts:3429`.
A fresh setup can take an available `orchard`. An update to a listed
`./orchard` keeps that exact name. After a rename to `meadow`, the update
uses `meadow`. For schedule changes the Thursday example compares the
watcher with the prediction (`callboard@eda5656:src/schedule.ts:285`
and `callboard@eda5656:src/schedule.ts:586`).

## Outcome

The guides and design references distinguish the commits reviewed from
those a push publishes, reading a finding from resolving it, and CI for
approval from CI for merge. Publication separates a delayed check from
a returned approval and tells the operator when to revisit Attention
or check GitHub directly. The design page’s approval instructions fit
at 390 CSS pixels in Chromium in light and dark modes. No runtime change.

In the first review, readers had to guess when to release a session
and which commits a forced push would remove. The recovery steps now
include the watcher health check and an inspection of the remote branch
before any replacement (`callboard@eda5656:src/publish.ts:284`).

A later trial exposed two limits on those checks. In a temporary Git
repository, `git range-diff` left out a merge whose resolution appeared
in `git show --remerge-diff`. Publication now checks merges separately.
For private names, rechecking an old commit uses the current list of names
and last known base. Lanes instead shows the records dismissal affects
(`callboard@eda5656:src/cli.ts:5005`). On a temporary database with the
pinned table definition, the read-only query returned both outstanding
matches and excluded a dismissed check, a clean check and another task.

## Skill Feedback

The theme check in `sharable-artifact` applied to the existing page.
The review exchange and publication stay with Callboard.

## Appendix: Skills Invoked

- `technical-prose` for the operator instructions and examples.
- `sharable-artifact` for the design page.
- `engineering-journal` for this entry.
- `review-exchange` for the responses to the editor.
