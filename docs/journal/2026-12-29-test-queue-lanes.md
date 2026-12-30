---
status: open
opened: 2026-12-29
updated: 2026-12-29
---

# Admit test runs by estimated cost, in a fast and a slow lane

Callboard task `callboard.241`, branch `quick-queue`. Single-PR lifecycle.
**This is a plan: nothing below is built yet.**

## Goal

The developer, 2026-12-29: quick checks should not run in parallel. They
queue, under the full runs' policy: start when there is room. "Quick check
goes first. We should weigh tests based on estimated cost, and have a QoS
style slow/fast split when tasks are admitted."

## Decision criteria

Written before the work.

1. No run starts outside the queue, and no two quick checks of the unit and
   CLI tier run at once.
2. A quick check, once started, takes about the time it takes alone. Refuted
   if, in the measured mix below, its median running time is more than 1.25
   times that.
3. Full runs do no worse. Refuted if, in the same mix, their median time
   from asking to ending grows by more than 10%.
4. A slow run that may start is passed by at most 60 core-minutes of fast
   runs, as a unit test of the order shows for a steady stream of them.

## Evidence

### What a run costs

One full run of `aa5c383`, through the queue on 2026-12-29, in a cgroup of
its own that counts its CPU. Each test file's process already records its
CPU time (`test/output-preload.ts`), for the limits in
`test/cpu-limits.json`; the runner then throws it away.

| Part | Files | CPU, core-minutes |
| --- | --- | --- |
| Unit and CLI files, by their own records | 148 | 26.3 |
| End-to-end files, by their own records | 42 | 11.3 |
| Whole run, by those records | 190 | 37.6 |
| Whole run, by the cgroup | | 41.5 |

So the records see 91% of the whole. The rest is what outlives a file's
process, such as sessions in tmux, and the runner itself. CPU time is steady
under load: `runner.test.ts` used 87 s here and 90 s when its limit was set,
where the time on the clock doubles.

Derived from the same records:

| Run | Core-minutes | Of the suite | Expected cores |
| --- | --- | --- | --- |
| Quick check of docs (3 files) | 0.4 | 1% | 1.0 |
| Quick check of most `src/` changes | 22.0 | 58% | 5.0 |
| Quick check of every unit and CLI file | 26.3 | 70% | 6.0 |
| Full run | 37.6 | 100% | 6.0 |

### The runs since 2026-12-28

From the check records and `callboard-test-runs.log`: 44 quick checks that
ran to a summary, 80 full runs, and 56 runs of a few named files. (The brief
counted 39 and 71 recorded checks some hours earlier.)

- Each quick check ran the whole unit and CLI tier, as #202 was not merged
  yet. They took 3.0 minutes at best and 19.4 at worst.
- Full runs waited 10.9 minutes at the median and 74 at most.

### The replay

A model replays those 180 arrivals: runs in progress share 80% of 16 cores,
less a steady load from everything else. With 7 cores of other load, today's
rule gives a median full run of 9.5 minutes and quick check of 7.7, against
10.8 and 6.2 recorded. The model is rough. It compares rules; it does
not predict times.

Minutes, with 7 cores of other load:

| | Today | Plan, bound 30 | Plan, bound 60 | No bound |
| --- | --- | --- | --- | --- |
| Quick check, running, median / p90 | 7.7 / 12.0 | 4.8 / 4.8 | 4.8 / 4.8 | 4.8 / 4.8 |
| Quick check, asking to ending, median / p90 | 7.8 / 12.0 | 8.0 / 14.6 | 8.0 / 13.4 | 8.0 / 13.4 |
| Few files, waiting, median / p90 | 1.8 / 12.7 | 1.8 / 10.3 | 0.9 / 8.1 | 0.9 / 8.1 |
| Full run, waiting, median / p90 | 1.5 / 15.1 | 4.1 / 15.1 | 4.1 / 15.1 | 4.1 / 15.1 |
| Full run, asking to ending, median / p90 | 13.0 / 24.6 | 13.6 / 24.6 | 13.6 / 24.6 | 13.6 / 24.6 |

**This does not make a quick check's answer come sooner on this mix.** It
moves the time from running slowly to waiting in line. Runs then take a
steady time, and small runs start sooner. The recorded mix overstates the
quick checks' cost: since #202 one of docs costs 0.4 core-minutes, not 26.

## Design

### Cost

- **The unit is the core-minute**: the CPU time of the run's files as each
  last passed, added up, and 0.25 for a quick check's typecheck.
- A file with no record counts as one core-minute over one minute. The mean
  is 0.2, and six files in the suite use more than one.
- The runner records each passing file's CPU time, end-to-end files
  included, in `callboard-test-cpu.json`, written as
  `callboard-test-times.json` is. That one starts keeping end-to-end files'
  times too. As today, a run with `node --test` options of its own records
  nothing.

### Lanes

- **A run is fast when it costs at most four fifths of its checkout's whole
  suite**, by the same records: 30.1 core-minutes now. A share, not a
  number, because the suite went from 128 to 148 unit and CLI files in two
  days: a fixed 30 would soon send every quick check to the slow lane.
- The recorded runs split as: 44 quick checks and 56 runs of a few files
  fast, 80 full runs slow. A quick check of the whole tier turns slow at
  about 14 end-to-end files of average cost.
- **The fast lane holds one line's worth of cost at once.** Two quick checks
  of 22 or more never fit together; a run of one file or of docs fits
  beside either. This is the brief's "one at a time", and lets very cheap
  runs go together, with no second number.
- **The slow lane keeps its limit**: at most `CALLBOARD_TEST_E2E_RUNS` slow
  runs with end-to-end files at once. A fast run's end-to-end files do not
  count, as a quick check's do not today.

