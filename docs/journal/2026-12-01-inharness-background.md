---
status: shipped
opened: 2026-12-01
updated: 2026-12-01
prs: [54]
---

# Show a session waiting on its own subagent or background task as background

## Goal

Callboard shows an idle session as `background` when a command it left
running shows in its process tree (`src/background.ts`), and holds back
attention's `[stopped]` item for it. Work that runs inside the harness
does not show there: Claude Code's background subagents (the Agent tool
with `run_in_background`), its background tasks and monitors, and
Codex's spawned subagents. Such sessions looked idle, and `[stopped]`
fired falsely twice: on callboard.56, Codex reported a turn ending when
a subagent finished while the author was still working; on callboard.50,
a Claude author waited on its own background check.

The developer asked on 2026-12-01 (idea I32): "Do we know if an idle
agent is waiting on a subagent/CLI or at the end of its turn (waiting on
another agent or prompt)?" This is Callboard task `callboard.63`.
Lifecycle mode: single-PR.

## Decision Criteria

Written after the work started, from the task brief:

1. An idle session waiting on its own background subagent, task, or
   monitor shows as `background` with what it waits on, in `status`, the
   agents view, and attention's session lines. Refuted by a fixture test
   where it shows as idle.
2. `[stopped]` does not fire while that work makes progress, and does
   once the work ends. Refuted by a test where either fails.
3. A Codex subagent's turn end is never taken for the session's: the
   session's hook state, its prompts, and its `[stopped]` item ignore
   it. Refuted by a test or a simulator seed where it counts.
4. In-harness work with no progress for longer than the idle-after
   setting shows how long it has been quiet, and no longer holds back
   `[stopped]`. Refuted by a test where a hung subagent hides the stop.
5. Only the session's own records are read: a subagent's rollout under
   another client's profile is never read. No message text is kept.

## Scope

In: reading pending work from the transcript and rollout the watcher
already reads for usage; showing it beside process-tree commands;
filtering other threads' turn ends; the stale rule; tests; a simulator
misbehavior and invariant.

Out: counting a Codex subagent's tokens in usage (its rollout is now
read, but only for its turns), and re-reading old transcripts for work
started before this change.

## Evidence

Record shapes, read from the developer's own profiles only (keys and
types, no message text).

Claude Code 2.1.332 and 2.1.333, in the session's transcript:

- A tool call that may start background work is an assistant line's
  `tool_use` block: `Agent` (input `description`, `subagent_type`,
  `run_in_background`, which one transcript wrote as the string
  `"true"`), `Bash` with `run_in_background: true`, or `Monitor`
  (`description`, `command`, `timeout_ms`).
- Its result is a user line with a `tool_result` for that tool use and a
  `toolUseResult` object. A background Agent's has `isAsync: true`,
  `status: "async_launched"`, and `agentId`; a background Bash's has
  `backgroundTaskId`; a Monitor's has `taskId`, `timeoutMs`, and
  `persistent`. A foreground Agent's has `status: "completed"`.
- When the work ends, Claude Code writes a `queue-operation` line
  (`operation: "enqueue"`, `content` holding
  `<task-notification><task-id>…</task-id><tool-use-id>…</tool-use-id><output-file>…</output-file><status>completed|failed|killed</status><summary>…</summary></task-notification>`),
  an `attachment` line (`type: "queued_command"`, `commandMode:
  "task-notification"`, the same text in `prompt`), and, once the session
  takes it, a user line whose content is that text. The task ID of a
  background Agent's notification is its `agentId`. A monitor's
  notification can carry an `<event>` as well.
- A background subagent writes its transcript to
  `<session>/subagents/agent-<agentId>.jsonl`, as for usage.

Codex 0.172, in the session's rollout:

- `spawn_agent` is a `response_item` `function_call` (namespace
  `collaboration`, arguments `task_name`, `fork_turns`, `message`).
  Codex then writes an `event_msg` `item_completed` whose item has `type:
  "SubAgentActivity"`, `kind` `started`, `interacted` (`send_message`,
  `followup_task`), or `completed`, `agent_thread_id`, and `agent_path`
  (`/root/<task name>`). In the rollouts of the last ten days: 43
  started, 50 interacted, 59 completed.
