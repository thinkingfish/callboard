---
status: shipped
opened: 2026-11-29
updated: 2026-11-29
prs: [7]
---

# Ignore harness-internal prompts in the typed-prompt hold

## Goal

Stop false typed-prompt holds. The hold from the
[typed-prompt hold entry](2026-11-28-typed-prompt-hold.md) treats any
prompt without a Callboard nonce as the developer typing. Claude Code also
fires `UserPromptSubmit` for prompts it submits itself: a
`<task-notification>` when a background command or agent finishes, and an
`<agent-message from="…">` when a background subagent reports back.
Neither carries a nonce, so each held delivery to its session until
someone ran `callboard release`. This happened twice on 2026-11-29, on the
journal task and on a cache-rs task; in both, the transcript showed a
queued `<task-notification>` and no typed text (PR #7 body). This was
Callboard task `callboard.10`.

## Decision Criteria

The record does not include the task brief, so no criteria written before
the work are available. The PR body states what was tested: a
harness-submitted `<task-notification>` mid-turn does not hold a pending
handoff, and typed text in the same position still holds.

## Scope

How a hook event's prompts are judged for the hold, for Claude Code
prompts and Codex input messages. Not in scope: other internal prompt
forms either harness may submit.

## Evidence

- **Live observation.** `<task-notification>` was seen live in
  `callboard.9`, reported as `UserPromptSubmit` (commit 8f07b06 message).
  `<agent-message from="…">` was seen in a probe session with a logging
  hook (same source). Both forms were observed in Claude Code 2.1.332
  (`HARNESS_INTERNAL_PROMPTS` in `src/adapters/harness.ts`). These are the
  author's observations; the reviewer did not repeat them.
- **Tests** (`test/e2e-typed-internal.test.ts`): `a prompt the harness
  submits by itself does not hold delivery` and `typed text alongside a
  harness notification still holds`. Unit tests: `harness-internal
  prompts are told apart from typed ones` and `prompts are judged one by
  one, keeping only nonces and flags` (`test/harness.test.ts`), and `a
  harness-internal input message does not hold; typed text beside it
  does` (`test/typed-hold.test.ts`).
- **Review result.** Codex converged at round 1 on 8f07b06 with no
  findings and no open questions. `npm run check` passed with
  typecheck and 86 tests (measured by the reviewer, in the
  `typed-hold-internal` review thread).

## Design and Implementation

- **Per-prompt judgment.** `judgePrompts` (`src/adapters/harness.ts`)
  marks a prompt internal only when every part of it is a recognized
  internal block. Any other text in the same prompt still holds. Codex
  input messages get the same judgment, one message at a time.
- **Nonces inside an internal prompt are ignored,** because a
  notification can quote a command line that contains one. The reviewer
  agreed: quoted command text is not evidence that a handoff arrived.
- **Stored data.** The hook event gains an `internal` flag and still keeps
  no prompt text.
- **Fake harness.** A `notify` action submits such a prompt mid-turn.

Commit 8f07b06. #7 merged on 2026-11-29 as f909dab.

## Outcome

Shipped in #7. A prompt made only of `<task-notification>` or
`<agent-message>` blocks no longer holds delivery.

## Derived Documents

- `docs/design-m1.md`, "When Callboard types into a session".
- `docs/design.html`, the delivery checks.

## Deferred or Reopen Items

- **Unrecognized internal forms still hold.** Another prompt form that
  Claude Code or Codex submits by itself keeps the old behavior and holds.
  That fails safe: a false hold that `callboard release` clears (PR #7
  body).
- **Text match only.** Nothing authenticates where a message came from. A
  typed prompt made only of one of these wrappers would also pass as
  internal (PR #7 body).
- **Transcript fallback unchanged.** The reviewer noted that the existing
  transcript substring fallback for delivery evidence can still see a
  quoted nonce. Dropping internal nonces prevents a false acknowledgment
  from the hook, not from that fallback (review thread, residual risk).

## Appendix: Skills Invoked

- The record is incomplete: this entry was written on 2026-11-29, after
  the effort, from PR #7, commit 8f07b06, and the `typed-hold-internal`
  review thread, and none of them names a skill invoked during the
  effort.
