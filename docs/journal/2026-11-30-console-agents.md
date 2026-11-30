---
status: shipped
opened: 2026-11-30
updated: 2026-11-30
prs: [35]
---

# Show each agent's model, state, context use, and quota in the console

## Goal

Give the developer an observability view of agents. This is Callboard task
`callboard.22`, requested by the developer on 2026-11-29: "an agent/session
view that's more obs oriented: type (harness, model, effort), name, status
(running/idle), usage (context), time since launched. For each agent
profile, an overview of usage (current time window, weekly, model specific
quotas). These should be on the web console as another tab."

Two parts were added the same day: every session row shows its profile
(the workstream summaries dropped it in callboard.21), and a session idle
while background work runs (such as `npm run check` waiting for a test
slot) must look different from one that is done, in the agents view, in
`status`, on the console's session panes, and in the idle-turns list.

Mode: single-PR. The entry opens and closes in the implementation PR.

## Decision Criteria

From the task brief, written before the work. The change ships when:

- the agents view shows every running session with its type, name, state,
  a context bar, its age, and its memory;
- profile panes show the Codex windows from rollout data, and the best
  supported Claude Code figure, labeled for what it is;
- `callboard agents` prints the same;
- a `--client` console never shows another client's profiles or sessions;
- an idle session with background work running says so, detected from its
  process tree, and the fake harness tests it;
- reading stays cheap with long transcripts;
- `npm run check` passes.

## Scope

In: a new `src/agents.ts` and `src/background.ts`, `src/resources.ts`
(command line, start time, and standard input of a process), the
`session_usage` table and an index on `hook_events (launch_id, at)` in
`src/db.ts`, the watcher's pass (`src/engine.ts`), the Claude launch's
status line (`src/adapters/harness.ts`), `callboard agents` and
`callboard statusline` (`src/cli.ts`), `src/board.ts`, `src/view.ts`,
`src/console.html`, `src/core/views.ts`, the fake harness, tests, and
`docs/design-m1.md`, `docs/design.html`, and `AGENTS.md`.

Out: passing an effort at launch (Callboard has no effort setting today);
reading any profile file other than the sessions' own transcripts and
rollouts, `settings.json`, `config.toml`, and the end of a Codex profile's
newest rollout.

## Evidence

- **Claude Code's quota.** The status line command receives the account's
  limits: Claude Code 2.1.332's built-in status line documentation
  (searched in its binary, `~/.local/share/claude/versions/2.1.332`) lists
  `rate_limits.five_hour` and `rate_limits.seven_day`, each with
  `used_percentage` and `resets_at`, "only present for subscribers ...
  after first API response", plus `context_window.context_window_size` and
  `effort.level`. A `statusLine` setting may be passed with `--settings`,
  which Callboard already uses for hooks. No hook payload carries the
  limits. No other supported source was found, so Callboard does not call
  an endpoint or read credentials.
