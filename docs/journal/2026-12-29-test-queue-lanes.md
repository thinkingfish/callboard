---
status: shipped
opened: 2026-12-29
updated: 2026-12-30
prs: [213]
---

# Admit test runs by estimated cost, in a fast and a slow lane

Callboard task `callboard.241`, branch `quick-queue`. Single-PR lifecycle.

## Goal

The developer, 2026-12-29: quick checks should not run in parallel. They
queue, under the full runs' policy: start when there is room. "Quick check
goes first. We should weigh tests based on estimated cost, and have a QoS
style slow/fast split when tasks are admitted."

## Decision criteria

Written before the work.

1. No run starts outside the queue, and no two quick checks that cost more
   than 2 core-minutes run at once, whatever room there is, whichever lanes
   they are in, and whether or not one runs in a sandbox. Older runners'
   quick checks, which nothing can hold, are the exception.
2. A quick check, once started, takes about the time it takes alone. Refuted
   if, in the measured mix below, its median running time is more than 1.25
   times that.
3. Full runs do no worse. Refuted if, in the same mix, their median time
   from asking to ending grows by more than 10%.
4. A slow run that may start is passed by at most twice the line's cost of
   fast runs, 60 core-minutes now, as a unit test of the order shows for a
   steady stream of them.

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
| Few files, waiting, median / p90 | 1.8 / 12.7 | 1.8 / 10.9 | 1.2 / 8.1 | 1.2 / 8.1 |
| Full run, waiting, median / p90 | 1.5 / 15.1 | 4.1 / 15.8 | 4.1 / 15.8 | 4.1 / 15.8 |
| Full run, asking to ending, median / p90 | 13.0 / 24.6 | 13.6 / 25.3 | 13.6 / 25.3 | 13.6 / 25.3 |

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
- **One substantial quick run at a time.** A run is substantial when it costs
  more than 2 core-minutes. At most one run that is substantial, and is in
  the fast lane or is a quick check in either lane, goes at once: it holds
  the *quick place*. The line decides only who goes first, so a line that
  missing records put too high, or a quick check that its end-to-end files
  send to the slow lane, lets no second one in.
- **Cheap runs**, of 2 core-minutes or less, need only room. A quick check
  of docs costs 0.4, and 48 of the 56 runs of a few files cost 2 or less. So
  a run of one file goes beside a quick check, or beside others like it.
- **The slow lane keeps its limit**: at most `CALLBOARD_TEST_E2E_RUNS` slow
  runs with end-to-end files at once. A fast run's end-to-end files do not
  count, as a quick check's do not today.

The quick place is a lock, `callboard-test-quick-place.lock`, taken under the
admission lock and held while the run goes, so the kernel frees it when the
run dies. Every new runner makes the file if it is missing, and none removes
it: a lock is on the file, not on its name.

### Who goes next

There is still one line, by arrival, with moves by `callboard tests first`
(`inOrder`). Each lane is that line, less the other lane's runs.

1. A lane's first run is held while its lane's limit, or the quick place,
   holds it. It then does not hold the other lane.
   Nor does a fast run that the quick place holds hold the cheap ones behind
   it in its lane, which need only room.
2. The first fast run goes next, unless rule 3 applies.
3. **The bound: fast runs may pass a slow run that its lane would let go
   until they add up to twice the line, 60 core-minutes.** What counts is the
   sum with the next one: after two passes of 22, a third would make it 66, so
   the slow run goes first. Then no fast run starts until the slow one has.
   The count starts again when a slow run starts, or when none waits. While
   it is zero one fast run may always pass, so one that costs more than a
   smaller checkout's bound is not held for good.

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
  counts it as in progress and as holding the quick place.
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
escapes it today only because it skips admission.

Codex's sandbox is such a place. Tried there (0.179.0, `workspace-write`), a
process could make no file in a directory beside the queue's, but could take
the lock of a file already there. A process outside saw that lock held, and
it was free once the sandboxed one ended; one held outside was refused to the
sandboxed one. So both kinds of run share the admission lock and the quick
place:

- An **unlisted run**, one that cannot write there, takes the admission lock,
  reads the queue, and waits for its turn by its arrival and for room as any
  other. **Whatever it costs, it takes the quick place**, under the admission
  lock. So two of them never go together, nor one beside a listed run that
  needs the place, whichever comes first.
- It fails at once, saying why and what to do, where it cannot take part: when
  either lock's file is missing (any test run outside the sandbox makes
  them), or when it is a slow run (run it outside).
- It leaves no ticket. It says so, and that later runs may go before it.
  Nothing bounds that; the deferred item below would.
