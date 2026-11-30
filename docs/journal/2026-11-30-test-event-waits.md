---
status: open
opened: 2026-11-30
updated: 2026-11-30
---

# End-to-end tests wait for what happened, each on a tmux server of its own

## Goal

End-to-end tests start real processes (`callboard` commands, fake agents
in tmux, the watcher) and polled them against a wall-clock deadline:
`tickUntil(pred, 30000)` in `test/helpers.ts`, `until(pred, what, 20000)`,
and loops of their own. Under load the processes are slow and the deadline
ran out with nothing wrong. On 2026-11-29 `e2e-close`, `e2e-converged`,
`e2e-exchange`, `e2e-prefs`, `e2e-solo`, `e2e-typed-internal`, and
`e2e-typed` failed that way, and each passed alone. Make the tests wait
for the event that means the step happened, with a budget that a busy
machine stretches, and give each test environment a tmux server of its
own. This is Callboard task `callboard.30`, the second of the test fixes
the developer split up on 2026-11-29; `callboard.29` (the test clock,
`2026-11-29-test-clock.md`) came first. Lifecycle mode: single-PR.

## Decision Criteria

From the task brief, written before the work:

1. The fake agent writes a progress marker for each step: started, prompt
   received (with its nonce), round written, submitted, exited.
2. One wait, `waitFor(what, pred, { budget })`: it polls at most every
   50 to 100 ms, its budget defaults to 120 s and grows when the runner
   reports a busy machine, and on expiry it prints what it waited for and
   the last events seen.
3. Every end-to-end test that waits on a real process uses it, on a
   marker where one exists.
4. The tmux adapter takes a server name (a setting, or
   `CALLBOARD_TMUX_SERVER`, passed as `-L`), defaulting to the user's
   default server; `setup(t)` gives each test environment its own
   server and kills it when the test ends.
5. No product behavior changes. A test that can pass only by depending on
   Callboard's own timing is left alone and named for `callboard.31`.

Done when five full runs under a CPU-heavy background job pass, or each
failure left is named and traced to `callboard.31`. Measured both with and
without per-test servers.

## Scope

In: `test/helpers.ts`, `test/fake-agent.ts`, `test/run.ts`,
`test/leftovers.check.ts`, the new `test/tmux-server.ts`, every
`test/e2e-*.test.ts`, the tmux adapter's server name
(`src/adapters/tmux.ts`, `src/adapters/harness.ts`, `src/cli.ts`,
`src/console.ts`), and their tests. Out: changes to how Callboard times
anything (that is `callboard.31`).

## Design and Implementation

- **Markers.** `test/fake-agent.ts` appends `<ms>\t<event>\t<detail>` to
  `<profile>/events/<role>-<session id>.log`: `started`, `prompt` (its
  nonce, or `typed`, `pasted`, or `harness`), `turn-end`, `committed`,
  `round` (role, number, verdict), `submitted`, `asked`, `done`,
  `waiting` and `opened` (gates), `exit-ignored`, `exit-prompt`,
  `exiting`, `exited`, and `error`. `agentEvents(profile)` and
  `agentDid(profile, event, { role, detail })` in `test/helpers.ts` read
  them; a line still being written is skipped. The `<role>.exits-ignored`
  file from `callboard.29` is replaced by the `exit-ignored` marker.
- **Gates instead of sleeps.** A script's `{ gate: '<name>' }` keeps the
  fake agent busy until the test creates `<profile>/gates/<name>`
  (`openGate`); `<role>.exit-gate` does the same between `/exit` and
  exiting, replacing `<role>.exit-delay`. Every scripted sleep that stood
  for "still busy when Callboard looks" is now a gate: the author's
  briefing in `e2e-close` and `e2e-launch`, the reviewer's in `e2e-typed`
  and `e2e-typed-internal`, the reviewer that never finishes in
  `e2e-restart`, and the slow exit in `e2e-close-race`. A loaded machine
  could let a 4 s or 6 s sleep end before the test looked, and the test
  then waited for a state that had already passed.
