---
status: shipped
opened: 2026-12-06
updated: 2026-12-06
prs: [112]
beta_skills: [pr-guide]
---

# Make the coverage map's incomplete end-to-end files complete

A change to mapped code runs the end-to-end files whose coverage reached
a function it changes, plus every file the coverage map counts
incomplete. This effort makes those files complete by changing the fake
agent and two tests, and by fixing four bugs in the coverage preload.
What the map counts is unchanged. Callboard task `callboard.116`, the
developer's idea I184. Single-PR lifecycle: the branch
`coverage-map-complete` merges it, as PR #112.

## Goal

#101 (`2026-12-04-check-by-blast-radius.md`) sizes each check to what a
change can break. The map counts a test file incomplete when one of its
processes dies with work it began in the test body still unwritten, and
an incomplete file runs for every mapped change. In the map recorded for
main at 96b302b (by the full check of c18e495), 15 of the 38 end-to-end
files were incomplete. So a one-function change to most source files ran
at least those 15, whatever it touched.

## Decision Criteria

Written from the brief after the first diagnostic run (Evidence), before
any fix:

1. The full check's map counts fewer incomplete end-to-end files than 15,
   ideally none. A file that stays incomplete is named, with the reason.
2. For three sample one-function changes (in `src/engine.ts`,
   `src/close.ts`, and `src/core/`), the scope selects fewer end-to-end
   files than with main's map. An engine change still needs the full
   check, by its class.
3. What the map counts stays the same (`test/coverage.ts`'s rules,
   `check-scope.json`), except where a bug is fixed.
4. A full `callboard check` passes on the final commit.

## Scope

In scope: `test/fake-agent.ts`, the end-to-end tests whose bodies kill a
process mid-work, and bugs found in `test/coverage-preload.ts`. Out of
scope, per the brief: how the map classifies files (`check-scope.json`,
so `src/engine.ts` still always needs the full check), and how fast each
test runs.

## Evidence

A diagnostic outside the suite ran end-to-end files under the preload,
kept the coverage directory, and listed every process that left a marker
saying its work began in the body (the script it ran and its test file).
The first run, on e9e235b, covered the 15 files then incomplete. It was
measured once and all tests passed; 14 files came out incomplete that
time:

| Process killed mid-work | Markers | Files |
|---|---|---|
| fake agent, past its start-up | 59 | 12 |
| `callboard hook` in its start-up | 13 | 7 |
| fake agent in its start-up | 6 | 4 |
| `callboard watch` | 3 | 2 (`tick-lock`, `resources`) |

The fake agent ran each hook with `spawnSync`, so it spent much of its
life blocked on a hook whose own Node process was still starting. A
session end killed both: a kill-session by Callboard (park, restart, an
advisor shed, `close --force`) or by the test itself. The watchers were
killed by each test's last statement, `w.kill()`, often in mid-pass.

Once hooks were sent without blocking, the fake agent still died mid-work
in 13 of the 15 files. A temporary record of each dirty window's length
(not committed) showed why. Windows averaged 350 ms and reached 3 s while
the agent ran its turn's `git` and `callboard` commands with
`execFileSync`. With those also non-blocking, windows still averaged
200 ms, and their lengths matched the agent's timer periods (51, 201, and
1002 ms). That pointed to the preload's first bug (Design).

That diagnostic placed its coverage directory outside the run's `cb-run-*`
root. `testCoverage` in `src/lanes.ts` then passes no coverage into a lane,
so lane processes went unrecorded. The full check does record them, and
its first two runs failed the same four lane tests in `e2e-namespace`,
which led to the preload's other two bugs. Every later diagnostic run kept
the directory inside the root.

## Design and Implementation

The brief named two ways out: a fake agent that runs its hooks without
blocking, so it sits idle between them, or a session end that lets
in-flight hooks finish. The diagnostic showed that neither works alone.
An idle agent's hook still dies in its start-up when the hangup reaches
the pane's process group. A hook that is allowed to finish still leaves
the agent killed wherever it was in its turn. So the fake agent does
both, and also exits cleanly on hangup.

