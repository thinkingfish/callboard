---
status: shipped
opened: 2026-12-02
updated: 2026-12-02
prs: [64]
beta_skills: [pr-guide]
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
  `[permission]`, `[typed]`, `[relay]` (its paste destination too), the
  handoff items, `[close-left]`, the idle and external-turn items, and
  the asker of a `[decision]` question; `[session-ended]` in
  `src/park.ts`. Identifiers such as the participant ID and the tmux
  session stay in the item's command (`callboard release <id>`, the
  attach command).

Unchanged, because harness or profile is what the reader checks there:
`plan` and `start` output, the participant lines of `status`, the agents
view, `lanes show`, and the paste instruction when delivery is off
(`src/cli.ts`). The `[profile]` item's problem text already names the
profile or binding at fault.

## Design and Implementation

Callboard names each planned session after its harness and role, even with
a custom template (`callboard@4482f98:src/launch.ts:276`). For an external
participant, `callboard assign` records the name supplied with `--agent`
(`callboard@4482f98:src/cli.ts:2975`). To reproduce the collision, follow
[Demo 2’s shared-name example](../demo-m1.md#demo-2-submission-review-revision).
Before starting the pair, assign the external author the planned reviewer’s
name, `codex-reviewer`, on the same task. After submission, `Next` shows
`codex-reviewer (reviewer)'s turn`. The suffix is the underlying role.
Attention uses the template’s role label, so on a docs task the same
reviewer appears as `codex-reviewer (editor)`.

The regression test first checks that `Next` and the `[stopped]` item show
the author’s name alone. Its comment points to `callboard assign` as a way
to create a collision. The test itself sets the reviewer’s name to the
author’s name directly in SQLite, then checks that `Next`, `[stopped]`,
and `[typed]` show `codex-author (author)`
(`callboard@4482f98:test/speakers.test.ts:238`).

- `Assigned` (`src/core/predict.ts`) gains an optional `shared` flag, set
  by `assigned()` in `src/engine.ts` when another participant of the task
  has the same agent name. `describePrediction` reads it
  (`callboard@4482f98:src/engine.ts:1232`). The prediction key omits it,
  so recorded predictions are unaffected.
- `sessionName()` in `src/view.ts` does the same check for attention items,
  naming the role by the template's label (`callboard@4482f98:src/view.ts:632`).
- Review round 1 found sentences the first revision missed: the relay's
  paste destination and the handoff items kept the bare name when two
  sessions shared it, and `[typed]`, `[session-ended]`, and `[close-left]`
  kept the role prefix or the harness and tmux session. All now use the
  same name.
- Review round 3 found the park text in `status` and attention
  (`parkLine`, `parkedItem`, the lost sessions' times, and the `status`
  note lines) still listing bare names, so two sessions named `helper`
  read `helper, helper`, and once one note was in, the line did not say
  which role still owed one. These use `sessionName` too. The event log
  and the `park` command's own output are not views and keep their text.
- Left as is: the console's attach note (`author fake-author's session`,
  `attachOf` in `src/board.ts`) and the `park` command's output, which
  name the role before the agent but no harness or profile.

## Evidence

- `test/speakers.test.ts`: a new test checks the `[stopped]` item and the
  `Next` text with one name, and again, with the `[typed]` item, after
  the reviewer takes the author's name.
- `test/park-shutdown.test.ts`: a new test checks the parking status
  line and attention item with two sessions named `helper`, before and
  after one note is in.
- The end-to-end assertions on these strings (`e2e-say`, `e2e-restart`,
  `e2e-launch`, `e2e-delegation`, `e2e-solo`, `e2e-park`, `e2e-close`,
  `e2e-close-race`, `e2e-typed`) now expect the short form, and the
  `[close-left]` ones check the tmux session in the item's action.

## Outcome

Shipped on branch `short-agent-names`. The task's `Next` line, the
attention items, and the park text in `status` and attention name a
session by its agent name alone, adding the role only when two sessions
of a task share a name. Review converged in round 5 at `0a8454e`, after
two rounds of findings. Round 1 found sentences that kept the role,
harness, or tmux session, and relay and handoff text that left two
sessions of one name indistinguishable; round 3 found the same ambiguity
in the park text. Verified by `npm run check` at `0a8454e`: typecheck clean, 663
tests, 0 failures.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — the rule to rank review attention by the cost of a
  missed defect led the body to name one real inconsistency: in a docs
  task with a shared name, the `Next` line shows the raw role
  (`reviewer`), while attention shows the template's label (`editor`).

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
- `pr-guide` (beta) — the body of PR #64.
