---
status: shipped
opened: 2026-12-01
updated: 2026-12-01
prs: [52]
---

# Judge only the new prompts of each Codex turn

## Goal

A Codex session someone typed into once was held again at the end of every
later turn, with nobody typing. The Codex notify hook passed all of a
turn's `input-messages` to `judgePrompts`, and Codex's `input-messages`
carries every user message of the thread so far, not only the turn's. One
untagged message (the developer's, or a lead's before `callboard say`
worked) was judged typed again at every turn end, and `noteTypedPrompt`
put a fresh hold on the session each time.

This is Callboard task `callboard.64`, from idea I8, decided with the
developer on 2026-12-01. Lifecycle mode: single-PR.

## Decision Criteria

From the task brief, written before the work:

1. A Codex thread where the developer typed once in turn 1 is held once;
   turns 2 and 3, carrying the same message again, place no hold. Refuted
   by a test where either turn holds.
2. A message typed in turn 3 places a hold. Refuted by a test where it
   does not.
3. A list that shrinks or diverges (a resumed or compacted thread) is
   judged whole once more, and the event log says so. Refuted by a test
   where a typed message in the shrunken list does not hold.
4. A subagent or title thread of the same session is still ignored, and
   Claude's `UserPromptSubmit` is unchanged.
5. No message text leaves the hook: only nonces, flags, counts, or hashes.

## Scope

In: the Codex branch of `callboard hook`, hook ingest, a per-launch and
per-thread record of how many input messages were judged, the simulator's
Codex notify, tests, and the design note.

Out: Claude's hook (one prompt per event); the typed hold itself, its
release, and the lead's claim on it.

## Evidence

**Codex 0.172 `input-messages` is cumulative across a thread's turns.**
Observed on 2026-12-01 with `codex-cli 0.172.0` installed, from the
stored `agent-turn-complete` events of the live Callboard home (read-only;
the stored events keep only nonces and flags). Each turn's `nonces` list
repeats every earlier one and adds that turn's, for example launch L44:

```
02:14:50  ["[callboard launch L44]"]
02:53:49  ["[callboard launch L44]","[callboard handoff H71]"]
03:19:09  ["[callboard launch L44]","[callboard handoff H71]","[callboard handoff H75]"]
...
04:22:16  [... seven nonces, ending "[callboard handoff H95]"]
```

Every Codex launch from 2026-11-30 on (L34 through L52 checked) shows the
same shape. A second thread of the same session (Codex's own, seconds after
the first turn) reports the launch briefing too, under its own thread ID.

**The repeated hold.** Launch L131 (callboard.56's author) has
`typed: true` on every `agent-turn-complete` from 18:31 to 20:12 on
2026-12-01, ten turns, with nonce counts of 8, 8, ..., 9, 10, 11: one
untagged message in the thread made each later turn typed.

## Design and Implementation

- **The hook** (`src/cli.ts`, `hookCommand`) still sends the whole list's
  nonces and flags (`judgePrompts`), which `callboard say` reads from the
  spool before ingest. For Codex it adds `messages`: each input message
  judged on its own (`nonces`, `typed`, `internal`) with `chain`, a hash
  chained over the messages up to it (`judgeThread` in
  `src/adapters/harness.ts`: SHA-256 of the previous hash and the message,
  cut to 16 hex digits). No text leaves the hook.
- **The cursor.** `prompt_cursors` (`src/db.ts`) keeps, per launch and
  Codex thread, how many messages were judged and the last one's chain
  hash. Ingest (`turnPrompts` in `src/engine.ts`) takes the messages past
  the cursor when the reported thread still begins with the judged ones
  (`unjudgedFrom`), and combines only those into the stored event's
  `nonces`, `typed`, and `internal`. The event, the cursor, the typed hold,
  and the re-judge event commit in one transaction. A cursor moved past a
  typed message whose hold was lost would never hold again, so a crash
  between them must leave the spool entry to replay whole, and a failure
  rolls back the cursor so the next turn judges the message again. (Review
  round 1 found the hold written after the transaction at 36dc5b4; the
  reviewer reproduced the lost hold with a failing trigger.)
- **Re-judging.** A thread reported shorter than judged, or whose message
  at the cursor hashes differently (resumed or compacted), is judged
  whole once more, with a `prompts-rejudged` event naming the counts. A
  message already judged may then hold again; that is preferred to
  missing a typed one.
- **Unchanged.** Claude's `UserPromptSubmit` and the fake harness send no
  `messages` and take the old path, as do spool entries written before
  this change and events with no launch or thread. Another thread of the
  session (Codex's own, seconds after the first turn) gets a cursor of its
  own and is still skipped by `noteTypedPrompt`. The hold, its release,
  and the lead's claim are untouched.
- **What else reads the stored nonces.** Who spoke last
  (`src/speakers.ts`) now sees only the turn's prompts, so a turn after
  the developer's message is Callboard's again. Launch evidence and
  delivery evidence look for a nonce in any event of the launch, and each
  nonce still appears in the turn that brought it.
- **Simulator.** `test/sim/harness.ts` now reports a Codex thread's
  messages cumulatively, as Codex 0.172 does. Invariant 1 (no delivery
  into a session typed into until a release) checks that no typed message
  is missed under this shape.
- **Docs.** `docs/design-m1.md` ("When Callboard types into a session")
  and `docs/design.html` ("A session you typed into").

## Outcome

Shipped on branch `codex-typed-repeat` (commits 36dc5b4 and 2b4410c),
which merges this entry. The review converged at round 3 on 2b4410c.
Round 1 found one high finding: the typed hold was written after the
transaction holding the event and the cursor, so a crash between them
lost the hold for good. It was fixed in 2b4410c (see Design and
Implementation).

All five decision criteria are met:

1. A message typed in turn 1 holds once, and turns 2 and 3 carrying it
   place no hold. Test: `a message typed once into a Codex thread holds
   it once; later turns carry it without holding it again`, which fails
   with the cursor disabled.
2. A message typed in turn 3 holds. Test: `a message typed in a later
   turn of a Codex thread holds it`.
3. A shorter or different thread is judged whole again and logged. Test:
   `a Codex thread reported shorter or different than judged is judged
   whole again, and the event log says so`.
4. Another thread neither holds nor moves the main thread's cursor (test:
   `another Codex thread of the session neither holds nor moves the main
   thread's place`). Claude's path is unchanged; its existing tests pass.
5. The spool entry and the stored event carry no message text (asserted
   in the first test above and in the re-judge test).

Also: `a hold that fails to commit takes the turn's event and the
thread's place with it, so the next turn holds`, which fails at 36dc5b4.
`test/harness.test.ts` covers `judgeThread` and `unjudgedFrom`.

Verification (measured): `npm run check` passed at 2b4410c with 381
unit tests, 126 end-to-end tests, and the cleanup check. At 36dc5b4,
`npm run sim -- --seeds 150` had 0 failures and 49 holds for 49 typed
prompts; seeds 29, 67, and 76 stalled, as they do on `main` at 7ba97ba.
Not exercised: a live Codex session after the change. The reviewer also
used only synthetic notifications through the real hook command.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
