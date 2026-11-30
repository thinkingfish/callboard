---
status: shipped
opened: 2026-11-30
updated: 2026-11-30
prs: [33]
beta_skills: [pr-guide]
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
  since Callboard would no longer see those sessions. The watcher and the
  console read the setting on each use of the adapter (`adapterNow`), so
  ones started before a change follow it; review round 1 found that they
  kept the server they started with, and the console could not show or
  type into a session launched on the new one. `buildLaunch`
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
  of `e2e-exchange` in the baseline runs below. Correction after the
  rebase: `callboard.31` (#29), merged after these runs, decides a
  handoff's arrival by events and no longer reads the input box after a
  paste. The input box stays, since it is what Claude Code shows and the
  idle check (`screenLooksIdle`) still reads it.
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
- **A test home's processes end before it is removed.** The cleanup
  waits for every process whose environment names the test's home (its
  tmux server, sessions, hooks, notify runners) to end once the server is
  killed, kills any left after 5 s (stretched when busy), and names them
  on stderr. In one loaded run a process outlived the cleanup and wrote a
  hook spool file that put the removed home back; the log did not say
  which process, and a hook a pane started does die with the server, so
  the cleanup no longer assumes the kill ended everything.
- **The tests read the database under Callboard's lock.** `rows()` opened
  the database read-only with no busy timeout, so a read while the
  detached notify runner wrote failed with `database is locked`; it now
  waits up to 5 s for the lock, as Callboard's own connections do.
- **In-process tick: considered, not done.** Running the engine in the
  test process would save a Node start every 400 ms per waiting test, but
  Callboard reads its home, clock, tmux server, and paths from
  `process.env` in many modules and caches some decisions per
  environment, and tests of different homes would share one process.
  Every test still runs the real CLI.

## Evidence

**Method.** Full `npm test` runs (unit and end-to-end, `test/run.ts`
defaults: end-to-end files four at once) under a CPU-heavy background job:
`nice -n 19`, one busy loop per two cores (8 on this 16-core machine),
each at most 300 s, started once the run had its test slot and its first
result, and killed by a trap on exit. Other sessions shared the machine;
the 1-minute load ended each run of the interleaved set between 16 and
26. Three configurations were interleaved, one run of each per round over
five rounds, so they saw the same machine: `main` at `5f31fc3`; this branch at `7b00456` with the
tests on the default tmux server (`CALLBOARD_TEST_SHARED_TMUX=1`,
"shared"); and the same commit with a server per test ("own"). Then five
more loaded runs of the commit that fixes the two failures found
("fixed own").

| Configuration | Runs failing | Tests failing (per run) | Suite time, s (mean) |
| --- | --- | --- | --- |
| `main` | 5 of 5 | 10, 8, 2, 2, 2 | 447, 388, 297, 294, 296 (344) |
| branch, shared | 1 of 5 | 0, 1, 0, 0, 0 | 337, 332, 287, 295, 275 (305) |
| branch, own | 2 of 5 | 1, 0, 1, 0, 0 | 356, 293, 290, 278, 276 (299) |
| fixed own (`6ecd907`) | 0 of 5 | 0, 0, 0, 0, 0 | 334, 338, 338, 323, 304 (327) |

