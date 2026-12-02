---
status: shipped
opened: 2026-12-01
updated: 2026-12-02
prs: [59]
---

# One memory-maker per client, and advisors on standby

## Goal

Two ideas the advisor-console work (`2026-12-01-advisor-console.md`) left
for later, both part of idea I1, as Callboard task `callboard.62`:

- I47: the developer's alternative to every advisor session writing the
  client's memory: "advisor is more like a continuously curated collection
  of memory". One memory-maker per client is the only writer. Advisors
  propose notes, with what prompted each (a briefing, the developer's
  question, or the developer's correction); the memory-maker takes the
  proposals in order and settles them: merges duplicates, settles
  contradictions, retires stale notes. Each change is logged with the
  proposals behind it. The developer's own corrections win over an
  advisor's inference. `--over` and the refusal of conflicting changes go.
- I46: standby advisors. A client keeps `advisor.standby` sessions started
  and idle, their notes loaded and no case, so a briefing or question takes
  one at once and another starts to refill, within `advisor.max-sessions`
  and the machine's room. Standby yields first when memory runs short, and
  `advisor free` treats a standby session as free.

Lifecycle mode: single-PR.

## Decision Criteria

Written after the work started, from the brief:

1. The memory is written only by the client's memory-maker, and each change
   cites the logged proposals behind it. Two advisors' proposals are each
   applied once, in order, and none is lost.
2. A correction the developer made, sent as a proposal in their words, wins
   over an advisor's inference: a note resting on the developer's words is
   changed or removed only by a proposal of theirs.
3. A standby session takes a briefing or question with no session started
   for it, and another starts in its place, within `advisor.max-sessions`.
4. Standby sessions are the first ended when memory runs short, and refill
   only when there is room.
5. Each client's pool, memory-maker, and memory stay apart.
6. `callboard advisor status` shows the pool (serving and standby), the
   memory-maker, and the proposals waiting; `advisor memory --log` shows
   each change with its proposals; the agents view labels standby sessions
   and the memory-maker.
7. The simulator checks the memory and the pool after every event, and
   `npm run check` passes.

## Scope

In: the memory-maker and its proposals, standby, the views, the tests, and
the simulator. Out: real Claude or Codex sessions (the tests use the fake
harness, and the simulator its simulated harnesses).

## Evidence

- `--over` and the conflict refusal, from part 2: an advisor had to read a
  note again before changing it, and two sessions racing on one note lost
  the second change until it retried. With one writer the race is gone.
- Cold starts: every briefing started a fresh session, which read its notes
  and the case before doing anything.

## Design and Implementation

### The memory-maker

- It is a participant with role `advisor` in a task of its own in the
  client's advisor initiative (`advisor-<client>-memory`), so lanes,
  launches, handoffs, and the agents view treat it as one of the client's
  advisor sessions. It counts apart from `resources.max-sessions`, as the
  pool does, but takes none of `advisor.max-sessions`' slots: it runs
  beside the pool.
- Advisors run `callboard advisor propose` (add, `--replaces N<n>`, or
  `--forget N<n>`), with `--because` and, when the developer said so
  themselves, `--developer "<their words>"`. Each proposal is a row of
  `advisor_proposals` with who proposed it, what that session was serving,
  and the note's latest change when it was proposed.
- The memory-maker starts when proposals wait and ends when none do. Each
  time its turn ends, Callboard hands it every waiting proposal as one
  batch (`memory:L<launch>`), with the memory as it stands; a proposal it
  left unsettled comes again, marked as such. It answers with
  `advisor remember --for P<n>[,P<n>...]`, `advisor forget N<n> --for ...`,
  or `advisor decline P<n> --because`. Each change writes one
  `advisor_memory_log` row and an `advisor_change_proposals` row per
  proposal it cites.
- A signal of the memory-maker's that Callboard refuses (an order it
  broke, a developer note it would change) is told to it with its next
  batch, and leaves the developer's attention. After its first batch, the
  memory-maker gets the waiting proposals again only when its turn settled
  something, Callboard refused something it sent, or a proposal it has not
  had arrived. A turn that settled nothing is not answered with the same
  batch at once, which a session that will not settle them would loop on;
  `advisor status` says they wait for the next proposal or a restart.
