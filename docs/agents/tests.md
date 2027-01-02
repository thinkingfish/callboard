# Writing, running, and stopping Callboard's tests

Read this before you write, change, debug, or stop a test or a test run.
`AGENTS.md` has the commands and the rules every session needs;
`docs/agents/checks.md` says which check a change needs;
`docs/guide/waiting.md` has the steps to diagnose a run that waits or fails.

## Which tier a test file goes in

`npm test` runs every test file. A file's name puts it in one of three tiers:
end-to-end files (`test/e2e-*.test.ts`) run sessions in tmux with a fake
harness, and never start Claude or Codex; CLI files (`test/cli-*.test.ts`) run
Callboard commands against a home of their own, with git and a fake `gh`, but
start no session (a test there that starts a tmux server fails, saying it
belongs in an end-to-end file); unit files are the rest: the pure core, the
engine against a temp database, the simulator, and the runner. A new test that
needs no session goes in a CLI or unit file.

A test file may be in `test/` or in any directory under it: the runner, CI, and
what picks tests find it there and treat it the same, by its path and its name.
A directory named `fixtures`, at any depth, is not searched for tests, and a glob
given to `npm test` takes in none of its files; a path may still name one. The rule
is in `test/suite.ts`. `check-scope.json` says the same in globs, and
`test/scope.test.ts` fails when the two differ. A test that reads the sources or
the tests reads every directory: list tests with `testFiles`, and `src/` with
`readdirSync(dir, { recursive: true })`, or a file that moves is no longer
checked and no test fails.

## How a run waits for its turn

Every run, a quick check too, waits in one of two lanes, by its cost: the CPU
time its files used when they last passed, in core-minutes (one for a file
with no record). The fast lane takes a run that costs at most four fifths of
the whole suite, the slow lane the rest.

A run starts when the machine has room for it: it waits, and says why, while
CPU, disk, or memory use, with what earlier runs added, would not take one
more run, and starts at once when no other run is in progress or waiting.
Within a lane runs start in the order they arrived (unless one was moved to
the head).

The fast lane goes first, until fast runs that cost twice the line between the
lanes have passed a slow run that could go; then that one goes. A quick check
or a fast run that costs more than 2 core-minutes starts only when no other
such run is in progress; a cheaper one, as of docs or of one file, needs only
room.

At most two slow runs with end-to-end files go at once
(`CALLBOARD_TEST_E2E_RUNS`; 1 runs them one at a time) (`turnOf` in
`src/core/testqueue.ts`, `test/admission.ts`; `CALLBOARD_TEST_SLOTS`, when
set, is the most runs at once; admissions and what each run added are logged
to `$XDG_RUNTIME_DIR/callboard-test-runs.log`).

Start a check in the background: it may wait longer than your harness lets
a command run. A run that cannot write `$XDG_RUNTIME_DIR`, as in Codex's
sandbox, waits its turn too, but later runs may go before it; a slow one fails
at once and says to run it outside.

`callboard tests` lists the runs in progress and each lane's waiting runs,
with each one's task, cost, and why it waits, names the runs that queue in
another directory (an `XDG_RUNTIME_DIR` of their own), and
`callboard tests first <task>|<pid>` moves one to the head of its lane.

## Stopping a run

To stop `npm test` or `npm run check:quick`, press Ctrl-C once. Without a
terminal, find the runner PID with `callboard tests` outside a lane. In a lane
that command is unavailable. For a run you started there, use
`pgrep -af 'test/run.ts'` in the same session to find the Node runner. For any
other run in a lane, ask the developer. Confirm the run is yours
(`docs/guide/waiting.md`, step 5) before issuing `kill <pid>` once.

Allow about 31 seconds of possible waits with a confirmed pause (1 + 5 + 25),
about 25 without /proc, plus cleanup. These are estimates, not exit deadlines.
During shutdown the runner ignores further SIGINT and SIGTERM while it waits
for tests to stop. It then sweeps its directory, releases any admission and
removes its listing.

Killing the runner outright (SIGKILL) frees its queue place but skips cleanup.
Tests can keep running and the directory can remain for a later run to sweep.
Step 5 of `docs/guide/waiting.md` also explains how to identify surviving tests with
`pgrep -af 'node.*test'` before signaling them. While it stops tests, the
runner keeps the process that reads their output paused (state `T` in `ps`),
so they can finish reporting and cleaning up; a runner killed outright just
then leaves it stopped. Follow step 5 to verify the reader before using
`kill -CONT <pid>`.

## How the runner runs the files