The fixed runs came later, under more load from other sessions (the
1-minute load ended them between 20 and 25, and two waited about five
minutes for another session's test run to free the slot); their busy
loops, capped at 300 s, ended in the last half minute of each run. No
fixed run's cleanup found a process left to kill.

**`main`.** 24 failures in 12 tests across 9 files, every one a fixed
deadline running out (`condition not met within 30000ms` and the like),
a scripted sleep that ended before the test looked (`e2e-close` found the
author idle and closed the task), or a check made before the step it
checks: `e2e-docs` "a code change, a missing skill …"
5 of 5 (a docs-return handoff recorded `uncertain`, the fake agent's input
box above), `e2e-followup` (open PR; privacy) 3 each, `e2e-close`,
`e2e-converged` (re-converged), `e2e-exchange` ("every handoff acted on"),
and `e2e-prwatch` (failing checks) 2 each, and `e2e-console`, `e2e-docs`
(comment-only), `e2e-prefs`, `e2e-prwatch` (merge), and `e2e-solo` once.
Two earlier loaded runs of `main`, before the interleaved set, failed 4
and 9 tests the same way; the second overlapped another test run of mine
and is not counted.

**The branch.** None of `main`'s failures recurred. Three failures, two
causes, both in the tests: `e2e-converged`'s notify test read the
database while the notify runner wrote it (`database is locked`, once
shared and once own), and once a test home came back after its cleanup
(`leftovers.check.ts`: `home/spool/…-hook-….json`). Both are fixed above
(`6ecd907`).

**Shared or own server.** Under this load the per-test servers made no
difference to failures (one each, from the same cause, which has nothing
to do with tmux) and little to time (299 s against 305 s, within the
spread of the rounds). They are kept for isolation: a test's sessions and
its cleanup never touch the developer's server, and a test that dies
leaves a server the run sweeps by name.

**Rebase.** The runs above were on `main` at `5f31fc3`. Before merging,
the branch was rebased onto `main` with #21 (test admission), #28, #29
(`callboard.31`), #30 (the simulator), #31, and #32 (starting tasks from
the console). The rebase converted the two new end-to-end files that
waited on a deadline, `e2e-receipt` to `tickUntil` and gates and
`e2e-task-create` to `tickUntil`, and replaced the fake agent's `{ waitFor: <file> }`
action, which #29 added for the same purpose, with gates. The simulator
passes its own runtime to the CLI (`main(argv, { adapter })`); that
adapter is used as given, and only without one does the CLI read the
tmux-server setting. The simulator runs the engine in process for its own
seeded runs; the end-to-end tests still run the real CLI. The rebased
branch was checked with `npm run check`, not under load.

## Outcome

Shipped on branch `test-event-waits`, which merges this entry; review
converged at round 5 (codex-reviewer, commit `1628a38`) after two
findings were fixed: the watcher and console kept the tmux server they
started with (`caeda1b`), and the console test for that failed on the
shared tmux server (`1628a38`).

Against the criteria: the fake agent writes the markers (1); `waitFor`
is the one wait, polls every 75 ms, budgets 120 s stretched up to 6 times
by the runner's busy report, and names the wait, the markers, and the
events on expiry (2); every end-to-end wait on a real process uses it, on
a marker or a row (3); the tmux adapter takes a server name, and each
test environment runs on and kills its own (4); Callboard behaves as
before on the default server and without the variable, and the new
`config set tmux-server` is the only product addition (5). Five loaded
runs of `6ecd907` passed, under load as heavy as the five of five that
failed on `main`. No failure seen traced to Callboard's own timing, so
nothing is named for `callboard.31` from these runs. The two review
fixes came after the loaded runs and were not run under load: at
`1628a38`, `npm run check` passed (203 unit, 93 end-to-end, and the
leftovers check), and so did a full `npm test` on the shared tmux server
(91 end-to-end, 2 skipped that need a server of their own).

## Derived Documents

- `AGENTS.md`: the waits, gates, and per-test servers under Commands;
  `test/tmux-server.ts` and the markers under Layout.
- `docs/design-m1.md`: the test cleanup paragraph names the per-test
  server, the server setting, and the wait for the home's processes; a new paragraph after the clock describes
  `waitFor`, the markers, gates, and the busy factor.

## Deferred or Reopen Items

- Callboard's own timing: the waits these tests still cross without a
  marker are Callboard's, the 2 s close waits after `SessionEnd` for the
  pane to die and the 800 ms settled-idle read. `callboard.31` (#29)
  removed a third, the 1.2 s delivery check. None failed a loaded run
  here; if one does, it belongs to a Callboard timing fix, not to a
  longer test budget.
- Reopen if a cleanup names a process it had to kill (`# cleanup of …
  killed processes still running`): that names the process that once put
  a removed home back.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — "Report validation at its actual strength" made the
  body say that the two review fixes came after the loaded runs and ran
  only unloaded, instead of letting "5 of 5 passed" cover the merged
  revision. The developer kept that paragraph and changed one line, the
  pointer to `callboard.31`.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
- `review-exchange` — answering review rounds 1 and 3.
- `pr-guide` (beta) — the body of PR #33.
