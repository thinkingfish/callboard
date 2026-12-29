---
status: shipped
opened: 2026-12-29
updated: 2026-12-29
prs: [196]
beta_skills: [pr-guide]
---

# Never take a live session for a stopped or idle one

Callboard task `callboard.220`, from ideas I375 and I355. Single-PR lifecycle:
the branch `live-session` merges it. It follows
[the tmux timeouts](2026-12-27-tmux-timeouts.md), which left open what a tmux
command that fails at once means.

## Goal

- I375: when tmux cannot be reached, no session is recorded as ended, no launch
  as failed, and no second agent starts in a worktree where the first works.
- I355: a session at work in a narrow window does not read as idle.

## Decision Criteria

Each is a test that fails on main first.

1. With a running server's socket file gone, `inspect`, `status`,
   `settledIdle`, `sessions`, `kill`, and `inspectAsync` throw. They say "no
   such session" once the server has exited.
2. In that state the watcher changes no participant or launch and lists
   `[tmux]`; `resume` and `retry` start nothing.
3. The same holds when a new server has taken the path and answers.
4. After the server has exited, the participant is offline and `resume` starts
   a fresh session.
5. No captured narrow screen of a session at work reads idle.

## Evidence

- **Reproduced at the tmux level**, tmux 3.6: with the socket moved away, every
  command fails with `error connecting to … (No such file or directory)`, the
  words it also uses when no server runs. `new-session` then starts a second
  server on the path. That server answers a look for the old session with
  "none", truthfully.
- `/proc/net/unix` then lists two listening sockets with that path.
- **Reproduced in Callboard**: on main `refreshParticipants` marks the
  participant offline, and a `requested` launch is marked failed.
- **Captured narrow windows** on 2026-12-29, Claude Code 2.1.358 and Codex
  0.179.0 against a local server that never replies. Claude Code cuts its hint
  at 40 columns, not only at 30 as I355 had it (`· esc to interru…`), leaves
  `· …` at 26, and at 22 leaves the hint out **with no cut mark**. Codex cuts
  its line at 32 and leaves `• Working (…` at 12. Fixtures:
  `test/fixtures/*-w<columns>.txt`.

## Design and Implementation

### What counts as absence

The rule lives in the adapter, so no caller can miss it. `null` from `inspect`
or `status` now means one of:

- tmux answered that there is no such session, and no other server still
  listens on its socket path; or
- tmux could not connect, and `/proc/net/unix` shows no process listening on
  the path. This is the server's exit, not an error taken for one. Without it
  nothing would ever end after a reboot, when no tmux runs to answer.

Anything else throws `TmuxUnreachable`. It extends `TmuxTimeout`, so every
place that already handled a stuck tmux handles this one, and `[tmux]` lists it.

A second listener counts only in the answering server's mount namespace. A lane
has a `/tmp` of its own but shares `/proc/net/unix`, so an agent that runs tmux
in its lane shows the same path. A listener whose holder cannot be found counts
as an earlier server.

### The places

| Place | While tmux cannot be reached |
|---|---|
| `refreshParticipants` (`src/engine.ts`) | Stops; no participant goes offline. |
| `reconcileLaunches`, `failUnstarted` (`src/engine.ts`) | Stop; no launch fails. |
| `launchParticipant` (`src/launch.ts`): start, retry, derive, schedules, advisor, writer | Asks tmux before anything changes, with `--force` too. The launch waits, and starts once tmux answers. Then it looks at the role's last session itself, since a retry can come before any pass: one still alive is refused, and nothing is superseded. |
| `resumeTask` (`src/park.ts`) | Refused before the task changes. |
| `abandonLaunch` (`src/launch.ts`) | Refused; the launch stays. |
| `kill` in close, park, advisor, and writer | Throws. It ignored the failure before, so a close recorded a session as ended that ran on. |
| `sessionState` and the waits after `/exit` (`src/close.ts`) | Unknown, as before. |
| `exitOver` (`src/park.ts`) | The park waits. |
| Session logs, lane scratch, sweep, background work | Skipped: `sessions()` throws and no longer returns an empty list. |
| Console screen and attach line | An error or "tmux is not answering", not "gone". |

### Narrow windows

`screenLooksIdle` answers "too narrow to show whether it is busy" when it sees
a cut hint or a cut working line, or when the window has fewer than 40 columns.
The width is needed because of the 22-column capture. The watcher then records
the state as unknown where hooks said idle, and typing waits with that reason.

### Found in review

Round 1 reproduced two faults of the first version:

- A `retry` after tmux answered again, before a pass had looked, superseded the
  live session's launch and started a second agent. The start only asked
  whether tmux answered, not what it said of the role's session.
- A role that waited for tmux and was then blocked (no profile, or a plugin its
  harness cannot turn off) kept its wait. Each pass tried it first and stopped,
  so no later wait got a turn. A refusal now drops the wait.

## Rejected

- Checking `absent()` in the two places I375 names. `kill`, `sessions`, and
  each later caller would keep the same trap.
- Reading Claude Code's spinner line as work. A reply can end in `…` too.
- Throwing from `launchParticipant`. A `derive` starts its task while its
  signal is read, and the throw would reject the signal after the task was made.

## Outcome

Shipped in [PR #196](https://github.com/thinkingfish/callboard/pull/196), which
merges the branch `live-session`. All five criteria hold.

- On main's code the end-to-end test of criteria 2 to 4 failed: the working
  session was marked `offline`. It passes with the change.
- `callboard check` passed on `78c6eb5` with a clean tree: 1,491 unit and CLI
  tests and 176 end-to-end tests. The review converged on that commit in round
  3, after the two findings above.
- Not checked: agy in a narrow window, and any tmux but 3.6. The narrow-window
  tests read captured screens; the changed check was not run against a live
  harness.

## Deferred or Reopen Items

- A watcher started with another `TMUX_TMPDIR` than the one its sessions'
  server had looks at another path, finds no listener, and takes the sessions
  for ended. Proposed as an idea.
- Recheck the narrow captures when a harness updates.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — opening with the trigger and its consequence, a second
  agent in one worktree, carried the reason without a tour of the adapter. The
  developer approved the body as written.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging` — reproducing both ideas before a fix.
- `superpowers:test-driven-development` — the failing tests first.
- `engineering-journal` — this entry.
- `superpowers:receiving-code-review` — checking both findings before the fix.
- `review-exchange` — the answer to review round 1.
- `pr-guide` (beta) — the description for PR #196.