### Who goes next

There is still one line, by arrival, with moves by `callboard tests first`
(`inOrder`). Each lane is that line, less the other lane's runs.

1. A lane's first run is held while its lane is full. It does not hold the
   other lane.
2. The first fast run goes next, unless rule 3 applies.
3. **The bound: fast runs may pass a slow run that its lane would let go
   until they add up to twice the line, 60 core-minutes.** Then no fast run
   starts until the slow one has. The count starts again when a slow run
   starts, or when none waits.

The bound counts cost, not runs. Counting runs, a file of 20 seconds uses as
much of it as a quick check; in the replay under heavier load a bound of two
runs held a tenth of the small runs for an hour, and 60 core-minutes for 15
minutes. In the replay at 7 cores, 20 full runs were passed at all, by 59
core-minutes at most.

The count is kept in `callboard-test-lanes.json`, read and written under the
admission lock. A ticket carries its lane, cost, and line, and every waiter
uses the line on the ticket concerned, so two checkouts whose suites differ
agree on who goes next.

`tests first` moves a run to the head of its own lane. A slow run moved first
can still be passed, within the bound.

Two rules go, as the lanes do their work: a run with no end-to-end files
passing those the end-to-end limit holds, and the most runs at once worked
out from the cores. `CALLBOARD_TEST_SLOTS` still sets the most.

### Room

The same test for both lanes, as today: expected CPU plus what is in use
within 80% of the cores; disk, memory, and pressure as now; and a run always
starts when none is in progress.

- **Expected CPU comes from the files.** For each tier: its CPU time over
  the time it should take, which is its longest file's or the sum of its
  files' over how many run at once, whichever is longer. The run's is its
  larger tier's. Today's figure is learned from the few runs that had the
  machine to themselves, and gives a quick check half a full run's share,
  when both run the same first tier. It gave a run of one file 0.4 cores;
  this gives most about 1.
- Disk and memory are still learned from earlier runs by size.
- A run counts at its expected use until 20 s after **its files start**, not
  after it is admitted: a quick check's typecheck comes first, and would
  otherwise hide the tier behind it.

### A run that costs more than estimated

It keeps its place, and its files' records correct the next estimate. A file
that hangs is ended by its budget, as now. Nothing more is needed.

### The CPU gate

Unchanged. Admission judges one moment. The gate handles what comes later:
an agent's build, a full run leaving its lighter tier, a wrong estimate.
`callboard tests` says what it holds for any run, not quick checks alone.

### Beside an older runner

- **An older quick check** starts at once and takes no place. A new run
  counts it as in progress and as filling the fast lane.
- **An older waiter** has no lane: it counts as slow. It counts as ahead of
  it every run before it in the one line. So a fast run never yields, by
  rule 3, to an older waiter that is behind it in that line: each would wait
  for the other. A seeded test like the one in `test/testqueue.test.ts`
  checks that some run may always start, over mixed queues.
- The log keeps `cost=` with the meaning it has now, a run's size, as older
  runners read it. New lines add `core-min=` and `lane=`.

### Where the queue's directory cannot be written

`npm test` hangs there without a word: with `$XDG_RUNTIME_DIR` read-only
under `bwrap`, `pidLock` spins on a file it can never make. A quick check
escapes it today only because it skips admission, and Codex's sandbox does
not let a session write there. Such a run will read the queue (locks can be
tried read-only), wait for its turn by its arrival and for room, and say that
it is not listed and that others cannot see it. This is the one case where a
run holds no place.

### What people see

- `callboard tests` and the console's pane list what runs, then the fast
  lane and the slow lane, each in order, with each run's cost, about how
  long, why it waits, and how many runs go before it. "Outside the queue"
  stays only for older runners' quick checks.
- **A waiting quick check says so at once**, in the same words as a full run,
  and each minute after. It holds a ticket, so Callboard already tells a
  session waiting on it from a stuck one: the session shows as waiting for a
  test run with the runs ahead of it, and is neither idle nor stale. A test
  will hold that for a quick check. `AGENTS.md` will say to start it in the
  background, as an agent's shell command may time out first.
- A run whose process is gone gives up its place as now: the lock goes with
  the process.

## Tests

Failing first, with fake times, loads, and clocks:

- Core: a run's cost and cores from records; the default; the line; the
  order, the bound, a full lane that does not hold the other; the seeded
  check that no mixed queue is stuck.
- Runner, on the fixture project and fake machine: two quick checks do not
  overlap; one waits for CPU; a cheap run starts beside one; a slow run goes
  once the bound is spent; `kill -9` frees a fast place; a read-only
  directory.
- `callboard tests`, the console's pane, and the waiting session.

`test/runner.test.ts` has a test that a quick check starts at once and leaves
no trace in admission. It says the opposite of the brief, and is replaced.

## Before and after

One mix, on main and on the branch, in turn, three times each: two full runs,
three quick checks, one of docs, and two of one file, at fixed offsets. The
files are stand-ins that use a tenth of the recorded CPU time, in a queue
directory of their own, with the real runner and gate. Real suites would
hold this machine for hours. The PR body gives both, with the replay.

## Scope

`test/admission.ts`, `test/run.ts`, `test/file-times.ts`, `src/testqueue.ts`,
`src/testqueuefiles.ts`, `src/core/testqueue.ts`, the console's pane, their
tests, `check-scope.json` if a read asks for it, and the text on the queue in
`AGENTS.md`, `docs/design-m1.md`, and `docs/guide/waiting.md`. The change
touches the runner, so it needs the full check.

## Deferred

- Letting a sandboxed session write the queue's directory, so its runs hold a
  place.

## Appendix: Skills Invoked

- `engineering-journal`: this entry.