- **Claude Code's transcript.** Each assistant entry has `message.usage`
  (input, cache read, cache creation, output), `message.model`, and a
  top-level `effort`; one message is written once per content block with
  the same `message.id` (observed in this machine's transcripts). The
  largest Claude transcript on this machine was 72 MB (measured, `find
  ~/.claude/projects -size +5M`), so the watcher reads each file once, as
  it grows, from the offset it reached.
- **Codex's rollout** (0.172.0, `~/.codex/sessions/2026/11/30/`):
  `token_count` events carry `info.total_token_usage`,
  `info.last_token_usage`, `info.model_context_window`, and `rate_limits`
  with `limit_id`, `primary` and `secondary` (`used_percent`,
  `window_minutes`, `resets_at`). On this account the primary window was
  the weekly one (10080 minutes) and the secondary was null, so windows
  are named by their length, not by primary or secondary. `turn_context`
  carries `model` and `effort`.
- **Process trees** (`ps --forest` on this machine, Claude Code 2.1.332
  and Codex 0.172): the pane's process is the harness. Claude Code runs
  each command as `zsh -c "source <snapshot> ... && eval '<command>' ..."`,
  with a quote inside written `'"'"'`; its stdin is `/dev/null`, a pipe, or
  a socket. MCP servers (`skills-mcp`, `skills-mcp-shim`) and Codex's
  `codex-code-mode-host` have a pipe or socket for stdin and run no shell
  script.
- The tabs already numbered `5 shadow` (callboard.20, PR #32), so agents
  is `6`; the brief's `:5` predates the delegated tab.

## Design and Implementation

**Counts, read by the watcher.** `collectUsage` (a step of each pass)
reads what each recent launch appended to its transcript or rollout since
the last offset, at most every 30 s per file, and stores the counts in
`session_usage`: model, effort, tokens in context, the window when Codex
reports it, tokens used by five-minute bucket (kept for eight days), and
Codex's latest rate-limit report for each limit ID, kept whole. Lines are filtered by substring
before they are parsed, and no text is kept. The console and the CLI read
the table, so they never read a transcript, and the console still writes
nothing.

**Claude's quota through the status line.** Each Claude launch's
`--settings` now has `statusLine: callboard statusline --launch N`. The
command keeps the figures in `<home>/status/L<N>.json` (no text), then runs
the profile's own status line command with the same input and prints its
output, so the developer's status line is unchanged. A launch's first
record removes those older than eight days. In the lanes it is a signal,
like `hook`: a record for another launch is not kept.

**Rows and panes.** `agentRows` builds one row per participant Callboard
launched; `profileViews` one pane per profile bound to a client in view or
used by a recent launch. Without a provider report, a profile shows
Callboard's own count over the last 5 hours and 7 days, labeled "measured
by Callboard, not the provider's quota". Without a status line report, a
Claude session's window is assumed (200k, or 1M for a `[1m]` model) and
marked as assumed.

**Background work.** `src/background.ts` takes one process-table snapshot
per view, only when an idle running session is shown. A child of the
harness counts when it is a shell running a script, or when its stdin is a
terminal or `/dev/null`; Callboard's own hook and status line commands
never count. The text comes from the command inside Claude Code's `eval`.
`status`, the console's session panes (`SessionView.background`), the
agents view, and the idle-turns item use it; the idle-turns item stays
listed, labeled, so a hung command still reaches the developer.

**Console.** `6 agents`: a sessions table (sorted with `:sort`, narrowed
with `:filter task= state= profile=`, ended sessions with `:agents all`;
a click on a row opens its task) and a pane per profile with a meter for
each window. The tab counts running sessions.

## Outcome

Shipped on branch `console-agents`, which merges this entry. Every
decision criterion above is met, by the tests below; the agents tab is
`:6`, not the brief's `:5` (see Evidence).

Review (codex-reviewer, review-exchange bridge): round 1 found one defect.
The profile pane merged Codex quota windows across reports by window, so
a window an earlier launch reported outlived a later report of the same
limit that dropped it (a secondary now null), and two weekly meters
showed. Fixed in `54399d0`: each limit ID keeps its latest complete
report. The regression uses two launches with separate rollouts, since
one rollout's reader already replaced a limit whole; it fails on the
earlier aggregation. Round 3 converged on `54399d0`.

Verification: `test/agents.test.ts` (fixture transcript, rollout,
and status line input; incremental reads; the status line command;
background detection against a fake `/proc`; the view over a database with
two clients), `test/console-page.test.ts` (the agents view, `:sort`,
`:filter`, `:agents all`, the session pane's background text, six tabs),
and `test/e2e-agents.test.ts` (the fake harness writes usage and starts a
background command: `agents`, `status`, idle turns, and `--client`).
`npm run check` passed on `5bf2a06` and again on `54399d0`: 264 unit tests (one
known-issue TODO from the simulator), 108 end-to-end tests, and the
leftover check. The readers took 258 ms for a 41 MB Claude transcript on
first read (measured on this machine), and read only what is appended
after that.

**Merge with `main` (2026-11-30).** PR #35 merged into `main` at
`7340e62` without a conflict, but the merged tree failed typecheck: #33
(callboard.30) made `tickUntil` take a description and return a promise.
`console-agents` merged `origin/main`, and `test/e2e-agents.test.ts`
now awaits `tickUntil` with a description, and waits for the background
command to end through `tickUntil` instead of its own loop. On the merged
tree, `npm run check` failed once, on `e2e-close` "close confirms Claude
Code's prompt to stop background work" (a 120 s wait for `/exit` to reach
the reviewer). That file passed three times when run alone. #33 had already
recorded `e2e-close` failing twice under load on `main`, and this branch
changes neither close, hooks, nor `eventState`.

## Derived Documents

- `docs/design-m1.md`: Agents (new), Idle turns, the console's views and
  commands, lanes, stored data.
- `docs/design.html`: the console's views and the read lane.
- `AGENTS.md`: the new modules in Layout.

## Deferred or Reopen Items

- No real Claude Code session has run with Callboard's status line yet:
  the record's shape comes from Claude Code's documentation and a fixture.
  Check the first Claude session launched after this merges
  (`<home>/status/L<N>.json`, and that its screen still shows the
  profile's own status line).
- Codex commands that run with a pipe for stdin and no shell would not be
  seen as background work; none was observed.
- Callboard sets no effort at launch; when it does, the row should show
  the launch's effort before the profile's.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