- Each subagent writes a rollout of its own under the same CODEX_HOME,
  named by its thread, whose `session_meta.source` is `{"subagent":
  {"thread_spawn": {"parent_thread_id": …, "depth": 1, "agent_path":
  …}}}`. Its turns are `task_started` and `task_complete` `event_msg`
  lines.
- The parent's `completed` coincides with the subagent's `task_complete`
  (07:24:30.554 against 07:24:30.553 on one subagent). The parent's
  `interacted` does not always start a turn: in a 0.163 rollout, two
  subagents' last record in the parent is `interacted` at 10:48:09 and
  10:48:12, after their own rollouts' last `task_complete` at 10:47:31
  and 10:47:25, with no turn after. So the subagent's own rollout decides,
  once found.
- A parent turn can end with subagents still running: the same rollout
  has two `started` with no `completed` before the parent's
  `task_complete`.
- Codex runs notify at the end of a subagent's turn with the subagent's
  `thread-id`. Callboard's `hook_events` for callboard.56's launch L131
  hold `agent-turn-complete` events at 07:23:57.214 and 07:24:30.795 whose
  session is not the launch's thread; the parent's rollout records its
  two subagents completing at 07:23:57.037 and 07:24:30.554, inside the
  parent's turn (07:16:41 to 07:25:50). Most Codex launches also have one
  such event carrying the launch nonce from another thread (the title
  generation, which `noteTypedPrompt` already skips).

## Design and Implementation

`src/inharness.ts` parses the records above into a small state, kept
in the watcher's `session_usage` row for the session's own file (`work`
in `Usage`): tool calls awaiting their result (`asked`) and pending work
by task, agent, or thread ID, each with a kind, a one-line label, when
it started, and its latest progress. `src/agents.ts`'s `readOne` feeds
each appended line of the session's own transcript or rollout to it,
then `refreshWork` looks beyond the file: a Claude subagent's progress
is its transcript's mtime; a Codex subagent's rollout is found under the
session's profile only (`findCodexRollout`, then a path check), read from
its last offset, and its turns open and close the entry. Notifications
are read only from queue, attachment, and plain user lines, never from a
tool result, so a file an agent reads that quotes one ends nothing. Only
IDs, times, statuses, a subagent's description or name, and a task's
command (as the process tree already shows it) are kept.

`idleBackground` in `src/background.ts` merges the process tree's
commands with `pendingWork` (from the database, so the views still read
no transcript); a task or monitor whose command the tree shows counts
once. Work whose last progress is older than idle-after is stale:
`backgroundText` adds "no progress for …", the summary puts moving work
first, and `Background.stale` is set only when every piece is stale.
`unsignalledStop` holds `[stopped]` only for work that is not stale; the
idle-turn item says a stale wait "may be hung". `lazyProcs` now takes the
context, so every view passes the database. `idleAfterMinutes` moved to
`src/background.ts` and is re-exported from `src/view.ts`.

`ownThread` in `src/engine.ts` is a condition on `hook_events` that
drops an `agent-turn-complete` from another thread than the launch's.
`eventState`, `promptsOf`, `promptStart`, and `unsignalledStop` use it.
Before the launch is confirmed its thread is not known; the rule for
that interval changed in rounds 11 to 15, below.

The simulator gains a Codex-only misbehavior, `subagentTurnEnd` (drawn
from its own fork of the seed, so other draws are unchanged), and the
`own-turn` invariant: the state Callboard reads from a Codex session's
hooks never comes from a subagent's turn end. Its first 60 seeds failed
it three times (seeds 21, 42, 43), all the same way: a reviewer's
subagent ended a turn during the reviewer's briefing turn, before the
launch was confirmed, when only the confirmed thread was compared. A
first rule fixed the state: before confirmation, a turn end counted when
it carried the launch nonce or came from a thread that had reported one
(replaced in round 15, below). Applying the same rule to typed holds
at ingest then failed `typed-hold` on seed 43: the developer typed into
the reviewer during its briefing turn, and that later turn's end, which
carries no nonce, was ingested in the same pass as the briefing turn's
end, before the confirmation, so it was taken for another thread's and
held nothing. Holds stay conservative instead: until confirmation any
thread's typed prompt holds, and `otherThreadHold` at confirmation moves
the hold to the session's own latest typed prompt or drops it when there
is none. The shrunk run is kept as
`test/sim/regressions/own-turn-seed43.json`.

