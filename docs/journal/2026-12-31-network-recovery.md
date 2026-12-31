---
status: open
opened: 2026-12-31
updated: 2026-12-31
prs: []
---

# Recover from a bad network, and from an advisor out of quota

Callboard task `callboard.263`, branch `network-recovery`, stacked on
`advisor-routing` (callboard.258). Seven ideas from one evening, 2026-12-30:
the network dropped several times and the advisor's account ran out of quota.
Each left work waiting for the developer that could have gone on by itself.

## One rule for trying again

`src/core/again.ts` holds it, and every piece below uses it.

- **GitHub not reached:** after 1 minute, twice as long each time, at most 30
  minutes, for as long as the outage lasts. A try costs nothing.
- **Anything else:** after 5 minutes, 30 minutes, and 2 hours. The fourth
  failure in a row goes to the developer. A try costs a session's start or a
  prompt.
- **A usage limit** is neither: work waits for the reset the message names.

## What changed

- **A connection that breaks off midway (I495)** counts as GitHub not reached,
  where only a connection that never opened did.
- **A briefing's post (I484)** follows the GitHub rule. It gave up after four tries.
- **A session that failed to start (I386)** starts again. It becomes a waiting
  launch with a time before which it does not start (`src/startagain.ts`).
  `[launch-failed]` shows after the fourth failure.
- **The advisor's sessions that fail to start (I498)** hold back the whole
  workspace's advisor, since they share an account (`src/advisordown.ts`). The
  work goes back to the queue. After the fourth failure one `[advisor-waiting]`
  item lists it.
- **A briefing whose session Callboard ended (I498)** goes back to the queue. One
  that fails for good says so on the approval, with the command to ask again.
- **`advisor restart` (I497)** starts each briefing on the harness, model, and
  profile as set now. `pref set` names that command.
- **A usage limit (I496)** ends the advisor sessions that hit it, and holds the
  work until the reset. One item names the limit and the time.
- **A turn that ended on an API or connection error (I504)** is followed by a
  prompt to go on. `[stopped]` names the error once Callboard no longer tries.

## Evidence

- **Why B461 was lost.** `callboard advisor free` ran beside a watcher pass. Both
  filled the slot it freed: L1541 started at 05:29:10.271Z and was ended at
  05:29:10.357Z, "replaced by a fresh session for the briefing on callboard.252".
  `advisor free` and `advisor restart` now take the tick lock.
- **Claude Code's errors.** This project's transcripts held 18 turns that ended on
  one: 11 `connection_failed` and 7 `no_response`, all of class `server_error`
  (2.1.358). None was a usage limit.
- **Failing first.** Each fix had a test that failed on the commit before it; the
  submission quotes them. Two reproduce no failure by themselves: a session that
  failed after it took its prompt is not started again, as before (I386), and
  the reader of limit messages is new code.

## Choices

- **Judged when it fails.** The pause is recorded with the failure, so an upgrade
  starts no session that failed long ago.
- **One state for the advisor, not one for each briefing.** Sessions asked for
  together fail together, and count as one failure in a row. The old rule, one
  retry at once and then the developer, is gone.
- **At a limit the session ends.** A reset can be days away, and an agy session
  shows a menu that takes no prompt. The cost: a briefing half written starts over.
  Work whose task closes first drops out. Sessions of a task stay open and are
  asked to go on at the reset, since their context is worth keeping.
- **No PR waits for an advisor that cannot work.** The 15 minutes a PR text waits
  apply only to a read that can come. This changed three lines in `src/points.ts`,
  which is callboard.258's.
- **An error Callboard does not know is not tried again.** Codex gives no class,
  so its words decide; a content refusal stays the developer's.
- **Nothing is typed** where delivery is off, into a parked task, or after the
  developer or a delegate typed last.

## Not verified

- **agy's quota menu.** Its words were seen, its layout was not kept.
  `agyQuotaLimit` takes the title at the left edge, the option that names the
  reset, and no input box below. If the menu is drawn otherwise, the limit goes
  unseen, as before.
- **Claude Code's usage-limit line.** Its class and wording are from its
  documentation.

## Outcome

It merges from the branch `network-recovery`, after `advisor-routing`. The full
check is CI's.

## Appendix: Skills Invoked

The session's context was compacted, so this list may be short.

- `superpowers:systematic-debugging`: how B461 lost its session.
- `superpowers:test-driven-development`: a failing test before each fix.
- `engineering-journal`: this entry.
- `technical-prose`: a pass over this entry.