- Proposals are settled strictly in order: a change or decline is refused
  while an earlier proposal it does not cite waits. Several proposals may
  be merged into one change, and one proposal split into several changes
  until a later proposal is settled.
- The developer's word is kept structurally, not by the memory-maker's
  judgment alone: a note written from a developer proposal carries
  `source = 'developer'`, and Callboard refuses a change or removal of it
  that cites only advisors' inferences.
- Judgment call: Callboard does not check a `--developer` claim against the
  hooks. Codex reports a typed prompt only at the turn's end, so the check
  could not run when the proposal arrives. The advisor quotes the
  developer's words, which the memory-maker and the log show.
- Each memory signal (propose, remember, forget, decline) records its
  spool entry in `advisor_memory_signals` in the transaction that applies
  it, so a replay after a crash before the entry's removal does nothing,
  while a split, two signals citing one proposal, is still two changes.
- A memory-maker that exits with proposals waiting is replaced: its launch,
  still `confirmed`, is ended first, or the new launch would be refused as
  one still live.
- Judgment call: no grace period before the memory-maker ends. Proposals
  come after briefings and questions, minutes apart; a session kept idle
  would hold memory the pool could use.

### Standby

- `advisor.standby` (default 2, at most `advisor.max-sessions`), per client
  or global. A standby session is a slot whose `advisor_sessions` row has
  item `standby` and no case; its first prompt loads its notes and asks it
  to reply "ready".
- Work goes to a session already serving its item first, then to a standby
  session (one ready at its prompt first, then the oldest), and only then
  starts a fresh one. Taking work is a handoff, `advisor-case`, with the
  case (the briefing's steps, or a conversation's item), and the notes again
  when they changed since the session started; a question or check then
  follows as its own handoff.
- Cases moved to `advisors/<client>/cases/<task>`, under the advisor's own
  directory, which every advisor launch of the client may write. A standby
  session's writable roots are fixed when it launches, before it knows its
  case, and the cases stay inside the client's lane.
- Refill starts one session per pass into a slot with no live session, for
  a client whose advisor is set up (its initiative exists) and on, and not
  while any launch is starting or waiting, while memory is short, or within
  10 minutes of a standby session being ended for memory. A standby launch
  never waits for memory: one that would is dropped.
- Shedding: while any launch waits, or available memory or pressure is past
  the global thresholds, one standby session (the oldest, of any client) is
  ended each pass. A session the developer typed into is theirs until
  released: never shed, nor retired.
- The standby kept is `advisor.standby` within what `advisor.max-sessions`
  leaves beside the sessions serving work. Lowering either, or turning the
  advisor off, ends the standby sessions beyond it at once, the oldest
  first, at the start of the pass, before any work is placed, so no work
  takes a session the pool has no room for.
- A fresh session starts in an empty slot only while the client's live
  sessions, counted over every slot, are fewer than `advisor.max-sessions`;
  otherwise an idle one is replaced, or the work waits. Which slot serves
  the work does not change the count.
- A session that exited is not live, whatever its launch's last status: it
  takes no work and holds no place on standby, and refill starts a fresh one
  in its slot.
- Seats are looked up by ID only together with their initiative: client
  `acme`'s memory-maker ID is client `acme-memory`'s first slot, so a seat
  whose task is another client's is never taken for this client's; the
  pool skips that slot, and the memory-maker reports it cannot start.
- Cases written before they moved (`<home>/cases/<task>`) stay writable to
  the session still reading them, and closing the task removes them too.
- `advisor free` on a standby session says it is free already;
  `advisor restart` with no work starts the first slot on standby.

### Views

- `advisor status`: the pool line (serving, standby, of the max, and why
  standby does not refill), each slot's work, the memory-maker and the
  proposals waiting.
- `advisor memory --log`: each change with its proposals, then the declined
  and waiting proposals. A change's own `because:` line shows only when the
  memory-maker gave a reason beyond its proposals'. The console's `:memory`
  shows the same, and marks notes in the developer's own words.
- The agents view labels `advisor · standby`, `advisor · <task or item>`,
  and `memory-maker`.

