---
status: shipped
opened: 2026-11-29
updated: 2026-11-29
prs: [15]
---

# Memory-aware launches, test cleanup, and watcher health

## Goal

Make Callboard aware of the machine's memory: hold launches when memory
is short, say what uses it, and stop leaking memory of its own. The
developer asked for this on 2026-11-29, after running out of memory twice.
This is Callboard task `callboard.16`. Lifecycle mode: single-PR.

What happened, as the developer reported it (not observed by the author):
at 14:34:46, systemd-oomd killed Firefox "due to memory pressure", with
the console open in it. At 14:56, 4 GB of swap was 3.8 GB used; `/tmp`, a
tmpfs on Ubuntu 26.04, held 8.7 GB: 5,339 `cb-e2e-*` directories (3.5 GB)
the end-to-end tests never removed, 3.2 GB of agent scratch space, and
1.9 GB of old cargo target directories. About twelve Claude and Codex
sessions held 4.3 GB, many idle on converged tasks. Three test runs
overlapped, and end-to-end tests timed out in three different tests. At
14:59:10 the watcher was restarted with `tmux respawn-pane -k` and exited
within seconds; for 16 minutes nothing was processed.

## Decision Criteria

From the task brief, written before the work (kept outside the
repository; copied here). What to build:

1. Stop the test leak: every test that creates a temporary repository or
   `CALLBOARD_HOME` removes it when it finishes, failed or passed
   (`t.after`), and kills the tmux sessions it started; a test that times
   out leaves no fake-agent session running; the temporary root goes
   under `CALLBOARD_TEST_TMP` when set, else `os.tmpdir()`; a test checks
   that the suite leaves no `cb-e2e-*` directory and no `cb*-demo-*`
   tmux session.
2. Measure, in `src/resources.ts`, on Linux: `MemAvailable`, `SwapTotal`,
   `SwapFree`; PSI `some avg10`; each tmpfs mount's usage; the RSS of
   each Callboard-launched session's process tree. No dependencies; on
   other platforms, "unknown", never blocking.
3. Gate launches (Start, retry, a derived task, later docs triggers) on
   preferences `resources.min-available` (4 GiB), `resources.max-sessions`
   (none), and `resources.max-pressure` (20%). A held launch shows as
   `[waiting: memory]` with available memory against the threshold, the
   largest consumers (Callboard sessions by task, idle sessions of
   converged or closed tasks first, and tmpfs), and commands: close a
   converged task, raise the threshold, or `callboard start <task>
   --force`. The watcher starts it when memory frees up, oldest first,
   and never kills or closes anything on its own.
4. Report: `callboard resources` and a console status-bar line show
   available memory, swap, pressure, and Callboard's share (sessions by
   task, plus test temp space); `[memory]` when available memory is below
   the threshold while sessions run, naming the largest Callboard
   consumers, idle sessions of converged tasks first.
5. Clean up without an agent: closing a task removes its sessions' Claude
   Code temp directories (`$TMPDIR/claude-<uid>/<worktree slug>/<session
   id>`), and Codex's if it keeps any; each pass finds tmux sessions named
   like Callboard's but missing from its database, temp directories over
   a size threshold, and idle sessions of converged tasks, and lists them
   as `[cleanup]` with sizes and a command each. Callboard deletes only
   what it created or what the developer named.
6. A stopped watcher is noticed: `watch` waits up to 30 s for a lock
   whose holder is exiting; when the last pass is older than three
   intervals while sessions run, `status`, `attention`, and the console's
   status bar say so and give the command to start it.

Constraints: follow AGENTS.md; test the gate with injected meminfo and
pressure files; write every message from the developer's point of view;
update `docs/design-m1.md` and `docs/design.html`. Done when:

- The full suite leaves nothing behind in `/tmp` or tmux.
- A launch waits below the threshold, starts by itself once memory is
  available again, and starts at once with `--force`.
- `callboard resources` reports correctly from injected files.

Added by the developer while the work was under way (two messages, the
second correcting the first):

- The gate decides on machine-wide figures and the launching client's own
  limits; `resources.max-sessions` and a new `resources.reserve` can be
  set per client, and a launch held by another client's reserve says
  "memory reserved for other work".
- Test concurrency (a third message): cap it with `--test-concurrency`
  from an environment variable, measured at 2, 4, and 8; let whole suites
  take a slot from a machine-wide semaphore and print "waiting for
  another test run to finish"; record load, wall time, and failures
  before and after.
- The developer may see every client. A `--client C` view, and any run
  from a session Callboard launched, shows only one client in detail and
  the rest as "everything else on this machine". With two clients, such a
  view, attention item, and cleanup listing never contain the other
  client's identifiers, and the gate still counts the other client's
  memory.

## Scope

