---
status: shipped
opened: 2026-11-28
updated: 2026-11-29
prs: [1]
---

# Hold delivery to a session the developer typed into

## Goal

Stop Callboard from pasting a handoff into a conversation the developer is
having with an agent. The empty-input-box check already stopped a paste
while the developer was typing. It did not cover this sequence: the
developer asks the agent something, the agent answers and goes idle, and
Callboard pastes its pending handoff into the middle of that conversation.
This was Callboard task `callboard.3`.

## Decision Criteria

From the task brief, written before the work (the brief is kept outside
the repository; its criterion is copied here):

- An end-to-end test shows a pending handoff, the developer typing, the
  agent going idle, nothing pasted, `callboard release`, and then the
  handoff delivered.
- Without the change, the same test shows the paste landing after the
  typed prompt.
- No prompt text is stored: hook events keep only the event name, session
  ID, transcript path, notification type, and nonces.

## Scope

Sessions Callboard launched. Sessions recorded with `callboard assign` are
never delivered to, so they need no hold.

## Evidence

- **Test for the first criterion:** `a typed prompt holds a pending
  handoff until the developer releases the session`
  (`test/e2e-typed.test.ts`). The record does not show this test run
  against the code before the change, so the second criterion is
  unverified.
- **Ordering test:** `a turn that ends with a typed prompt is held in the
  pass that would have delivered` (`test/typed-hold.test.ts`). Codex
  reports a prompt only when its turn ends, which is also when the session
  turns idle, so the hold must land in the same pass.
- **Review finding (round 1, P2, at 4626aa1).** The Codex hook joined all
  of a notification's `input-messages` before extracting nonces, so one
  Callboard nonce exempted the whole notification. Given a launch briefing
  and a typed message in one notification, the reviewer's reproduction sent
  the handoff instead of holding it. Fixed in 4f773f1: the hook judges each
  input message and writes one `typed` flag to the spool entry; the flag is
  not stored in `hook_events.payload`. Tests: `a turn whose input mixes a
  Callboard prompt with a typed one is held` (which the author reports
  failing before the fix) and `a turn whose inputs all carry Callboard
  nonces, or that has no input, does not hold`.
- **Review result.** Converged at round 3 on 4f773f1. `npm run check`
  passed with 52 tests (measured by the reviewer).
- **Live run.** Delivery was on for the `callboard` initiative, and this
  task ran without a manual relay: three handoffs, each sent within 2.5 s
  of its triggering event (measured; see the
  [M1 core entry](2026-11-28-m1-core.md)).

## Design and Implementation

Every prompt Callboard sends carries a nonce: `[callboard launch L<n>]`,
`[callboard handoff H<n>]`, or `[callboard shadow relay]`. A prompt without
one, reported by a launched session, means someone typed into it. For
Claude the prompt is `UserPromptSubmit`'s `prompt`; for Codex it is each of
`agent-turn-complete`'s `input-messages`. Callboard records a hold on the
participant (time and hook event, never the prompt text). While it stands,
handoffs stay pending, `attention` shows a `[typed]` item with the
`tmux attach` and `callboard release <participant>` commands, and `status`
shows the hold. A prompt typed before the release never holds. Details:
`docs/design-m1.md`, "When Callboard types into a session".

Commits 4626aa1 and 4f773f1, merged into `m1-core` at 454e05f and shipped
to `main` in #1 (ae54b1e).

## Outcome

Shipped in #1. The hold works in the fake-harness tests and in the
reviewer's reproduction. The author's change also stopped a Codex turn
with empty `input-messages` from holding, which the reviewer accepted.

**Later change.** The rule above, that a prompt without a nonce means
someone typed, held as shipped in #1. #7 (merged as f909dab) narrowed it:
a prompt made only of Claude Code's own `<task-notification>` or
`<agent-message>` blocks never holds. See
[Ignore harness-internal prompts in the typed-prompt hold](2026-11-29-typed-hold-internal.md).

## Derived Documents

- `docs/design-m1.md`, "When Callboard types into a session".
- `docs/design.html`, the delivery checks.

## Deferred or Reopen Items

- No live Codex turn with more than one input message has been observed.
  The author assumes Codex sends one paste as one message. If a large paste
  were split, the parts without the nonce would hold delivery, which fails
  safe: the handoff is held and shown in `attention`, never pasted.

## Appendix: Skills Invoked

- The record is incomplete: this entry was written on 2026-11-29 from Git
  history and the `typed-prompt-hold` review thread, and neither names a
  skill invoked during the effort.
