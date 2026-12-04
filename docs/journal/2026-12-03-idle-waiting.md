---
status: shipped
opened: 2026-12-03
updated: 2026-12-04
prs: [81]
beta_skills: [pr-guide]
---

# A session waiting on live work is waiting, not an idle turn

Callboard task `callboard.97`. Single-PR lifecycle: this entry opened with
the implementation and closes in PR #81.

## Goal

Attention lists only what may need the developer. A session idle on its
turn because it waits on background work that still makes progress, or on
its place in the test queue, shows as waiting, not among the developer's
idle turns.

On 2026-12-03 the developer saw four idle-turn items in attention, all
authors waiting for `npm run check` in the test queue (one for over an
hour), and asked whether that was intended; on the lead's suggestion they
queued this change.

## Decision Criteria

Written at the start of the work, from the brief:

1. A session idle on its turn past `idle-after`, waiting on a command that
   uses CPU time, is not in the developer's idle turns, and shows as
   waiting in status, on the console (dimmed, with what it waits on and
   how long), and in the delegate's list when its task is delegated.
2. It is listed again when the work ends and the session does not go on,
   when the work makes no progress for longer than `idle-after` (a command
   with no CPU time; in-harness work as before), or when it has waited
   longer than `waiting-after` (default 120 minutes).
3. A run in the test queue is recognized, with the runs ahead of it:
   "waiting for a test run: 3 runs ahead, 42m 05s so far".

## Scope

