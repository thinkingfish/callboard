---
status: shipped
opened: 2026-11-30
updated: 2026-11-30
prs: [29]
---

# Decide a handoff's arrival by events, not by elapsed time

## Goal

Under load, the exchange and convergence end-to-end tests failed with a
handoff held for the developer although the agent had received it and
answered. The same can happen in real use. Stop Callboard from judging
whether a handoff arrived by how much time has passed while the evidence
can still come. This is Callboard task `callboard.31`, the product fix of
the test fixes the developer split into separate tasks on 2026-11-29.
Lifecycle mode: single-PR.

The task also carries two small fixes found on 2026-11-29: the prediction's
reason printed a submission's revision as typed ("author submitted HEAD"),
and `callboard close` kept a worktree merged into `origin/main` when the
local `main` was behind.

## Decision Criteria

From the task brief, written before the work:

1. Every decision Callboard makes by elapsed time while an expected event
   may still arrive is listed here, each with what was done about it.
2. A reply (a round or a submission) that follows a handoff is evidence
   that the handoff was received. A confirmation that arrives late is
   accepted. A delivery is not reported as uncertain while a later event
   shows it arrived. Timeouts decide only when to tell the developer
   something may be wrong.
3. Tests reproduce the race deterministically with the test clock
   (`callboard.29`) and delayed fake-agent hooks: the reply arrives before
   the confirmation, and the confirmation is late by more than any timeout.
4. `npm run check` passes.

Done when the reproductions pass. Whether the exchange and convergence
tests stop failing under load for this reason is checked by the test task's
loaded runs, not here.

## Scope

In: the delivery path in `src/engine.ts` (send, receipt, interrupted send),
how attention, status, and the console report a handoff with no receipt,
`callboard handoff resolve`, a `receipt-timeout` setting, the fake agent's
held hooks, the reason text in `src/core/predict.ts`, and close's merged
check in `src/close.ts`. Out: tests that wait in real time for real
processes (the separate test task, `test-event-waits`).

## Evidence

- **The failure was not what the brief guessed.** The brief pointed at the
  reconciliation of an interrupted send (`handoff-reconciled`,
  `handoff-uncertain`). Saved logs of loaded runs from other tasks' sessions
  (the `adaptive-test-slots` and `agent-lanes` authors' scratch
  directories, 2026-11-29) show the cause in every failure that matched:
  `[handoff-uncertain] … the prompt is sitting unsubmitted in
  fake-reviewer's input box`, in `e2e-docs`, `e2e-followup`, `e2e-console`,
  `e2e-restart`, `e2e-typed`, and `e2e-typed-internal` as well as the
  exchange tests. `deliverPending` waited 1.2 s after Enter, read the
  screen, and marked the handoff `uncertain` if the input box held the
  handoff's nonce.
- **Mechanism.** `composerDraft` takes the last line that starts with `❯`
  as the input box. While the fake agent is busy, its screen shows its log,
  which echoes the prompt as `❯ [callboard handoff H1] …`, above a
  `✻ Working…` status line with no `❯`. When the agent had not finished
  within 1.2 s, as under load, the echoed prompt read as an unsubmitted
  draft. Nothing ever moved an `uncertain` handoff back, so its round was
  never counted as acted on, and the next turn waited for the developer.
- **Reproduced on `main`** (measured, this session): the new
  `test/e2e-receipt.test.ts` run against `main`'s `src/` with this branch's
  fake agent fails all three tests. In the second, H1 is `uncertain` right
  after it is sent, while the reviewer waits for the test's go-ahead. In
  the third, the uncertain handoff stays uncertain after its hook arrives.
  On this branch all three pass.

## Decisions by elapsed time

Every place in `src/` that decides by elapsed time, found by searching for
`nowMs()`, `Date.parse`, timeouts, settings in seconds or minutes, and
`Atomics.wait`:

| Decision | Event it could miss | Verdict |
| --- | --- | --- |
| Delivery: screen read 1.2 s after Enter; prompt still in the input box → `uncertain` (`deliverPending`) | the prompt hook, the reply | **Fixed.** Removed. Receipt is decided by evidence each pass (below). |
| Interrupted send (`sending` found by a later pass) → `uncertain` at once (`reconcileSending`) | a hook or reply after that pass | **Fixed.** Still `uncertain` at once, since resending could deliver twice, but later evidence makes it sent and clears the item. |
| `delivered` event stamped after the paste, so the session's own `Stop` could order before it if Callboard was slow to record the send (`eventState`) | the session's `Stop` | **Fixed.** Stamped when typing began. |
| Launch confirmation: `unconfirmed` after launch-timeout (`reconcileLaunches`) | `SessionStart`, the transcript | Already event-driven. Hooks and the harness's records still confirm an unconfirmed launch; the timeout only reports. |
| Typed-hold attribution to a delegate within `CLAIM_WINDOW_MS` of its claim (`holdCausedBy`) | none late | Kept. It compares the hook's own time with the claim's, so a hook read late is attributed the same. |
| Typed prompt before or after a release (`noteTypedPrompt`) | none late | Kept. It compares the hook's own time with the release time. |
| Skills check of a round final 5 min after the round (`SETTLE_MS`, `src/docs.ts`) | a skill hook or rollout line later than that | Kept, deferred (below). It bounds re-reading Codex rollouts, and the check only holds the round for the developer, who decides. |
| Close: session left running after close-grace; a close presumed dead after close-grace plus 30 s with no progress (`closeInProgress`) | `SessionEnd` | Kept. Both only report (`[close-left]`), and the kill needs `--force`. |
| Watcher health, idle turns, idle cleanup, stale delegation | none | Kept. Each only tells the developer. |
| `settledIdle`: screen unchanged for 0.8 s before typing | none | Kept. A precondition for typing, not an inference that something happened. |
| Caches and polls: repository visibility, gh login, the console's PR list, PR polling, the sweep interval | none | Kept. None infers an event. |

