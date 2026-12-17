---
status: shipped
opened: 2026-12-16
updated: 2026-12-17
prs: [144]
beta_skills: [pr-guide]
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

Shipped: the rule's new wording in `src/core/writer.ts`, and the design
note's account of it. Branch `writer-close` merges it, as PR #144. The
review converged in round 1 at `575d25a`.

- The test in `test/writer.test.ts` failed on the old wording ("the rule
  names the task command callboard answer in full") and passes now. It
  checks the rule in all three forms of the prompt: with an input, without
  one, and in a lane.
- The full check passed on a clean tree at `575d25a`.

Not verified: that Codex's review now allows the command. That shows only
in a live writer session, on the first input it closes after this merges.
A further rejection would show as `[writer-waiting]`, and its reason is in
the session's rollout.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: "A material limitation belongs in the opening when
  omitting it would make the promised result misleading" put the
  unconfirmed live behavior above the decisions; the advisor's suggestion
  for the body had it last, as a verification note.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging`: read both rejections in the rollouts
  before changing the prompt, which showed that the full command name
  alone would not do.
- `superpowers:test-driven-development`: the failing prompt test first.
- `pr-guide` (beta): the PR body.
- `engineering-journal`: the close of this entry.
