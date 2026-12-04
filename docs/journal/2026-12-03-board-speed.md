---
status: shipped
opened: 2026-12-03
updated: 2026-12-04
prs: [83]
beta_skills: [pr-guide]
---

# Read each review thread once, and not again until it changes

## Goal

Callboard task `callboard.88`. On 2026-12-03 the console's answer dialog
hung for minutes. The lead found the cause on a copy of the live database
(18 open tasks): `buildBoard(c, { client })` took about 7.5 s per call,
synchronously, and the console rebuilds the board whenever `PRAGMA
data_version` moves, which is every watcher pass. Its event loop was busy
most of the time, so `/api/action` waited.

About 90 % of a build was `spawnSync`. `readThread` (`src/core/thread.ts`)
ran `git review-feedback --all --peek`, which starts the bridge's bash
script and prints every round. One build took `taskSnapshot`
(`src/engine.ts`) for the same task from `attention`, `taskView`,
`idleTurns`, and twice from `sessionUses`' `endedOf`. The cost grew with
open tasks × callers × rounds per thread, so it got worse over time.

The brief asked for one read per thread per build or pass, no read while
nothing changed, reading round files directly when the bridge format allows
it, a measurement, and tests for each kind of invalidation.

## Decision Criteria

Written by the brief before the work:

1. A board build with nothing changed spawns no `git` for any task's
   thread. A changed thread costs one read.
2. A board build with nothing changed takes under 500 ms on a realistic
   database.
3. A new round, a new submission, a changed branch head, or a changed task
   row shows at once. The simulator's invariants still hold.

## Scope

In: `src/core/thread.ts` (how a thread, its counts, and read positions are
read), the `taskSnapshot` memo in `src/engine.ts`, and two cheap fixes the
profile showed next (`src/board.ts`, `src/close.ts`,
`src/adapters/tmux.ts`). Out: the rest of a build's spawns and its SQLite
time (see Deferred).

## Evidence

All timings below are measured with `buildBoard` for one client on
a `VACUUM INTO` copy of the live database (19 open tasks for that client,
threads of up to 21 rounds), in one process, four builds in a row, while
the machine's load average stood between 10.8 and 12.7 on 16 cores. Spawns
were counted by wrapping `child_process.execFileSync` and `spawnSync`
(`syncBuiltinESMExports`). The bench scripts were scratch files, not
committed.

| | build time | spawns per build | `review-feedback` | `rev-parse` |
| --- | --- | --- | --- | --- |
| main (`bacb8c3`) | 7.4 to 10.7 s | about 300 | 85 | 116 |
| this branch | 1.3 to 1.6 s | 97 | 0 | 14 (none for a thread) |

On main, 34 of the `rev-parse` calls and 28 of the thread reads came from
`endedOf` alone; `bridgeVersion` started `git rev-parse` on every
`taskSnapshot`.

On this branch, a CPU profile of three builds splits a build roughly into
760 ms of spawns (about 8 ms each on the loaded machine) and 600 ms of
JavaScript, half of that SQLite. The spawns that remain, per build:

- tmux `display-message`: 24, from `attachOf` per question item and from
  `leftoverSessions`' `sessionState`.
- `mergedInto` (`src/queue.ts`): 22 `rev-parse` and `merge-base` for the
  tasks an item waits on.
- `keepsJournal` (`src/followup.ts`): 14 `cat-file`, one per task's
  `docsCtx`.
- the repositories view: `worktree`, `status`, `branch`, `symbolic-ref`,
  and `remote` per repository (about 30).