The runner executes unit and CLI files together, eight at once
(`CALLBOARD_TEST_UNIT_CONCURRENCY`), the longest first by the times they took
when they last passed (a file with no time first; a run that passes
`node --test` options of its own keeps path order), then end-to-end files four
at once (`CALLBOARD_TEST_CONCURRENCY`), and within those limits starts each
file only while the CPU has room for it, fewer at once, down to one, while the
machine is busy (`test/cpugate.ts`; `CALLBOARD_TEST_CPU_GATE=off` leaves the
gate out).

The runner ends a test file that runs past its budget, with every process the file
still runs, names both, goes on, and fails (`test/file-budget.ts`): ten times
what the file took when it last passed, and at least 20 minutes
(`CALLBOARD_TEST_FILE_BUDGET_MS` sets that least: raise it to stop in a
debugger). Until then the output names the file at each quarter of its budget,
and `callboard tests` lists the files each run is still running, with the time
used and the budget. It also ends a process a test file left running that
still holds the file's output once the file has ended (`test/left-output.ts`),
and names it; the file's result stands.

The runner says how long each tier took, and how many files the gate held back, if
any, and for how long, and fails if a test leaves a directory, tmux session,
tmux server (one whose socket file is gone too), or claimed tag behind.

## Where the tests' files go

The runner keeps the tests' files in memory, under `/dev/shm`, to spare the disk
(`test/place.ts`), as do a test file run on its own and `npm run sim`;
`CALLBOARD_TEST_TMP` names another directory. Where `/dev/shm` is missing, is
no tmpfs, runs no scripts, or has less free than a run may keep there, or
where known available memory is below `resources.min-available` plus the
limit, the files go under the system temp directory, and one line says so and
why; systems other than Linux always use that. GitHub's runners have a
`/dev/shm`, so CI follows the same rule.

A run that keeps more than 512 MiB in memory (`CALLBOARD_TEST_MEMORY_LIMIT`)
is stopped and fails, naming the largest directory and, for the runner, any
known open files. For example, `CALLBOARD_TEST_MEMORY_LIMIT=256MiB npm test`
also changes both placement checks (default memory threshold 4 GiB + 512 MiB).

The runner creates a child root even under `CALLBOARD_TEST_TMP`. Standalone
helpers and simulation use an override directly, without a new root, sweep or
watcher. Otherwise they create a root on demand and watch it on tmpfs. Only
the runner adds “Running then”.

## Homes, temp directories, and tmux

A test that makes a temp directory or a Callboard home uses `tempDir(t)` or
`setup(t)` from `test/helpers.ts`, which remove it when the test ends. A test
that calls Callboard's code directly, with a database of its own, also calls
`ownHome(t, dir)`, or makes the one call in `inHome(dir, fn)`: a view looks at the locks of the home the environment names,
whatever database it was given. A test file that opens the watcher or tick lock
of your real home is refused and fails, and its output names the lock
(`test/real-home.ts`).

A file whose tests all start from one long preparation makes it once and puts
it back before each (`savedHome`, as in
`test/publishing/cli-draft-pr.test.ts`). Save a home without running sessions
and restore before each sequential subtest. In that file, cases registered with
`onDraft(...)` are subtests of “with a draft open”. Select the group by its
parent title with
`npm test -- --test-name-pattern='with a draft open' test/publishing/cli-draft-pr.test.ts`.
A pattern matching only a child title never enters the parent. The file can
pass without running any case. Check that your case appears in the output.
Matching both parent and child still runs the whole group. To narrow it, keep
the parent filter and add `--test-skip-pattern='other case title'` to exclude
matching children. For two exclusions, run
`npm test -- --test-name-pattern='with a draft open' --test-skip-pattern='the setting turned off again|close leaves the draft open' test/publishing/cli-draft-pr.test.ts`.
Check that both are skipped and “a draft merged before you approved” runs.

Quick checks accept file paths only.

`setup(t)` turns the daily digest off, so no run that crosses its default time
gets one; a test about the digest sets `digest.at` on its workspace.

Each home takes no real home's tag, and its sessions run on a tmux server of
its own (`e.server`, `e.tmux(...)`), never the developer's. Cleanup kills a
test's own server by name and touches the default server only under
`CALLBOARD_TEST_SHARED_TMUX=1`, and there only the sessions it can name as the
test's own. A test that kills a session names it exactly
(`kill-session -t =<name>`); a test of cleanup runs against a scratch default
server (`test/e2e-cleanup.test.ts`).

## Time

A test that would wait for a Callboard timer (close-grace, idle-after, a
timeout) calls `advance(e, ms)` from `test/helpers.ts` instead. The test clock
is the real clock plus what the test advanced, so real time still passes
between two readings; a test that pins a duration ("31m 00s") freezes it
instead (`frozenClock(t, dir)`): time then moves only by the test's advances
and by Callboard's own waits, each of which moves it by its length, and no
second of a busy machine reaches the assertion.