`src/resources.ts` (reading `/proc`), `src/gate.ts` (thresholds, the
gate, waiting launches, consumers, the sweep, watcher health, attention
items, `callboard resources`), the launch path in `src/launch.ts`, the
pass in `src/engine.ts`, close's temp-file removal, the `resources`,
`cleanup`, `start --force`, `retry --force`, and `watch` commands, the
console's status bar and `:start` action, and the test harness:
`test/helpers.ts`, `test/run.ts`, `test/leftovers.check.ts`, and the fake
agent. Scoping the existing read commands (`status`, `attention`'s other
items, `shadow`) for agent sessions is a separate task.

## Evidence

- **The leak, measured on main.** One run of main's suite (`5dae53a`,
  `node --test 'test/**/*.test.ts'` with `TMPDIR` pointed at a scratch
  directory) left 68 temp directories behind. While this work ran, the
  sweep found 306 `cb-e2e-*` directories (176.6 MiB) in the real `/tmp`,
  made by another branch's test runs between 15:53 and 16:02. Measured by
  the author.
- **No leak on this branch.** Every `npm test` run on this branch ended
  with `test/leftovers.check.ts` passing: no `cb-e2e-*` or `cb-test-*`
  directory, and no tmux session of a home the run made. The run's own
  `cb-run-*` directory is removed afterwards. Measured by the author.
- **Tests.** `test/resources.test.ts` covers parsing meminfo, PSI, and
  mounts; injected and missing files; a process tree's resident memory
  from a fake `/proc`; sizes; and the gate's thresholds, including the
  per-client session count and another client's reserve.
  `test/e2e-resources.test.ts` covers a launch waiting below the
  threshold, starting by itself oldest first, and starting with
  `--force`; the session limit and pressure; `callboard resources` from
  injected files; `[memory]` and the idle `[cleanup]` item; the sweep and
  `callboard cleanup`; the watcher warning and `watch` waiting for the
  lock; the fake agent ending its own session; and two clients, where the
  scoped views name nothing of the other client. `test/e2e-close.test.ts`
  checks that close removes each session's temp files.
- **Test concurrency: before and after.** Before, `npm test` ran
  `node --test 'test/**/*.test.ts'`, which runs 15 files at once on this
  16-core machine (availableParallelism − 1). Full runs on this branch at
  that setting failed timing-dependent end-to-end tests that pass when
  run alone: 3, 0, 4, 2, 7, and 7 of about 130 tests, with load averages
  from 17 to 32 while other agents ran their own suites. One run of main
  failed `e2e-exchange` the same way. After the cap, full runs of this
  branch, each measured by the author with the 1-minute load average
  sampled every 3 s (the machine was shared, so it was not idle):

  | End-to-end files at once | Wall time | Peak load (start) | Failures |
  | --- | --- | --- | --- |
  | 2 | 312 s | — (8.0) | 0 of 131 |
  | 4 | 144 s; 140 s; 162 s | 7.1 (6.8); — (7.8, 13.4 at the end) | 0; 0; 2 |
  | 8 | 101 s; 131 s | 20.2 (3.7) | 0; 0 |
  | 15, units also 15 (as before) | 125 s | 50.8 (12.3) | 7 |

  Unit files ran 8 at once in every row but the last. The default is 4:
  within 10–40 s of 8, at about a third of its load, which leaves room
  for a second agent's work on the same machine. The failures at 15 were
  `e2e-close`, `e2e-converged`, `e2e-exchange`, `e2e-prefs`, `e2e-solo`,
  `e2e-typed-internal`, and `e2e-typed`: the same tests that failed all
  day, all timing-dependent. In the third run at 4, `e2e-converged` and
  `e2e-exchange` failed (a handoff not yet confirmed when the round
  arrived) while other sessions held the load at 8–13; run alone right
  after, both passed three times out of three.
- **Cost per pass.** With two live fake sessions, 15 runs each, `tick`
  took a median of 195–199 ms on main and 225–229 ms on this branch;
  `attention` 179–202 ms and 202–208 ms; `status` unchanged (157–170 ms).
  Measured by the author under a load average of 14–28.
- **Smoke run against the real `/proc`** (scratch Callboard home): 24.4
  GiB available of 30.2 GiB, no swap in use, pressure 0%; a pass with a
  sweep of `/tmp` took 0.33 s.

## Design and Implementation

See "Memory and cleanup" in `docs/design-m1.md` for the full design. The
choices that were not obvious:

- **Waits are a table, not a status.** A held launch leaves the
  participant's status alone and records a `launch_waits` row, so every
  existing check of `planned`, `failed`, or `offline` still holds. The
  watcher starts one waiting launch per pass, oldest first, and none
  while another launch is still starting, so the memory a new session
  takes shows before the next one is judged.
- **The session limit is per client.** Set globally, it applies to each
  client, so the gate never needs another client's sessions.
- **Session temp files are recorded, not guessed.** Callboard sets
  `TMPDIR` for each session and records the harness's per-session path
  at launch. Close removes only a path of exactly that shape for that
  session and worktree.
