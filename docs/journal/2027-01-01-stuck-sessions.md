---
status: shipped
opened: 2027-01-01
updated: 2027-01-01
prs: [249]
---

# Record how sessions end, and say when one is stuck

Callboard task `callboard.276`, branch `stuck-sessions`, which merges it. Five
ideas: I541, I494, I401, I400, and I533. Each was reproduced on `113b91d` (main)
before its fix. None was fixed there already.

## Goal

Callboard knows when a session's turn is over, keeps the record of how a session
ended, and tells the developer when a memory-maker cannot go on.

## Why the memory-maker of launch L1540 counted as working (I541)

Codex never ran its notify program, because Linux refused to start it.

- The rollout has `task_complete` at 05:31:26.750 UTC on 2026-12-31. Callboard
  stored no event for it: L1540 has the two notifies of its first turn and the
  delivery of batch H3585, and no refused signal.
- Codex passes the notify its payload as one command-line argument, and the
  payload holds every user message of the thread. H3585, with the memory and 114
  proposals (P285 to P398), is 161,087 bytes as JSON. Linux starts no program with
  an argument of 131,072 bytes or more (measured here: 131,071 bytes start,
  131,072 give "Argument list too long").
- The next session, L1643, had a batch of 112,209 bytes, and its notify came.

Codex's own log for that time is gone, so its error was not seen. The sizes and
the limit are measured; that the refused start is the cause is inferred from
them.

**Who else has this gap.** Any Codex session, whatever its role. An author's or
a reviewer's messages add up over a long thread, and once they pass the limit, no
later turn end is reported. Claude Code gives its hooks their payload on standard
input, which has no such limit. An agy session without hooks is read from its
transcript already.

## What changed

- **A Codex turn end comes from the rollout when no notify did (I541).** The
  watcher already reads the rollout. It now keeps when the last turn ended, and a
  minute after that, with no notify, stores the event the notify would have
  given. The prompts are judged from the rollout too, so what the developer typed
  in such a turn still holds delivery. For L1540 and L1643 the hashes of the
  rollout's messages equal those Callboard had stored from the notifies.
  Review found two ways this could type over the developer: a newer turn that the
  half-minute read had not seen, and a rollout that could not be read, which
  counted as one where nobody typed. Callboard now reads the rollout again at that
  moment, and leaves the turn end for a later pass unless it is still the last one
  there.
- **An unreported turn keeps Callboard from typing until it is judged.** The
  developer can type into an idle Codex session and interrupt that turn. Its last
  reported turn still reads as idle. On main, such a turn was never noticed, and
  Callboard could type there at any time. The last check before typing now
  reads the rollout, and waits while it has a turn end that is not stored yet.
  The advisor found this. Review added two cases: a session whose rollout usage has
  not read yet, which is now looked up, and a rollout that can no longer be read,
  where the turn end usage read before still counts. If that file never comes back,
  the developer's `callboard release` opens the session.
- **An interrupted Codex turn is over too.** Its rollout says `turn_aborted`. As
  with Claude Code, whose idle notification comes a minute after an interrupt,
  Callboard may then type into the session if its input box is empty.
- **One notice for a stuck memory-maker (I494, I541).** The item on waiting
  proposals now also covers a permission prompt, at once, and one turn that has run
  for over two hours, once the oldest proposal has waited that long too. It names
  the session to look at, and `callboard advisor restart`. The prompt comes before a
  batch with no receipt, which review found hid it. `advisor status` says the same,
  and names a long turn as soon as any proposal waits.
- **`workspace rename` names `callboard advisor restart`** beside the advice to
  wait.
- **Typing after a close's `/exit` holds once the task is reopened (I401).** The
  prompt is marked while the task is closed and judged at the reopen. Callboard
  cannot tell it from that `/exit`, if a harness reports it as a prompt. Such a
  session is held as well, until the developer releases it. A message from another
  Claude session, known for one only after it was marked, loses the mark.
- **A second close leaves an ended session's record as it is (I400).**
- **I533 was the simulator's fault.** Its author commits a fix for an advisor's
  point without telling the simulator's record of worktrees. The record kept the
  older, published commit, while Callboard rightly kept a worktree whose commit
  was nowhere else. The simulator now records that commit.

`test/sim/known.ts` lists no known failure any more, and both scenarios run as
plain tests.

## Left as it is

- A Codex session already stuck when Callboard is upgraded is not recovered until
  its next turn. Reading every rollout from the start again would recover it, at
  the cost of a second backfill of all usage.
- A notify that comes more than a minute late is stored as a second turn end. It
  carries no prompt twice.

## Evidence

- **Failing first.** Each test failed on the code before its fix; the submission
  quotes them. `test/typed-hold.test.ts` holds I541, `test/advisor-memory.test.ts`
  the notice, `test/workspace-rename.test.ts` the rename, and
  `test/sim-close.test.ts` I400, I401, and I533. `test/speakers.test.ts`
  holds the late message.
- **Simulator.** With `--closing`, seeds 1 to 40, 266, and 284 pass with the close
  fixes, and seeds 41 to 64 with every change first submitted, as does seed 41 with
  `--advice --closing`, which found I533. With the changes the advisor asked for,
  seeds 1 to 12 pass with `--closing`, and 100 to 111 without.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging`: the cause of each before its fix.
- `superpowers:test-driven-development`: the failing tests.
- `engineering-journal`: this entry.
