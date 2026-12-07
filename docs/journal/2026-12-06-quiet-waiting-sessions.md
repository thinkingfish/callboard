---
status: shipped
opened: 2026-12-06
updated: 2026-12-06
prs: [115]
beta_skills: [pr-guide]
---

# Quiet the waiting sessions in attention

Callboard task `callboard.133`, the developer's ideas I211 and I205. Both
come from sessions idle on their turn that wait on their own background
work. Single-PR lifecycle: the branch `waiting-noise` merges the change
and this entry, as PR #115.

## Goal

- I211: a poll loop that can never end must not hold a session as
  "waiting on background work … makes progress" until `waiting-after`
  (120 min). It should be raised after `idle-after` (30 min), and status
  should say that the work is only polling.
- I205: a waiting session needs nothing from the developer. When its task
  is delegated, it should count in the delegated line. When it is not, all
  such sessions should share one line in attention instead of a block
  each. Once the work ends, stalls, or passes `waiting-after`, the session
  becomes an idle turn under "Something looks wrong", as before.

## Decision Criteria

Written after the work started. The criteria are behavioral, and the
tests check them:

1. A tree that holds only shells and poll commands, whose CPU time grows
   on every pass, goes stale after 31 minutes, and the session is listed.
   Before the fix it stayed waiting.
2. A shell that has real work under it (a `node` process) still counts
   that CPU time as progress.
3. With a delegated task, `callboard attention` shows only
   `1 delegated to claude-lead`. The console counts the session as
   delegated, not as waiting.
4. With no delegation, attention shows one line, `1 session waits on its
   own work: see callboard status`, and the console shows one dimmed pane.

## Scope

In scope: `src/background.ts` (poll-loop detection and progress),
`src/view.ts` (`attentionText`), `src/delegate.ts` (`delegatedSummary`),
`src/board.ts` (counts and summary), `src/console.html` (the attention
view's fold pane), and the design notes.

Out of scope: checking whether the thing a loop polls for still exists,
for example by running its `pgrep` pattern ourselves and ignoring the
loop's own shell. The brief asks for this only as the stronger option. At
minimum, a loop must not count as progress by itself, and that is what
this change does.

## Evidence

The I211 incident was on 2026-12-05/06. callboard.116's author ran
`until ! pgrep -f "diag/run.sh ..."; do sleep ...; done`. The pgrep
matched the loop's own shell, so the loop could never end. The session
stayed "waiting" for two hours and became an idle turn only at
`waiting-after`.

The idea's account of the cause is right. `trackBackground` sums the CPU
time of the whole tree with `treeCpu`. `processTimes` counts `utime`,
`stime`, `cutime`, and `cstime`, so every pgrep that the shell reaps, and
every fork it makes, adds ticks. The pgrep is the larger share, since it
reads every `/proc/<pid>/cmdline`. The CPU time therefore moves on every
pass, `changed_at` is refreshed, and the command never goes stale.

I205: `attentionText` gave each waiting session a block under "Waiting on
work they started". The console's attention view gave each one a pane.
Neither looked at `WaitingTurn.delegates`, which only the delegated
views read.

## Design and Implementation

- `isPolling(t, pid)` returns true when every process in the command's
  tree is a shell or one of `sleep`, `pgrep`, `pidof`, `ps`, `test`, `[`,
  `true`, `false`, `kill`, `stat`, or `date`. A shell with nothing under
  it counts as polling too. A loop spends part of each cycle with nothing
  under it, between two polls. If such a sample counted as progress, the
  pgrep ticks reaped since the last pass would reset the quiet time
  several times in 30 minutes of passes.
- `trackBackground` still records a polling command's CPU time, but never
  moves its `changed_at`. Quiet time therefore counts from when the
  watcher first saw the command, and the command goes stale after
  `idle-after`. If other work in the same session makes progress, the
  session is still waiting, because `summarize` puts work that is still
  moving first.
- `backgroundText` adds ` (polling)` after the command. Once the loop is
  stale, the text reads `, nothing but polling for <time>` instead of
  `no progress`.
- `delegatedSummary` takes the waiting turns as well, and counts each one
  for every agent that a delegation of its task names. `callboard
  delegated` already lists the session under each of those agents, so the
  two agree.
- `attentionText` drops the per-session block. It adds one line for the
  undelegated sessions, and the delegated ones count in the summary line.
- Board: `counts.delegated` includes the delegated waiting sessions, which
  the delegated view shows. `counts.waiting` now counts only the others.
- Console: `waitFoldPane` puts the undelegated waiting sessions in one
  dimmed pane, with one row each. A section heading's count sums a pane's
  `count`, so the heading still says how many sessions wait.
- Test fixture: `test/waiting.test.ts`'s `check` command was a bare
  `/bin/sh -c 'npm run check'` with no child. Under the new rule that
  tree is a poll loop, and a real `npm run check` never looks like that,
  so the fixture is now `npm run check` itself, as Codex starts it. A new
  test covers a shell with a `node` child.

## Outcome

Shipped on the branch `waiting-noise`, as PR #115. All four decision
criteria hold, and each is checked by a test listed below.
claude-reviewer converged on `527a235` after three review rounds:

- Round 1 found that the console's fold pane had dropped each session's
  look command, and that `:delegated` called waiting sessions items that
  `:take` could take back. Both were fixed in `59e5f37`.
- Round 3 found two wording nits, fixed in `527a235`.

The full check (`callboard check --task callboard.133`, which runs
`npm run check`) passed on a clean tree of `740297f`, `59e5f37`, and
`527a235`.

These new tests fail on the branch's base, `452ace6`:

- `test/waiting.test.ts`: "a poll loop is not progress by itself" (no
  `(polling)`, never stale), "an undelegated session waiting on its own
  work is one line in attention", "the console's board counts a delegated
  waiting session as delegated", and the changed first test, whose
  attention output still had the block.
- `test/console-page.test.ts`: "sessions waiting on work they started fold
  into one dimmed pane".

"A shell with real work under it is not a poll loop" passes on the base.
It guards against the new rule treating real work as polling.
`test/e2e-agents.test.ts` now checks that a real `while … sleep` loop
shows as `(polling)` in status, and that attention gives it one line.

## Derived Documents

- `docs/design-m1.md`: "Waiting, not idle" and the Agents section's
  account of `background_cpu`.

## Deferred or Reopen Items

- Treat a `pgrep` loop as progress while its pattern matches some process
  other than the loop's own shell. Reopen this if a real poll loop that
  waits for work outside the session's tree is raised too early.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: the PR body kept three kinds of evidence apart: what
  was checked (the full check at `527a235`), what failed before the fix
  (the new tests on `452ace6`), and the review (claude-reviewer converged).
  The body made no wider claim than these.
- **Confirmation**: putting the problem and the resulting behavior first
  worked with the advisor's suggested opening. The operator's next step,
  `callboard status` or `callboard delegated`, fit in the opening
  paragraph.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: the failing tests came first.
- `engineering-journal`: this entry.
- `pr-guide` (beta): the body of PR #115.