In: the idle-turn rule and its texts (status, attention, `callboard
delegated`, the console's attention and delegated views and task glyph),
the watcher's CPU sampling, the test-queue reader, `config set
waiting-after`, the design note, the console help.

Out: the `[stopped]` item's timing (it still waits while work makes
progress, and now also gives way when a command stops using CPU time);
notifications (they push idle turns, which now leave waiting sessions
out by construction).

## Evidence

- `src/background.ts` before this change: a command in the session's
  process tree always held the session back as "may not be stuck", and
  the idle item stayed listed; only in-harness work could go stale.
- `test/admission.ts`: a waiting run holds
  `callboard-test-wait-<pid>.ticket`, locked by `flock -n -E 75 <ticket>
  -c 'echo held; exec cat'`, a process in the runner's tree whose
  arguments name the ticket.
- `src/core/lanes.ts`: a lane runs with `--unshare-pid` and its own
  `/tmp`, so a laned session's queue and the pids in its tickets are the
  lane's own.

## Design and Implementation

- **Progress of a command.** A view cannot tell progress from one reading
  of `/proc`, and the console opens the database read-only, so the watcher
  samples: each pass, `trackBackground` reads the CPU time of every
  command an idle session waits on (the command and everything under it,
  `utime + stime + cutime + cstime`) into `background_cpu`, keyed by pid
  and start time, with when it last moved. Views read it; a command not
  yet sampled counts as making progress. Rows go when the command ends or
  the session is no longer idle.
- **The test queue** (`src/testqueue.ts`). Under the command, the process
  whose arguments name a ticket is the queue's `flock`. The ticket and its
  directory are read through that process's `/proc/<pid>/root`, so a
  lane's queue reads right. The runs ahead are counted by the runner's own
  code, now in `src/testqueue.ts` and used by `test/admission.ts`: the
  waiters (`waitersIn`) and runs in progress (`runsIn`), each counted
  while its flock is held, with an older runner's held slot lock as a run
  unless it names one of those runs; and `queue()`, under which a
  unit-only run passes runs held by the end-to-end limit. Round 1 found
  the first revision judged a runner's liveness by its pid and left the
  slot locks out, so its count could differ from the runner's; sharing
  the code removes that class of difference. What differs is how a held
  lock is seen: the runner tries it (`flockHeld`), under its admission
  lock, where registration happens too; Callboard reads `/proc/locks`
  (`heldInProcLocks`). Round 3 found that a view trying locks outside the
  admission lock could take a new ticket's lock before its runner did,
  failing that registration into the runner's fallback lock, which normal
  admission does not see. Round 3 also found that a held ticket of JSON
  `null` threw in `parseTicket` (and a run file of `null` in the run
  reader, which main already had); both now skip it, or count the run as
  one of unknown kind. Round 5 found that a command naming a ticket it
  did not hold (`tail -f` on a leftover ticket) read as a place in line:
  the ticket now counts only while `/proc/locks` names a process of the
  command's tree as its lock's holder.
- **Waiting.** `quietTurns` (`src/view.ts`) splits quiet turns into idle
  items and waiting sessions: idle on its turn, with background work that
  is not stale, for no longer than `waiting-after`. A waiting session is
  waiting from the moment it goes idle on its turn, not only after
  `idle-after`. It shows as a `Waiting` line in `status`; in `attention`
  last, unnumbered, under a new heading, "Waiting on work they started"
  (`src/core/attention.ts`; no item kind maps to it); in `callboard
  delegated` under each delegate whose delegation covers the task; on the
  console as dimmed panes under that heading, in the delegated view for
  delegated tasks, with the task state `waiting` (`◔`, dim) and a count in
  the status bar. The attention tab's count leaves them out.
- **One piece of work, two records.** A task or monitor the harness
  records whose command the process tree shows counts once, as the
  command, and its progress is the later of its CPU time and its last
  event (round 1: the first revision dropped the event, so an I/O-bound
  monitor that had just reported could read as stale).
- **Listed again.** Past `waiting-after` it is listed even when
  `idle-after` is longer (round 1: the first revision waited for
  `idle-after` too). A stale command or in-harness work: "That work may be
  hung". Past `waiting-after` with work still moving: "the session has
  waited on it longer than 120 min, so look whether it should still be
  waiting". Work that ended: the session has been idle on its turn since
  before, so it is past `idle-after` at once, or `[stopped]` takes it.
- `CALLBOARD_PROC` points the process table at a fake `/proc`, like the
  other `CALLBOARD_*` figures in `src/resources.ts`, so tests of status
  and attention text read the fake.

## Outcome

Shipped in PR #81, which merges branch `idle-waiting` with this entry. The
implementation ends at d558663. The review converged at round 9 on that
commit, after the reviewer's full `npm run check` passed there: typecheck,
558 unit tests, 199 end-to-end tests, and the leftovers check. Each
decision criterion holds:

1. A session waiting on a command that uses CPU time is waiting, not an
   idle turn: shown in `status`, `attention`, `callboard delegated`, and
   the console.
2. It is listed again when the work ends, when the work makes no progress
   for longer than `idle-after`, or when it has waited past
   `waiting-after` (default 120 minutes).
3. A run in the test queue reads "waiting for a test run: N runs ahead,
   … so far", counted by the runner's own code.

The review found issues in rounds 1, 3, 5, and 7. Each was fixed on the
branch: see Design and Implementation, and the list below. The tests:

- `test/waiting.test.ts`: waiting on a command that makes progress (status,
  attention, `callboard delegated`); listed past `waiting-after`, and the
  setting moves the limit; a command with no CPU time for longer than
  `idle-after` is listed and waits again once it moves; ended work is
  listed and its row forgotten; a command not yet sampled counts as
  making progress; the queue, with runs ahead (tickets and runs held by
  real flocks), a dead runner's ticket skipped, a unit run passing runs
  the end-to-end limit holds, and the run once admitted; the same count
  as the runner's own with an older runner's slot and with a run that
  holds both its lock and a slot; `waiting-after` shorter than
  `idle-after`; a monitor counted once with its latest event. Round 7
  found that the fixture's `flock <file> sleep 600` left the `sleep`
  holding the lock after cleanup signalled `flock`: the fixture now holds
  each lock in one process (`flock --no-fork`) and waits for it to exit,
  and a test checks that the lock is free once the test that held it
  ends.
- `test/console-page.test.ts`: the waiting panes, last and dimmed under
  their heading, in the delegated view for a delegated task, and the
  task glyph.
- `test/e2e-agents.test.ts` now asserts the new behavior end to end: a
  session waiting on a `while … sleep` loop is waiting, then, since the
  loop uses next to no CPU time, listed once it has gone past `idle-after`
  without progress the watcher saw.
- Live, read-only: `queuePlace` on this machine's `/proc`, with this
  session's own `npm run check` queued, read 2 runs ahead, matching the
  tickets on disk; the runner's own line still said 4, as it repeats a
  line whose only change is a number once a minute.

## Derived Documents

- `docs/design-m1.md`: Idle turns ("Waiting, not idle"), and Agents
  ("Progress and the test queue").

## Deferred or Reopen Items

- A test run waits in the queue polling the machine, so it always uses
  some CPU time: only `waiting-after` bounds its wait. If a stuck queue
  turns out to be common, the queue's own log could tell a queue that
  admits nobody.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: its default to open with the concrete change held. The
  body for PR #81 opens with the queued author's before and after. It
  gives the three ways back to idle with the `waiting-after` setting,
  then the two design decisions and where to look. The advisor's
  suggested opening fit that order without changes.

## Appendix: Skills Invoked

The session's context was compacted partway through, so this roster lists
the skills the record still shows.

- `engineering-journal`: this entry.
- `review-exchange`: the review rounds on `idle-waiting`.
- `pr-guide` (beta): the body of PR #81.
