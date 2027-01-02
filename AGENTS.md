# Working on Callboard

These conventions apply to every agent working in this repo, Claude Code and
Codex alike. `CLAUDE.md` imports this file, so both harnesses read the same
text. Change it here, not in a harness-specific copy.

## Stack

- TypeScript run directly by Node ≥ 22.18 through type stripping. There is
  no build step: `bin/callboard` executes `src/cli.ts`. It keeps a stripped
  copy of each source file, named by the file's content, so an edit always
  runs (`src/copies.cjs`; `CALLBOARD_CODE_COPIES=off` strips on each start).
- Use only erasable TypeScript syntax (no `enum`, no parameter properties,
  no namespaces). `tsconfig.json` enforces this with `erasableSyntaxOnly`.
- Relative imports name the `.ts` file, for example `./db.ts`.
- SQLite through the built-in `node:sqlite`. Do not add a native driver.
- Tests use `node:test`. Keep runtime dependencies at zero; ask before
  adding one.

## Commands

- `npm run typecheck`: runs `tsc --noEmit`.
- `npm test`: runs every test file. A file's name puts it in one of three
  tiers: end-to-end files (`test/e2e-*.test.ts`) run sessions in tmux with
  a fake harness, and never start Claude or Codex; CLI files
  (`test/cli-*.test.ts`) run Callboard commands against a home of their
  own, with git and a fake `gh`, but start no session (a test there that
  starts a tmux server fails, saying it belongs in an end-to-end file);
  unit files are the rest: the pure core, the engine against a temp
  database, the simulator, and the runner. A new test that needs no
  session goes in a CLI or unit file.
  Every run, a quick check too, waits in one of two lanes, by its cost:
  the CPU time its files used when they last passed, in core-minutes (one
  for a file with no record). The fast lane takes a run that costs at most
  four fifths of the whole suite, the slow lane the rest. A run starts when
  the machine has room for it: it waits, and says why, while CPU, disk, or
  memory use, with what earlier runs added, would not take one more run,
  and starts at once when no other run is in progress or waiting. Within a
  lane runs start in the order they arrived (unless one was moved to the
  head). The fast lane goes first, until fast runs that cost twice the line
  between the lanes have passed a slow run that could go; then that one
  goes. A quick check or a fast run that costs more than 2 core-minutes
  starts only when no other such run is in progress; a cheaper one, as of
  docs or of one file, needs only room. At most two slow runs with
  end-to-end files go at once (`CALLBOARD_TEST_E2E_RUNS`; 1 runs them one
  at a time) (`turnOf` in `src/core/testqueue.ts`, `test/admission.ts`;
  `CALLBOARD_TEST_SLOTS`, when set, is the most runs at once; admissions
  and what each run added are logged to
  `$XDG_RUNTIME_DIR/callboard-test-runs.log`). So start a check in the
  background: it may wait longer than your harness lets a command run. A
  run that cannot write `$XDG_RUNTIME_DIR`, as in Codex's sandbox, waits
  its turn too, but later runs may go before it; a slow one fails at once
  and says to run it outside. `callboard tests` lists the
  runs in progress and each lane's waiting runs, with each one's task, cost,
  and why it waits, and
  `callboard tests first <task>|<pid>` moves one to the head of its lane.
  To stop `npm test` or `npm run check:quick`, press Ctrl-C once. Without
  a terminal, find the runner PID with `callboard tests` outside a lane.
  In a lane that command is unavailable. For a run you started there,
  use `pgrep -af 'test/run.ts'` in the same session to find the Node
  runner. For any other run in a lane, ask the developer. Confirm the run
  is yours (`docs/guide/waiting.md`, step 5) before issuing `kill <pid>` once.
  Allow about 31 seconds of possible waits with a confirmed pause
  (1 + 5 + 25), about 25 without /proc, plus cleanup. These are estimates, not exit
  deadlines.
  During shutdown the runner ignores further SIGINT and SIGTERM while it
  waits for tests to stop. It then sweeps its directory, releases any
  admission and removes its listing.
  Killing the runner outright (SIGKILL) frees its queue place but skips
  cleanup. Tests can keep running and the directory can remain for a
  later run to sweep. Step 5 also explains how to identify surviving
  tests with `pgrep -af 'node.*test'` before signaling them. While it stops
  tests, the runner keeps the process that reads their output paused
  (state `T` in `ps`), so they can finish reporting and cleaning up; a
  runner killed outright just then leaves it stopped. Follow step 5 to verify the reader before
  using `kill -CONT <pid>`.
  The runner executes unit and CLI files
  together, eight at once (`CALLBOARD_TEST_UNIT_CONCURRENCY`), the
  longest first by the times they took when they last passed (a file
  with no time first; a run that passes `node --test` options of its own
  keeps path order), then
  end-to-end files four at once (`CALLBOARD_TEST_CONCURRENCY`), and within
  those limits starts each file only while the CPU has room for it, fewer
  at once, down to one, while the machine is busy (`test/cpugate.ts`;
  `CALLBOARD_TEST_CPU_GATE=off` leaves the gate out). It ends a test file
  that runs past its budget, with every process the file still runs, names
  both, goes on, and fails (`test/file-budget.ts`): ten times what the file
  took when it last passed, and at least 20 minutes
  (`CALLBOARD_TEST_FILE_BUDGET_MS` sets that least: raise it to stop in a
  debugger). Until then the output names the file at each quarter of its
  budget, and `callboard tests` lists the files each run is still running,
  with the time used and the budget. It also ends a process a test file left running that still
  holds the file's output once the file has ended (`test/left-output.ts`),
  and names it; the file's result stands. It says how
  long each tier took, and how many files the gate held back, if any,
  and for how long, and fails
  if a test leaves a directory, tmux session, tmux server (one whose socket
  file is gone too), or claimed tag behind.
  It keeps the tests' files in memory, under `/dev/shm`, to spare the disk
  (`test/place.ts`), as do a test file run on its own and `npm run sim`;
  `CALLBOARD_TEST_TMP` names another directory. Where `/dev/shm` is missing,
  is no tmpfs, runs no scripts, or has less free than a run may keep there,
  or where known available memory is below
  `resources.min-available` plus the limit, the files go under the system temp directory,
  and one line says so and why; systems other than Linux always use that. GitHub's runners
  have a `/dev/shm`, so CI follows the same rule. A run that keeps more than
  512 MiB in memory (`CALLBOARD_TEST_MEMORY_LIMIT`) is stopped and fails,
  naming the largest directory and, for the runner, any known open files.
  For example, `CALLBOARD_TEST_MEMORY_LIMIT=256MiB npm test` also changes
  both placement checks (default memory threshold 4 GiB + 512 MiB).
  The runner creates a child root even under `CALLBOARD_TEST_TMP`.
  Standalone helpers and simulation use an override directly, without a
  new root, sweep or watcher. Otherwise they create a root on demand and
  watch it on tmpfs. Only the runner adds “Running then”. A
  test that makes a temp directory or a Callboard home uses `tempDir(t)`
  or `setup(t)` from `test/helpers.ts`, which remove it when the test
  ends. A file whose tests all start from one long preparation makes it
  once and puts it back before each (`savedHome`, as in
  `test/cli-draft-pr.test.ts`). Save a home without running sessions
  and restore before each sequential subtest. In that file, cases
  registered with `onDraft(...)` are subtests of “with a draft open”.
  Select the group by its parent title with
  `npm test -- --test-name-pattern='with a draft open' test/cli-draft-pr.test.ts`.
  A pattern matching only a child title never enters the parent. The file
  can pass without running any case. Check that your case appears in the
  output. Matching both parent and child still runs the whole group.
  To narrow it, keep the parent filter and add
  `--test-skip-pattern='other case title'` to exclude matching children.
  For two exclusions, run
  `npm test -- --test-name-pattern='with a draft open' --test-skip-pattern='the setting turned off again|close leaves the draft open' test/cli-draft-pr.test.ts`.
  Check that both are skipped and “a draft merged before you approved”
  runs.
  Quick checks accept file paths only. `setup(t)` turns the daily digest off, so no run that crosses
  its default time gets one; a test about the digest sets `digest.at` on
  its workspace. Each home takes no real home's tag, and its sessions run on a
  tmux server of its own (`e.server`, `e.tmux(...)`), never the developer's.
  Cleanup kills a test's own server by name and touches the default
  server only under `CALLBOARD_TEST_SHARED_TMUX=1`, and there only the
  sessions it can name as the test's own. A test that kills a session
  names it exactly (`kill-session -t =<name>`); a test of cleanup runs
  against a scratch default server (`test/e2e-cleanup.test.ts`). A test that
  would wait for a Callboard timer (close-grace, idle-after, a timeout)
  calls `advance(e, ms)` from `test/helpers.ts` instead. The test clock
  is the real clock plus what the test advanced, so real time still
  passes between two readings; a test that pins a duration ("31m 00s")
  freezes it instead (`frozenClock(t, dir)`): time then moves only by the
  test's advances and by Callboard's own waits, each of which moves it by
  its length, and no second of a busy machine reaches the assertion.
  `CALLBOARD_TEST_MIDNIGHT=1` starts every test home's clock a minute before
  the next local midnight, to find tests that fail when a run crosses it: a
  sweep of the whole suite with it passes. That clock can be a day ahead of
  the real one, so a test that gives Callboard a time, or a file's
  modification time, takes it from `clockNow(e)`. Tests default to local Git
  repositories and a refusing proxy for tools that honor proxy variables,
  with localhost exempt (`test/offline.ts`). A test that needs another Git
  protocol sets `GIT_ALLOW_PROTOCOL` in the environment of that command.
  For HTTP or HTTPS, also add the required host to `no_proxy` and
  `NO_PROXY` there or the proxy still refuses the connection.
  Where sockets are refused (`listen` fails with EPERM,
  as in Codex's sandbox), a run leaves out the end-to-end files and each
  test marked as needing one, names them, and says it passed in part
  (`test/sockets.ts`). A unit or CLI test that serves the console, starts a
  tmux server, connects to a socket, or starts a runner on end-to-end files
  begins with `if (noSockets(t)) return;`. CI leaves nothing out, nor does
  a run whose probe fails any other way: it says so and runs every test. The Callboard
  commands a test runs with `e.cb` and its kin run in the test's own
  process, against that test's environment (`test/inprocess.ts`); only
  `watch`, `console`, `notify-run`, `check`, `lanes run`, and a simulated
  crash (`CALLBOARD_CRASH_AT`) are spawned (`spawned` in
  `test/helpers.ts`), and a test that checks the binary
  itself spawns it (`cbAsync`, `spawn(BIN)`).
  In a home whose fake `gh` is `fakeGh(e, { here: true })`, those commands'
  calls to GitHub are answered in that process too (`test/gh-here.ts`), but
  for a call that is to be lost, held, slowed, or not waited for;
  `gh.real()` starts `gh` for every call from there on, and
  `CALLBOARD_TEST_GH=spawn` in every test.
  `CALLBOARD_TEST_SPAWN=1` spawns every command, and
  `CALLBOARD_TEST_PROFILE=<file>` writes where each test's time went. A test that
  waits for a real process waits for what happened, with `waitFor` or
  `e.tickUntil` (a generous budget, stretched on a busy machine), on a
  fake-agent marker (`agentDid`) or a database row where one exists;
  a fake agent that must stay busy waits at a gate the test opens
  (`openGate`), never a scripted sleep.
- `npm run check`: runs both, the full check. Who runs it is the
  developer's choice for the repository (see Review exchange): CI, or the
  author and the lead here. A reviewer never runs it.
- `npm run check:quick -- [test/<name>.test.ts ...]`: runs
  `tsc --noEmit`, the unit and CLI files, and existing end-to-end files the
  quick scope gives (see Which check a round needs), with any named
  besides, two at once (`CALLBOARD_TEST_CONCURRENCY`). It leaves out the
  unit and CLI files `check-scope.json` says the change cannot break: for
  docs alone, all but the tests that read docs; for a change that touches
  nothing they cover, the test tools' own tests. It names what it left out
  and why, and explains the scope in the summary.
  Named paths add files, even an otherwise omitted unit or CLI file.
  With unknown scope it selects all unit and CLI files and only named
  end-to-end files. Full or unknown scope still needs the full check.
  Socket omissions apply after selection. See “The unit and CLI files it
  leaves out” in `docs/design-m1.md`. It
  waits in the test queue like any other run, most often in the fast lane.
  Everything else is as in
  `npm test`: its own temp root, a tmux server per test home, the CPU gate
  (while it holds a run's files back, `callboard tests` says how many it
  runs at once), and the leftovers check. It ends with a summary of what it ran, and how each
  part ended and how long it took, and the change's scope and why; quote it
  in your round.
- `npm run test:changed -- [test/<name>.test.ts ...]`: the type check and the
  tests that bear on what changed since the last pass, uncommitted and
  untracked files included, with any named besides. It starts from the
  nearest commit of the branch with a passing recorded check (clean, whole,
  and containing the merge base), or else from the merge base. It picks the
  test files that changed, those that failed since, a small core, the light
  tests of each area the change touches, and for each changed block the
  cheapest test known to run it (`test/pick.ts`). Its summary names each file
  and why, the areas that ran and those that did not, and the changed blocks
  no test is known to run. `--list` prints that and runs nothing. A pick is a
  guess: it never counts as a full check.
- `npm run test:area -- <name> ...`: every test of those areas; with no name,
  lists the areas.
- `test/areas.json` declares the areas of the code: each one's source and
  tests, the files most areas change (`shared`), and the core. A file is in
  one place. `test/areas.test.ts` fails for a new source or test file no area
  claims, and says what to add.
- `check-scope.json` declares the scope rule's path classes and the quick
  command (`src/core/scope.ts` reads it), and which unit and CLI files a
  quick check may leave out: a class's `tests` are the only ones that read
  its paths, and a set under `apart` runs only for a change to what it
  `covers`. Every run records what each test opens
  (`test/reads-preload.ts`), and fails when a test reads what the
  declaration does not say it reads (`test/reads.ts`). Add the test or the
  path there, as the failure says. An end-to-end test may not read a
  class that names its `tests`, such as docs: it reads a fixture. A test of the test tools imports
  `test/base.ts`, not `test/helpers.ts`, which loads all of `src/`. A full `npm test` that
  `callboard check` runs also records the coverage map of the end-to-end
  files (`test/coverage-preload.ts` in each process, merged by
  `test/coverage.ts`), which `callboard check` keeps under the common git
  directory.
- `test/cpu-limits.json` sets the most CPU time a unit or CLI file may use
  (`test/cpu-limit.ts`). A run fails when a file uses more; in CI it only
  says so, as it does of a file at most half past its limit when the run's
  CPU gate held files back. Share the file's setup (`savedHome`) or split it by subject. If
  it needs the time, give it a limit of its own there, with why, for the
  reviewer to weigh.
- `test/size-limits.json` sets the most lines a file of `src/` or `test/` may
  have (1,000), and a limit of its own for each that is longer. A longer file
  fails `test/sizes.test.ts`. Split it by subject, or set or raise its own
  limit there, with why, for the reviewer to weigh. To split one of the files
  the stack of `docs/journal/2027-01-01-split-files.md` names, use
  `node test/split.ts` with the map in `test/split.json`; `--check <commit>`
  lists what a split changed.

## Layout

- `src/core/` holds pure workflow logic: thread parsing, turn prediction,
  and prompt text. It does no I/O beyond reading the thread, and it never
  imports an adapter.
- `src/adapters/` holds the runtime adapter (tmux) and the harness
  definitions (Claude, Codex, the fake harness used by tests, and agy, the
  Antigravity CLI, which serves only as a workspace's advisor, always in a
  lane of its own, with its permission checks off).
  Workflow state in SQLite refers to sessions only by adapter ref and tag,
  so replacing the adapter does not invalidate it.
- `src/engine.ts` is one reconciliation pass (`callboard tick`).
  `src/launch.ts` holds plans, Start, and retry. `src/view.ts` holds status
  and attention; `src/core/attention.ts` the sections attention lists its
  items under, an action read as its steps, and a question set apart from its
  context, in the console and the CLI.
- `src/cli.ts` is where a command starts: `dispatch` names each one's function
  in a line. `src/cli/` holds them, a file for each subject, over
  `src/cli/common.ts` (what they share) and `src/cli/access.ts` (who may run
  which: a new command needs a lane in `LANES` there). Its text for
  `callboard help` is in `src/cli/help.ts`.
- `src/console.ts` is the web console; `src/consoleworker.ts` its worker
  threads, which build the board and read the usage pane's pivot, so no
  request waits on either; `src/consolelog.ts` its record of itself (each
  action and what it waited on, its requests, and the times its event loop
  was held up), which the console health view shows.
  `src/core/boardage.ts` says when the board shown is old enough for the
  page's notice, and how long the console pauses between two builds.
- `test/fake-agent.ts` is a scripted TUI stand-in that the end-to-end tests
  run in tmux; it writes a progress marker for each step it takes. With
  `--harness agy` (`fakeAgy` in `test/helpers.ts`) it draws agy's screens
  and runs the hooks file an agy lane provides. `test/prompt-rules.test.ts`
  renders every prompt and fails for a `match` rule of an end-to-end test that
  none matches any more: give a new prompt function its forms there.
  `test/inprocess.ts` runs a Callboard command through the CLI's `main()`
  in the test's process, for the end-to-end tests and the simulator.
  `test/run.ts` is the runner behind `npm test` and
  `npm run check:quick`, which tells a file's tier by its name, and
  `test/tier-times.ts` its reporter of when each file ended;
  `test/ordered.ts` the process that starts the unit and CLI files in the
  order given, longest first by the times `test/file-times.ts` keeps;
  `test/parts.ts` how CI's six jobs divide the test files, by the times in
  `test/ci-times.json`, which `node test/parts.ts --refresh` rewrites from
  CI's last passing runs (do so when one part's tests take over 1.3 times
  as long as another's of the same kind); a run given them
  (`CALLBOARD_TEST_TIMES`) starts end-to-end files longest first too, and
  prints each file's time;
  `test/cpugate.ts` its CPU gate, which `test/cpugate-preload.ts`
  makes each test file's process wait for;
  `test/file-budget.ts` how long a test file may run, and which have run
  longer; `test/left-output.ts` what a file that has ended left holding its
  output, which `test/output-preload.ts` records in each file's process;
  `test/cpu-limit.ts` the limit on a file's CPU time;
  `test/pick.ts` which tests a change picks, from the areas
  (`test/areas.ts` reads `test/areas.json`), and `test/changed.ts` what
  changed and since which commit; `test/blocks.ts` the record of which lines
  each test file ran, by blob, which `test/blocks-preload.ts` takes in each
  process of a run and a file replaces when it passes whole, and which files
  failed since (`callboard-checks/blocks` under the common git directory);
  `test/reads.ts` what each test read of the repository, against what
  `check-scope.json` says, which `test/reads-preload.ts` records;
  `test/base.ts` the helpers that need nothing of Callboard's own;
  `test/place.ts` where the tests' files go, and the limit on what a run
  keeps in memory;
  `test/offline.ts` the environment that limits Git to file and sets
  a refusing proxy at 127.0.0.1:9 with localhost exempt. Programs that
  ignore proxy variables can still connect;
  `test/sockets.ts` the probe for whether sockets are refused, and the mark
  of a test that needs one;
  `test/tmux-server.ts` names, kills, and checks
  each test environment's tmux server, and says which tags a test home may
  take and which sessions a run may kill.
- `test/sim/` holds the deterministic simulator: the real engine and CLI,
  in process, against a simulated runtime, harnesses, developer, clock, and
  `gh`, under a seeded scheduler, with invariants checked after every
  event. `npm run sim -- --seeds N` explores N seeds starting at
  `--from S` (default 1).
  `--closing` also closes, abandons, parks, and reopens the task at any
  moment and judges what each close did (`test/sim/closing.ts`).
  `--advice` has the author fix, keep, or ignore the advisor's points,
  `--drafts` turns draft PRs on, and `--journal` an engineering journal the
  author closes (`withAdvice`, `withDrafts`, `withJournal` in `test/sim/scheduler.ts`).

  To reproduce a failure, use `--seed` with the options that found it.
  For example, `npm run sim -- --closing --seed 42 --no-shrink` prints
  seed 42’s event log. Without `--no-shrink`, the simulator also shrinks
  a new invariant failure absent from `test/sim/known.ts` and saves it
  under `test/sim/regressions/`. Run `npm test -- test/sim-scenarios.test.ts`
  to replay all saved regressions.

  A new option goes in a function like these, never in `configFor`, so the
  seeds in use keep their runs.
  `test/sim-seeds-*.test.ts` (the seeds in `test/sim/seeds.ts`),
  `test/sim-engine.test.ts`, `test/sim-scenarios.test.ts`,
  `test/sim-publish.test.ts`, `test/sim-draft-seeds.test.ts` (a seed
  with draft PRs on), `test/sim-advice-seeds.test.ts`, and `test/sim-close*.test.ts` (closing, whose
  scenarios drive a run by hand through `test/sim/drive.ts`) run it in
  `npm test`. `npm run sim:core` checks the pure core exhaustively.
- `src/spawn.ts` holds the synchronous spawns (`execFileSync`,
  `spawnSync`) every other file imports instead of `node:child_process`'s,
  so no child's standard input is a pipe, which Codex's sandbox cannot
  close (`test/sandbox-io.test.ts` checks the imports). `src/stdio.cjs`
  gives a Node process inside that sandbox the standard output and error
  Node cannot give it on a pipe; the CLI loads it first (`src/stdio.ts`),
  and where a Node child would drop its output, a test run and
  `callboard check` add it to `NODE_OPTIONS` for every process they start.
- `src/copies.cjs` is the load hook that starts Callboard from stripped copies
  of its sources, and the store it keeps them in, under `<home>/code/`;
  `src/copies-preload.cjs` registers it. A Node child that runs a file of
  `src/` is given `copiesArgs()`. `src/copies.ts` gives each lane a directory
  of its own, with copies of the installed checkout's current sources alone,
  before it starts and in each pass after a source changed, and removes old
  copies. No lane may see the store (`own/`), which holds the text of every
  checkout that uses the home. `npm test` gives a run one directory in its root
  (`CALLBOARD_CODE_DIR`), which its test files' processes use too.
- `src/db.ts` holds the schema. A change to it that is more than comments
  adds a fixture: run `node test/fixtures/schemas/generate.ts` and commit
  the file it writes. `test/migration.test.ts` fails while the current
  schema has none, and upgrades every fixture to it, which finds a column
  that only new databases get (`test/schemas.ts`). The fixtures are few:
  the current schema, and the older ones that between them take every
  upgrade step. The same test fails when a step has no fixture that takes
  it, and names each older fixture the others make unnecessary: delete it
  in the same change, after adding the new one.
- `src/clock.ts` is the one clock: every time decision in `src/` reads
  `nowMs()` or `nowIso()`, never `Date.now()` or `new Date()`, so tests
  can advance it, or freeze it (`CALLBOARD_TEST_CLOCK`).
- `src/testqueue.ts` is `callboard tests`: the test runs as they announce
  themselves, by lane, and moving one to the head of its lane. It also reads the
  runner's files for the runner (tickets, run locks, requests) and finds
  the queue place of a session's command that waits for a test run;
  `src/core/testqueue.ts` holds the order, the lanes' rules, and what a
  run is expected to cost, which `test/admission.ts` reads
  too, and the estimates. `src/testqueuefiles.ts` holds the runner's files
  themselves, which the runner reads through it without loading the
  database.
- `src/ticklock.ts` holds the tick lock, which the watcher takes only
  while a pass runs, so `say`, `park`, `close`, and `tick` take it between
  passes, and the watcher lock, which keeps one watcher at a time. Its
  holder reports each step it starts (`progress`), which tells a slow holder
  from a stuck one. `callboard start` takes neither lock: its launch records
  its process (`processMark`), and a pass leaves a requested launch alone
  while that process runs (`launcherRuns` in `src/launch.ts`).
- `src/core/again.ts` is the one rule for when Callboard tries something
  again by itself: a call that did not reach GitHub, for as long as it does
  not; anything else three times more, then whoever sees to it is asked.
  `src/startagain.ts` starts a session that failed to start again by it: a
  waiting launch with a time before which it does not start.
- `src/resources.ts` reads memory from `/proc`; `src/gate.ts` holds the
  launch gate, the cleanup sweep, the watcher's health, and since when tmux
  has not answered (`[tmux]`). Each reason a launch waits is a shortage
  (memory, pressure) or a policy the developer set (the session limit), and
  `heldLaunches` there gives every waiting launch as it stands, with its
  place in line. `src/launchwaits.ts` decides which of them ask something
  of anyone, and of whom (the `[waiting: ...]` items).
- `src/core/publish.ts` holds what Callboard does next with a task's PR as one
  pure function (`nextPublish`), which asks for each fact only when nothing
  before it decides. `test/publish-decision.test.ts` checks it in every case
  against rules, and takes out each of its conditions: write one condition to
  an `if`, and add a rule with a new one. `test/publish-sequences.test.ts`
  follows every sequence of lost answers to an open, and
  `test/publish-pass.test.ts` checks when a pass reads each thing, and that an
  open goes where its check looked.
- `src/publish.ts` reads those facts and does what it says: what Callboard publishes once the developer approves
  a PR body: each converged commit pushed (forced only for a
  stacked task, after a rebase Callboard asked for, over the commit it is known
  to have pushed or one the developer named), the PR opened, a
  newly approved body set on it, the PR marked ready, failures and an edited
  body raised to the developer; and, where `pr.draft-at-convergence` is on, a
  draft with placeholder text opened at convergence, before any approval
  (`draft_prs` keeps which PRs carry no approved text yet). `src/prwatch.ts` polls task PRs with `gh`, and what CI's jobs
  on the head say they checked, which `src/core/ci.ts` reads for the
  `Check` line; `.github/workflows/check.yml` is that CI, and
  `.github/setup-runner.sh` what its runner needs. `src/privacy.ts` checks
  what a push would publish for private names: every commit origin's base
  does not hold (`checkCommit`), and again by GitHub's base just before the
  push (`checkedThere`); and, on each poll, what a task's PR shows on GitHub
  (`checkShown`). `forkPoint` there measures a task's own change;
  `src/followup.ts` reads the git state the engine's post-convergence prompts depend on, and whether a repository
  keeps an engineering journal, which decides whether any prompt names
  one. `test/fake-gh.ts` stands in for `gh` in tests, as a program or a
  function (`test/cli-gh-here.test.ts` holds both to the same answers).
- `src/carry.ts` is the check that keeps a review's convergence on one more
  commit in place of a reviewer: the journal's close; on a docs task, the
  editor's notes from the converged round, word for word; or, in a stack, a
  clean rebase that leaves the task's own changes the same. It reads git, and
  `src/core/carry.ts` judges the text. The submission's row records it
  (`carry`), and `settleCarries` in `src/core/predict.ts` says whether it
  still counts. What it cannot read, it refuses, and the commit is reviewed.
- `src/github.ts` makes the calls to GitHub under the tick lock: each is a
  child of its own, which the holder waits for only while its budget lasts
  (3 s in all; `CALLBOARD_GITHUB_WAIT_MS` in a test home) and whose answer a
  later pass reads from `<home>/github/<id>/` and the `github_calls` table. A
  read not answered yet throws `GithubPending`, which a catch that falls back
  to a default must let through (`letPending`). A task has one write in
  flight at a time, settled by what its row says it was for.
  `src/ghwrite.ts` is the child that opens a PR, edits one's text, or marks
  one ready: it reads,
  checks, and writes in one process (`src/guardedwrite.ts`, which a test can
  also run in its own). `src/core/ghwrites.ts` holds the rules
  for a write whose answer was lost.
- `src/outage.ts` holds what waits because GitHub could not be reached: a
  failed publish tried again by itself, and the watcher's reads that an
  answered call brings forward (attention's one `[github]` item, `outageItem`
  in `src/view.ts`). `unreachable` in `src/core/ghwrites.ts` tells such an
  error from GitHub's refusal, which waits for the developer.
- `src/journal.ts` lists the engineering journal for `callboard journal`.
- `src/check.ts` is `callboard check`: it runs the repository's check
  command, or its quick command with `--quick`, and records each run by
  commit, with the scope it ran, under the common git directory, for
  `submit` and the review request, beside the coverage maps full runs
  keep; `src/core/check.ts` holds which command a repository declares,
  which run counts for a need, and how a run reads. `src/scope.ts` reads
  a change's scope from git (its paths against its merge base, the
  declaration there, and the map recorded for that code), and
  `src/core/scope.ts` holds the rule.
