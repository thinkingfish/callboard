---
status: shipped
opened: 2026-12-26
updated: 2026-12-27
prs: [177]
---

# Free an advisor's slot when its launch confirms late or fails

Callboard task `callboard.201`. Single-PR lifecycle: the branch
`stuck-advisor` carries it. Fixes reports I342 and I320.

## Goal

A briefing never waits indefinitely on an advisor launch that Callboard
could not confirm. A session that works is confirmed, and its slot frees
when its turn ends. One that did not start is replaced once, and after that
the developer is told what happened and what to run.

## Evidence

**Why L1105 was never confirmed (I342).** Its confirmation was not late: it
was never sent. Callboard's database holds no hook event at all for L1105,
although the session worked for five minutes and submitted its briefing. A
second launch, L1154 on 2026-12-26, did the same.

agy's own logs show when this happens. At startup agy waits up to 3 s, twice,
for its experiments, and logs `Timed out waiting for experiments to refresh`
when they do not come. It then sends the first message anyway. Measured over
the 90 agy advisor launches of this workspace whose agy log names them
(2026-12-17 to 2026-12-26):

| First message sent | Launches | Ran no hook |
| --- | --- | --- |
| after the first `Experiments refreshed after login` | 87 | 0 |
| before it | 3 | 3 (L1024, L1105, L1154) |

The timeout alone does not decide it: 18 launches that logged it still ran
their hooks. That agy turns hooks on by an experiment, once per session, is
inferred from this table; its source was not read.

**Why the recheck did not help.** `scanForSession` looked for Claude Code's
and Codex's records only. For agy it returned null at once, since agy names
its own sessions and the launch holds no session ID. Confirming the session
would not have been enough: its slot frees on a `Stop` hook, which never
comes either.

**Why L1024 never started (I320).** It is the third launch above. It had no
model list either, showed `⚠ failed to construct executor: plan model not
specified; you must specify a valid model`, wrote no transcript, and stayed
open. Callboard fails a launch only when its process exits.

Both reproduce on main at 255f9c7 with the fake agy (`test/e2e-agy.test.ts`):
`launch-unconfirmed`, and then nothing for the rest of the two minutes each
test waited.

## Design and Implementation

- **Confirm from the transcript.** agy writes its transcript with or without
  hooks, and its first line is the first prompt, with the launch's nonce.
  `scanForSession` finds it (`findAgyTranscript`). This is stronger proof
  than a `briefing submit`, comes earlier, and gives the session ID that
  confirmation records, so a command from the session is not used as proof.
- **Read turns from there too.** For a confirmed agy launch with no hook
  event, each pass stores the transcript's prompts and turn ends as the hook
  events they would have been (`readUnhookedAgy`). Idle state, receipts, and
  typed holds then work as in any session, so it also takes later questions.
- **Read the startup error.** The error line on the screen of an unconfirmed
  agy launch fails it and ends the session, unless the launch has a
  transcript: a working session may show the same words in a diff.
- **Give up after ten minutes.** An advisor launch of any harness with no
  hook and no record of its session by then is failed the same way.
  Reconciliation decides this, right after it looks for a record. At first
  the advisor's own step decided it by time alone, so a working session could
  be ended unlooked at: after a paused watcher, with a launch timeout of ten
  minutes or more, or by `callboard advisor free` (found in review, round 1).
- **One fresh session, then the developer.** The briefing goes back to the
  queue once. The second time in a row it stays queued but is not placed, so
  it holds no slot and other briefings go on. `advisor status` and
  `[advisor-waiting]` say why at once, not after 30 minutes, and name
  `callboard advisor restart` and `callboard briefing skip`. A newer round's
  briefing replaces it.
- A memory-maker that did not start is tried again after ten minutes, not on
  every pass. A question or PR-body check whose session did not start fails
  and asks the developer to repeat it, as before.

Rejected: failing the briefing after the second try, as a session that exits
does. The author would go on without it, and the developer would not learn
that the advisor cannot start.

## Outcome

Shipped by PR #177, which merges the branch `stuck-advisor`. Review converged
in round 3 on `efadab5`. The full check (`npm run check`) passed on a clean
tree of that commit in 30m 15s.

- The new readers were run against the real transcripts: L1105 and L1154 are
  found, with their turn ends, and L1024 has none.
- The startup error was only seen with agy 1.5.25. If agy words it otherwise,
  the ten-minute limit still frees the slot.

## Appendix: Skills Invoked

A new session closed this entry without the earlier one's conversation, so
this list may be incomplete.

- `superpowers:systematic-debugging`: compared failing and working launches.
- `superpowers:test-driven-development`: the failing tests first.
- `engineering-journal`: this entry and its close.