## Design and Implementation

See "Restarts and uncertainty" in `docs/design-m1.md`. The choices that
were not obvious:

- **A receipt, not a status.** A handoff keeps its statuses; receipt is two
  columns, `received_at` and `receipt` (the evidence in words). A sent
  handoff with no receipt is not a failure, only not confirmed yet, so it
  stays `sent` and the recipient looks busy until its `Stop`. Each pass
  (`confirmReceipts`) records the first evidence it finds, strongest
  first: a round signed after the handoff, the read position, a signal
  from the recipient, the nonce in a hook of the session it was typed into
  (`launch_id`, not the latest launch), the nonce in the transcript.
- **A signal is a reply.** A submission, question, report, or PR the
  recipient sent after Callboard began typing counts. It is compared by
  the time its sender wrote it (the spool's `at`), so submissions and PRs
  now store that time rather than the time a pass read them. Questions and
  reports already did.
- **The timeout only tells.** After `receipt-timeout` (60 s, as
  launch-timeout) with no evidence, attention lists `[handoff-unconfirmed]`
  and status says so on the recipient's line. The item says what to do:
  press Enter in the session if the prompt sits in the input box, or
  `handoff resolve --delivered|--resend`. Whether the screen shows the
  prompt is a hint in the item's text, never a decision.
- **`--resend` deletes the `delivered` event** of the send it replaces, so
  the recipient does not look busy forever and the resend can go once it
  is idle.
- **Handoffs sent before the upgrade are left alone.** A
  `receipts_since` setting, written once when the database is opened, as
  `followups_since` is, keeps every old sent handoff from showing as
  unconfirmed.
- **The fake agent's held hooks.** `<role>.hooks-held`: while the file
  exists, hook events queue in order, and they are sent once it is
  removed. With the transcript off (`<role>.drop` = `transcript`), the test
  decides when the prompt hook arrives. The `waitFor` action makes the
  agent wait for a file before it replies.
- **Reason text.** `submitted()` in `src/core/predict.ts` prints the
  resolved commit, short, with the revision as typed in parentheses when
  that was not the commit itself: "author submitted 3f2a9c1e07 (HEAD) for
  review". The prediction key does not include the reason, so no new
  prediction is recorded.
- **Close's merged check.** `baseRefs` in `src/close.ts` checks the local
  base, `origin/<base>`, and origin's default branch, each once if it
  exists, as `mergedDecision` in `src/core/merged.ts` does for queued
  tasks. When none holds the commit, the message names every ref checked.

## Outcome

Shipped on branch `handoff-race`, which merges this entry. Review converged
at round 1 (codex-reviewer, commit 81c925d) with no findings.

Against the criteria:

1. Elapsed-time decisions listed: met. The table above gives each one and
   what was done about it. Three were fixed; the rest only tell the
   developer, or compare event times rather than read times. One is
   deferred: the skills check's settling window.
2. Events decide: met. A reply is the receipt on its own, a late
   confirmation is accepted, an uncertain send clears itself on evidence,
   and the receipt timeout only lists `[handoff-unconfirmed]` in attention.
3. Deterministic reproductions: met. `test/e2e-receipt.test.ts` (three
   tests) passes on this branch and fails on `main`. On `main` the second
   test hits the loaded-run failure every time: the handoff is
   `uncertain` while the reviewer is busy.
4. `npm run check`: met (measured, this session: 194 unit and 94
   end-to-end tests, 319 s, with other sessions' work on the machine). The
   first full run failed one unit test, `test/queue.test.ts`, which
   expected the old reason text "revision HEAD"; it now expects the
   resolved commit.

Not measured here: whether the exchange and convergence tests stop failing
under load. The test task's loaded runs check that.

## Deferred or Reopen Items

- **Skills check settling (`SETTLE_MS`).** A skill hook ingested more than
  5 min after a round does not clear a failing skills check. Making it
  event-driven means re-checking when a new observation for that session
  arrives, which needs the observation's ingest time and, for Codex, a
  re-read of the rollout. Reopen if a late hook is ever seen to cause a
  wrong `[skills]` item.
- **`composerDraft` reads a busy screen's history as a draft.** It no
  longer decides anything, but it also guards typing (`settledIdle`) and
  close's check. There it errs toward not typing, which is safe.

## Appendix: Skills Invoked

- `engineering-journal` — the entry's structure and lifecycle.