`test/board-speed.test.ts` measures 8 tasks × 16 rounds in a temp home:
first build about 110 ms, unchanged build about 80 ms (no tmux, one
repository; measured by the test's diagnostic line).

## Design and Implementation

**Reading the store directly.** Formats 2 and 3 keep a thread as
`<common git dir>/review-feedback/threads/<slug>/NNN-<agent>-<short>.md`,
one file per round, and each agent's read position in
`cursors/<slug>/<agent>`. For those formats `readThread` lists the round
files (the bridge's glob, `[0-9][0-9][0-9]-*.md`), reads each, and parses
it with `parseRoundFile` after the same trailing-newline handling
`parseFeedback` applies to the bridge's printout, so hashes match the
rounds table. `readThreadCounts` and `readPosition` read the same files
and cursors. Any other format goes through the bridge's command as before
(`readThreadCommand`). One difference is deliberate: a body line that looks
like a round marker followed by a header splits a round in the bridge's
printout; a file has no markers, so the direct read keeps that round whole
(`test/thread.test.ts`).

A direct read can meet a round while the bridge writes it, which the
bridge's own printout never had to guard against. The bridge takes a
`.claim-NNN` file in the thread before it opens round NNN's file and drops
it once the file is written. A round whose number has a claim is left
out, and so is a file whose header does not close, or does not name the
round number, agent, and commit its file name does, a role, and the time
written (the header's last line). A claim stays live however old it is: a
writer that died after the header leaves a round that was never signed
(the bridge refuses an empty body), and the bridge's next writer takes the
next number. A file that cannot be read for any reason other than being
gone fails the read, as the bridge's command failed on it, so the watcher
puts the task in error for that pass instead of predicting from the
rounds before it. The same holds for a `VERSION` that is there but cannot
be read; only a missing one means no bridge. An agent's read position is
the highest round given at or below its cursor, so a round left out does
not shift it.

What is left out is decided by the listing (each claim is in the
signature, and so is each file's stamp), so a thread with an abandoned
round is kept like any other, and dropping the claim reads it again.
`readThreadCounts`, which `callboard submit` uses to record how many
rounds came before a submission, counts the same published rounds as
`readThread` does at ingest. Counting the files instead would put a
submission after a round signed between submit and ingest whenever an
abandoned round sat in the thread. The log names the rounds signed in
between by number, since an abandoned round leaves a gap in the numbers
but not in the count. For the same reason `mergedInto` places the latest
round by how many rounds were recorded, not by its number, when it
decides whether a submission came after it, and a handoff's `base_round`
is the highest round number signed when it was made (`lastRoundNumber`),
not the thread's length, since it is compared with the numbers of rounds
signed later to tell whether the recipient answered. A thread that cannot
be read when `callboard submit` counts counts as unknown (null), not
zero; every other thread keeps its count, and a submission whose own
thread was unknown is refused, to be sent again. A store whose threads
cannot be listed at all stops `callboard submit` with the reason, before
anything is sent, since no count is known and leaving it to ingest would
put a round signed in between before the submission.

A solo task has no review thread, and its snapshot reads no bridge, so
its key reads none either: whether the task has a worker is checked
first, and only a pair task's key reads the thread's signature. An
unreadable review store therefore stops pair tasks, as on main, and not
a solo task in the same repository.

**The common dir once per repository.** `commonDir(repo)` asks git once
for the repository at a path and keeps the answer while the path's
identity holds: its physical location, and the device and inode of the
nearest `.git` at or above it (with a gitfile's size and modification
time, since a rewrite keeps its inode). A symlink switched to another
repository, a repository replaced in place, or a linked worktree's gitfile
rewritten to name another repository is asked again. A directory that is
itself a git directory (a bare repository) counts too, checked at each
level after `.git` as git does. Finding that identity takes a `realpath`
and a few `stat` calls, no git. A path with no `.git` in
it or above it is answered without git: the advisor tasks' directories
under the Callboard home cost 6 spawns per build before this.

**A thread kept until a round file changes.** Each round file's stamp is
its inode, size, modification time, and change time (ns). A thread whose
file names and stamps match the last read is not read again; each caller
gets its own copy of each round, since `taskSnapshot` changes verdicts in
place. A file modified within the last 2 s is not trusted past the current
pass: a rewrite of the same size within one timestamp tick would keep its
stamp, as with git's racily clean index entries. That comparison uses real
time (a new `fileClockMs` in `src/clock.ts`), since no test clock moves a
file's mtime. Claims are part of the signature, so dropping one is a
change.

**One read per pass, even for a fresh thread.** A watcher pass (`tick`)
and a board build (`buildBoard`) each run inside `threadPass`, which
numbers the pass. Within it, a thread too fresh to keep is still read once
and shared by every caller: its key is its stamps plus the pass number,
so the next pass reads it again. A new file within the pass still shows,
since it changes the listing; only a same-size rewrite within one tick
waits for the next pass. A format read through the bridge's command is
read once per pass the same way. Both entry points are synchronous, so
no other work runs inside a pass. Before this, a build just after a round
was written read that thread once per caller (51 file reads for a
17-round thread, found in review).

**One snapshot per change, not per caller.** `taskSnapshot` keeps each
connection's last snapshot of each task with a key: `PRAGMA data_version`
(another connection committed: the watcher, from the console's view),
`total_changes()` (this connection wrote), the task row as the caller
passed it, and the thread's signature (store, format, file stamps). The
snapshot reads nothing else, and prediction does not read the clock. While
the key holds, callers get a copy of the kept snapshot; this covers a
build's five callers and a watcher pass's. Taking a snapshot can write (a
docs check stores its result), so a snapshot is kept only when the key
after taking it equals the key before; otherwise the next caller takes it
again. A thread too fresh to keep gives a key for the current pass only,
and outside a pass none, so nothing is kept past it. The one other
outside input is a docs task's skills check, which reads Codex rollouts
while a check fails and its evidence has not settled; each such recheck
stores its result (`INSERT OR REPLACE` in `store`, `src/docs.ts`), so a
snapshot that depends on one is never kept.

The brief listed the branch head as an input to invalidate on. No part of
`taskSnapshot` reads the branch head, so it is not in the key; the parts
of the board that read heads (`mergedInto`, the worktree view) are not
cached. `test/board-speed.test.ts` moves only refs on a warm board: main
taking a task's work makes the task waiting for it [ready], and the
task's branch moving past main takes that back, with no thread read
again.

**Cheap fixes beside it.** `worktreeViews` resolved every participant's
worktree with `realpathSync` once per listed worktree; it now resolves each
once (about 200 ms per build in the profile). `attachOf` and
`sessionState` read no screen, so they ask tmux only for the session's
identity and liveness (`TmuxAdapter.status`, one call instead of two;
`SimRuntime` and the test stubs answer it too).

## Outcome

Shipped on branch `board-speed`, which merges it, in PR #83, on
criteria 1 and 3; criterion 2 is not met (below). The review converged at
round 11 (codex-reviewer) on `801f65d`; rounds 1, 3, 5, 7, and 9 raised
findings, and the Design section above records what each changed. Main
then took #77 (the tick lock, `a2f39c2`), which conflicted in
`src/board.ts`'s imports only; the merge (`bdce659`) keeps both, and its
catch-up converged at round 12. On the merge, `npm run check:quick` with
`e2e-console`, `e2e-tick-lock`, `e2e-resources`, `e2e-agents`,
`e2e-ideas`, and `e2e-submit` passed (typecheck, 51 unit files).

Against the criteria:

1. Met. `test/board-speed.test.ts` asserts that a build reads each round
   file once whatever the number of callers, that an unchanged build reads
   none and starts no git for a thread, and that a new round re-reads that
   thread alone, once per build or watcher pass while its file is fresh
   and not at all once it settles. A format read through the command costs
   one command per thread per build or pass. On the live copy,
   `review-feedback` spawns went from 85 to 0.
2. Not met on the loaded machine: 1.3 to 1.6 s, down from 7.4 to 10.7 s.
   The remaining time is the spawns and SQLite listed in Evidence, none of
   them thread reads, and it grows with tasks and sessions, not rounds.
3. Tested in `test/board-speed.test.ts` (a new round, a new submission,
   a verdict and a question committed by another connection, a task row
   passed with another cap, a moved branch head, a handoff after an
   abandoned round answered only by a later one, a solo task beside an
   unreadable store), `test/e2e-submit.test.ts`
   (a round signed between submit and ingest past an abandoned one, and
   past an unreadable thread on another branch; a submission refused when
   its own thread cannot be read, and not sent when the store cannot be
   listed), `test/queue.test.ts` (a merge decided
   past a gap in the round numbers), and `test/thread.test.ts` (a
   same-size rewrite with its mtime put back, a format read through the
   command, a round still being written, a round abandoned under its claim
   and the thread kept with it, a read position with the next round
   claimed, an unreadable round file, `VERSION`, or other thread when
   counting, a path whose repository changes, and a bare repository).
   Simulator: `npm run sim -- --seeds 200` closed 194 seeds and left one
   converged and four stalled. It failed seed 148 on the `memory`
   invariant (the memory-maker changed a note in the developer's own
   words on an advisor's inference). That seed fails the same way on main
   (`bacb8c3`), as do the four stalls, so none is this change's. The
   failure is proposed as an idea, and its shrunk regression is not
   committed here. Both 200-seed runs, on main and here, report the same
   session stuck in seed 88, from the simulator's injected
   `sim:stuck-working` event; run alone, seed 88 reports none on either.
   The same results held after review rounds 1 and 3. `npm run sim:core`
   passes. Single seeds run in about half the time they take on main
   (seed 88: 6.8 s against 13.4 s).

## Deferred or Reopen Items

- The rest of the 500 ms target: the per-build spawns in Evidence could
  share one look per build (one `tmux list-panes -a` for every session's
  liveness, one ref read per repository for `mergedInto` and
  `keepsJournal`), and the SQLite time is mostly per-item queries in
  `agentsView` and `attention`.
- Building the board off the console's event loop would keep
  `/api/action` responsive however long a build takes.

Both are proposed as one idea from `callboard.88`.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — "A material limitation belongs in the opening when
  omitting it would make the promised result misleading": the body for
  PR #83 put the missed 500 ms target in its second paragraph, beside
  the measured times, rather than in Validation.
- **Friction** — the developer prefers PR bodies under about 400 words;
  the skill imposes no word count and asks to keep reasons, numbers, and
  gaps. The body came to 480 words, with the detail left to this entry,
  and went to the developer at that length.

## Appendix: Skills Invoked

The record below was kept across compacted sessions; it lists the skills
known to have been invoked.

- `engineering-journal` — this entry, opened and closed.
- `review-exchange` — answering review rounds 1 to 9.
- `pr-guide` (beta) — the body of PR #83.