- **Another home's tmux sessions** are listed for cleanup only when they
  work inside a temp directory, as a test run's do. Without this rule, a
  test's Callboard listed the developer's real sessions.
- **The watcher warning** counts from the later of the last pass and the
  latest launch, with a 30 s floor, so a fresh launch or one slow pass is
  not reported.
- **Tests** get their own `TMPDIR` and fake `/proc` files, so none depends
  on the machine's real memory, and none waits for it.
- **One suite at a time per machine.** `test/run.ts` takes one of
  `CALLBOARD_TEST_SLOTS` (default 1) lock files under `$XDG_RUNTIME_DIR`
  with `flock -n`, held by a `cat` that reads the runner's end of a pipe,
  so the slot is released however the runner exits, `kill -9` included
  (checked by the author). Without flock it falls back to one pid lock
  file. Unit files then run `CALLBOARD_TEST_UNIT_CONCURRENCY` at once
  (default 8), and end-to-end files `CALLBOARD_TEST_CONCURRENCY` (default
  4). A runner killed outright leaves its `cb-run-*` root; the next run
  removes the roots of runners that are gone.

### Review round 1 (codex-reviewer, on `a162d80`)

Three findings, all fixed:

1. An agent could pass `--client` naming another client and read that
   client's resource details: `viewOf` honored the flag before
   `CALLBOARD_PARTICIPANT`. The agent's own client now always wins, and
   `resources --client` naming another client is refused before the
   client is looked up. While adding the test, the `[memory]` item's
   action was found echoing the flag (`callboard resources --client
   globex` in acme's view); it now names the view's own client.
2. A participant unknown to this home (client `''`) got the unscoped
   session list, because `sessionUses` treated `''` as no filter. It now
   tells an omitted filter (null) from an empty client.
3. SIGTERM sent to the runner's pid alone left its test processes running
   while it removed the run's directory and freed its slot. Tests now run
   in their own process group; the runner passes the signal on, waits for
   them, and only then sweeps; its main flow stops at the signal. Nested
   inside a test, the runner drops `NODE_TEST_CONTEXT`.
   `test/runner.test.ts` covers it: against the old runner it fails with
   "the test process was stopped" (checked by the author).

### Rebase onto queued and planned tasks (#14)

#14 merged first. It made a task with planned roles and no started
session `planned`, and a planned task queued `--after` another `[ready]`
once that task closes. A launch the gate holds leaves its participant
`planned` with no launch row, so it read as "planned, not started" and
would have raised `[ready]` beside `[waiting: memory]`. A waiting launch
now counts as started (`hasStarted`), and the session's line says what it
waits for. `start` keeps #14's note about open tasks waited for, also
when the launch is held. Two tests cover it, through the CLI and in the
console's view model; both fail without the change. The unit test found
that code under test in the test process read the author's
`CALLBOARD_PARTICIPANT` and scoped the view to the author's client;
`test/helpers.ts` now removes Callboard's identity variables on import.

## Outcome

Shipped on branch `resource-manager` (PR #15): memory measured from `/proc`
(`src/resources.ts`); launches that wait below the thresholds and start by
themselves, or at once with `--force`, with per-client `max-sessions` and
`resources.reserve`; `callboard resources`, the console's status line,
and the `[waiting: memory]`, `[memory]`, `[cleanup]`, and `[watcher]`
items, scoped to one client under `--client` or in a launched session;
session temp files removed on close; the sweep and `callboard cleanup`;
`watch` waiting for the lock; and tests that leave nothing behind, run by
`test/run.ts` one suite per machine, end-to-end files four at once. Agent
review converged at round 3 on `6c79f58`, after round 1's three findings
were fixed. The decision criteria hold on the evidence above: the suite
leaves nothing behind, a launch waits and starts by itself or with
`--force`, and `callboard resources` reports from injected files. Real
Claude and Codex launches were not exercised; the tests use the fake
harness.

## Derived Documents

- `docs/design-m1.md`: "Memory and cleanup", thresholds, and stored data.
- `docs/design.html`: the "Memory and cleanup" section.
- `AGENTS.md`: the test runner and the new modules.

## Deferred or Reopen Items

- `e2e-converged` and `e2e-exchange` still fail now and then in a full
  run when other sessions load the machine (1 of 5 capped runs), while
  passing alone. Their wait for a delivered handoff to be confirmed is
  timing-dependent; making it robust is separate work.
- Scoping `status`, `attention`'s other items, `shadow`, and the other
  read commands for agent sessions (the developer's separate task).
- The gate does not estimate a new session's size; it relies on
  starting one waiting launch per pass and on the next measurement.
- The fake agent's ten-minute lifetime is a backstop only; a test killed
  with SIGKILL before its cleanup leaves its directory until
  `callboard cleanup tests`.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