`CALLBOARD_TEST_MIDNIGHT=1` starts every test home's clock a minute before the
next local midnight, to find tests that fail when a run crosses it: a sweep of
the whole suite with it passes. That clock can be a day ahead of the real one,
so a test that gives Callboard a time, or a file's modification time, takes it
from `clockNow(e)`.

## Network and sockets

Tests default to local Git repositories and a refusing proxy for tools that
honor proxy variables, with localhost exempt (`test/offline.ts`). A test that
needs another Git protocol sets `GIT_ALLOW_PROTOCOL` in the environment of
that command. For HTTP or HTTPS, also add the required host to `no_proxy` and
`NO_PROXY` there or the proxy still refuses the connection.

Where sockets are refused (`listen` fails with EPERM, as in Codex's sandbox),
a run leaves out the end-to-end files and each test marked as needing one,
names them, and says it passed in part (`test/sockets.ts`). A unit or CLI test
that serves the console, starts a tmux server, connects to a socket, or starts
a runner on end-to-end files begins with `if (noSockets(t)) return;`. CI
leaves nothing out, nor does a run whose probe fails any other way: it says so
and runs every test.

## Callboard commands and `gh` in the test's process

The Callboard commands a test runs with `e.cb` and its kin run in the test's
own process, against that test's environment (`test/inprocess.ts`); only
`watch`, `console`, `notify-run`, `check`, `lanes run`, and a simulated crash
(`CALLBOARD_CRASH_AT`) are spawned (`spawned` in `test/helpers.ts`), and a
test that checks the binary itself spawns it (`cbAsync`, `spawn(BIN)`).

In a home whose fake `gh` is `fakeGh(e, { here: true })`, those commands'
calls to GitHub are answered in that process too (`test/gh-here.ts`), but for
a call that is to be lost, held, slowed, or not waited for; `gh.real()` starts
`gh` for every call from there on, and `CALLBOARD_TEST_GH=spawn` in every
test.

`CALLBOARD_TEST_SPAWN=1` spawns every command, and
`CALLBOARD_TEST_PROFILE=<file>` writes where each test's time went.

## Waiting for a real process

A test that waits for a real process waits for what happened, with `waitFor`
or `e.tickUntil` (a generous budget, stretched on a busy machine), on a
fake-agent marker (`agentDid`) or a database row where one exists; a fake
agent that must stay busy waits at a gate the test opens (`openGate`), never a
scripted sleep.

## Areas, declared reads, and limits

- `npm run test:area -- <name> ...`: every test of those areas; with no name,
  lists the areas.

- `test/areas.json` declares the areas of the code: each one's source and
  tests, the files most areas change (`shared`), and the core. A file is in
  one place. `test/areas.test.ts` fails for a new source or test file no area
  claims, and says what to add.

- `test/cpu-limits.json` sets the most CPU time a unit or CLI file may use
  (`test/cpu-limit.ts`). A run fails when a file uses more; in CI it only says
  so, as it does of a file at most half past its limit when the run's CPU gate
  held files back. Share the file's setup (`savedHome`) or split it by
  subject. If it needs the time, give it a limit of its own there, with why,
  for the reviewer to weigh.

- `test/size-limits.json` sets a default of 1,000 lines for JavaScript and
  TypeScript (including `.cjs`, `.mjs`, `.cts` and `.mts`), HTML and CSS under
  `src/` and `test/`. Under `test/`, any directory named `fixtures` and everything
  beneath it are exempt, including `test/sim/fixtures/`. If a file exceeds its
  limit, `test/sizes.test.ts` fails. Split the file by subject or justify a
  higher limit for it in the JSON file. Remove its override when the file
  disappears or shrinks to 1,000 lines or fewer. To split one of the files
  the stack of `docs/journal/2027-01-01-split-files.md` names, use
  `node test/split.ts` with the map in `test/split.json`; `--check <commit>`
  lists what a split changed.

## The files of `test/`

`test/fake-agent.ts` is a scripted TUI stand-in that the end-to-end tests run
in tmux; it writes a progress marker for each step it takes. With
`--harness agy` (`fakeAgy` in `test/helpers.ts`) it draws agy's screens and
runs the hooks file an agy lane provides. `test/prompt-rules.test.ts` renders
every prompt and fails for a `match` rule of an end-to-end test that none
matches any more: give a new prompt function its forms there.
`test/inprocess.ts` runs a Callboard command through the CLI's `main()` in the
test's process, for the end-to-end tests and the simulator. `test/run.ts` is
the runner behind `npm test` and `npm run check:quick`, which tells a file's
tier by its name, and `test/tier-times.ts` its reporter of when each file
ended; `test/ordered.ts` the process that starts the unit and CLI files in the
order given, longest first by the times `test/file-times.ts` keeps;
`test/suite.ts` which files are tests;
`test/parts.ts` how CI's six jobs divide the test files, by the times in
`test/ci-times.json`, which `node test/parts.ts --refresh` rewrites from CI's
last passing runs (do so when one part's tests take over 1.3 times as long as
another's of the same kind); a run given them (`CALLBOARD_TEST_TIMES`) starts
end-to-end files longest first too, and prints each file's time;
`test/cpugate.ts` its CPU gate, which `test/cpugate-preload.ts` makes each
test file's process wait for; `test/file-budget.ts` how long a test file may
run, and which have run longer; `test/left-output.ts` what a file that has
ended left holding its output, which `test/output-preload.ts` records in each
file's process; `test/cpu-limit.ts` the limit on a file's CPU time;
`test/pick.ts` which tests a change picks, from the areas (`test/areas.ts`
reads `test/areas.json`), and `test/changed.ts` what changed and since which
commit; `test/blocks.ts` the record of which lines each test file ran, by
blob, which `test/blocks-preload.ts` takes in each process of a run and a file
replaces when it passes whole, and which files failed since
(`callboard-checks/blocks` under the common git directory); `test/reads.ts`
what each test read of the repository, against what `check-scope.json` says,
which `test/reads-preload.ts` records; `test/base.ts` the helpers that need
nothing of Callboard's own; `test/place.ts` where the tests' files go, and the
limit on what a run keeps in memory; `test/offline.ts` the environment that
limits Git to file and sets a refusing proxy at 127.0.0.1:9 with localhost
exempt. Programs that ignore proxy variables can still connect;
`test/real-home.ts` the guard on the real home's locks;
`test/sockets.ts` the probe for whether sockets are refused, and the mark of a
test that needs one; `test/tmux-server.ts` names, kills, and checks each test
environment's tmux server, and says which tags a test home may take and which
sessions a run may kill.

## The simulator

`test/sim/` holds the deterministic simulator: the real engine and CLI, in
process, against a simulated runtime, harnesses, developer, clock, and `gh`,
under a seeded scheduler, with invariants checked after every event.
`npm run sim -- --seeds N` explores N seeds starting at `--from S` (default
1). `--closing` also closes, abandons, parks, and reopens the task at any
moment and judges what each close did (`test/sim/closing.ts`). `--advice` has
the author fix, keep, or ignore the advisor's points, `--drafts` turns draft
PRs on, and `--journal` an engineering journal the author closes
(`withAdvice`, `withDrafts`, `withJournal` in `test/sim/scheduler.ts`).
`--silence` has tmux and GitHub stop answering, answer late, and lose their
answers, and checks that Callboard takes no silence for an answer
(`test/sim/silence.ts`). The real tmux adapter and the real code for GitHub
calls then run on models of the two programs (`test/sim/tmuxserver.ts`,
`test/sim/github.ts`). `--progress` has main move on and the author rebase,
loses more hooks, and has a developer who, once the run is fair, does only what
attention asks (`withProgress` in `test/sim/progress.ts`). `--outages` runs one seed once for each call it makes
to GitHub, with GitHub out of reach for 12 minutes from that call on.

Every run that ends with its task open, whatever its options, is brought to rest
and judged: the clock passes every limit Callboard sets itself, and then
whatever the task still waits for must be in attention, in an item about that
very thing (`excuses` in `test/sim/progress.ts`). If it is, the run ends `told`;
if not, it fails as `progress`. An item of a new kind that asks the developer to
act on a session or a PR goes in the lists there.

To reproduce a failure, use `--seed` with the options that found it. For
example, `npm run sim -- --closing --seed 42 --no-shrink` prints seed 42’s
event log. Without `--no-shrink`, the simulator also shrinks a new invariant
failure absent from `test/sim/known.ts` and saves it under
`test/sim/regressions/`. Run `npm test -- test/sim-scenarios.test.ts` to
replay all saved regressions.

A new option goes in a function like these, never in `configFor`, so the seeds
in use keep their runs. These run it in `npm test`: `test/sim-seeds-*.test.ts`
(the seeds in `test/sim/seeds.ts`), `test/sim-engine.test.ts`,
`test/sim-scenarios.test.ts`, `test/sim-publish.test.ts`,
`test/sim-draft-seeds.test.ts` (a seed with draft PRs on),
`test/sim-advice-seeds.test.ts`, and, each with scenarios that drive a run by
hand through `test/sim/drive.ts`, `test/sim-close*.test.ts` (closing),
`test/sim-silence*.test.ts` (silence), and `test/sim-progress*.test.ts` (a
task that stops). `npm run sim:core` checks the pure
core exhaustively.
