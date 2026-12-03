---
status: open
opened: 2026-12-02
updated: 2026-12-02
---

# Name a session by its agent name in task and attention text

## Goal

The developer, 2026-12-03: "in \"claude-author (author, claude, profile
/home/yao/.claude)'s turn\", I think \"claude-author\" is enough
information, nothing in the parentheses seem necessary for me to know in
a task view."

Write the agent name alone wherever the task and attention views name a
session in a sentence, and keep harness and profile where they are the
point. Callboard task `callboard.72`. Lifecycle mode: single-PR.

## Scope

Shortened to the agent name:

- The task's `Next` line (`describePrediction` in `src/engine.ts`), which
  `status`, the console, park, and `tick` output share.
- Attention items in `src/view.ts`: `[stopped]`, `[profile]`,
  `[launch-failed]`, `[launch-unconfirmed]`, `[launch-ambiguous]`,
  `[permission]`, `[relay]`, the idle and external-turn items, and the
  asker of a `[decision]` question.

Unchanged, because harness or profile is what the reader checks there:
`plan` and `start` output, the participant lines of `status`, the agents
view, `lanes show`, and the paste instruction when delivery is off
(`src/cli.ts`). The `[profile]` item's problem text already names the
profile or binding at fault.

## Design and Implementation

An agent name says the harness and role by convention (`claude-author`,
`codex-reviewer`), so the text drops the parentheses. A custom template can
give two sessions of one task the same name; then the text adds the role,
`codex-author (author)`, so they stay apart.

- `Assigned` (`src/core/predict.ts`) gains an optional `shared` flag, set
  by `assigned()` in `src/engine.ts` when another participant of the task
  has the same agent name. `describePrediction` reads it; the prediction
  key does not, so recorded predictions are unaffected.
- `sessionName()` in `src/view.ts` does the same check for attention items,
  naming the role by the template's label.

## Evidence

- `test/speakers.test.ts`: a new test checks the `[stopped]` item and the
  `Next` text with one name, and again after the reviewer takes the
  author's name.
- The end-to-end assertions on these strings (`e2e-say`, `e2e-restart`,
  `e2e-launch`, `e2e-delegation`, `e2e-solo`) now expect the short form.

## Outcome

Open until the review converges and the PR merges.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
