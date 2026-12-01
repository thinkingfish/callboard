---
status: shipped
opened: 2026-11-30
updated: 2026-11-30
prs: [41]
---

# Tell agents who is talking to them, and flag a stop without a signal

## Goal

On 2026-11-30 a solo worker finished its survey and ended its turn with a
question to the developer in its session's chat ("Should I update the
progress table and draft the closing commit?") instead of running
`callboard ask`. Callboard reads no prose, so nothing reached attention. The
idle-turn item would have appeared only after `idle-after` (30 minutes), and
the question sat for hours.

The agent had no reason to think its chat went unread: Callboard types its
prompts the way a person would, and agents were never told what the
`[callboard …]` tag means. Leads typed into sessions by hand without a tag,
so agents took their messages for the developer's, and the hook recorded
them as typed by a person.

The developer's rule: only the developer types without a tag. Callboard's
prompts start with `[callboard …]`, a lead's with its name in brackets, and
an untagged message is the developer. This is Callboard task
`callboard.41`. Lifecycle mode: single-PR.

## Decision Criteria

Written after the work started, from the task brief:

1. Every briefing (author, reviewer, worker, and the docs template's roles)
   explains the three tags from the agent's side, and says that anything
   needing the developer's permission goes through `callboard ask`. Refuted
   by a briefing without the section.
2. A lead's `callboard say` arrives tagged, holds delivery as the lead's
   own hold, is confirmed submitted, and never creates a developer typed
   hold. A text that starts with `[callboard` is refused. Refuted by a test
   where any of these fails.
3. A session that stops on its turn after Callboard's or a delegate's
   prompt, with no signal, is listed for the developer within
   `stopped-after` minutes (default 2), but not when the developer typed
   last and not while background work it waits on runs. It clears when a
   signal arrives. Refuted by a test or a simulator seed that lists it in
   one of those cases.

## Scope

In: the briefings' "Who is talking to you" section; the worker's report
naming its next steps on the chore; `callboard say` and its delegation
(`own-holds`); the `[stopped]` attention item and the `stopped-after`
setting; a simulator invariant for it. `callboard typing` stays.

Out: a dismiss command for `[stopped]` (it clears on a signal, a new
prompt, or the developer's typing); reading the agent's reply text.

## Design and Implementation

- **Briefings.** `speakersSection` in `src/core/prompts.ts` goes into the
  author's, reviewer's, and worker's briefings, and the docs template
  reuses those. It names each role's signals (author: submit or ask;
  reviewer: its review round or ask; worker: done or ask). The worker's
  report bullets gain "Next steps you would take on this chore but have
  not … name them here, not in a question in the chat". The brief asked
  for proposed follow-on work in the report; PR #40, merged since, sends
  work for later to the developer's ideas (`callboard idea propose`), "not
  into the report", so the bullet keeps only next steps on the chore
  itself, which is what the 2026-11-30 worker asked about, and points work
  for later to the ideas.
- **The marker.** `callboard say` types `[<agent>] <text>`, a blank line,
  and `[callboard say M<n>]`. `extractNonces` reads that marker, so the
  hook judges the prompt as not typed. The message still starts with the
  delegate's tag, as the briefing describes. The id letter is M, because
  S already names submissions.
- **The hold.** `say` runs under the tick lock. It refuses a session that
  is not idle at an empty input box, or that the developer typed into and
  has not released. It claims the hold as `callboard typing` does, then
  records the hold at once from a synthetic `said` hook event stamped when
  typing began, the way a handoff's `delivered` record is. So the hold
  exists before the next pass, and `holdCausedBy` gives it to the
  delegate. `eventState` treats `said` as working.
- **Receipt.** `say` waits (up to the receipt timeout, at most 30 s) for
  the marker in the session's prompt hook, read from the spool or from
  ingested events. Without that, it reports whether the text was left in
  the input box (`composerDraft`).
- **Who spoke last.** The hook payload now stores `typed` on prompt
  events. `promptsOf` (`src/speakers.ts`) classifies each prompt event,
  and Callboard's own `delivered` and `said` records, as the
  developer's, Callboard's (launch, handoff, relay), or a delegate's.
- **Owed signal.** The author's and the worker's briefings, every handoff
  but `push` and `pr-merged`, and a relay ask for a signal. The reviewer's
  briefing asks only for "ready". The exchange's turn was not used: an
  author in its post-convergence steps (journal, PR body) is not on a
  predicted turn, yet it owes a submit or an ask. A signal is a
  submission, question, report, PR, derivation, or a round seen since
  the owed prompt.
- **When the owed prompt arrived (review round 1).** A signal counts from
  when the owed prompt reached the session, not from the record that
  reports it: a handoff's `delivered` record (stamped when typing began),
  Claude's prompt hook, or, for Codex, which reports a turn's prompts only
  when the turn ends, the end of its previous turn (or the launch). Before
  this, a Codex agent that submitted during its turn was listed as stopped
  (`promptStart`).
- **A failed say claims nothing (review round 1).** `say` claims the hold
  only once tmux took the text, as of when typing began. Before, a claim
  made before a failed paste gave the developer's typing in the next ten
  minutes to the delegate.
- **The item.** `stoppedItem` (`src/view.ts`) lists `[stopped]` after
  `stopped-after` minutes, counted from the first idle event after the last
  prompt (Claude's later `idle_prompt` notification does not move it).
  The action gives a `tmux capture-pane` command (`readCommand`), which
  prints the screen without attaching, and the attach command to answer.
  No delegation covers the item. `idleTurns` skips such a session, so the
  30-minute item does not list it twice.
- **Briefing wording.** "A PR body" is in the permission list for the
  author only: no other role drafts one, and `test/documents.test.ts`
  holds that the reviewer's briefing does not mention PR bodies.
- **`test/e2e-agents.test.ts`.** It waited for "idle", which
  `SessionStart` alone gives before the briefing's turn begins, so it
  could read the agents view mid-turn. It failed 1 of 3 runs on `main`
  (Run) and every run with the longer briefing. It now waits for the fake
  agent's `turn-end` marker too. Its last step now expects `[stopped]`,
  not an idle turn: the briefing asked for a submission and none came.
- **Simulator.** Invariant `stopped-item` (`test/sim/invariants.ts`):
  no session is judged stopped when the developer typed into it after
  Callboard's last handoff and Callboard had read that hook. It uses the
  world's record of typed prompts, not Callboard's.

- **No client list (added to scope).** A lead relayed the developer's
  request on 2026-11-30: the convergence prompts' `NO_CLIENT_NAMES` line
  sent authors to `callboard client list` to learn which names count.
  The lane rule refuses that command, and each refusal reached attention
  as `[signal-rejected]` (on two tasks that day). The line now says that
  the private-name check already covers every name the developer marked
  (`privacy.names`); beyond it, the author removes only clients it saw in
  its brief, task, or thread, and needs no list. It still says "client",
  never "customer", which the lanes test reserves for the other client's
  name. `test/followup.test.ts` checks that neither prompt names a client
  list.

## Evidence

- Run: `npm test -- test/speakers.test.ts`: 9 pass, including the review
  round 1 reproductions (a submission during a Codex turn; a failed say).
  Earlier: 7 pass. Covers criteria 1–3
  in process, with Codex's notify through the real hook command.
- Run: `npm test -- test/e2e-say.test.ts`: 1 pass. It covers a fake-harness
  worker that ends its turn with a question; `[stopped]` after 2.5
  minutes; `say` refused without `--as` or `own-holds`, and for a forged
  `[callboard` text; then said, received, its hold delegated, `status`
  `Last` naming it, and release.
- Run: `npm run sim -- --seeds 60 --jobs 4`: 0 failed; the stopped
  judgment was exercised in 37 of 60 runs. One run reported a session
  stuck working, the existing progress check, not a failure of this
  change.
- Run: with the developer exception removed from `unsignalledStop`,
  `npm run sim -- --seeds 40 --no-shrink` failed `stopped-item` on seeds
  6, 31, 32, and 36; the code was restored.

- Run: `npm run check`: typecheck clean; unit 283 passed, end-to-end 113
  passed, nothing left behind. An earlier full run passed every test but
  left one empty `cb-test-*` directory; it did not recur in the next full
  run or in four of five repeats of the new unit tests run alone (the
  fifth ran out of time waiting for a test slot), and its source was not
  found.

## Outcome

Shipped on branch `speaker-tags`, which merges it. Agent review by
codex-reviewer took three rounds. Round 1, on `70b2828`, had two findings:
a Codex agent that signalled during its turn was listed as stopped, and a
`say` that tmux did not take left a typing claim that gave the
developer's next typing to the delegate. Both were fixed in `d7a9f9b`
("When the owed prompt arrived" and "A failed say claims nothing" above).
Round 3, on `d7a9f9b`, converged with no findings. The reviewer ran
typecheck, `git diff --check`, and `test/speakers.test.ts` with
`test/e2e-say.test.ts` (9 and 1 passed, with the leftover check). It did
not rerun the full suite or the simulator; its review rests on the
author's full run below.

The criteria hold:

1. Met. The author's, reviewer's, and worker's briefings, and the docs
   template's roles built from them, carry "Who is talking to you"
   (`test/speakers.test.ts`).
2. Met. `say` arrives tagged with the `[callboard say M<n>]` marker, is
   confirmed received, holds as the delegate's own hold, creates no
   developer typed hold, refuses a forged `[callboard` text, and, since
   round 1, claims nothing when tmux did not take the text
   (`test/speakers.test.ts`, `test/e2e-say.test.ts`).
3. Met. `[stopped]` appears after `stopped-after` when Callboard or a
   delegate spoke last, not when the developer typed last, not while
   background work runs, and clears on a signal, including one sent
   during a Codex turn (`test/speakers.test.ts`, `test/e2e-say.test.ts`);
   simulator invariant `stopped-item` held over 60 seeds and failed when
   the developer exception was removed (Evidence).

`npm run check` on `d7a9f9b` passed in full: typecheck clean; unit 285
passed, end-to-end 113 passed; nothing left behind.

After PR #41 opened, `speaker-tags` was rebased onto `origin/main` at
`4461472`: PR #37 (long briefs and delegate retry), #38 (the approval
dialog's diff and preview), #39 (two end-to-end runs at once), and #40
(ideas). An earlier merge of `ea568b7` (#37 and #38) at `2668a44`, which
review round 5 converged on, was flattened into the rebased commits. The
conflicts kept both sides: `ready` gains #37's `retry` and `launch
abandon`, and `own-holds` keeps `say` (`src/delegate.ts`,
`docs/design-m1.md`); each briefing carries #40's ideas line and then
"Who is talking to you"; the worker's report bullet changed as described
under Briefings. #37 writes a briefing over 8 KB to
`<home>/briefings/L<n>.md`; that file holds the same text, so it carries
"Who is talking to you", and `test/e2e-long-briefs.test.ts` now checks it.
Run: `npm run check` on the rebased branch: typecheck clean; unit 319
passed, end-to-end 119 passed; nothing left behind.

## Deferred or Reopen Items

- A dismiss for `[stopped]`, if the developer reads an agent's reply and
  wants the item gone without typing into the session.
- Retire `callboard typing` once leads use `say`.

## Appendix: Skills Invoked

- `engineering-journal` — this entry: opened, updated after review
  round 1, and closed.
