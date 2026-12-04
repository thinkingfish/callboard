---
status: shipped
opened: 2026-12-03
updated: 2026-12-04
prs: [86]
beta_skills: [pr-guide]
---

# Follow a developer correction across advisor sessions

Demo 5 ended when the reviewer converged. A developer running several
advisors still needed a way to see whether a correction made during one
briefing reached the advisor answering the next question.

The [walkthrough](../demo-m1.md#demo-5-convergence) follows one quote from
proposal P7 to shared note N4. It reserves a standby launch before the
correction so the developer can inspect the case that delivered the new
note. A separate pair then converges and shows where the advisor records
its chosen depth and docs disposition.

The command forms, sample output and test observations use
`callboard@bacb8c3`. The [memory-maker journal](2026-12-01-memory-maker.md)
covers scheduling and recovery. This single-PR effort changes the demo
and its coverage guide.

The editor's first reader trials found two places where a developer could
lose the standby used in the example. Demo 3 now separates creating the
second task from starting it. Demo 5 explains which launches survive each
wait, how to release the advisor after typing, and how to verify a new
launch if the watcher shed the original standby.

Later trials passed the main sequence but stalled when a recovery path
changed which launch or note to follow. In Q124 the developer chose one
diagnosis table. If a decline, restart or shed ends the original trace,
the developer records the current sessions and starts again with a fresh
correction.

## Outcome

[PR #86](https://github.com/thinkingfish/callboard/pull/86) carries the
walkthrough on `advisor-correction-walkthrough`, the branch for merge into
`main`. In the final paper trials, the developer traced the quoted proposal
to the shared note, and the advisor quoted the correction and chose a
briefing depth and docs disposition. The editor converged on `94448e8`.
At that commit, `npm run check:quick` passed typechecking, all 55 unit
files, and cleanup.

## Skill Feedback

### pr-guide (beta)

The guide’s advice to open with what a reviewer can verify kept the PR
body focused on two records the developer can inspect in Demo 5. The
memory log identifies the source of the note. The standby’s case handoff
shows when that session received it.

## Appendix: Skills Invoked

- `technical-prose` for the developer and advisor instructions.
- `dataflow-diagram` for the figure tracing the shared note to a case.
- `engineering-journal` for this entry.
- `review-exchange` for the editor’s findings and their dispositions.
- `pr-guide` (beta) for the PR body.