- `src/conflicts.ts` reads which files a merge would conflict on, with
  `git merge-tree`: a branch against its base, for the findings and conflict
  prompts, and a PR against the workspace's other open PRs, for the `Check`
  line. It never fetches; `onFreshBase` in `src/engine.ts` does, before a
  prompt is made. `src/core/conflicts.ts` holds how the files are named.
- `src/cigate.ts` holds what waits on CI where it runs the full check
  (`check.full`): the advisor, the PR body, and a merge Callboard makes
  itself; the failures its author is told of; attention's `[ci]` item; and the
  list of such tasks (`ci-tasks.json` beside the recorded checks) that
  `callboard check` and `submit` read in a sandbox. `ciVerdict` in
  `src/core/ci.ts` is the one reading of what CI says of a commit.
- `src/cirun.ts` is `callboard ci run`: a run of CI asked for on a PR's
  branch, merged in the runner with its base as it is now, or after another
  PR (`.github/merge-checked.sh`), with no push. It keeps each request in
  `ci_runs`, sends it, finds its run by the request's ID when the answer was
  lost, and reads what each job says it checked; `askedFor` says when such a
  run speaks for CI in place of the PR's own.
  `src/core/cirun.ts` holds the rules and the `Check` line's words.
- `src/retest.ts` asks for such runs by itself, where CI runs the full check
  (`check.full`): when a base branch moves, for each PR that is ready to
  merge, and for the second in the order of approval after the first
  (a stacked run). `nextRetests` in `src/core/retest.ts` decides which, once
  for each head, base, and commit merged first; `stackedOn` there says when a
  stacked result counts on the base's new tip. `base_commits` keeps what
  each such tip is.
