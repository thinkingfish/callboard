---
status: shipped
opened: 2026-11-30
updated: 2026-11-30
prs: [30]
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

Two campaigns of 2,000 seeds, `npm run sim -- --seeds 2000 --from 1
--no-shrink`, before and after main brought in `callboard.31`'s fix
(PR #29: a handoff's arrival decided by events, and the `delivered`
event stamped when typing began):

| | Before #29 (`bd4dd46`, 6 jobs) | After #29 (`11119f7`, 4 jobs) |
| --- | --- | --- |
| Time | 1,651 s | 2,067 s |
| Failed, not a known issue | 0 | 0 |
| Hit the known issue (invariant 6) | 56 | 52 |
| Closed by the developer | 1,826 | 1,894 |
| Converged, left open | 55 | 7 |
| Stalled | 63 | 47 |
| A session stuck working | 195 | 26 |
| Closes the developer forced | 391 | 367 |

The forced closes were the simulated developer's impatience, not
Callboard's: a session that has just stopped reads as idle only on the
next pass, and the developer forced at the first refusal. Since
`a25be66` it closes again after a pass and forces only after three
refusals; 200 seeds then forced 4 closes and had 1 session stuck.

What the second campaign exercised, in how many of the 2,000 seeds each
happened: typed prompts 847 (holds released 795), questions 1,917,
handoffs resolved by the developer 558, unconfirmed launches 260, hooks
held in flight 872, hooks lost 70, prompt hooks landing after the reply
101, an Enter taken as a newline 306, late submits 534, Claude's exit
dialog 344, crashes 56, rounds without a verdict 154, PRs merged 1,636.

A seed runs in 1 to 25 s, depending on how far it gets and on the load
(a load average of 6 to 30 from other agents' work, over these runs);
most of that is the bridge (`git review-feedback` is a bash script, about
26 ms a call). The simulator reads the thread again only when the
bridge's files changed.

After review round 1 made a step that throws fail its run (it had been
written to the session's screen and skipped), 400 seeds ran
(`--seeds 400 --jobs 8`, 417 s): no step threw. The second campaign ran
with that rule too: no step threw in 2,000 seeds.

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
   and sends the converged commit for review again. 56 of 2,000 seeds
   (52 after #29).
   Kept as a known issue with a todo regression.
2. **The handoff race (`callboard.31`).** After the adapter's Enter,
   the agent takes the prompt, acts, and reports its turn's end before
   Callboard reads the clock to stamp the delivery. Before #29,
   Callboard's `delivered` event then ordered after the agent's `Stop`
   (or Codex's `agent-turn-complete`), so the session read as working for
   good and nothing was delivered to it again: 195 of 2,000 seeds.
   Reproduced as the named scenario `HANDOFF_RACE`
   (`test/sim/scenarios.ts`). With #29 merged, the same scenario runs to
   the close, and it stays in `npm test` as that fix's regression.
3. **A lost `Stop` hook** leaves its session working for good, for the
   same reason: Callboard's state for a session comes from its hooks
   only.
4. **A Codex session whose briefing notify was lost** is confirmed later
   from its rollout, but has no event, so its state stays unknown and
   nothing is delivered to it.
5. **A session that crashes mid-turn** keeps the handoff it took: the
   handoff stays sent, `callboard retry` relaunches the role with only its
   briefing, and nothing sends that turn again.

After #29, the 47 stalls break down by cause: a crash mid-turn 21, a
session held working 19 (lost hooks, a prompt hook landing after the
reply), a Codex session in an unknown state 4, and the reviewer cap 3,
which the simulated developer never raises.

Items 3 to 5 are progress failures, not violations of invariants 1, 2,
3, or 6. They are recorded here for step 3 of the design, which adds the
progress invariants.

## Design and Implementation

### Changes in `src/`

Three small ones, none to Callboard's logic:

- `src/clock.ts`: `useClockSource()` replaces the clock in this process.
  `nowMs()`, `sleepSync()`, and `sleep()` defer to it. The simulator's
  clock moves only when the scheduler moves it, and a wait hands control
  to the scheduler.
- `src/close.ts`: the 200 ms poll while a session exits was a bare
  `Atomics.wait`; it is now `sleepSync(200)`, the one clock's wait, as
  AGENTS.md asks. The first revision did the same to the 1.2 s wait after
  a delivery in `src/engine.ts`; #29 removed that wait, and this branch
  no longer changes `src/engine.ts`.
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
  open questions, uncertain handoffs and overdue receipts, holds) and from
  the screen, and does what attention says: Enter on a prompt sitting in
  the input box, `--delivered` for one the session took, `--resend`
  otherwise.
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
Callboard already waits or can be descheduled: each wait on the clock
(the adapter's settle wait and paste wait, close's poll), and right after
the adapter's Enter. At those points the scheduler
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

Shipped on branch `sim-engine`, which merges it. The review converged at
round 3 (codex-reviewer, commit `e05a5b3`), after round 1's two findings
were fixed. Against the criteria:

1. Met. 2,000 seeds, twice; in 1,835 of them at least one actor
   misbehaves, in 943 both (counted from `configFor`).
2. Met. Invariants 1, 2, 3, and 6 are checked after every event and hold
   in every seed except those that hit one known issue (52 of 2,000 after
   #29), kept as a todo regression. `test/sim-seeds.test.ts` runs seven
   seeds chosen for coverage in `npm test`.
3. Met. `HANDOFF_RACE` reproduced it the same way on every run; since #29
   it is that fix's regression (`test/sim-engine.test.ts`).
4. Met. No dependency was added; passes are whole; `src/engine.ts` is
   unchanged.

Verification, first revision: `CALLBOARD_TEST_SLOTS=2
CALLBOARD_TEST_CONCURRENCY=2 npm run check` on 2026-11-30, load average
about 20: typecheck clean; unit files 201 passed, 2 todo; end-to-end 89
passed, 2 failed (`e2e-docs`, `e2e-followup`), each with a handoff marked
uncertain by the 1.2 s screen check that #29 removed. Both passed when run
again alone.

Verification, after review round 1 and the merge of #29: `npm run check`
at `a25be66` plus this entry, on 2026-11-30 (the run waited for the
machine under `test/admission.ts`; load average 6 when it finished):
typecheck clean; unit files 240 passed, 1 todo (the known issue's
regression); end-to-end 98 passed, 0 failed; nothing left behind.

## Deferred or Reopen Items

- **Fix `rounds-before-at-ingest`** (`test/sim/known.ts`): `callboard
  submit` could count the thread's rounds when it runs, in the author's
  checkout, and send the count in the spool entry; ingest would record
  that instead of the thread's length at the pass. Then remove the known
  entry; its regression runs as a plain test.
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

- `engineering-journal` — opened this entry, and closed it as shipped.
