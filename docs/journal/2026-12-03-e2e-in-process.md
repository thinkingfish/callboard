---
status: shipped
opened: 2026-12-03
updated: 2026-12-03
prs: [79]
beta_skills: [pr-guide]
---

# End-to-end tests run Callboard's commands in process

## Goal

Make the end-to-end tests fast enough that the test queue stops holding
every task's author and reviewer. On 2026-12-03 the lead found twelve full
runs queued, about two hours of waiting, and the developer made every speed
fix to the test runs the first priority.

## Decision Criteria

Written before the change, from the lead's measurement of main on
2026-12-03 (a full run at end-to-end concurrency 2):

- The end-to-end tests' summed duration (2,382 s measured) at least halves.
- A full `npm run check` at default concurrency takes well under its
  current ~10 minutes, measured on this machine.
- No test's assertions weaken; the suite still fails on a leftover
  directory, tmux session, or server; the simulator's seeds still pass.

If the measurement puts the time somewhere other than starting
`bin/callboard` (tmux, fake agents, fixed waits), the fix goes there.

## Scope

`test/helpers.ts` and the test runner's helpers, the CLI's entry for a call
in process, and the module-level state that would carry one test's home
into another's call. Not the fake agent's own hooks, which are a separate
process by design (a harness runs `callboard hook`).

## Evidence

### How it was measured

`CALLBOARD_TEST_PROFILE=<file>` (`test/helpers.ts`) appends one JSON line
per test at its cleanup: the milliseconds the test spent in setup, in each
Callboard command (by command, `tick` on its own), in `waitFor`'s sleeps
(waiting for fake agents, hooks, and tmux) and predicates, in the test's
own git and tmux calls, and in cleanup. Six tests that make no Callboard
home are not in it (192 of 198). Blocking calls inside a pass were timed
separately, with a preload that wraps `spawnSync`, `execFileSync`, and
`Atomics.wait` (not committed).

### Before: main at 4482f98, spawned commands

`npm test` of every end-to-end file at the default concurrency (4) on
2026-12-03, on a machine running agent sessions (measured):

| | seconds | share |
| --- | ---: | ---: |
| tests' summed duration (192 tests) | 3,404 | |
| Callboard commands other than `tick` (3,016 calls) | 1,827 | 53.7% |
| `tick` (995 calls) | 1,210 | 35.5% |
| `waitFor` sleeps | 270 | 7.9% |
| everything else (setup, cleanup, git, tmux, predicates) | 97 | 2.9% |

The end-to-end phase took 947 s. One test failed only because that run's
copy of the code lived under `/tmp`, which a lane test checks is hidden.
Each spawned command averaged 0.61 s,
each tick 1.22 s (derived). A spawned `tick` against an empty home took
0.27 s on a quiet moment, and the same tick in process 9 ms (measured), so
nearly all of a command's cost on a busy machine was starting Node and
loading the modules. The lead's run of the same code at concurrency 2
summed to 2,382 s; the difference is the machine's load and the
concurrency, which is why before and after here are compared at the
same setting.

## Design and Implementation

### Commands in the test's process

`test/inprocess.ts` runs one command through the CLI's own `main()` in the
test's process. The command's whole environment is an argument: for the
call, `process.env` becomes exactly that environment (edited in place, so
the C environment that `homedir()` and child processes read follows it),
the working directory is the one given, `process.exit` throws, and standard
output and error are captured. All of it is put back before the call
returns. That is sound only because a command run this way is synchronous;
two checks keep it so:

- An exit caught inside the command (a `catch` around a `die`) would let it
  run on where the binary would have stopped. The runner counts exits and
  fails the call when one was caught.
- A command that leaves work for the event loop (a server, a timer) would
  run it later under the test's own environment. The runner compares
  `process.getActiveResourcesInfo()` before and after and fails the call
  when anything was left.

Every change the runner makes to the process is made inside the block that
puts it back, so a call that cannot start (its directory removed) leaves
the test's environment as it was, and returns what a failed spawn returns:
no status and no output. `test/inprocess.test.ts` checks the runner
against the binary for refusals, for descriptors left open, and for a
missing directory.

`e.cb`, `e.cbRaw`, `e.cbIn`, and `e.cbAt` in `test/helpers.ts` use it, and
so `e.tickUntil` does. `spawned()` names what still runs as
`bin/callboard`: `watch` and `console` (they serve and loop),
`notify-run` (it supervises a child), `lanes run` (it hands the terminal
to its command), and any call with `CALLBOARD_CRASH_AT` (a simulated crash
ends the process where it stands, with no `finally` run).
`cbAsync`, and the tests that `spawn(BIN)` themselves, still spawn.
`CALLBOARD_TEST_SPAWN=1` spawns everything, to compare. The simulator's
`runCli` (`test/sim/world.ts`) now uses the same runner.

