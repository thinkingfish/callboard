---
status: shipped
opened: 2026-12-24
updated: 2026-12-24
prs: [164]
beta_skills: [pr-guide]
---

# Count a background task the session stopped itself as ended

Callboard task `callboard.190`. Single-PR lifecycle: the branch
`lost-background` merges it, as PR #164. Fixes report I302.

## Goal

A session that has stopped is listed as `[stopped]`, not shown as waiting
on a background task that no longer runs.

## Evidence

On 2026-12-17 a reviewer stopped on an API error and read as `waiting on
background work: background task: sleep 240; echo done, 27m 02s`. No such
process ran. The report guessed that the error cut off the task's
completion. The session's transcript says otherwise:

- 23:21:08 UTC: the task started.
- 23:21:10: the session stopped it with `TaskStop`, which succeeded. No
  `<task-notification>` followed, then or later.
- 23:44:20: the API error ended a later turn.

Claude Code sends no notification for a task stopped with `TaskStop`, and
the watcher ended work only on one. In every Claude Code transcript of this
repository's sessions (2.1.332 to 2.1.358), 113 background commands had no
notification: 112 had been stopped with `TaskStop`, and the last was still
running. No command lost its notification to an API error. The entry left
behind held back `[stopped]` until it went stale, after `idle-after` (30
minutes), in any session that stopped a task and then stopped itself.

## Decisions

- **The result of `TaskStop` ends the work**, by the `task_id` it names, in
  the same way as a notification, across `/clear` too. A refused stop ends
  nothing.
- **No check against the process tree, and no cap by a declared duration.**
  The report offered both. Neither has a case left to catch in the records,
  and matching a command's text against the tree could call live work ended.
  Work that ends with no record at all still goes stale after `idle-after`.
- **Transcripts already read are not read again.** An entry left by the old
  code is stale after `idle-after`, so a new `USAGE_VERSION`, which reads
  every launch's files again, is not worth its cost.

## Tests

`test/speakers.test.ts` replays the incident's lines to a `[stopped]` item.
`test/inharness.test.ts` covers the watcher's read, a refused stop, and a
stop after `/clear`. All three failed before the fix.

## Outcome

Shipped in PR #164, which merges the branch `lost-background`. A successful
`TaskStop` ends the background task it names, so a session that then stops
on its turn is listed as `[stopped]`.

- `callboard check` passed at 4a18c9e: `npm run check` on a clean tree, in
  18m 32s.
- Replaying the incident's own transcript through the new reader leaves no
  open work.
- `codex-reviewer` converged in round 1 on 4a18c9e.
- The shape of the result was observed in Claude Code 2.1.332 to 2.1.358. If
  a later version changes it, a stopped task shows as running again until it
  goes stale.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: its rule to report validation with its limits put the
  dependence on Claude Code's result format in the PR body.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging`: traced the entry to `TaskStop`, not the
  API error.
- `superpowers:test-driven-development`: the three failing tests first.
- `pr-guide` (beta): the PR body.
- `engineering-journal`: closing this entry.
