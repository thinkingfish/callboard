---
status: shipped
opened: 2026-11-30
updated: 2026-11-30
prs: [37]
---

# Launch agents whose briefing is any length; let a delegate retry its own launch

## Goal

Starting callboard.21 failed for its author with `tmux respawn-pane:
command too long`. Its brief had grown to about 10 KB, and Callboard passed
the whole briefing as the harness's last command-line argument
(`src/adapters/tmux.ts`, `respawn-pane … -- …argv`). The reviewer started,
because a reviewer's briefing does not carry the brief. The lead had to
replace the stored brief with a short pointer to a file, and could not
retry the author, because `retry` was not a delegated action.

This is Callboard task `callboard.39`. Lifecycle mode: single-PR.

## Decision Criteria

From the task brief, written before the work:

1. A task with a 20 KB brief starts both roles, with the fake harness, and
   the agent's first prompt names the file its briefing is in.
2. Claude and Codex receive the same text, whether the briefing is inline
   or in a file; short briefings stay inline.
3. A launch command that would still be too long for tmux is refused
   before anything launches, saying what to do, instead of tmux's error.
4. A delegate that started a task may `retry` a failed launch of it, and
   `launch abandon` one, under `ready`, logged as its action. A task the
   developer started stays the developer's to retry.
5. The launch event records who started the launch, and status shows it.
6. `npm run check` passes.

## Scope

In: the launch path (`src/launch.ts`, `src/adapters/tmux.ts`,
`src/adapters/harness.ts`), the `ready` delegation (`src/delegate.ts`),
status (`src/view.ts`), removal on close (`src/close.ts`), and the fake
agent and the simulator's harness, which must read a briefing file as a
real agent does.

Out: shortening briefings, and any other command Callboard passes to tmux.
`deliver` sends prompts through `load-buffer` on stdin, which has no such
limit.

## Evidence

- **tmux's limit, measured** on this machine (tmux 3.6) with a server of
  its own: `respawn-pane -k -t =m: -- true <arg>` is sent with a 16,332-byte
  argument and fails with `failed to send command` at 16,333 bytes. With
  the other arguments and a NUL after each, that is 16,364 bytes of
  arguments, which is tmux's 16,384-byte message (`MAX_IMSGSIZE`) less 20
  bytes of header and argument count. Several shorter arguments that sum
  past it fail too (`command too long` or `failed to send command`).
  `test/tmux-server.test.ts` checks the boundary against the real tmux:
  exactly 16,364 bytes starts, one more is refused.
- **A reviewer's briefing has no brief** (`briefing` in
  `src/core/prompts.ts`): only the author's and a worker's carry `Task:`.
  So a long brief puts only the author's briefing in a file; the reviewer
  in the 20 KB test stays inline and starts too.

## Design and Implementation

- **The bound.** A briefing over 8,192 bytes (`INLINE_BRIEFING_MAX`) goes
  to `<home>/briefings/L<launch>.md`. Measured: a Claude command with an
  empty briefing, this worktree's paths, and a 239-byte `PATH` is 2,151
  bytes; Codex's is 1,110. With 8 KB of briefing a Claude command stays
  near 10.3 KB, about 6 KB under tmux's limit, and anything past the limit
  is refused (below). The decision is on the briefing's size, not the
  command's, so the same briefing takes the same path on every machine.
- **4 KB was tried first and rejected.** With it, `npm run check` failed
  `e2e-docs`: a docs task's briefing (charter, readers, tracked
  repositories, skills) is over 4 KB with a one-line brief, so every docs
  task, and many ordinary authors, would have taken the file path. That
  path rests on a Claude read permission not yet verified in a live
  session (Deferred), so it should carry only the briefings that need it.
- **The first prompt** is the launch nonce and `briefingFilePrompt(path)`:
  the briefing is too long for the command line, Callboard wrote it to the
  path, read the whole file first and follow it. `buildLaunch` builds it
  the same way for every harness, so Claude and Codex get the same text.
  The file holds the briefing exactly; the nonce stays on the prompt, so
  startup confirmation (Claude's hook, Codex's turn-complete) is unchanged.
- **Claude reading the file.** Claude Code asks before reading outside its
  worktree, and `--add-dir` asks the developer to trust a directory
  (noted in `buildLaunch`). The launch's own `--settings` already carries
  the hooks, so it also carries `permissions.allow: ["Read(//<path>)"]`,
  for that one file. Not verified against a live Claude session in this
  task; the fake harness reads the file directly.
