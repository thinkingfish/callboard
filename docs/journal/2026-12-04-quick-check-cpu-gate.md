---
status: shipped
opened: 2026-12-04
updated: 2026-12-04
prs: [97]
beta_skills: [pr-guide]
---

# Hold back test files while the CPU is busy

A run's test files start while the CPU has room for them: fewer at once,
down to one, while the machine is busy, and as many as the run's
concurrency allows once it is not. Callboard task `callboard.103`.
Single-PR lifecycle.

## Goal

`npm run check:quick` (`callboard.101`, #78) never enters the test queue,
as the developer asked, so nothing limited how many quick checks, or how
many files within each, ran at once. On 2026-12-04 the lead reported a
load near 31 on 16 cores with two quick checks (8 unit files at once
each), a queued full run, and about twenty agent sessions (reported, not
measured here). The developer: "we can have a CPU gated concurrency
limit? basically hold back if load is high". A quick check should back
off under load without ever waiting behind another run.

## Decision Criteria

Written after the implementation had started, from the task's brief:

1. On a busy CPU (simulated: 15 of 16 cores busy) a quick check runs its
   files one at a time and finishes.
2. On an idle CPU it runs its files at its full concurrency.
3. The gate never makes a run take a ticket, hold a lock, or write an
   admission log line.
4. `CALLBOARD_TEST_CPU_GATE=off` runs files at once on a busy CPU, as
   before the gate.
5. The summary says when the gate held files back; the per-file output is
   unchanged.

A refutation of any one is a NO-GO for this design. The effect on a real
loaded machine (how much the load peaks drop) is not a criterion: it was
not measured (see Outcome).

## Scope

In: `test/run.ts`'s files, quick and full runs alike; the summary; the
quick check's line in `callboard tests` and the console. Out: admission
itself (`test/admission.ts`'s queue is unchanged), memory and disk (the
gate reads CPU only), and a full run's line in `callboard tests`.

## Evidence

- `node --test` starts up to its concurrency of file processes and passes
  its own `execArgv` to each, `--import` included, with
  `NODE_TEST_CONTEXT` set. Measured on Node v22.23.2 with a probe preload
  that slept 1 s in each of two files run two at once: both processes
  logged the preload, the run took 1.09 s (they waited in parallel), and
  the `node --test` process itself did not run the preload.
- So a preload can hold a file's process before the file's code runs,
  without replacing `node --test`'s scheduling or its reporters: the
  per-file output stays as it was.

## Design and Implementation

- **Where the gate sits.** `test/cpugate.ts` is a gate the runner opens
  per run: a Unix socket in the run's root (Linux's abstract namespace when
  that path is too long for a socket, passed to the preload as `@name`:
  no process environment holds the NUL such an address starts with, and
  node refused to start the files when it was passed as is; review
  round 1). `node --test` gets
  `--import test/cpugate-preload.ts`, and each test file's process
  connects, waits for `go`, and keeps the connection open while it runs;
  its exit closes it, which tells the gate the file ended. The preload
  takes the gate's address out of its environment once it has it, so a
  process the test file starts never asks.
- **The rule.** Every `GATE_MS` (1 s; the first window is 250 ms, which
  the run waits for before it starts files) the gate measures busy cores
  from `/proc/stat` through `src/resources.ts`, as admission does. A file
  starts when busy CPU, plus `FILE_CPU` (1 core) for each file the gate
  granted since the start of the measured window that still runs, and for
  this one, stays
  within `CPU_SHARE` (80 %) of the cores, admission's ceiling. A file
  always starts when none of the run's is running, and an unreadable CPU
  never holds one. Files start in the order they asked. The busy figure
  includes the run's own files, so a run on an otherwise idle machine
  still uses its full concurrency (8 + 0.5 ≤ 12.8 on 16 cores). A file
  that ends takes its projection with it: in the first revision, short
  files that started and ended within one window kept counting, and held
  the next file back on an idle CPU (review round 1).
- **Cleanup first.** The runner installs its signal handlers and exit
  cleanup before it waits for the gate's first window, so a signal then
  still removes the run's directory and its quick-check lock (review
  round 1; `CALLBOARD_TEST_GATE_FIRST_MS` lengthens that window in the
  test).