What the CLI needed for it (`src/cli.ts`, `CliIo`):

- Every read of standard input goes through `io.stdin` when given; three
  reads went to file descriptor 0 directly. `close --all`'s terminal check
  reads it too.
- The databases a command opens are collected (`io.opened`) for the
  runner to close. `private-check`'s read-only connection was never
  closed, which a process that exits never noticed.
- Some commands caught their own refusal: a `die` inside a `try` whose
  `catch` called `die` again (`writer status` without a client, `advisor
  restart`, `pref set` without a value, `plan --role`, `task brief` with a
  missing file). The binary exited at the first; in process, the caught
  exit failed the call. Each refusal now comes before or outside the
  `try`, with the same status and words.
- `advisor reply` and the writer's signals refused from a session before
  closing their read-only connection; the check now closes it in a
  `finally`.

Process-wide state that could carry one test's home into another:

- `src/codediff.ts` copied `process.env` for git once, at import; it now
  reads it for each call.
- `src/adapters/harness.ts` read the home directory once, at import, to
  recognize Claude's default profile; it now reads it for each call.
- `src/db.ts`: `openDb` and `openDbReadOnly` now close a connection whose
  set-up fails (a read-only home). In process, the leaked connection kept
  the WAL alive and failed `e2e-followup`'s read-only test.
- `src/spool.ts`: a spool entry's name starts with the millisecond it was
  written, then random hex, so two signals one process sends in the same
  millisecond were taken in in either order. Spawned, two commands never
  shared a millisecond; in process, two `ask`s did (`e2e-publish`). Names
  now stay increasing for each spool directory within a process.
- Already per-context: the test clock's decision (`src/clock.ts`, keyed by
  the clock file, home, and run root), the lane probe (`src/lanes.ts`,
  keyed), `src/agents.ts`'s cache (keyed by path), and the CLI's `io` and
  `acting`, which `main()` resets.

### The fixed waits a harness needs

With commands in process, the measurement put the next cost in the tmux
adapter: every delivery looked at the screen twice 800 ms apart, and waited
400 ms between the paste and its Enter. These are real-time waits, tuned
for Claude Code and Codex, and the fake agent needs neither. A launch
command may now carry its harness's `Pace` (`src/adapters/types.ts`); the
tmux adapter stamps it on the session as options and reads it back
(`DEFAULT_PACE` 800/400 ms when absent, so Claude and Codex are
unchanged). The fake harness declares 100/50 ms (`FAKE_PACE`).

The shorter settle exposed a fidelity gap in `test/fake-agent.ts`: it ran
its `UserPromptSubmit` hook (a `callboard hook` process, ~300 ms) before
it drew its busy line, so for that long a session working on a prompt
showed an idle one. It now draws busy first, as Claude Code does.

### Races that speed exposed

Faster passes removed the slack some tests relied on. Each fix waits for
what has to happen; no assertion changed:

