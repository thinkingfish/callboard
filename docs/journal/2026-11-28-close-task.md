---
status: shipped
opened: 2026-11-28
updated: 2026-11-29
prs: [3]
---

# Close a task and shut down its sessions

## Goal

End a finished task in one step. A converged task kept its agent sessions
running in tmux and its worktrees on disk until someone cleaned up by
hand, and `callboard ack` acknowledged a task but stopped nothing. This
was Callboard task `callboard.5`.

## Decision Criteria

From the task brief, written before the work (kept outside the
repository; copied here): closing a converged task ends its launched
sessions gracefully, removes worktrees that are clean and pushed or
merged, keeps everything else with a reason, and leaves external sessions
alone. The live closes of `callboard.3` and `callboard.2`, approved by the
developer, are reported.

## Scope

`callboard close <task>`, `close --abandon --reason`, `callboard reopen`,
and `initiative archive` with or without `--close-tasks`. Sessions recorded
with `callboard assign` and worktrees outside `.callboard-worktrees/` are
never touched. Branches are never deleted.

## Evidence

- **Tests** (`test/e2e-close.test.ts`, `test/worktree-verdict.test.ts`):
  `closing a converged task ends both sessions with /exit, removes clean
  merged worktrees, and keeps a dirty one`; `close refuses a busy,
  typed-into, or unconverged task; times out on a harness that ignores
  /exit; --force kills it`; `an external participant is left alone;
  archive refuses open tasks and can close them first`; and the unit tests
  for `worktreeVerdict`.
- **Review findings (round 1, at e509007):**
  1. **P1. Releasing a temporary lock deleted a later owner's lock.**
     `freshenSessions` took and released the tick lock before the
     shutdown, but its exit handler stayed registered and removed the lock
     file again on exit. A watcher that started during the shutdown lost
     its lock, so a second tick could run alongside it. The reviewer
     reproduced it with a fake author that ignores `/exit`. Fixed in
     5bcc39f: release is idempotent, unregisters its handler, and removes
     the file only while it holds this process's PID. Test: `a close leaves
     alone the tick lock a watcher took while it waited`.
  2. **P2. Archive ignored a refused close.** `initiative archive
     --close-tasks` discarded each close's result and archived the
     initiative even when a task's close was refused after the first
     check. Fixed in 5bcc39f: archive re-reads open tasks and exits 2 with
     the closed and still-open lists. Test: `archive --close-tasks does not
     archive when a close is refused after the first check`.

  The author reports both tests failing on e509007.
- **Review result.** Converged at round 3 on 5bcc39f. `npm run check`
  passed with 64 tests (measured by the reviewer).
- **Live closes on 2026-11-29**, with the developer's approval, measured
  by the author and reported in `docs/report-m1.md` at e509007. Times run
  from the paste of `/exit` and include the 0.4 s pause before Enter.

  | Task | Session | Harness | Exit path | Time to exit | Worktree |
  | --- | --- | --- | --- | --- | --- |
  | callboard.3 | author L2 | Claude Code 2.1.332 | pane dead, status 0 | 1.1 s | removed: clean, merged |
  | callboard.3 | reviewer L3 | Codex 0.172.0 | pane dead, status 0 | 1.1 s | removed: clean, merged |
  | callboard.2 | reviewer L1 | Codex 0.172.0 | pane dead, status 0 | 0.9 s | removed: clean, pushed |

  `callboard.2`'s external author and its worktree were left alone. None of
  the three exited through `SessionEnd`: L2 was launched before Claude
  launches carried that hook, and Codex runs hooks only once trusted. In a
  separate throwaway Claude 2.1.332 session the author checked that a
  pasted `/exit` fires `SessionEnd` and exits 0 about a second later. The
  grace timeout, `--force`, and every refusal ran only with the fake
  harness.

## Design and Implementation

- **Sessions end gracefully or not at all.** Callboard types `/exit` only
  into a session it would deliver to: idle, an empty input box, no dialog,
  and no typed-prompt hold. Otherwise the whole close is refused, naming
  the session and reason, unless `--force` is given. A keystroke could
  answer a dialog, so `--force` kills such a session without `/exit`. It
  waits `close-grace` seconds (default 15) for a `SessionEnd` event or a
  dead pane.
- **Worktrees are removed only when nothing is lost**
  (`worktreeVerdict` in `src/close.ts`): Callboard created it, it is
  clean, and its commit is pushed or merged into the task's base. Removal
  uses `git worktree remove`. A squash merge does not count.
- **A closed task stops.** No predictions or handoffs; hidden from
  `status` and `attention` (`status --all` shows its outcome).

Commits e509007 and 5bcc39f. #3 merged on 2026-11-29 as 56cb38d.

## Outcome

Shipped in #3. Both live Claude and Codex sessions exited on `/exit` with
status 0 in about a second (measured), and clean, merged or pushed
worktrees were removed.

## Derived Documents

- `docs/design-m1.md`, "Closing a task".
- `docs/design.html`.

## Deferred or Reopen Items

- **False `[close-left]` during a close.** `close` records the task as
  closed before its sessions end, so a watcher pass in between reports a
  session left running. The developer saw this twice on 2026-11-29, while
  closing `callboard.4` and `callboard.5`; both items cleared by
  themselves. With `notify-command` set, each would push a false alert. A
  follow-up task brief exists outside the repository; not yet fixed.
- `/exit` was checked against Claude Code 2.1.332 and Codex 0.172.0 only.
  A harness that changes its exit command falls through to the grace
  timeout and is left running unless `--force` is given.
- For Codex the dead pane is the exit signal, because Callboard neither
  answers Codex's hook-trust dialog nor bypasses it.

## Appendix: Skills Invoked

- The record is incomplete: this entry was written on 2026-11-29 from Git
  history, PR #3, and the `close-task` review thread, and none of them
  names a skill invoked during the effort.
