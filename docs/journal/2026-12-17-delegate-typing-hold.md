---
status: shipped
opened: 2026-12-17
updated: 2026-12-17
prs: [146]
beta_skills: [pr-guide]
---

# A delegate's typing hold is shown and released as the delegate's

Callboard task `callboard.168`, on the branch `delegate-typing-hold`.
Single-PR lifecycle. Merges idea I10 (a lead's hold on a Codex session
became the developer's).

## Goal

A delegate that types into a session by hand announces it (`callboard
typing`), types, and releases the session (`callboard release --as`). The
developer should never see that as a `[typed]` item of their own, and the
delegate's release should work whenever it comes.

## Decision Criteria

From the task brief, written before the work:

1. Typing, paste, release before the next pass: no `[typed]` item appears.
2. Typing, pass, release: the item is the delegate's, and goes away.
3. `release` on typing that is announced but not recorded says it is
   released, not "nothing to release".
4. The developer's own typing still holds as it did.

From I10: a hold a lead causes on a Codex session is still the lead's when
the turn ends more than 10 minutes later.

## Evidence

Times are from the live Callboard home and the harnesses' own logs, read
for this project's tasks only: structure and timestamps, no text.

- **The early release is refused and forgotten.** `release --as` asked for
  a recorded hold. For callboard.85 and .99 the event log shows the prompt
  reported 1.4 to 2.3 s after the announcement, and the hold recorded up to
  7.8 s after that. A release in between is refused with "nothing to
  release" (a refusal is not logged; the brief reports two), and the next
  pass holds.
- **The brief's "listed as the developer's" did not reproduce on a Claude
  session.** There the recorded hold falls within the 10 minutes and is
  the delegate's, on `main` at 8fc4cb6 and in those events. It does
  reproduce wherever the report is late, as below.
- **Codex reports at the turn's end (I10).** callboard.41's reviewer:
  announced at 23:55:33, the message in the rollout at 23:55:34.6, the hold
  stamped 00:07:27, 11 m 54 s after the announcement and so outside its 10
  minutes. The developer released it.
- **Claude Code reports a queued prompt when the session takes it.** One
  queued notification waited 61 s for its hook; the longest wait seen
  before a `remove` was 7 m 41 s. `callboard say` needs an idle session,
  so typing by hand is what a delegate does to a busy one.
- **Both harnesses record the typing itself.** See
  `docs/agent-harnesses.md`, section 3, for what was checked.

## Design and Implementation

- **The time of the typing decides, not the report's.** `takenAt` (Codex)
  and `queuedAt` (Claude Code), in `src/adapters/harness.ts`. Ingest stores
  the times with the event (`typed_times`) when they differ from the
  report's. `hold_since` takes the typing's time; `typed_at`, which says how
  long attention has listed the item, keeps the report's, so a delegate's
  item is not stale the moment a long turn ends.
- **A release is kept on the announcement** (`typing_claims.released_at`),
  not on the participant. Setting `participants.released_at` would also
  release what the developer typed into a running Codex turn, which no pass
  has heard of. `claimOf` (`src/delegate.ts`) is the one rule both ingest
  and attribution read; `releaseOwn` judges the release again inside its
  transaction, since a pass may record the hold after the command was
  allowed.
- **Leaning toward the developer.** One report with a delegate's prompt and
  the developer's makes the hold the developer's. After a release, only the
  first prompt is taken for the announced one, only within 30 s, and only
  when the announced one was not seen. Later than that it holds, as the
  delegate's.
- **A log entry dates one prompt** (review round 1). Entries are found by
  text, so the developer's "continue" could take the time of a delegate's
  released "continue" and not hold: typed within 10 s of the first leaving
  Claude's queue, or into a Codex thread that compaction shortened. Ingest
  now uses each time once per launch (`timeReported`), `takenAt` searches
  back from the report, and a queue operation `queuedAt` does not know ends
  the wait of all it holds. Where a match is in doubt, the report's time
  stands, which holds.
- **Only the session's own thread shows that the announced prompt was seen**
  (review round 1). A Codex subagent's or title thread's prompt counted too,
  so a released prompt reported after it still held.
- **Shown as the delegate's.** `status`, attention's text, the agents view,
  the console's session pane, and the log name the delegate and its release
  command.

Rejected: widening the 10 minutes, which would take in the developer's
typing; and counting a Codex turn's messages against announcements, which
guesses at what the rollout states.

## Outcome

Shipped in #146, which merges the branch `delegate-typing-hold` (commits
dde9ba6 and 87f7425, and this entry's close). All criteria are met by
`test/typing-release.test.ts` (unit, both harnesses through the real
commands and hooks) and `test/e2e-typing-release.test.ts` (a fake agent in
tmux).

- **Failing first (measured).** On 8fc4cb6, 10 of the first 13 unit tests
  fail, the first with "demo.1.author is not held; there is nothing to
  release"; the 3 that pass pin what must not change. The end-to-end test
  was written after the fix and not run on `main`.
- **Review.** Converged at round 3 on 87f7425. Round 1 had three findings,
  two of them high: the developer's prompt could take a released prompt's
  time. Each was reproduced by a failing test before its fix.
- **Checks (measured).** `npm run check` passed on a clean tree at 87f7425:
  1112 unit and CLI tests, 164 end-to-end tests, and the leftovers check.
- **Real logs (measured).** `takenAt` gave every message its own line's
  time in this project's 114 Codex threads checked, in 29 ms at most per
  thread.

Not exercised: a live Claude or Codex session after the change.

## Deferred or Reopen Items

- Text elsewhere still says "you typed into" for a delegate's hold: a
  parked task's line, and the advisor's and writer's status.
- What the developer types between a delegate's announcement and its
  release, in those 10 minutes, or while the delegate's hold is in force, is
  taken for the delegate's, as before, so the delegate's release ends both.
- When Codex compacts a thread and its messages are judged again, a
  delegate's old released message holds again, as the developer's. `main`
  did the same with any typed message.
- Both readers depend on log formats neither harness documents. When one
  changes, the report's time stands again; recheck them when a harness
  updates (`docs/agent-harnesses.md`, section 3).

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: its cold read, which checks absolute claims against the
  exceptions, caught "what you typed after the release still holds", which
  the 30-second rule contradicts. The body was corrected before approval.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging`
- `superpowers:test-driven-development`
- `engineering-journal`
- `superpowers:receiving-code-review`
- `review-exchange`
- `pr-guide` (beta)