**Hooks and commands.** `sendHook` and `sh` spawn without blocking, and
detached in a session of their own, so tmux's hangup of the pane's process
group does not reach them. An event or command that has already started
finishes, as a real hook that got that far would. Hooks go one at a time
and in order, through a promise chain. Every caller that used to continue
after the blocking call now awaits it, so each marker, draw, and action
still follows the same hooks as before. Input is not read while the Stop
hook or the permission prompt's hooks are sent (`holdingInput`), nor
before SessionStart is sent. A key that arrives meanwhile is therefore
read at the same point as when a hook blocked. Once `/exit` starts the
shutdown, no more input is read, the rest of the same read included, nor
while an exit gate holds the shutdown: a blocking SessionEnd hook used to
end the agent before it read on. `<role>.hooks-held` now
polls only while a held event waits, not every 100 ms for the agent's
whole life. A test's cleanup waits for every process of its home
(`endProcessesOf`) before it removes the directory, so a detached hook
does not outlive its test. The wait finds those processes by the home in
`/proc/<pid>/environ`. A process in the middle of an exec briefly reads
as having no environment: a hook just started, or `bin/callboard`'s
shell becoming node. A scratch scan of 2,283 short-lived processes saw
this 1,123 times. So the wait ends only after three empty scans in a
row, and if the directory has come back after its removal, it ends the
writer and removes the directory again.

**Hangup.** On SIGHUP the agent exits through `exit`, so the preload
writes its final dump, marked done. A handler runs only after the
callback in progress ends, and #101 found what that can cost: a deferred
handler (then in the preload) let a restarted session's agent answer the
question its restart was meant to take away. So before each mark, hook,
command, draw, input chunk, and action, the agent checks `isatty(0)`,
which turns false the moment the terminal hangs up, and exits instead of
acting. This was checked in tmux: `isatty(0)` was false inside a callback
that was mid-work when kill-session came, and in the handler that ran
after it. In a lane the agent installs no handler (Lanes).

**The preload's bugs.** Four, all in `test/coverage-preload.ts`. None of
the fixes changes what the merger counts. A marker that says idle now
means what no marker meant, so `test/coverage.ts` reads it that way.

- *Late writes.* The preload scheduled its write with
  `setImmediate(flush).unref()`. Node does not wake the event loop for an
  unreferenced immediate, so the write waited for the next timer or
  input. Until then an idle process still read as mid-work: the fake
  agent for up to the watchdog's one-second tick. The immediate is now
  referenced. It runs in the loop's next turn and keeps no process alive
  past it. Afterwards the agent's dirty windows in `e2e-close` averaged
  2 ms, with a maximum of 12 ms over 352 windows (measured).
- *Names across lanes.* Dumps and markers were named `<pid>-<thread>`,
  but in a lane `process.pid` is the lane's own pid, and a process in
  another lane can have the same one. Each overwrote the other's dump
  and removed the other's marker: unsound, since a process could then
  count as idle. The names now carry a random token. A new test runs two
  processes in separate pid namespaces (`bwrap --unshare-pid`) and gets
  both dumps. On the old preload it fails.