Review round 1 (codex-reviewer) found three gaps, fixed in the next
revision. The profile check compared path spellings, so a link inside the
profile could lead the watcher to another profile's rollout; `inside` in
`src/paths.ts` now compares the paths as the filesystem resolves them, on
every read of a subagent's rollout and, the same kind of check, on every
file `sessionFiles` hands the usage reader. A hold rebuilt at
confirmation kept its start from the subagent's prompt, and `holdCausedBy`
reads that start to tell a delegate's hold from the developer's; the hold
now starts at the session's own first typed prompt or delegate message
since the last release. A child rollout that vanished after it was found
left its subagent open; each entry now keeps the parent's own view
(`parentOpen`), which stands again when the rollout cannot be read. Round 3 found that the fallback restored only whether the
subagent runs: a subagent sent more work an hour after its last turn,
with its rollout unreadable, counted as quiet since that last turn and
turned stale at once. Entries now keep the parent's timing too
(`parentSince`, `parentAt`), and the fallback uses them. Round 5
found the same for a completion and a follow-up both recorded between two
reads, while the child was last seen running: the fallback now takes the
parent's start whenever it is the later one. A
fourth finding asked that a tracked task's quiet time carry over when the
process tree shows the same command; it was disputed: a background Bash
records no progress after its start, so a live `npm run check` waiting
for a test slot would turn stale after idle-after and raise `[stopped]`,
the callboard.50 false alarm, and the same command under Codex, seen only
in the tree, would not.