- **Refusal before launch.** `TmuxAdapter.commandProblem` measures the
  same argument list `create` sends (`respawnArgs`), so the check and the
  launch cannot drift apart. `launchParticipant` builds the command inside
  the transaction that records the launch, and a command over the limit
  rolls it back: nothing is recorded, the participant keeps its status,
  and the outcome is `blocked: the launch command is N bytes, and tmux
  takes at most 16364; its longest parts: …`, with the command to run
  again. The three longest arguments are named, since those are what to
  shorten.
- **Lifetime of the file.** Removed by `callboard close` with the
  launch's temp files (`removeTempDirs`), and at once when tmux refuses
  the launch, since no session will read it.
- **Who started a launch.** New columns `launches.requested_by`
  (`developer`, `delegate`, `callboard`) and `requested_agent`, and the
  same on `launch_waits`, so a launch held for memory keeps its requester
  when the watcher starts it. The CLI passes the acting delegate, or the
  developer; a derived task Callboard starts by itself records
  `callboard`, and one the developer approved records the developer. The
  `launch-requested` event names the requester, and `launchLine` in status
  appends `started by …`. Rows from before stay NULL and show nothing.
- **Delegated retry.** `checkDelegated` covers `retry <participant>` and
  `launch abandon L<id>` under `ready` when the role's latest launch (for
  abandon, the named launch) has `requested_agent` equal to the delegate.
  The check reads the column, not the event text. Retry also needs the
  role to have failed; `--force` stays the developer's. A launch the
  developer started, or one with no record, is refused with who started
  it. `coverOf` marks a launch-problem item delegated when the delegate
  started that launch, so `callboard delegated` lists it with the command
  to run, and attention moves it out of the developer's list.
- **Only the current launch is abandoned** (review round 1). The reviewer
  found that `abandonLaunch` marked the participant failed whatever launch
  it was given. Abandoning a launch a retry had replaced, which the new
  delegate rule allowed for the delegate's own old launches, left the
  role `failed` while its replacement stayed confirmed and running, so
  delivery stopped and no pass repaired it. The developer could already
  do this before the change. `abandonLaunch` now refuses any launch but
  the participant's latest, naming the one that replaced it, for the
  developer and a delegate alike; the refusal logs nothing.

## Outcome

Shipped on branch `long-briefs`, which merges this entry. Review converged
at round 3 (codex-reviewer, commit f155599). Round 1 had one finding, that
abandoning a replaced launch marked a running role failed; it was fixed in
f155599 (Design and Implementation, above).

Against the criteria:

1. A 20 KB brief starts both roles with the fake harness, and the author's
   first prompt names its briefing file: met. A reviewer's briefing does
   not carry the brief, so it stays inline (Evidence).
2. The same text for Claude and Codex, short briefings inline: met
   (`test/harness.test.ts`). The bound is 8 KB, not 4 KB (above).
3. A command still too long is refused before launch, saying what to do:
   met, with the bound checked against the real tmux.
4. A delegate retries and abandons its own launches under `ready`, logged
   as its action, and is refused for the developer's: met.
5. The launch event names who started it, and status shows it: met.
6. `npm run check` passes: met at f155599 (278 unit tests, 114
   end-to-end tests, and the leftovers check). An earlier full run failed
   `e2e-close` test 12 once, waiting for `/exit`; it passed alone and in
   the next two full runs, so it was load, not this change.

Verification:

- `test/e2e-long-briefs.test.ts`: a 20 KB brief starts both roles with the
  fake harness; the author's first prompt names its file, which holds the
  whole briefing; the review converges; close removes the file. A
  delegate's failed launch is listed as delegated, retried, abandoned, and
  retried again, each logged as the delegate's; the developer's is refused
  for retry and abandon, and the developer retries it. Abandoning a
  launch a retry replaced is refused, for the delegate's replacement and
  the developer's, and leaves the role running.
- `test/harness.test.ts`: Claude and Codex get the same first prompt with
  a file; Claude's settings allow reading only that file; the same
  briefing inline is refused, naming its longest part.
- `test/tmux-server.test.ts`: the boundary against the real tmux.

## Deferred or Reopen Items

- Confirm in a live Claude Code session that the `Read(//<path>)` rule in
  `--settings` lets it read the briefing file without asking. If it asks,
  the session waits at a permission dialog, which attention already shows.

## Appendix: Skills Invoked

- `engineering-journal` — opened this entry, and closed it.
- `review-exchange` — answered review round 1.
