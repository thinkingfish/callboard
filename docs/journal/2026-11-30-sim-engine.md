---
status: open
opened: 2026-11-30
updated: 2026-11-30
---

# Deterministic simulator: the real engine under a seeded scheduler

## Goal

Run the real engine, the CLI's command handlers, and `src/core/` against a
simulated runtime, harnesses, developer, clock, and `gh`, under a seeded
scheduler, so that the interleavings behind the failures chased on
2026-11-29 can be explored, checked, replayed from a seed, and shrunk to a
regression. This is Callboard task `callboard.35`, step 2 of the design the
developer chose on 2026-11-29 (`.callboard-worktrees/briefs/simulation-design.md`,
"2 makes sense"). Step 1 (the exhaustive checks of the pure
core) is `callboard.34`, merged as PR #27. Lifecycle mode: single-PR.

## Decision Criteria

From the task brief, written before the work:

1. A single pair task runs from submission to convergence under thousands
   of seeds, with misbehaving actors.
2. Invariants 1 (typed hold), 2 (at most once), 3 (the right recipient),
   and 6 (prediction agrees with history) are checked after every event,
   and either hold or their failures are shrunk to regression tests.
3. The handoff race (`callboard.31`: the agent replies before Callboard
   records the confirmation) is reproduced deterministically, as the first
   named scenario.
4. No dependencies; the real SQLite, engine, and CLI code paths, in
   process. Interleaving only between whole watcher passes, without
   refactoring `src/engine.ts`. `npm run check` passes.

## Scope

In: `test/sim/` (runtime, harnesses, developer, scheduler, invariants,
shrinker, scenarios, known issues, the `npm run sim` driver), two test
files in `npm test`, and the few hooks in `src/` the simulator needs to
call Callboard in process. Out: invariants 4, 5, 7 and the progress
invariants 8 to 10 (step 3 of the design), several tasks or clients at
once, solo and docs templates, and fixing what the simulator found.

## Evidence

(Filled in below as the runs finish.)

## Design and Implementation

### Changes in `src/`

Four small ones, none to the engine's logic:

- `src/clock.ts`: `useClockSource()` replaces the clock in this process.
  `nowMs()`, `sleepSync()`, and `sleep()` defer to it. The simulator's
  clock moves only when the scheduler moves it, and a wait hands control
  to the scheduler.
- `src/engine.ts`: the 1.2 s wait after a delivery, before the input-box
  check, was a bare `Atomics.wait`; it is now `sleepSync(1200)`, the one
  clock's wait, as AGENTS.md asks of every time decision. Same behavior
  with the real clock and the test clock.
- `src/close.ts`: the 200 ms poll while a session exits, likewise.
- `src/cli.ts`: `main()` is exported and takes an optional `CliIo` (the
  runtime adapter, a hook's standard input, an open database). The CLI
  itself passes none, so nothing changes for it. `main()` also clears the
  delegation it acts under at the start of each call, which matters only
  when one process runs several commands.

### The simulator (`test/sim/`)

- `world.ts`: one run's world, in a temp directory: a real git repository
  with the bridge installed and an `origin` on github.com, a Callboard
  home, Claude and Codex profile directories, fake `/proc` memory files,
  and a scripted `gh` in `sh` (a few milliseconds a call). `runCli()` runs
  one callboard command through `main()`, as the developer or as a session
  (its environment carries the session's identity, so the lane checks
  apply), with `process.exit` turned into a thrown value and output
  captured. The virtual clock starts at 2026-12-01 09:00 (UTC−8); every
  reading moves it by 1 ms, so no two records share a time.
- `runtime.ts`: `SimRuntime extends TmuxAdapter`. A session holds an
  actor. Delivery is a paste into the input box, the adapter's 400 ms wait
  (on the virtual clock), and an Enter. `screenLooksIdle` and
  `composerDraft` are the real adapter's, run on the screen the actor
  draws; `settledIdle` is the real logic with its 800 ms wait on the
  virtual clock.
- `harness.ts`: Claude-like and Codex-like actors. A submitted prompt
  starts a turn, a queue of steps. Hooks go through the real
  `callboard hook` entry point (Claude's JSON on standard input, Codex's
  notify payload as the last argument); rounds through the real bridge
  (`git review-note`); submissions, questions, and PRs through the real
  CLI signals. Claude-like sessions write a transcript under the profile
  and confirm with `SessionStart`; Codex-like ones write a rollout under
  `CODEX_HOME/sessions/` and confirm with the briefing turn's
  `agent-turn-complete`. Configurable misbehavior per actor: a slow hook,
  a lost hook, a prompt hook that lands after the reply, an Enter taken as
  a newline, a prompt submitted late, Claude's exit dialog, a crash, a
  question, a reviewer round without a verdict.
- `developer.ts`: types and drafts into sessions (keystrokes), clears a
  draft, and runs `answer`, `release`, `handoff resolve`, `verdict`,
  `retry`, and `close` from its own shell; merges the PR on the scripted
  GitHub. It decides from what attention shows (the recorded prediction,
  open questions, uncertain handoffs, holds) and from the screen.
- `scheduler.ts`: the `World` and the run loop. Each event is a watcher
  pass (the real `tick`), a session's step, a slow hook landing, a
  developer action, or a clock jump, picked from a seeded stream. Then the
  run goes on fairly until the task closes or nothing changes. Every run
  records its event log; a replay of a log is that run again.
- `invariants.ts`: invariants 1, 2, 3, and 6, checked after every event,
  plus a progress check, `stuckWorking`, that is not one of the four.
- `shrink.ts`: delta debugging over the log's events, those inside passes
  included; writes the minimal run to `test/sim/regressions/`.
- `known.ts`: failures found and not yet fixed. A run that hits one
  reports it as known instead of failing `npm test`; its regression
  carries a `todo`.
- `scenarios.ts`: named scenarios written as logs. The first is the
  handoff race.
- `main.ts`: `npm run sim -- --seeds N [--from S] [--jobs J]`.

### Where it interleaves

Between whole passes, as the brief asks, and inside a pass only where
Callboard already waits or can be descheduled: each `sleepSync` (the
settle wait, the paste's wait, the 1.2 s wait after a delivery, close's
poll), and right after the adapter's Enter. At those points the scheduler
may let sessions take steps and slow hooks land, never run another pass
or a developer action. A pass is otherwise atomic.

Finer interleaving would matter in three places, none of which this
version reaches:

- Between `ingestSpool` and the deliveries of the same pass: a hook
  written in between is read only by the next pass, and a typed prompt
  reported there does not hold a delivery made in this one.
- Between the second idle check in `deliverable()` and the paste: the
  developer typing there would merge into Callboard's prompt (the "typed
  prompt and a delivery crossing" of 2026-11-29). The developer acts only
  between passes here.
- Two Callboard processes at once (a close beside the watcher, two
  schema upgrades): this simulator runs one.

## Outcome

Open.

## Deferred or Reopen Items

## Appendix: Skills Invoked

- `engineering-journal` — opened this entry.
