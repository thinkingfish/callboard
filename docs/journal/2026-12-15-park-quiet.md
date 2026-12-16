---
status: open
opened: 2026-12-15
updated: 2026-12-15
prs: []
---

# Parking stops background work, and a quiet parked task leaves attention

Ending a session (park, close, `launch abandon`) now also stops the
background commands it left running, a test run waiting in the queue
included (idea I104), and a task parked on purpose with nothing new is no
longer an attention item: status and the workstreams show it (idea I272).
Callboard task `callboard.159`. Single-PR lifecycle: branch `park-quiet`.

## Goal

- **I104.** On 2026-12-03 three docs tasks were parked to free memory. Their
  sessions wrote handoff notes and ended, but each author's queued
  `npm run check` (`sh -c` → `node test/run.ts`, cwd in its worktree)
  survived, holding three places in the test queue ahead of tasks still
  running, with their CPU, memory, and disk. Nobody but the developer could
  stop them.
- **I272.** A task parked on purpose stayed under Housekeeping as
  `[parked] … it waits on a resume` for as long as it was parked: days of
  an item with nothing to act on.

## Evidence

- `endSession` (`src/close.ts`) types `/exit`, waits, and kills the tmux
  session. A harness's background command need not die with it: a command
  in a process group or session of its own misses tmux's hangup, and a
  harness that exits does not have to end its children. The fake agent
  ended its own background children on exit, so no end-to-end test could
  see the leak.
- `src/background.ts` already finds a session's background commands (the
  command-like children of the pane's process) and tells a test run in the
  queue (`queuePlace`). The test runner holds its ticket's lock through a
  `flock` in its own tree, so the place in line goes as soon as that tree
  is gone, however it ends; on SIGTERM the runner also stops its tests and
  sweeps its temp root (`test/run.ts`).
- `parkedItem` (`src/park.ts`) already marked the quiet case: `noPush`, and
  `waitsOn: a resume` for a delegate. It was still listed, and
  `callboard delegated` listed it under the delegate.

## Decisions

- **Stop background work wherever a session is ended.** `endSession` reads
  the commands under the pane, with every process of each (`leftRunning`),
  before it types `/exit` or kills, and once the session has ended, sends
  SIGTERM to each of those processes still running as read (same pid and
  start time) and every process under it now (`stopLeftRunning`). Recording
  the whole tree, not just the command, covers a harness whose exit ends the
  shell but not the runner under it, which would otherwise keep its queue
  place (review round 1). The order matters: a command killed before the
  harness exits can start a turn (Claude Code reports a finished background
  command as a prompt), which would keep `/exit` from being typed. Close and
  `launch abandon` share the gap, so all three use it. What was stopped is
  named in the `session-ended` event and the line the command prints.
- **SIGTERM only, no SIGKILL after a grace.** The test runner needs time to
  stop its tests and sweep its temp root, and a watcher pass should not
  wait on it. The queue place goes with the `flock` holder at once.
- **Not seen: work of a session whose harness had already exited** (lost,
  or a dead pane), whose children were re-parented, and a daemon that
  forked twice. Finding those would mean matching processes by
  `CALLBOARD_LAUNCH` and `CALLBOARD_HOME_ID` in their environment, which no
  view does today.
- **A park on purpose with nothing new has no attention line, whoever
  parked it.** A delegate's park is the developer's park delegation acting:
  status says who parked it, and the delegation log records it. Showing it
  once would need a seen marker for one item kind, which nothing else has.
- **Still listed:** the park in progress (notes awaited, sessions being
  ended, a session the developer typed into), a park as lost, a PR review
  since the developer last looked, and the advisor waiting on the author.
  The lost, review, and advisor lines no longer carry `noPush` or
  `waitsOn`, which only the quiet case set.
- **A session busy at the deadline with a turn Callboard did not send stays
  as it is.** I104 also names it: park leaves such a session running until
  that turn ends (`busyUnaccounted`, kept on purpose in park-resume, since
  for Codex a busy screen is the only sign of a prompt the developer
  typed). The developer chose to keep that out of this task (Q227); it is
  proposed as an idea of its own. When that session does end, its
  background work is stopped like any other.

## Implementation

- `src/background.ts`: `leftRunning`, `stopLeftRunning`, `stoppedText`.
- `src/close.ts`: `endSession` and `src/launch.ts`'s `abandonLaunch` stop
  what the session left running.
- `src/park.ts`: `parkedItem` returns null for the quiet case; the
  `parked` event and park's output say where the task shows meanwhile.
- `test/fake-agent.ts`: `{ background, outlives: true }` starts a command
  in a session of its own that outlives the agent, as a real harness's can.

Tests: `test/cli-park-attention.test.ts` (a quiet park, by the developer or
a delegate, is not listed; in progress, lost, and a PR review are),
`test/cli-delegation.test.ts` (a quiet delegated park is listed nowhere),
`test/e2e-park.test.ts` (park stops a build and a queued test run its
author left running, frees the queue place, and names both; the existing
tests now expect no attention line for a quiet park), and
`test/background-stop.test.ts` (a command whose pid now names another
process is not signalled). No test drives `launch abandon`'s stop; close
reaches it through the same `endSession` as park.

## Outcome

Open: implemented, in review.
