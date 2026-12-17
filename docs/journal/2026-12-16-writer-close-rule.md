---
status: open
opened: 2026-12-16
updated: 2026-12-16
prs: []
---

# The writer's prompt no longer forbids its own close command

The writer may run `callboard writer close`, and its prompt now says so in
the same rule that forbids `callboard close`. Callboard task
`callboard.169`. Single-PR lifecycle: branch `writer-close`.

## Goal

The prompt said "Never run callboard answer, verdict, docs helped, plan,
start, or close", meaning the task command. Codex's automatic approval
review took "close" to cover `callboard writer close`, which settles a
queue input, and rejected it. The writer ended its turn without deciding,
and every input behind that one waited.

## Evidence

Both rejections are in the sessions' rollouts (Codex 0.177.4), as the
output of the rejected call:

- W20 (L850, 2026-12-15): "the trusted briefing explicitly says never run
  `close`; this would mutate Callboard workflow state without
  authorization."
- W69 (L924, 2026-12-16): "The briefing explicitly forbids running
  `callboard close`; this command mutates workflow state despite that
  direct restriction." By then the writer's notes held the developer's
  words that `writer close` is its own (N17), and its closing message
  cited them.

In both sessions the review let `callboard writer remember` through, so
the rule's wording stops the close, not a distrust of the writer's
commands in general.

## Decisions

- **State the exception in the rule itself.** W69 shows that an exception
  elsewhere in the prompt is not enough, and that the review can read even
  `callboard close`, named in full, as `callboard writer close`. The rule
  lists each task command in full, says it does not cover `callboard
  writer close` or `callboard writer task`, and says what `writer close`
  closes. `writer task` is named because it starts a task, which "start"
  could be read to cover.
- **Leave `[writer-waiting]` as it is here.** Saying that a command was
  denied means reading Codex's rejection text from the rollout, whose
  format is not documented, and pairing it with its call. That is a change
  of its own, proposed as an idea.

## Outcome

`test/writer.test.ts` checks the rule in all three forms of the prompt:
with an input, without one, and in a lane. Whether Codex's review now
allows the command shows only in a live writer session, on the first input
it closes after this merges.