- *Failed writes spin.* When a write or the marker's removal failed (the
  run's directory gone, or the marker removed by the other process of a
  colliding name), `dirty` stayed set and the next callback's `after`
  scheduled the flush again. With the unreferenced immediate, that loop
  burned CPU while the process lived but never kept it alive. Once the
  immediate was referenced, the loop never ended: a lane's `callboard
  hook` spun forever, so its fake agent waited forever, and four lane
  tests timed out in the full check. A failed write now stops the writes
  until exit, and the exit write still holds everything that ran. Before
  exit, a signal must leave the file incomplete, because what ran after
  the last good write is not on disk. That needs a marker that can always
  be set, and one in the directory could not be: the directory that
  refused the dump also refused the marker. So the marker is now made once,
  next to the first dump, and kept open. Each later state (idle, body, or
  teardown, with the home) is written in place through the descriptor, as
  one fixed-size write at offset 0 within a page, so a kill never leaves
  a torn state. A process killed while idle leaves its marker saying
  idle, which the merger and `markTeardown` read as no marker; a process
  that exits removes it. A failed write leaves the marker as it was, so
  work begun in the body still counts against the file even when
  teardown has begun since. Four new tests cover this:
  - The coverage directory is removed: the process still exits once its
    work is done. This fails on a referenced immediate with no stop on
    failure.
  - After a clean dump, writes by path start to fail. The test takes the
    dump's and the marker's temp paths with directories, which stops
    root too, where a chmod would not. The process then runs new code, so
    its next write is tried and fails, and the paths are freed. A
    process that exits writes a finished dump holding what it ran
    afterwards; one a signal ends leaves its file incomplete. A write
    is skipped when nothing new has run. The test's first version
    missed that: in one full check, its write never came while writes
    failed.
  - A dump write fails (its temp path is taken) while body work runs and
    teardown begins. The marker still says body, and the file is
    incomplete.
  - (Names across lanes, above.)

  The second and third fail on the preload of 7bbb89e, where the
  marker was a file in the directory.
- *Torn markers.* Markers were written in place by path, so a process
  killed during the write left an empty marker. An empty marker reads as
  work begun in the body, whenever it actually began. The marker is now
  made through a temp file and a rename, and its later states are single
  in-place writes (above).

**Watchers.** `e2e-tick-lock` (three tests) and `e2e-resources` (one)
ended their bodies by killing the watcher they had started. Those kills
are gone. The cleanup's `stopFirst` kills the watcher after the teardown
mark, and the mark waits for any pass in progress to be written.

**Lanes.** Ending a session that runs in a lane kills every process in
the lane's pid namespace at once: the hangup ends bwrap, and the lane's
process 1 goes with it. Two things in a lane can still be cut short
there. One is a `callboard hook` that has written its spool entry but not
yet exited, since Callboard can read the entry and end the session first.
The other is the fake agent itself. In a lane it is not the session
leader, so it learns of the hangup from its terminal, through a read
callback, before any signal arrives. In a lane the agent installs no
SIGHUP handler, since the handler would itself be a callback the
namespace kill cuts off; an idle agent killed at once has nothing
unwritten. Even so, `e2e-namespace` came out incomplete in five of the
six diagnostic runs after the fixes. Each time the cause was one lane
process: either a hook killed after its spool write or a fake agent
killed in its hangup callback. Fixing that means changing how a lane
session ends, which is outside this task (Deferred).

## Outcome

Shipped in PR #112 from `coverage-map-complete`; the reviewed code is
42cea8a. All four criteria are met.

1. The full `callboard check` of c3a9d9b passed on a clean tree in
   4m 55s (end-to-end tier 188 s). Its map covers 125 files, and **0 of
   38** end-to-end files are incomplete, down from 15 in main's map. In 6
   files a signal ended a process while idle, or after its teardown mark,
   and they count as complete. `e2e-namespace` happened to be complete in
   that run. As Lanes explains, it usually is not, so a map recorded later
   may list it as incomplete.

   The review's fixes changed the code, so later full checks recorded new
   maps:
   - 28b3089: 2 of 38 incomplete, `e2e-namespace` (Lanes) and
     `e2e-console`.
   - 791414c: 1 of 38, `e2e-namespace`. That run failed, but only on a
     flaw in a new unit test, which ba2f18b fixes.
   - ba2f18b: 1 of 38, `e2e-namespace`. The full check passed in
     8m 27s.
   - 42cea8a, the final code: 1 of 38, `e2e-namespace`, plus 6 files
     counted complete because a signal ended a process after everything
     it ran was written. The full check passed on a clean tree in
     6m 36s.

   `e2e-console` was complete in every other map and diagnostic run,
   including six runs of it alone after 28b3089: three alone and three
   beside 24 busy loops. In each of those, a signal ended the console and
   its worker threads while they were idle. The one time it went
   incomplete, a console process was probably still busy with work it
   began in the body when the teardown mark's 10 s wait ran out, on a
   loaded machine. A dump cut short leaves no record of why, so this is
   not confirmed.
2. The scope for the sample one-function changes, each a comment line
   added inside one function and measured with `scopeFor` against each
   map (measured):

   | Change | Main's map (c18e495) | c3a9d9b's map | Final map (42cea8a) |
   |---|---|---|---|
   | `src/engine.ts` `ingestHook` | full check (class) | full check (class) | full check (class) |
   | `src/close.ts` `clearDeadPane` | 15 end-to-end files | 1 (`park`) | 2 (`park`, `namespace`) |
   | `src/close.ts` `endSession` | 18 | 14 | 14 |
   | `src/core/attention.ts` `bySection` | 30 | 27 | 27 |

   An earlier version of this entry gave only c3a9d9b's column, which
   the final map replaces. `clearDeadPane` selects 2 there, not 1,
   because `e2e-namespace` is incomplete in that map and so runs for
   every mapped change.

   Over every source function that some end-to-end file ran, the median
   one-function change selected 16 end-to-end files with main's map and
   selects 3 with the final map, as with c3a9d9b's (derived from the
   maps). For the engine
   change the map alone would select 35 files; its class still decides.
3. `check-scope.json` and `test/coverage.ts`'s rules are unchanged.
   `test/coverage.ts` only learns to read an idle marker as no marker.
   The preload changes are the bug fixes above.
4. A full `callboard check` passed on 42cea8a, the final code, on a
   clean tree. The commit that closes this entry changes only this file.
   An independent reviewer (`codex-reviewer`) converged on 42cea8a at
   round 7.

### Validation

- `test/coverage.test.ts`: the earlier tests, now finding markers by their
  new names and reading an idle marker as none, plus the four regression
  tests above. Each fails on the preload it was written against. They
  pass inside `codex sandbox` too, except the namespace test, which skips
  there because bwrap cannot run.
- `test/fake-agent.test.ts` (new, unit tier): the fake agent, with its
  hooks dropped, reads no input after `/exit`, either in the same read or
  while an exit gate holds it. Both tests fail on the fake agent before
  this change. They feed its input through a FIFO, since a Node child in
  Codex's sandbox cannot read Node's pipe, which is a socket pair. Inside
  `codex sandbox`, both pass, and a pipe-fed version fails.
- The end-to-end files pass with the new fake agent. Before c3a9d9b, the
  full checks of 79100ca failed twice on the four lane tests in
  `e2e-namespace`, the spinning hook described above. The second of those
  runs also left one hook spool file in a removed test directory. The
  full check of a6545f2 did so again, which traced it to the cleanup's
  wait missing a hook mid-exec (Hooks and commands). The second run also
  once hit `e2e-cleanup`'s "server exited unexpectedly". That did not
  recur, and no cause was found.
- Diagnostic runs of all 38 files after the fixes left only
  `e2e-namespace` incomplete. The three `e2e-cleanup` failures in those
  runs come from its scratch default server's socket path, which was too
  long under the diagnostic's temp root; the real runner's root is short.

## Deferred or Reopen Items

- `e2e-namespace` stays incomplete in most runs, because a lane's session
  end kills its processes mid-work. Proposed to the developer as an idea:
  a lane session end that lets its processes finish, for example ending a
  laned session with `/exit` and a grace period, or a lane wrapper that
  signals its children and waits before its process 1 exits.
- `e2e-console` went incomplete once (Outcome). The cause is unknown,
  because the map does not say which process left a file incomplete.
  Proposed as an idea: record that process in the map. Reopen if the
  file goes incomplete again.
- I184 is done when PR #112 merges; the lead marks it.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: recomputing the body's table against the final map
  (42cea8a) before asking for approval caught that this entry's table,
  measured on c3a9d9b's map, gave 1 file for `clearDeadPane` where the
  final map gives 2. The body went out with 2, and Outcome now gives both.

## Appendix: Skills Invoked

The session's record was compacted during the review, so this list holds
the skills the remaining record shows.

- `engineering-journal`: this entry.
- `pr-guide` (beta): the body of PR #112.
