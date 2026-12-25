---
status: shipped
opened: 2026-12-24
updated: 2026-12-24
prs: [169]
beta_skills: [pr-guide]
---

# Finish closing a task whose sessions were being parked

Callboard task `callboard.191`. Single-PR lifecycle: the branch
`close-mid-park` merges it, as PR #169. Fixes report I327.

## Goal

A task closed while a park collects its sessions' notes ends with no
session running, no `[close-left]`, and no `--force`.

## Evidence

On 2026-12-23 a task was closed while its author wrote the note a park had
asked for. The close left the author running. Fifteen minutes after the
note was sent, the author was still running, idle, and `[close-left]` was
still listed.

The end-to-end test reproduces it on 2f98ef0 by pausing a close between its
readiness check and the first `/exit`, and parking the task there. Three
causes, each in the code:

- A close checks every session first, then ends them one by one. A pass in
  between can type the park's request, so a session that passed the check
  is working when its turn comes. The close leaves it.
- The watcher skips closed tasks, so the park never reaches its end. The
  step that finishes left closes acted only on a session that had exited.
- The note itself was rejected as a signal, because the task was closed.

## Decisions

- **The watcher ends any left session no close has typed `/exit` into**,
  once the checks every close makes pass. This is not special to parks: any
  turn that starts in the same gap leaves the same session behind.
- **`/exit` is typed once**, recorded as an `exit-typed` event. A session
  that ignored it would otherwise get it again on every pass. A reopen
  starts this over. A session left by an older version has no such event, so
  it gets one more `/exit`.
- **A prompt typed into a closed task's session holds it**, until a close
  has typed `/exit`. Closed tasks set no hold before, which was safe only
  while the watcher never typed into them.
- **`[close-left]` is quiet while the watcher waits for the turn to end**,
  for at most `park-timeout`, the time a park gives the same turn. A turn
  that never ends is still reported.
- **The note is kept** when a park asked that same launch for it. A session
  started since was not asked, and neither was one tmux refused to type
  into. Rejecting the answer Callboard asked for would raise an item about it.

## Tests

- `test/e2e-park.test.ts`: the report's sequence; a turn that never ends; a
  session the developer types into after the close.
- `test/close-left.test.ts`: an idle left session is ended; `/exit` is typed
  once, and again after a reopen; a failed `/exit` is retried; a late note
  is kept only from the launch that was asked.

The three end-to-end tests and the first three unit tests failed on
2f98ef0's source. The two about late notes failed on 7c36020, before the
review's finding was fixed.

## Outcome

Shipped in PR #169, which merges the branch `close-mid-park`. The watcher
ends a session its close left working once that session is idle, and then
finishes the close.

- `callboard check` passed at 345ea4c: `npm run check` on a clean tree, in
  12m 37s, with 1225 unit and CLI tests and 168 end-to-end tests.
- `codex-reviewer` had one finding in round 1: the exception for a late note
  matched the role, not the launch that was asked. It was fixed in 345ea4c,
  where the reviewer converged in round 3.
- The tests use the fake harness and close with `--abandon`. Live Claude Code
  and Codex sessions were not exercised.

## Deferred or Reopen Items

- `callboard reopen` leaves a park's times on the task, so a task closed
  while parked appears to come back parked. Read in the code, not
  reproduced; proposed as an idea.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: its rule to rank by the consequence of a missed defect
  put the watcher typing into closed tasks' sessions first in the PR body.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging`: traced the three causes before the fix.
- `superpowers:test-driven-development`: the failing tests first.
- `superpowers:receiving-code-review`: checked the finding against the code.
- `pr-guide` (beta): the PR body.
- `engineering-journal`: closing this entry.