- `e2e-close`: "running and idle" right after start passes before the
  session takes in its briefing (SessionStart reads as idle until the
  briefing's `UserPromptSubmit`). It now waits for the fake agent's first
  `turn-end`. The underlying behavior is proposed as an idea.
- `e2e-park`: typing into the author right after the park-note request was
  sent lost the words while the author worked; it now waits for that turn
  to end and the prompt.
- `e2e-docs`, `e2e-solo`: `close` right after convergence or `done` found
  the session still ending its turn; each now waits for that `turn-end`.

### What did not help

A tick every 150 ms instead of 400 ms (`TICK_EVERY_MS`), tried on four
files (park, converged, exchange, advisor; 22 tests): 236.5 s summed
against 212.7 s, with 35% more CPU. The wait is on the fake agents, not
on the passes. It stays at 400 ms.

### A development pass

Every end-to-end file run directly (`node --test --test-concurrency=2`,
outside the queue) on the working tree that became 0b6e02b, before its last race fixes
and the merge of main (measured):

| | seconds | share |
| --- | ---: | ---: |
| tests' summed duration (192 tests) | 1,091 | |
| Callboard commands other than `tick` (3,017 calls) | 256 | 23.4% |
| `tick` (1,280 calls) | 361 | 33.1% |
| `waitFor` sleeps | 382 | 35.0% |
| everything else | 92 | 8.4% |

The end-to-end phase took 567 s at concurrency 2, against the lead's
1,197 s for main at concurrency 2. In that pass 191 of 198 tests passed;
the seven failures led to the fixes under "Races that speed exposed" and
"Process-wide state" above, and each of those files passes since.

`test/e2e-park.test.ts` alone shows each step (12 tests, summed, measured
one after another on the same afternoon): 142.7 s with commands in
process, 87.9 s once the fake harness had its own pace. Its blocking
calls before the pace: 44.8 s in 56 settle waits of 800 ms and 15.6 s in
39 paste waits of 400 ms.

### After: ab26122, the commit that converged

`CALLBOARD_TEST_PROFILE=<file> npm run check` at ab26122, default
concurrency (end-to-end files 4 at once, unit files 8), from a copy of the
commit outside `/tmp`, on 2026-12-03 (measured). Typecheck passed; 526
unit tests, 199 end-to-end tests, and the leftover check passed. The run
waited 43 min 21 s in the test queue and was admitted with 4.9 of 16 cores
busy. The whole check took 360 s besides that wait (derived: 2,961 s from
start to end, less the 2,601 s wait), typecheck included, which runs
before the test runner asks for admission. From admission to finish took
344 s (the admission log), of which the suite took 343 s. The end-to-end
tests' profile:

| | before | after | change |
| --- | ---: | ---: | ---: |
| tests' summed duration | 3,404 s (192 tests) | 979 s (193 tests) | −71% |
| Callboard commands other than `tick` | 1,827 s (3,016 calls) | 220 s (3,046 calls) | −88% |
| `tick` | 1,210 s (995 calls) | 311 s (1,265 calls) | −74% |
| `waitFor` sleeps | 270 s | 369 s | +36% |
| everything else | 97 s | 79 s | |

A command other than `tick` now averages 72 ms and a tick 246 ms
(derived), against 0.61 s and 1.22 s before. `waitFor`'s sleeps, the
fake agents' work and the hooks they run, are now the largest share
(37.6%). Before, the end-to-end files alone took 947 s; now the whole
suite, unit files included, takes 343 s.

The baseline ran on a busier machine than this run, so part of the
difference is load, which these runs cannot separate. The per-call figure
above (0.27 s spawned and 9 ms in process for the same `tick`, on one
quiet moment) is the like-for-like evidence for where the time went.

## Outcome

Shipped in PR #79 from branch `e2e-in-process`, at ab26122 (reviewed by
codex-reviewer, converged in round 5). Against the criteria:

- **Summed duration at least halves: met.** 979 s against 3,404 s on main
  at the same concurrency (−71%), and against the lead's 2,382 s at
  concurrency 2, with the caveat on load above.
- **`npm run check` well under ~10 minutes: met.** 360 s at default
  concurrency, typecheck included, not counting time waiting in the test
  queue.
- **Nothing the tests prove weakened: met.** The race fixes add waits for
  events and change no assertion; the leftover check passed; the
  simulator's tests (`sim-seeds`, `sim-engine`) passed in the unit files.
  `test/inprocess.test.ts` compares the runner with the binary for
  refusals, descriptors left open, and a missing directory.

Not done: no full run with `CALLBOARD_TEST_SPAWN=1` at ab26122, so that
mode is unchecked at the final commit.

## Deferred or Reopen Items

- The next end-to-end cost is the fake agents' waits (369 s of 979 s).
  Reopen when the suite's time matters again: profile with
  `CALLBOARD_TEST_PROFILE` and start from `waitFor`'s sleeps.
- `e2e-close`'s race: a session reads as idle between SessionStart and its
  briefing's `UserPromptSubmit`. The test waits it out; the behavior itself
  is proposed as an idea.

## Skill Feedback

### pr-guide (beta)

- **Friction** — it asks for commit-pinned links in the body "when
  possible". The body was written before Callboard pushed the branch, so
  no link to ab26122 would resolve yet. The body cites plain `path:line`
  under "Lines are at ab26122" instead.
- **Confirmation** — "Report validation at its actual strength" kept the
  baseline's machine load and the unrun `CALLBOARD_TEST_SPAWN=1` mode in
  the body, beside the headline figure, rather than in a later
  qualification.

## Appendix: Skills Invoked

The record of the effort's early part was compacted; this roster lists
what that record and the later sessions show.

- `engineering-journal` — this entry, opened and closed.
- `review-exchange` — the author's rounds with codex-reviewer.
- `pr-guide` (beta) — the body of PR #79.