- **One wait.** `waitFor(what, pred, { budget, env, tick })` checks every
  75 ms and returns the predicate's value. `e.tickUntil(what, pred)` is
  the same with a `callboard tick` between checks, at most one every
  400 ms after the last ends. The budget, 120 s by default, counts time at
  the rate the machine gives a process: `test/run.ts` writes the runnable
  processes per core (from `/proc/stat`, averaged over about 5 s) to
  `<run root>/busy` every second, and a second at a factor of 4 counts as
  a quarter, up to 6 times stretched; outside a run the load average per
  core stands in. On expiry it names the wait, the time, the budget, and
  the busiest factor seen, then, given `env`, the fake agents' last 20
  markers, Callboard's last 20 events, and `status` and `attention`.
  `waitForScreen(e, ref, what, pred)` wraps it and adds the last screen.
  `until`, the old `tickUntil`, the local `waitFor` of `e2e-converged`,
  the console tests' own `tickUntil`, SSE timers, and the hand-written
  deadline loops are gone; test functions that wait became `async`.
- **A tmux server per test.** `TmuxAdapter` takes a server name and puts
  `-L <name>` on every tmux command and in its attach command (`tmux -L
  <name> attach -t '=<ref>'`). `tmuxServer(setting)` picks
  `CALLBOARD_TMUX_SERVER` when set (empty means the default server), else
  the `tmux_server` setting (`callboard config set tmux-server <name>|default`),
  else the default server, so real use is unchanged. `config set
  tmux-server` refuses to change the server while any launch is live,
  since Callboard would no longer see those sessions. `buildLaunch`
  passes the variable to a session's environment when Callboard has it,
  so the session's own `callboard` commands use the same server, and
  scrubs it otherwise. `setup(t)` sets `CALLBOARD_TMUX_SERVER=cb-test-<tag>`,
  `e.server` and `e.tmux(...)` reach that server, and the cleanup runs
  `tmux -L <server> kill-server` and removes the socket file, which tmux
  leaves behind. `test/run.ts` sweeps the servers of every tag the run
  recorded, and `test/leftovers.check.ts` fails on a server still running
  or a socket file left. `CALLBOARD_TEST_SHARED_TMUX=1` puts the tests
  back on the default server, for the comparison below.
- **The fake agent's input box while it works.** After a paste and Enter,
  Callboard waits 1.2 s and reads the input box, the last line on the
  screen starting with `❯`; if the handoff's nonce is there, it records
  the handoff `uncertain` ("pasted but not submitted"). While busy, the
  fake agent drew only its log and a `✻ Working…` line, and the log echoes
  the prompt as `❯ [callboard handoff H2] …`, so a turn still running 1.2 s
  after the paste looked like an unsubmitted draft. Claude Code keeps an
  empty input box below its busy line, so the fake agent now draws one
  too. Found by the new expiry report in the first full run of this branch:
  `e2e-docs` waited for a docs-return handoff that Callboard had recorded
  `uncertain` although the agent's markers showed it received and acted on
  it. It is likely also the cause of the "every handoff acted on" failure
  of `e2e-exchange` in the baseline runs below.
- **A marker never ends the agent.** A marker written after the test
  removed the profile threw, Node exited on the unhandled rejection, and
  the pane stayed dead (Callboard keeps dead panes) instead of the agent
  ending its own session; `e2e-resources` ("a fake agent whose test
  directory is gone …") waited for that in the first full run. `mark`
  now swallows the error.
- **Processes a test started stop first.** `e.stopFirst(fn)` runs before
  the cleanup kills the server and removes the directory. The console
  tests killed their console and watcher processes only in a file-level
  `after`, which runs after each test's cleanup, so a watcher pass could
  recreate the removed home; the leftover check caught one such
  directory. It now lists what a left directory holds.
- **Other test fixes.** `e2e-converged` allowed a `tick` 5 s and a
  background notify child 5 s; under load node's start-up alone can take
  that. The tick bound is now 20 s (still under the 30 s command it must
  not wait for), and the child's timeout 60 s. The close test that leaves
  a reviewer at a confirmation prompt used close-grace 4 s and waited it
  out in real time; it now uses 300 s and advances the clock once the
  reviewer has shown its prompt (`exit-prompt`), as the other close tests
  do since `callboard.29`.
- **In-process tick: considered, not done.** Running the engine in the
  test process would save a Node start every 400 ms per waiting test, but
  Callboard reads its home, clock, tmux server, and paths from
  `process.env` in many modules and caches some decisions per
  environment, and tests of different homes would share one process.
  Every test still runs the real CLI.

## Evidence

Pending: the loaded runs.

## Outcome

Open.

## Derived Documents

- `AGENTS.md`: the waits, gates, and per-test servers under Commands;
  `test/tmux-server.ts` and the markers under Layout.
- `docs/design-m1.md`: the test cleanup paragraph names the per-test
  server and the server setting; a new paragraph after the clock describes
  `waitFor`, the markers, gates, and the busy factor.

## Deferred or Reopen Items

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