- `src/lanes.ts` gathers what a workspace's bubblewrap lane binds
  (`lanes.enabled`, `callboard lanes show`) and wraps a launch in it, and
  the narrower lane an advisor on agy always starts in (`agyLaneFor`): agy's
  profile alone, the workspace read-only, the hooks file the lane provides,
  and the keyring reached through `xdg-dbus-proxy` (`keyringStatus`);
  `src/core/lanes.ts` builds the bwrap command, and the shell that starts
  the keyring proxy beside it, and checks the `lanes.*` preferences.
- `src/colors.ts` holds each workspace's color in the console: one is picked
  when the workspace is set up and kept with it, and the `workspace.color`
  preference goes before it; `src/core/colors.ts` holds the palette's names
  and the pick, which never reads a workspace's name. The page's style sheet
  gives each color its value (`--ws-<color>`), and `test/console-page.test.ts`
  checks its contrast in every theme.
- `src/ideas.ts` keeps the developer's ideas (`callboard idea`): work
  discussed but not yet scheduled, the tasks queued from each, the
  developer's answers to those that need them, and an agent's proposals;
  `src/core/ideas.ts` holds the pure rules for showing them (shown
  status, progress, blocker text, the list's order).
- `src/standing.ts` holds a delegate's own record, per workspace: the
  standing instructions the developer gave it (`callboard instruction`),
  each use of one, and every change with who made it and why; its working
  notes (`callboard worknote`); the handoff a fresh session of any harness
  resumes from (`callboard delegate handoff`); and its questions to the
  developer that name no task (`callboard ask --as A`);
  `src/core/standing.ts` holds the kinds, limits, the in-force rule, and
  the handoff's render.
- `src/message.ts` holds a message between tasks' sessions
  (`callboard message`): an agent's request, the `[message]` item, the
  deliver and decline by the developer or a delegate (`messages`, whose rule
  is `messageRefusal` in `src/delegate.ts`), and the handoffs that carry the
  message to its target and tell the sender the outcome.
- `src/rejected.ts` holds the signals ingest refused: whose each is, the
  `signal-rejected` handoff that tells the session that sent it, what its
  workspace may read of the reason, and which ones the developer sees
  (attention's `[signal-rejected]` item). It also says how long a signal
  whose handling needs an answer from GitHub may wait in the spool
  (`signalWaits`), with its session's later ones behind it. A kind that reads
  from GitHub reads all it needs in one `githubStep` before it writes
  anything, as `writer-task` does, since it is handled again from its top.
- `src/speakers.ts` holds who talks to a session: who gave its last
  prompt (Callboard, a delegate, or the developer), `callboard say`, and
  whether a session stopped on its turn without a signal (attention's
  `[stopped]` item).
- `src/turnerrors.ts` has a session go on by itself after a turn that ended on
  an error (`src/agents.ts` reads it from the session's log into a
  `turn-failed` event), and at a usage limit once it resets;
  `src/core/turnerrors.ts` tells the kinds apart and reads the reset time.
- `src/agents.ts` holds the agents view's data: what the watcher reads
  from sessions' transcripts (subagents' too) and rollouts, including each
  response's tokens by class (`usage_calls`) and the skills a Codex
  session invoked (its rollout's MCP calls), the status line's quota
  figures, and each profile's windows; `src/background.ts` finds the
  background work an idle session waits on in its process tree, and
  whether it makes progress (the watcher samples its CPU time),
  `src/testqueue.ts` the test-queue place of a command that waits for a
  test run, and `src/inharness.ts` the work it waits on inside its
  harness (background subagents and tasks), which the watcher reads from
  its transcript or rollout. A session idle on its turn while that work
  makes progress is waiting, not an idle turn (`quietTurns` in
  `src/view.ts`).
- `src/usage.ts` is `callboard usage` and the agents view's usage pane:
  a pivot of use, estimated cost, and skill coverage over any of task,
  role, model, phase, turn, skill, token class, and the rest, and its
  export, and the `[price]` attention items, one per model sessions used
  that has no price; `src/core/usage.ts` holds its pure rules (token classes, the
  price table, a task's phases, turns, the pivot).
- `src/advisor.ts` is the advisor: a pool of up to `advisor.max-sessions`
  sessions per workspace, each slot a participant in a task of its own in the
  workspace's advisor initiative (lifecycle `advisor`), `advisor.standby` of
  them kept started and idle with no case, all reading the workspace's one
  memory (none on standby in a lane, which is fixed when its session
  starts, nor on agy, which always runs in one). It reads the converged changes
  that `src/route.ts` picks, while the author drafts the PR body. Its briefing (`src/core/advisor.ts`) says only where it disagrees and
  the bigger picture, or that it has nothing to add; then it looks at the
  PR's text (`advisor_checks`, purpose `look`). What it holds against either
  goes to the author before the developer is asked (`src/points.ts`). A PR gets
  one briefing by itself; `briefing ask` asks for another. It also answers the
  developer's questions about what they
  read in the console (`advisor consult`, items named `kind:id`), and checks
  a PR body the developer edited before the approval goes. What the developer
  had not read when they approved is an `[advisor]` item (`unreadAdvice`).
  `src/core/sections.ts` reads a text's `##` sections,
  `src/core/prtext.ts` holds the rule on how a PR body opens (`## TL;DR`),
  and `src/core/prose.ts` counts sentences and words.
  The PR-body prompt quotes none of the briefing. The author drafts the body.
  At close, the docs note becomes a proposed idea labeled `docs`.
  `advisor briefings` shows how often each briefing was read and questioned. `advisorHold`
  names the advisor that has taken in a task, for the attention dialogs. It holds the
  briefings, the questions and checks and the session serving each, the
  advisor's questions to authors, standby (its refill, and its shedding
  when memory runs short), and the case each session reads. The memory is
  written only by the workspace's memory-maker, a session beside the pool in
  the same initiative, which settles the advisors' proposals in order; the
  proposals, the memory, and its log, each change with the proposals behind
  it, are here too. `src/core/advisor.ts` holds its prompt text (the
  memory-maker's too), the briefing's sections, the items and the check's
  findings, and how memory and proposals read.
- `src/advisordown.ts` holds why none of a workspace's advisor sessions can
  work now (they do not start, or their account is at a usage limit) and until when, for its briefings, questions,
  checks, standby, and memory-maker alike. No session starts meanwhile, no PR
  waits for the advisor, and `advisorStopped` in `src/advisor.ts` is the
  workspace's one item at a limit, or once Callboard no longer tries by itself.
- `src/route.ts` gathers what decides whether the advisor reads a converged
  change: its files, against the `advisor` part of `check-scope.json` at the
  merge base, the tasks beside it, and its review. `src/core/routing.ts` holds
  the rules, one after another, and which skipped changes are read as a sample.
- `src/points.ts` holds what a PR body's question waits for once neither a
  review nor CI holds it (`questions.advice`): the advisor's read, the author's
  answers to its points (`callboard advisor settle`, `advisor_points`), and one
  check of the fixes; when a point counts as fixed (`isFixed`); the comment
  an approval may post, kept with the question; and what a look found too late
  to be sent (`openFindings`), which stands open, also beside a later text,
  until the author answers it with the same command. `src/core/points.ts` holds
  its pure rules. `test/advice.ts` sets such a question up for the tests.
- `src/overview.ts` holds a stack's overview, the advisor's page about the
  whole stack (`callboard stack`): its members, kept after they close; when an
  update is due; the stack's files in a session's case, and the reading that
  says what that session was given, which its answer names (`--from V7`); the
  versions; and the line that gives a task's place, which Callboard writes from
  the present state. It is the pool's last kind of work (`src/advisor.ts`), and
  gives way to a briefing, a question, or a check. `src/core/overview.ts` holds
  its pure rules: membership, the form, what an SVG may hold, the order, the
  line, the changes, and the index's limit in bytes. The console shows an SVG
  only in an `img`, never in the page. A point that starts with `[stack]` stays
  off the PR, as does everything of the overview (`publicText` in
  `src/briefingpost.ts`). This file and `src/advisor.ts`, `src/points.ts`, and
  `src/briefingpost.ts` import each other: use none of the others' constants
  while a module loads. `test/overviews.ts` sets one up for the tests.
- `src/writer.ts` is the writer: one standing docs session per workspace
  (lifecycle `writer`, off until the `writer` preference is on), its queue
  of inputs (ideas labeled `docs`, drift in the repositories where its
  workspace's tasks merged, and the developer's requests), the drift check,
  the docs tasks it starts and follows to their PRs, its memory, and
  `callboard writer`; `src/core/writer.ts` holds its prompt text, the
  memory's kinds, and what counts as a doc and as a citation of a file.
- `src/prefs.ts` stores the developer's preferences and gives those in
  effect; `src/core/prefs.ts` holds the keys, their checks, and which need a
  reason (`NEEDS_REASON`). `src/repository.ts` says which repository a folder
  is, by its origin's address (`src/core/repository.ts` reads the URL), and
  holds early publishing in a folder whose origin changed. `src/policy.ts`
  holds what Callboard knows of a repository beside its preferences, and
  attention's `[policy]` items; `src/core/policy.ts` their dates and what
  counts as a clear change.
- `src/schedule.ts` is `callboard schedule`: a workspace's recurring tasks,
  which the watcher queues from a saved brief at each due time (skipping
  while the last run's task is open), each run's window (`{{since}}`,
  `{{until}}`, `{{previous}}`, and the whole last report in a file), editing
  one in place, and the merge of an auto-merge run's PR;
  `src/core/schedule.ts` holds the cadences and due times, what a change of
  time does to the next one, the brief's
  placeholders, and the briefing's section.
- `src/briefingpost.ts` decides which briefing may post on a PR Callboard
  opened and handles the private-name check, posting and retries.
  Only the briefing the approval named goes there (`answer --approve
  --briefing B<n>`; the console names the one its form shows), and none that
  has nothing to add. `keptHere` says why another stays here, and holds the
  rule for approvals made before they named one. For briefings in the first
  section structure, `postedText` in `src/core/advisor.ts` omits “What
  collaborators need to know”.
  `briefing show` reports posting status.
- `src/digest.ts` is the daily digest (`callboard digest`): at each
  workspace's `digest.at`, once the writer has worked through the inputs
  it had by then (at most six hours), one digest of what merged or closed
  since the last cut, each task's change in brief, what the briefings
  say to the developer, the docs proposals, and the writer's drift; its
  reads, skips, and docs answers, and the `[digest]` attention item.
  Nothing waits on a digest. `src/core/digest.ts` holds its pure rules
  (the time, a change in brief, what a briefing says, the render).
- `src/queue.ts` holds what a task waits for, the order of an initiative's
  tasks that have not started, and moving one; `src/core/stacks.ts` its pure
  rules: which linked tasks make a stack, the order the views show, and
  where a move or a wait turned into a place puts a task. `src/merged.ts`
  reads whether a task's branch is in its base; whether a task is done for
  those that wait for it, by its PR too, is `doneText` in `src/stackwork.ts`.
- `src/stackwork.ts` holds what a stacked task builds on: the branch below, the
  commit of it to stand on, each move from one to another (`stack_moves`), the
  commit its own changes start from (its cut), the rebase it owes, and why its
  PR waits. Anything that measures a task's change asks `measuredFrom`, not
  `task.base`. `src/core/stackwork.ts` holds the pure rules, and `src/cut.ts`
  the cut for a check or `submit` in a sandbox, from the list a pass keeps
  beside the recorded checks (`stacks.json`). `src/stacktrouble.ts` tells those
  above, the developer, and delegates of a task below that is parked,
  abandoned, or rethought (`[stack]`). `test/stack.ts` and
  `test/stack-three.ts` set a stack up for the tests
  (`test/cli-stack-*.test.ts`).
- `src/rename.ts` is `callboard workspace rename`: what refuses it, and the
  one transaction that changes every row. `src/core/rename.ts` lists the
  columns that hold a workspace's name, an ID made from it, or a path under
  its folders. A new text column goes there or in the list of columns that
  hold none in `test/workspace-rename.test.ts`, which fails until it does.
  So does an attention item's key made from a task's or participant's ID: its
  kind goes in `KEY_FIELDS`. A command that writes a row naming a workspace no
  foreign key checks does it in `inWorkspace` (`src/renamemoves.ts`), since a
  rename may have come between.
  `src/renamemoves.ts` moves the folders after the commit (a pass or the next
  command finishes what a crash left), holds the workspace until they have
  moved (attention's `[rename]` item), and resolves former names
  (`former_workspaces`), which `--workspace` still takes.
- `src/tasks.ts` holds what `task add` defaults to (repository, branch,
  ID) and the changes to a task before it starts (brief, title, hold,
  discard), and to an initiative's name and goal;
  `src/reposearch.ts` is the console's repository search;
  `src/core/views.ts` is the console's view order, which text names
  through `viewKey`; `src/core/markdown.ts` reads the Markdown subset
  for both the console page (which takes `parseMarkdown`'s source) and
  the terminal (`report show`).
- `bridge/install.sh` installs review-exchange bridge format 4: format 3
  plus a reviewer's `--commit`, which stamps a round with the commit it
  reviewed.
- `docs/` holds the kickoff letter, the requirements, the design notes,
  and the reports. `docs/agent-harnesses.md` records what Callboard
  relies on in each harness (Claude Code, Codex, agy), with the versions
  checked; recheck it when a harness updates. `docs/journal/` holds the
  engineering journal.

## Review exchange

Every Callboard change is reviewed through the review-exchange bridge
(format 4, installed by `bridge/install.sh`) before it reaches a PR. The
agent that authors a change does not review it.

- Agent names are assigned by Callboard. Use the `--as` name in your
  handoff prompt. Without one, ask; do not guess.
- Reviewers must pass `--verdict converged` (no findings and no open
  questions) or `--verdict findings` (at least one of either) on every
  reviewer round. Callboard holds a reviewer round that has no verdict and
  asks the developer instead of reading the prose.
- When the review request's `git review-note` command includes
  `--commit <commit>` (bridge format 4), pass it as given, so the round is
  stamped with the commit reviewed. A format 3 bridge refuses the flag,
  and its requests leave it out. Either way, if the branch moved during
  the review, Callboard sends the newer commits for review as a catch-up:
  there is nothing to ask the developer.
- The commit that closes the journal entry (below) needs no reviewer:
  Callboard checks it itself, and the review's convergence carries over to
  it. It accepts one commit on top of the converged one, submitted with no
  `--note`, that changes only `status`, `updated`, and `prs` in entries the
  branch already changed. Anything else is reviewed. The author runs the
  quick check on it.
- Reviewers work in their own worktree with a detached HEAD, so they pass
  `--branch <name>` on every bridge command.
- Read threads with `--peek` whenever you are not the participant whose
  position should move.

Which check a round needs: what the change's scope gives. The scope is a
rule over the paths the change touches against its merge base with the
task's base branch, main unless the task names another (sessions get it
as `CALLBOARD_CHECK_BASE`; `check-scope.json`, `src/core/scope.ts`): docs (`docs/`, `*.md`
outside `src/` and `test/`, and the license files at the top), the console page (`src/console.html` and
`src/board.ts`, the board only it reads), and unit and CLI tests need the
quick check with no end-to-end file; an end-to-end file runs itself; other
code runs the end-to-end files that ran the changed functions in the
coverage map recorded for the merge base's code; the test runner and its
helpers, the engine, the tmux adapter, the database schema, anything new
to the map, and anything no class names need the full check. A change
with no map for its merge base needs the full check wherever it touches
code. A quick check may leave out unit and CLI files the change cannot
break (`check-scope.json`), and a run that did covers only a change that
needs none of them. `submit`, the review request, and `callboard status`'s
`Check` line say what the scope is, why, and whether a recorded run covers
it.

A commit that adds only docs to one whose full check passed needs only the
quick check of a docs-only change, whatever the rest of the branch
touches: a closed journal entry queues no second full run. The run it
builds on is the nearest earlier full run on the branch, whole and on a
clean tree. One that failed there is not built on, nor is one before the
branch took in a newer base. `submit`, the review request, and the `Check`
line name that run. The `Check` line builds on it only while the PR's head
contains its base, as last polled; otherwise the whole change's scope
stands. CI runs everything either way.

- An author round needs `npm run check:quick` to pass; with no files named
  it runs the files the scope gives. The round quotes the summary, which
  says which files ran and why.
- Each submission or round states, for its exact commit, the command, the
  test files, and the result, in `--note`, the round, or a recorded check.
- The preference `check.full` says who runs the full check. It is not in
  the repository, so your briefing says which holds, and
  `callboard pref show --for <task>` shows it.
  - Where `check.full` is `ci`, CI runs it on the draft PR Callboard opens
    once the review converges, and nobody runs it here. Between commits, the
    author runs `npm run test:changed`. For each submission or round they make
    one recorded run, `callboard check --task <task> --quick`. It picks its
    files as `test:changed` does (`picks` in `check-scope.json`), and its
    record names the commit it picked from, so the reviewer can follow the
    runs back to the merge base. Name a test file after it only when the pick
    misses one the change affects, and say why.
    `npm run check:quick` picks the same way there. The advisor, the PR body, and the
    question to the developer wait until CI passes on the converged commit,
    or a full check of it is recorded; CI's failure goes to the author.
  - Where it is `local`, the default, and the scope needs the full check,
    the quick check's summary says so, and the author runs `callboard check
    --task <task>` before submitting a revision it considers ready to
    converge.
- The reviewer runs no test suite, no quick check, and none of the author's
  tests again. They judge the author's evidence. Missing evidence, a
  failure, or a risk the tests do not cover is a finding. They may run an
  experiment of their own to show a suspected bug, with only the files it
  needs; they undo it before signing, and the round says what they ran and
  what it showed.
- Before merging, the lead runs what the `Check` line says the PR's change
  needs, measured from the PR's base as last polled, on the PR merged
  with current main, unless the line says the PR's head, as last polled,
  has a passing recorded run on a clean tree that covers it and contains
  the PR's base, as last polled. Then the lead confirms both still hold
  with the commands the line gives (for a quick scope, that the base has
  not moved), and reuses that run.
- Or the lead merges on CI, in place of any local run: GitHub Actions
  runs the full check on each PR merged with its base
  (`.github/workflows/check.yml`), and when the `Check` line says CI
  passed on the PR's head merged with its base, both as last polled, the
  lead confirms both still hold with the command the line gives, and
  runs nothing. A pass on an older base does not count. Where `check.full` is
  `ci`, Callboard has CI test each PR that is ready to merge again by itself
  when its base moves, and the line says what that waits for. It asks once
  for each head and base, whatever comes of it. To try again, the developer,
  or a lead with a `converged` delegation, runs `callboard ci run <task>`,
  as they do elsewhere. The latest run on
  the head and base decides. One that merges another PR first
  (`--after <task>`, or by itself for the next PR in order) is only
  reported, until the base's new tip is exactly what it merged first.
  Go by what the line says. CI starts only once the PR is open, when Callboard
  first pushes a pair task's branch, so a round's
  checks above are unchanged.
- The merge need not wait for CI on a head that only closes the journal.
  CI still runs on it. The `Check` line says so when CI passed in full on an
  earlier commit of the PR merged with the base as polled, only files under
  `docs/journal/` changed since, and the latest check recorded for the head
  passed in full on a clean tree. The lead confirms the head and the base
  with the commands the line gives. If the base moved, the merge waits for a
  test against its new tip: CI, or a local check of the merge. A scheduled
  auto-merge always waits for CI on the head.
- A run that passed in part, as in an agent's sandbox, covers nothing for
  any of these: it is recorded with what it left out, and the commit still
  needs a run outside the sandbox. An author who cannot make one says
  so in the round and does not count the partial one.
- Where `check.full` is `local`, the author and the lead may run the full
  check (`callboard check --task <task>`) at any time.

## Tests first

A bug fix or a change in behavior starts with a test that fails.

- A bug fix starts with a test that fails on the code before the fix, for
  the reason the bug names, not for a missing import or a typo in the
  test. A behavior change starts with a test of the new behavior that
  fails before the change. Where the harness offers the
  `superpowers:test-driven-development` skill, use it.
- The author shows the failure from before the fix (the command and its
  failing line) and the same test passing after it. A first submission
  has no author round yet, so it carries this in `callboard submit
  --note` or in a file named with `--input`; a later revision carries it
  in the author's round.
- Where a failing test first is impractical, as for a flake that only a
  stress run shows, a change to the test runner itself, or docs, the
  author says why, in the same place, and what stands in for the test.
- The reviewer treats a missing failing-first test as a finding, unless
  the author gives that reason.

## Engineering journal

`docs/journal/` keeps one entry per non-trivial effort, written with the
`engineering-journal` skill. Entries are named `YYYY-MM-DD-<slug>.md`, and
each entry's frontmatter is the only record of its status.
`callboard journal` lists them; `docs/journal/README.md` describes the
convention.

- This repository keeps no index table. That overrides the skill's index
  steps: do not create or update an index.
- Each non-trivial change opens or updates its entry in the same PR.
  Self-evident one-line changes need none.
- Finish the entry's text before the revision you expect to converge: its
  results, its decisions, and the branch that merges it. Leave `status: open`
  and `prs:` as they are. The reviewer treats unfinished text as a finding.
- Close the entry when Callboard asks, once the open PR carries the
  approved title and body. That commit sets
  `status` (`shipped` or `no-go`), `updated`, and `prs` (the PR's number
  added, on one line), and changes nothing else, so it needs no review. A
  result learned later goes in the same commit only if the record needs it,
  and the commit is then reviewed.
- The entry's skill roster and skill feedback cover the effort up to
  convergence, which overrides the skill's steps. Friction with a skill first
  used after it, such as `pr-guide`, goes to `callboard idea propose`.

## Signals to Callboard

- `callboard check --task <task>`: runs the repository's check command
  (here `npm run check`) in your checkout and records the result for the
  commit, with who ran it. With `--quick [test/e2e-<name>.test.ts ...]` it
  runs and records the quick check instead. The author runs it; `submit`
  and the review request show what is recorded for the commit.
- `callboard submit --task <task> --revision <rev> [--input <path>]... [--note <text>]`:
  the author submits a revision for review with the named inputs and a
  note the reviewer reads with them.
  Add `--plan` when the revision is a plan and holds no implementation: put
  the plan in a file on the branch (here, its journal entry), never in your
  harness's own plan view, and do not wait for the developer to approve it.
  When the reviewer converges on a plan, Callboard sends its author on to
  implement it; submit the implementation without `--plan`. The PR body,
  the `[converged]` item, and the advisor's briefing wait for the
  implementation to converge.
- `callboard ask --task <task> --kind pr-body --title "<title>" --file <body> "<question>"`:
  the author asks the developer to approve a PR's title and body. On
  approval Callboard pushes the branch and opens the PR with them, and
  pushes each later converged revision. Where `pr.draft-at-convergence` is
  on, a draft is open before the approval, which then sets its text and
  normally marks it ready. Add commits, and do not rewrite pushed ones. Authors never push a pair task's
  branch or open its PR.
- `callboard derive --task <task> --repo <path> --branch <name> --note-file <file> [--input <path>]...`:
  hand work that has to continue in another repo or branch to a new task.
  Do not move your session there. The note and the named files are all
  the new task's author receives.
- `callboard done --task <task> --note-file <report>`: a solo task's
  worker reports that its chore is done. Solo tasks have no review.
- `callboard message send --task <task> --to <task>.<role> "<text>"` (or
  `--file <path>`): news another task's session in your workspace needs,
  such as a branch you rewrote under its work. The developer, or an
  agent they let do it, approves each message before Callboard types it into
  that session, and you are told when it is delivered or declined; keep
  working meanwhile. Use `ask` for what needs the developer's own judgment,
  not for news to pass on.
- `callboard ask --task <task> "<question>" [--context "<text>" | --context-file <path>]`:
  raise a question that needs the developer's judgment. Quote only the
  question. What you found or tried, and what follows from each answer, is
  the context, which shows below it. Callboard never infers a question from prose. A
  reviewer's open questions for the author belong in the review round, not
  here.

## Commits

- Write commit messages in the imperative mood, with a subject under 72
  characters.
- Do not commit the review thread. It lives under `.git/review-feedback/`.
