---
status: shipped
opened: 2026-12-31
updated: 2026-12-31
prs: [239]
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
- **Nothing is typed** where delivery is off, into a parked task, after the
  developer typed last, while a delegate holds the session, or where the session
  has nothing left to do (see the advisor's briefing, below).

## What review round 1 found

Each case failed in a test before its fix.

- **A quota menu left on the screen past its reset**, in a session the developer
  typed into, was noted again and read as next year's date. Each session's menu
  is now noted once. A reset with no year is the nearest such date, so a menu
  first read just after its reset holds nothing back.
- **A session tmux refuses to make** fails at once, on another path than one that
  exits at startup. Its work was lost there. It now goes back to the queue.
  `advisor restart` stops at the first refusal, so it counts as one failure.
- **A launch waiting for memory** when the advisor stops was started once memory
  freed. It is dropped, and its work goes back to the queue. At a limit no PR
  text waits for a session still at work either, since all share the account.

## What round 3 found

**A session that ran on was still given work at a limit** that another session had
found: a batch for the memory-maker, a question, and, not in the finding, the
prompt to go on after a connection error. `sendHandoff` now types nothing into an
advisor's session until the reset. A turn in progress may finish. Work handed out
but not typed yet is in the workspace's one item.

## After the rebase

`test/cli-outage-left.test.ts` and `test/cli-stack-outage.test.ts` failed, and had
since the first commit (I495): the pick had left both out. They faked a dead
network with a hook on the remote, whose words git prints after `remote: `. Such a
line is the server's answer, so it no longer counts as an outage. The fixtures now
fail before the push reaches the remote, as a dead network does.

## What round 5 found

**A prompt to go on that had waited** was typed on the first pass that could,
before anything checked that its session had not finished a turn since. That could
restart finished work. It held for any task's session whose prompt could not be
typed at once, not only at the advisor's limit. `sendHandoff` now checks that the
error still stands (`goOnStands`).

## What CI found

CI reported a failed briefing in one case of `test/advisor-down.test.ts`, which
passed on the author's machine. Its log gives no reason. The case launches an agy
session, whose lane needs bubblewrap and a D-Bus session bus. Hiding the bus gave
the same failure locally, and so did hiding bubblewrap. Which one CI's runner
lacked, if either, is not confirmed. The test now supplies its own lane
prerequisites and agy profile, which it had read from the home of whoever ran it.

## What the advisor's briefing found

**A session with nothing left to do was asked to go on**, when its connection
broke in its closing words: its submission was in, or its question was open. An
author could then have edited what was under review. A task's session is now asked
only while it owes a signal, by the test `[stopped]` uses (`owes` in
`src/speakers.ts`, shared by both), or when a delegate gave it its last work and it
has sent nothing since. A delegate's message counts because it is most often why
the session works, even with a question open. The advisor's, the memory-maker's,
and the writer's sessions go on as before: settling the memory is no signal.

**The texts said a delegate's message stops it.** Only its hold does.

## What round 11 found

- **A Codex session whose first turn broke off** was neither asked to go on nor
  listed, by the change above. Codex reports a turn's prompts only as it ends well,
  so no event named the briefing. A confirmed Codex launch now stands for it.
- **A delegate's message whose turn kept breaking off** during the reviewer's turn
  was listed nowhere after the fourth failure. `[stopped]` now lists it, and only
  after an error: a reply in the chat still settles the message.

Round 13 found that such a reply settled it only until a later turn broke off: a
note that asks for nothing, failing, brought the answered message back. Any turn
that ends well after the message now settles it (`endedWell`), one that went on
after an error included. Codex reports a prompt and its turn's end in one event,
which counts as that end.

## What the advisor's second briefing found

**A prompt to go on was lost** when its first send was refused and delivery was then
off for a pass, or the task parked or the session held. The pass cancelled it, and
its key, one for each error, let no other be made, while status promised the retry
and `[stopped]` stayed hidden. Whether it is still wanted (`goOnWanted`) is now
apart from whether Callboard may type now (`mayType`), and only the first cancels
it. One cancelled since nothing was left to do waits again if work comes back for
the same error.

**That return could type a prompt twice** (I515), as the advisor's next briefing found.
Closing a task cancels its uncertain prompts too, those tmux stopped answering for,
and a session that refuses `/exit` lives on through a reopening. The prompt then
came back as one never typed. One whose typing had begun (`sending_at`) now comes
back uncertain, for evidence or the developer to settle, and is not typed by itself.
Left cancelled, it would have been lost while status still promised it.

`[stopped]` also said a session on a delegate's message had "stopped on its turn"
while the other side had the turn. It now says the turn on that message broke off.

## Not verified

- **agy's quota menu.** Its words were seen, its layout was not kept.
  `agyQuotaLimit` takes the title at the left edge, the option that names the
  reset, and no input box below. If the menu is drawn otherwise, the limit goes
  unseen, as before.
- **Claude Code's usage-limit line.** Its class (`rate_limit`) and wording are
  from its documentation. The class decides that it is a limit. Other wording
  would lose only the reset time, and the developer is asked.

## Outcome

It merges from the branch `network-recovery`, after `advisor-routing`. The full
check is CI's.

## Appendix: Skills Invoked

The session's context was compacted, so this list may be short.

- `superpowers:systematic-debugging`: how B461 lost its session.
- `superpowers:test-driven-development`: a failing test before each fix.
- `superpowers:receiving-code-review`: each finding checked in the code before its fix.
- `engineering-journal`: this entry.
- `technical-prose`: a pass over this entry.