- It reads the bound's count and yields by it, but cannot write it. So the
  first listed slow run charges it: at a check that finds the place held by a
  process that is no listed run, it adds one line's cost, once for each
  holder. It does so whenever its lane's limit would let it go, **whether or
  not it needs the quick place itself**: the holder's own hold on the place,
  and the CPU it uses, are no reason to leave it uncounted. A slow quick
  check would otherwise never be passed by the rule's count, and a stream of
  sandboxed checks could take the place ahead of it for ever. After two such
  holders the next unlisted run yields, and the slow run takes the place. A
  holder that comes and goes between two checks, 10 s apart, goes uncounted.
- `callboard tests` and the other runs show the held place as a run in
  progress, "in a sandbox, not listed".

### What people see

- `callboard tests` and the console's pane list what runs, then the fast
  lane and the slow lane, each in order, with each run's cost, about how
  long, why it waits, and how many runs go before it. "Outside the queue"
  stays only for older runners' quick checks.
- **A waiting quick check says so at once**, in the same words as a full run,
  and each minute after. It holds a ticket, so Callboard already tells a
  session waiting on it from a stuck one: the session shows as waiting for a
  test run with the runs ahead of it, and is neither idle nor stale. A test
  holds that for a quick check. `AGENTS.md` says to start it in the
  background, as an agent's shell command may time out first.
- A run whose process is gone gives up its place as now: the lock goes with
  the process.

## Tests

Failing first, with fake times, loads, and clocks:

- Core: a run's cost and cores from records; the default; the line; the
  order, the bound, a full lane that does not hold the other; the seeded
  check that no mixed queue is stuck.
- Core, from review round 1: two whole-tier quick checks with spare CPU, once
  with no end-to-end file on record (a line of 54.6, which both would fit
  under) and once with one of them in the slow lane by 14 end-to-end files:
  the second waits. After passes of 22 and 22, a third yields to the slow run.
- Runner, on the fixture project and fake machine: two quick checks do not
  overlap; one waits for CPU; a cheap run starts beside one; a slow run goes
  once the bound is spent; `kill -9` frees the quick place.
- Runner, with a read-only directory (under `bwrap`, as other tests here):
  two unlisted quick checks started together, and an unlisted and a listed
  one in either order, never overlap; a missing lock file fails at once and
  says what to do.
- Core and runner, from review round 3: a slow quick check waits first in its
  lane, with room and its lane's limit clear, while unlisted runs take the
  place one after another. Each holder is charged once, however many checks
  see it; the third yields, and the slow quick check starts.
- `callboard tests`, the console's pane, and the waiting session.

`test/runner.test.ts` had a test that a quick check starts at once and leaves
no trace in admission. It said the opposite of the brief, and is replaced.

### Failing first

Before the change, all nine tests of `test/runner-lanes.test.ts` failed for
the behavior they name: the second quick check did not wait, a one-file run
was logged with no lane, a full run was never held behind quick checks, and a
run with a read-only directory hung. Of the fourteen in
`test/testlanes.test.ts`, run against stubs that kept the order of arrival,
thirteen failed; the other guards that no mixed queue is stuck.

## Implementation

As designed. What the design left open:

- `src/core/testqueue.ts` holds the rules, with no I/O: `estimate`, `lineOf`,
  `laneOf`, `needsPlace`, `turnOf`, and the count's `chargeStart` and
  `chargeHolder`. The runner, `callboard tests`, and the watcher all call
  `turnOf`, so they count alike.
- **When its files start, a run writes the time into its lock file**, in
  place, as the lock is on the file.
- **Whether the directory can be written is found by writing a file.** The
  file's mode does not show what a sandbox refuses.
- **The process that holds the quick place writes its pid in the file.** A
  listed run lets go of its run lock and the place one after the other; the
  pid tells such a run, just ending, from one in a sandbox.
- Where the holder cannot be named, as `/proc/locks` hides those of another
  pid namespace, it is charged once until the place is seen free.

- **CI waits in no queue.** Each of its six jobs (#206) has a machine to
  itself, and a run always starts when no other is in progress. A test holds
  that for a part with no records on a busy machine.

- **Cheap runs go ahead of quick checks the quick place holds.** The first
  build kept each lane strictly in order, so a quick check of docs waited
  behind a quick check that could not start, though the plan says it needs
  only room. The measurement below showed it: 4 seconds of work waited 46, at the median.

## Outcome

- Criterion 1 holds, by `test/testlanes.test.ts`, `test/runner-lanes.test.ts`,
  and `test/runner-sandbox.test.ts`.
- Criterion 4 holds, by a steady stream of quick checks in
  `test/testlanes.test.ts`.
- Criteria 2 and 3 are open: see below.

## Before and after

**Criteria 2 and 3 are not measured on a quiet machine.** The comparison was
stopped on 2026-12-30, unfinished, as it took CPU from other tasks' checks.

One mix, on the runner before (`aa5c383`) and after, in turn: two full runs,
three quick checks, one of docs, and two of one file, at fixed offsets. The
files are stand-ins that use a tenth of the recorded CPU time, in a queue
directory of their own, with the real gate. The runner's own times (its
checks, the 20 s) and its fixed costs were scaled by ten too.