## Outcome

Shipped on branch `advisor-pool`. The review converged in round 7 at
e47f57b, and `npm run check` passed there (433, 145, and 1 tests; 0
failures), after `main` was merged at 27a6870. Each criterion holds:

1. Only the memory-maker's signals (`advisor remember`, `forget`,
   `decline`) change the memory, each change logged with the proposals it
   cites, settled strictly in order.
2. A note from a developer proposal carries `source = 'developer'`, and
   Callboard refuses a change to it that cites only advisors.
3. A standby session takes the next briefing or question in the launch it
   started on standby, and another starts in its place.
4. Standby is shed first when memory runs short, and refills only when
   there is room, within the pool's count.
5. Lanes and initiative-checked seat lookups keep each client's pool,
   memory-maker, and memory apart.
6. `advisor status`, `advisor memory --log`, the console's `:memory`, and
   the agents view show the pool, the memory-maker, and the proposals.
7. The simulator's `memory` and `pool` invariants hold after every event.

Review found the pool's edges. Round 1 found seven defects (another
client's seat taken by ID, an exited memory-maker never replaced, shedding
a session the developer typed into, a replayed memory signal applied twice,
an exited standby session counted and given work, a lowered
`advisor.standby` never reconciled, and cases written before they moved
left behind at close). Round 3 found that lowering `advisor.max-sessions`
left a standby session above the limit; the standby target now counts the
sessions serving. Round 5 found the reverse slot order still left room: an
empty slot below the maximum took new work while a later slot served; a
fresh session now starts only when the whole pool's count allows it. Each
is fixed above, with a test.

After the PR opened, `main` gained #58 (advisor depth), and the merge kept
both. A standby session handed a briefing gets #58's case in full: the
default depth, the note for the docs, and a docs task's own sections, from
the same steps a fresh session reads. Its briefing still ends with
proposals, not direct changes to the memory.

Tests:

- `test/advisor-memory.test.ts`: proposals applied once each in order with
  no lost update, merges and splits, the developer's word winning, the
  memory-maker as the only writer, and lanes.
- `test/e2e-advisor-standby.test.ts`: a standby session takes the next
  briefing in the launch it started on standby and is refilled; standby per
  client within the pool; standby shed first when memory runs short, and
  refilled after the pause; an exited standby session replaced; one the
  developer typed into neither retired nor shed until released; a lowered
  `advisor.standby` retiring the rest (and, in `test/advisor-memory.test.ts`,
  a lowered `advisor.max-sessions` ending the standby session of a mixed
  pool before a question can take it, and, with the work in a later
  slot, the question waiting rather than starting a fresh session); a
  memory-maker that exits with proposals waiting replaced, the next
  settling them once.
- `test/advisor-memory.test.ts` also: a replayed memory signal doing
  nothing, another client's seat never taken by ID, and a case in the old
  place kept writable and removed at close.
- `test/e2e-advisor.test.ts`, `test/e2e-advisor-pool.test.ts`: the earlier
  advisor tests, now with proposals and the fake memory-maker.
- Simulator: every advisor slot and the memory-maker act; the memory starts
  with one note in the developer's words and one inferred; advisors propose
  adds (some twice), changes, and removals, some in the developer's words;
  the developer asks about an idea, which a standby session takes; the
  memory-maker merges, declines, and now and then tries an advisor's change
  to a developer note, which Callboard refuses. New invariants `memory` and
  `pool` hold after every event (60 seeds explored, none failed).

## Derived Documents

- `AGENTS.md` layout notes for `src/advisor.ts`.

## Deferred or Reopen Items

- Advisor task IDs are built from the client's name (`advisor-<client>`,
  `-<slot>`, `-memory`), so a client named like another's slot or
  memory-maker task collides with it. Lookups now refuse another client's
  seat, but the colliding client still cannot use that seat; giving seats
  IDs that cannot collide is proposed as an idea.
- The schema fixtures (`test/fixtures/schemas/generate.ts`) are regenerated
  after this merges, as for every schema change.

## Appendix: Skills Invoked

The session's context was compacted during the work; this roster is what
its record shows.

- `engineering-journal` — this entry, opened, updated, and closed.