After the review converged, `main` gained callboard.64 (PR #52): Codex
reports a thread's whole message history at each turn end, and ingest now
judges only the messages past a per-launch, per-thread cursor
(`prompt_cursors`). Merged into this branch, the two compose: a subagent's
turn end still carries its own thread ID, so `ownThread` drops it, and
the subagent's thread gets a cursor of its own. Before confirmation, the
session's first turn end still carries the launch nonce, since it is the
first judgment of that thread, and its later turn ends, whose stored
nonces are now only the new messages', count because their thread
reported the nonce. Round 11 (codex-reviewer) showed that a subagent
reporting the nonce, spawned with its parent's history (a `fork_turns`
other than `none`, not seen in the rollouts read) or told it, could
become the confirmed session: startup confirmation, on `main` before this
branch, took any nonce-bearing thread with a rollout, and with
`ownThread` the real session's turn ends would then all be dropped. A
subagent's rollout says what it is (`session_meta.source.subagent`,
Codex 0.172), so `isSubagentRollout` now keeps it out of startup
confirmation and the scan for a missing hook, and ingest marks such a
thread's turn end before confirmation (`subagent` in the payload) so that
`ownThread` and the typed hold leave it out. Round 13 found three gaps
in that fix. A header the reader could not classify (its first line was
cut at 1 MiB) counted as the session's, so a child could still be
confirmed; `rolloutSource` now answers session, subagent, or unknown,
reads the first line whole up to 16 MiB, and both startup paths wait on
unknown, as for a rollout still being written. Codex writes
`session_meta` first, so the simulator's Codex rollouts now do too. The
pre-confirmation condition evaluated to NULL for the session's own
nonce-bearing turn end, which dropped it; it is null-safe now. And both
startup paths opened a found rollout before checking that it resolves
inside the profile; they check first now. Round 15 found that ingest
still stored only whether a thread was a subagent's, so a child whose
header was not yet whole was kept as the session's, and its nonce made
the session look idle before confirmation; the advisor reads that state.
Ingest now stores the classification itself (`source`: session,
subagent, or unknown), each pass before confirmation classifies unknown
ones again (`classifyAgain`), and before confirmation a turn end counts
only when its thread is a session's. Within one launch only the
session's own thread has a rollout that is not a subagent's (the title
generation writes none), so this replaces the nonce rule. Round 17
found two edges. An event stored before ingest classified threads had
no `source` and counted as the session's, including one an earlier
revision of this branch had flagged `subagent`; before confirmation such
an event now counts as unknown, and the pass classifies it, keeping the
flag. And a hold that an unknown thread's prompt caused stayed in force
after the pass found the thread a subagent's; the pass now rebuilds the
hold from the prompts that may still hold (`rebuildHold`, which
confirmation's `otherThreadHold` now shares). Round 19 found the pass
committed the classification before rebuilding the hold, so a pass
interrupted between them left a hold the next pass would not revisit; the
pass now reads the rollouts first and writes the classifications and the
hold in one transaction. How often live Codex forks report the briefing
was not measured.

After Claude Code's `/clear`, a task started in the earlier transcript
ends with a notification in the new one; each file's state records such
unmatched ends (`ended`), and `pendingWork` drops work any of the
launch's files saw end.

Stored work starts empty for a row read before this change: the usage
version is not raised, so old transcripts are not read again; work a
running session started before the upgrade is not seen.

## Outcome

Shipped on branch `inharness-background`, which merges this entry. The
review converged at round 7 (codex-reviewer) on `2f3c7b4`. Rounds 1, 3,
and 5 raised findings (four, one, and one). Round 2 fixed three of round
1's in `ba6d6c1` and disputed the fourth, and round 3 accepted the
dispute; rounds 4 and 6 fixed the later two. All five criteria hold:

1. `test/inharness.test.ts` reads fixture records
   (`test/fixtures/inharness/`): a Claude background subagent, task, and
   monitor, each ended by its notification; a foreground subagent and
   command that never count; a notification quoted in a tool result that
   ends nothing; a Codex spawned subagent and its completion, read from
   its own rollout. The agents view shows each session as `background`
   with what it waits on, and as idle once the work ends.
2. `test/speakers.test.ts`: `[stopped]` held while a subagent makes
   progress, and listed once it goes quiet past idle-after.
3. Same file: a Codex subagent's turn end leaves the session working,
   adds no prompt, and holds nothing; before confirmation, a hold from a
   subagent is dropped at confirmation and one from the session's own
   thread is kept. Simulator: 150 seeds, 0 failed; the six stalls each
   follow a lost turn-end hook (`hookLoss`), which this change does not
   touch.
4. `test/inharness.test.ts`: stale work reads "no progress for 31m 00s"
   and stops being stale under a longer idle-after. A subagent whose own
   rollout can no longer be read falls back to the parent's records,
   their timing included (three tests).
5. A subagent rollout under another client's profile is not read, nor
   one reached through a link out of the session's profile, nor a
   transcript that links out (`test/inharness.test.ts`). The Claude
   fixture holds example prompts on purpose; the first test in
   `test/inharness.test.ts` asserts that none of them reaches the parsed
   state.

`npm run check` passed on `2f3c7b4`: 387 unit tests, 126 end-to-end
tests, and the leftover check (measured). After merging `main` at
`d950433` (PR #52), it passed again: 394 unit tests, 126 end-to-end tests,
and the leftover check (measured); 60 simulator seeds, none failed. One
earlier full run after the merge failed one end-to-end close test
(`/exit` not reaching a fake session within 120 s), and a rerun of that
file alone failed a second close test the same way, both while other test
runs loaded the machine (load average 7 to 9). The file then passed three
times in a row on this branch and twice on `main`. Taken as timing under
load, not shown to be so.

## Derived Documents

None.

## Deferred or Reopen Items

- Codex subagents' tokens are not in usage; their rollouts are now
  found, so counting them is a small step if wanted.

## Appendix: Skills Invoked

- `engineering-journal` — opened, updated, and closed this entry.
- `review-exchange` — answered review rounds 1, 3, and 5.
