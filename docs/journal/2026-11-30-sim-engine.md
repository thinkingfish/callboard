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

All figures measured on 2026-11-30, on the shared development machine
with a load average of 20 to 27 from other agents' work.

### Seeds explored

`npm run sim -- --seeds 2000 --from 1 --jobs 6 --no-shrink`, at commit
`bd4dd46` with the regression's metadata since edited: 2,000 seeds in
1,651 s, six processes at once.

- **No invariant failure other than one known issue.** 56 seeds failed
  invariant 6, all with the same mechanism (below). Re-run at the final
  pattern, all 56 match it.
- **1,826 seeds closed** (the developer closed the task: at convergence,
  or after the PR merged), 55 converged and were left open, 63 stalled.
- **What the runs exercised**, in how many of the 2,000 each happened:
  typed prompts 832 (holds released 795), questions 1,933, uncertain
  handoffs 458 (resolved by the developer 456), unconfirmed launches 260,
  hooks held in flight 868, hooks lost 72, prompt hooks landing after the
  reply 93, an Enter taken as a newline 314, late submits 532, Claude's
  exit dialog 332, crashes 58, rounds without a verdict 154, PRs merged
  1,534.

A seed runs in 1 to 25 s, depending on how far it gets and on the load;
most of that is the bridge (`git review-feedback` is a bash script, about
26 ms a call). The simulator reads the thread again only when the
bridge's files changed.

After review round 1 made a step that throws fail its run (it had been
written to the session's screen and skipped), 400 seeds ran again
(`--seeds 400 --from 1 --jobs 8`, 417 s, load average 6 to 9): no step
threw; 12 hit the known issue, 367 closed, 10 converged and were left
open, 11 stalled.

### The invariants catch what they claim to

Each invariant was checked against Callboard with one safeguard removed,
in a scratch copy, on seeds 4, 7, and 30 (and more for invariant 1):

| Change to Callboard | Caught as |
| --- | --- |
| `deliverable()` ignores the typed hold | invariant 1, on 3 of 5 seeds (the other 2 typed no prompt at a delivery) |
| a delivered handoff goes back to pending | invariant 2, on 3 of 3 |
| a handoff goes to the other participant | invariant 3, on 3 of 3 |
| a submission's rounds-before counted one high | invariant 6, on 3 of 3, not taken for the known issue |

### Found

1. **Invariant 6: a submission's place in the thread is taken when
   Callboard reads it** (`rounds-before-at-ingest`). `ingestSubmit`
   records `rounds_before` as the thread's length when the pass ingests
   the submission, not when the author ran `callboard submit`. The minimal
   run (`test/sim/regressions/prediction-history-seed10.json`, 17 events
   shrunk from 27): the author signs round 2 and then submits; a pass
   between the two sends the re-review on round 2; the reviewer converges
   in round 3; the next pass reads the submission as coming after round 3
   and sends the converged commit for review again. 56 of 2,000 seeds.
   Kept as a known issue with a todo regression.
2. **The handoff race (`callboard.31`).** After the adapter's Enter,
   the agent takes the prompt, acts, and reports its turn's end before
   Callboard reads the clock to stamp the delivery. Callboard's
   `delivered` event then orders after the agent's `Stop` (or Codex's
   `agent-turn-complete`), so the session reads as working for good and
   nothing is delivered to it again. 195 of 2,000 seeds had a session
   stuck that way; 391 closes were refused for it, and the simulated
   developer closed with `--force`. Reproduced as the named scenario
   `HANDOFF_RACE` (`test/sim/scenarios.ts`).
3. **A lost `Stop` hook** leaves its session working for good, for the
   same reason: Callboard's state for a session comes from its hooks
   only.
4. **A Codex session whose briefing notify was lost** is confirmed later
   from its rollout, but has no event, so its state stays unknown and
   nothing is delivered to it.
5. **A session that crashes mid-turn** keeps the handoff it took: the
   handoff stays sent, `callboard retry` relaunches the role with only its
   briefing, and nothing sends that turn again.

The 63 stalls break down by cause: a session held working or in an
unknown state (the handoff race, lost hooks) 37, a crash mid-turn 24, and
the reviewer cap 2, which the simulated developer never raises.

Items 3 to 5 are progress failures, not violations of invariants 1, 2,
3, or 6. They are recorded here for step 3 of the design, which adds the
progress invariants.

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
- `main.ts`: `npm run sim -- --seeds N [--from S] [--jobs J]`. Each seed
  runs in a worker process; `workers.ts` judges what it left. A worker
  that exits badly, prints no result, or prints one for another seed is a
  failed seed, as is a seed whose world cannot be set up, and the command
  exits 1.

A step that throws (in the simulator, git, or the bridge) fails the run as
a `simulator` failure, with the seed and the event log. Only the
configured misbehavior is modeled; nothing else is swallowed. Both rules
came from review round 1 (`test/sim-driver.test.ts`).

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

Open: in review. Against the criteria:

1. Met. 2,000 seeds; in 1,835 of them at least one actor misbehaves, in
   943 both (counted from `configFor`).
2. Met. Invariants 1, 2, 3, and 6 are checked after every event and hold
   in every seed except the 56 that hit one known issue, kept as a todo
   regression;
   `test/sim-seeds.test.ts` runs seven seeds chosen for coverage in
   `npm test`.
3. Met. `HANDOFF_RACE` reproduces it, the same way on every run
   (`test/sim-engine.test.ts`); its "the exchange goes on" test is a todo
   for `callboard.31`.
4. Met. No dependency was added; passes are whole; `src/engine.ts`
   changed by two lines (the wait after a delivery, and its import).

Verification: `CALLBOARD_TEST_SLOTS=2 CALLBOARD_TEST_CONCURRENCY=2 npm run
check` on 2026-11-30, load average about 20: typecheck clean; unit files
201 passed, 2 todo (the two above); end-to-end 89 passed, 2 failed
(`e2e-docs`, `e2e-followup`), each with a handoff marked uncertain because
the fake agent had not taken the paste within the 1.2 s check. Both passed
when run again alone (load average 10). Neither advances the test clock,
so the 1.2 s wait, now `sleepSync`, was real time in both versions.

## Deferred or Reopen Items

- **Fix `rounds-before-at-ingest`** (`test/sim/known.ts`): `callboard
  submit` could count the thread's rounds when it runs, in the author's
  checkout, and send the count in the spool entry; ingest would record
  that instead of the thread's length at the pass. Then remove the known
  entry; its regression runs as a plain test.
- **The handoff race** is `callboard.31`'s to fix. The scenario's second
  test is a todo until then, and should pass as written once the
  delivery's own event no longer orders after the reply it caused.
- **A lost `Stop` hook** leaves its session working for good: Callboard
  never looks at the screen to undo a `working` state. Callboard's design
  treats hooks as the evidence, so this wants a decision, not just a fix.
- **A session that crashes mid-turn** keeps the handoff it took: the
  handoff stays sent, its relaunch receives only the briefing, and nothing
  sends that turn again. Progress invariant 8 would catch it.
- **Step 3 of the design**: invariants 4, 5, 7, and the progress
  invariants 8 to 10; several tasks and clients; solo and docs templates;
  a second Callboard process (close beside the watcher).
- **Interleaving inside a pass**, at the three places listed under "Where
  it interleaves".
- **Bridge timestamps**: the bridge stamps a round's `written:` with the
  real `date`, not the virtual clock. Only docs tasks read it
  (`src/docs.ts`), and the simulator runs none yet.

## Appendix: Skills Invoked

- `engineering-journal` — opened this entry.