Seconds, median, at a load of 7 to 14 on 16 cores. "After" is `f63f169`,
before cheap runs went ahead of held quick checks:

| | Rounds | Before: running / asking to ending | After: running / asking to ending |
| --- | --- | --- | --- |
| Quick check, alone | 2 | 32 / 32 | 34 / 34 |
| Quick check, in the mix | 2 | 77 / 77 | 41 / 85 |
| Full run, in the mix | 2 | 92 / 124 | 74 / 106 |
| Quick check of docs | 2 | 4 / 4 | 4 / 50 |
| One file | 2 | 2 / 32 | 1 / 37 |

A quick check ran in 1.2 times its time alone, against 2.4 before, and full
runs did no worse. Two rounds with other work beside them settle neither
criterion.

One more round each, with `e16e470` as "after", while other tasks' checks
kept the machine full: a load of 18 before and 24 after.

| | Before: asking to ending | After: asking to ending |
| --- | --- | --- |
| Quick check, alone | 103 | 136 |
| Quick check, in the mix | 83 | 570 |
| Full run, in the mix | 179 | 512 |
| Quick check of docs | 5 | 284 |
| One file | 45 | 220 |

The loads differ, so this is no comparison of the two. It does show the
cost of the rule asked for, to start when there is room: **on a machine that
other work keeps full, quick checks now wait**, where they used to start at
once and slow the rest. A run of one file waited its turn and for room before
too, 42 of its 45 seconds here. How much of its longer wait after comes from
the new rules, and how much from the load, these rounds do not say.

## Scope

`test/admission.ts`, `test/run.ts`, `test/file-times.ts`, `src/testqueue.ts`,
`src/testqueuefiles.ts`, `src/core/testqueue.ts`, the console's pane, their
tests, `check-scope.json` if a read asks for it, and the text on the queue in
`AGENTS.md`, `docs/design-m1.md`, and `docs/guide/waiting.md`. The change
touches the runner, so CI's full check covers it, and local runs are the quick
check and the end-to-end files the change affects.

## Deferred

- Letting a sandboxed session write the queue's directory, so its runs are
  listed and hold a place in line. It changes what a sandbox may write, which
  is the developer's to decide.
- Runs with a queue directory of their own (`XDG_RUNTIME_DIR` set to another)
  are seen by no other run and by no `callboard tests`, and use the same CPU.
  The comparison above was such a set. Its CPU use held other runs back as any
  other work does, but nothing named it.

## Review

Round 1 found that the lanes' limits, being estimates, let two whole-tier
quick checks go at once, and that sandboxed runs excluded nobody. The first
plan gave the fast lane a capacity of one line, and let a sandboxed run only
read the queue. The quick place replaces both.

Round 3 found that a slow quick check, which needs the place itself, never
counted a sandboxed run that held it. It now does.

Round 6, on the implementation, found two. A request to move a task's next
run moved every sandboxed run of the task, as none could remove it: it now
waits for the next listed run. And what had passed a slow run that was
stopped counted against the next one, when nobody looked at the queue in
between: a slow run that joins a line with no other now starts the count
again. Each has a test that failed first, in
`test/runner-lanes.test.ts` or `test/runner-sandbox.test.ts`.

CI then failed one test on `7955295`, and it was a fault of the queue. A run
that ends gives up its run lock and the quick place one after the other. A
waiter that looked in between found the place held, but by the time it asked
who held it the place was free, so it took the run for a sandboxed one and
charged a whole line. The slow lane's first run then went a pass early. On two
cores the test failed 1 time in 6. A test now forces that moment, with a
`flock` that lets go late, and fails every time on `7955295`.

Three changes follow. A holder nobody can name is looked for again. A listed
run whose run lock is gone no longer counts as holding the place, or a full
run with room could go ahead of the quick check that is next. And only `flock`
holds a lock, not the command it runs (`flock -o`), so a lock goes with the
process that `/proc/locks` names.

The review found another way to the same wrong charge: a run that only looked
at the free place held its lock for that moment, with a pid of its own, and
another run took it for a sandboxed holder. Looks now try for a shared lock,
which a holder refuses and another look does not, and `/proc/locks` lines for
shared locks name no holder.

## Appendix: Skills Invoked

- `engineering-journal`: this entry.
- `superpowers:test-driven-development`: the tests above that failed first.
- `superpowers:receiving-code-review`, `review-exchange`: the review rounds.