- **Upper bounds stay.** `--test-concurrency` is still
  `CALLBOARD_TEST_UNIT_CONCURRENCY` or `CALLBOARD_TEST_CONCURRENCY`: a
  held file's process exists but waits, idle, in its preload.
  `CALLBOARD_TEST_CPU_GATE=off` passes no preload and opens no socket;
  any value but `on` or `off` stops the run.
- **Full runs too.** The quick and full runs share `files()` in
  `test/run.ts`, so the gate applies to both: a full run on a machine
  that got busier after its admission backs off too.
- **Saying it.** When the gate held files back, the summary (a quick
  check's) or the tier lines (a full run's) add
  `CPU gate: held back N files for CPU, S s in all; ran M files at once at
  the busiest`: S is wall time during which some file was held, M the
  fewest of the run's files running while one was. While a quick check's
  gate holds files, it writes `callboard-test-quick-<pid>.why`
  (`quickWhy` in `test/admission.ts`), which `callboard tests` and the
  console show beside the quick check: "running 1 file at once; 7 held back
  for CPU (CPU 15.2 of 16 cores busy)". The runner removes it when it ends;
  the sweep of a dead quick check's lock file removes it too.
- **Tests.** `test/cpugate.test.ts` drives the gate's decisions against a
  simulated CPU and clock (busy, idle, load dropping, unmeasured,
  unreadable) and once over its socket. `test/runner.test.ts` runs the
  quick fixture on the fake machine of `test/runner-helpers.ts`, whose
  unit and CLI files now say whether they saw each other running
  (`RUNNER_OVERLAP_MS`): one at a time at 15 busy cores, with the summary
  line and no admission trace; at once when idle or with the gate off; and
  a full run's tier line. The other runner tests turn the gate off, since
  on this machine's real CPU it would add the line as the load came and
  went. `test/testqueue.test.ts` checks the quick check's line in
  `callboard tests`.

## Outcome

Shipped: branch `quick-check-cpu-gate`, PR #97, which merges this entry.
Criteria 1–5 pass in the tests above. The reviewer (`codex-reviewer`)
converged on c966673 in round 5, with a passing `callboard check`
(the full `npm run check`) on a clean tree of that commit: 67 unit, 15 CLI,
and 36 end-to-end files, 5 min 13 s.

On this machine, shared with other agents' sessions, the first
`npm run check:quick` of this change (its first revision) took 110 s and
ended with `CPU gate: held back 36 files for CPU, 18 s in all; ran 2 files
at once at the busiest` (measured, one run). At c966673 it took 107 s and
held back 47 files for 15 s, running as few as 2 at once; under a temp
root of 133 bytes, where the gate listens in the abstract namespace, it
took 111 s (measured, one run each). How much the gate lowers real load
peaks, or what it costs a quick check on a quiet machine, was not
measured: there is no paired run without the gate under the same load.
The entry ships on criteria 1–5; that effect stays unmeasured.

## Derived Documents

`AGENTS.md`'s Commands section (`npm test` and `check:quick`) and Layout
(`test/cpugate.ts`, `test/cpugate-preload.ts`); the console's help for
`:agents`.

## Deferred or Reopen Items

- A full run's line in `callboard tests` does not show its gate: the run
  lock file is the flock's own file, rewritten only at admission. Showing
  it would take a sidecar like the quick check's.
- `FILE_CPU` is one core for every file. End-to-end files start tmux
  servers and fake agents and may add more; if runs with end-to-end files
  still push the load past the ceiling, learn a per-tier figure from the
  admission log as admission does.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — "Report validation at its actual strength" kept the
  body's claims apart: the reviewer's full check at c966673 (an independent
  check), the author's two quick checks, and a bolded "Not measured" line
  for peak load and quiet-machine cost, which the opening then does not
  claim either way.
- **Confirmation** — "Use a commit-pinned link" and "state which commit
  the locations refer to": the body's "Where to look" pins its three
  citations to c966673 and says so in one line, and each cited line was
  read before the body went to the developer.

## Appendix: Skills Invoked

- `engineering-journal` — this entry, opened and closed.
- `pr-guide` (beta) — the body of PR #97.
