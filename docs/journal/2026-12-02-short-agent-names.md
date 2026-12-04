---
status: shipped
opened: 2026-12-02
updated: 2026-12-04
prs: [64, 90]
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

The task and attention views show the agent name alone when it identifies
one session on the task. If two sessions share the name, the text adds
the role in parentheses, as in `codex-author (author)`.

Callboard names each planned session after its harness and role, even with
a custom template. This gives the planned author and reviewer distinct
names (`callboard@4482f98:src/launch.ts:276`). For an external participant,
`callboard assign` records the name supplied with `--agent`. Assigning the
external author the planned reviewer’s name creates a collision on that
task (`callboard@4482f98:src/cli.ts:2975`).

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

### Reproducing a shared name

To reproduce the collision, follow
[Demo 2’s shared-name example](../demo-m1.md#demo-2-submission-review-revision).
On a fresh demo, plan `demo-a.1`, then use the example’s `assign` command
to give the external author the planned reviewer’s name, `codex-reviewer`.
Now `callboard start demo-a.1` launches only the reviewer. A reviewer’s
checkout is detached, so this launch never creates the task branch
(`callboard@4482f98:src/launch.ts:440`). Run the commands below from the
Callboard repository root used in Demo 1. Its `bin/callboard` runs the
code in that checkout (`callboard@4482f98:bin/callboard:5`). Give the
external author a separate worktree on the task branch. Callboard accepts
the commit from that worktree because it shares the repository’s Git
directory (`callboard@4482f98:src/engine.ts:490`).

```sh
git worktree add -b demo/a ../demo-a-author main
# Write ../demo-a-author/docs/demo/retry-policy.md using docs/demo/spec.md.
(
  cd ../demo-a-author || exit 1
  git add docs/demo/retry-policy.md &&
    git commit -m "Draft the retry policy note" &&
    callboard submit --task demo-a.1 --revision HEAD --input docs/demo/spec.md
)
```

After the watcher or `callboard tick` processes the submission,
`callboard status` shows `codex-reviewer (reviewer)'s turn` in `Next`.
The suffix is the underlying role.

To see the template’s label, use a second task. The built-in `docs`
template names its Claude session `claude-reviewer` after the underlying
role, `reviewer`. Its display label for that role is `editor`
(`callboard@4482f98:src/launch.ts:78`). A docs task needs a reader and
their goal before it can start (`callboard@4482f98:src/docs.ts:110`).

```sh
callboard task add demo-a --repo . --branch demo/a-docs --template docs \
  --title "Retry policy note" --brief-file docs/demo/brief-a.md \
  --reader "A client maintainer who wants to implement the retry policy"
```

Use the task ID printed by `task add` in place of `TASK_ID` below.
Assign the external author the planned reviewer’s name, then reuse the
first task’s draft on the new branch.

```sh
callboard plan TASK_ID
callboard assign TASK_ID --role author --agent claude-reviewer \
  --harness codex --profile ~/.codex
callboard start TASK_ID
git worktree add -b demo/a-docs ../demo-a-docs-author main
(
  cd ../demo-a-docs-author || exit 1
  git cherry-pick demo/a &&
    callboard submit --task TASK_ID --revision HEAD --input docs/demo/spec.md
)
```

Once the watcher or `callboard tick` processes this submission,
`callboard status` shows `claude-reviewer (reviewer)'s turn` in `Next`.
Run `callboard park TASK_ID`, then immediately check `callboard status`
and `callboard attention`. While the reviewer owes a handoff note, the
`Parked` line and the `[parked]` item show `claude-reviewer (editor)`.

When you finish the demo, remove the two external author worktrees from
the Callboard repository root.

```sh
git worktree remove ../demo-a-author
git worktree remove ../demo-a-docs-author
```

### Test coverage

Both regression tests create the collision directly in SQLite:

- In `test/speakers.test.ts`, the test whose name begins “task and attention text name a session by
  its agent name” starts with a Codex author. It checks that `Next` and
  `[stopped]` show `codex-author` alone. Its comment describes the
  `callboard assign` route. The test sets the external reviewer’s name to
  `codex-author` and checks that `Next`, `[stopped]`, and `[typed]` show
  `codex-author (author)` (`callboard@4482f98:test/speakers.test.ts:238`).
- In `test/park-shutdown.test.ts`, the test whose name begins “two sessions of one name are told
  apart by role in the park lines” names both participants `helper`. It
  checks that the `Parked` line and `[parked]` item list `helper (author),
  helper (reviewer)`. After the author’s note arrives, it checks that the
  `Parked` line names only `helper (reviewer)` as owing a note
  (`callboard@4482f98:test/park-shutdown.test.ts:169`).

Only these two tests create a same-task name collision. Their assertions
cover `Next` on the author’s turn, `[stopped]`, `[typed]`, the `Parked`
line, and the `[parked]` item. Both bypass `callboard assign`. The
external-author assignment in Demo 2 and shared names in other displays
therefore lack regression coverage. Examples include `Next` on the
reviewer’s turn, the docs reviewer’s `(editor)` label, the relay’s paste
destination, and the `status` note lines.

Run both files from the repository root.

```sh
npm test -- test/speakers.test.ts test/park-shutdown.test.ts
```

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

PR #90 on branch `shared-session-names` corrects the explanation of the
collision in PR #64. The walkthrough shows how to assign an external
author the planned reviewer’s name. The coverage section identifies
which displays the two SQLite regression tests check. Review of the
correction converged in round 9 at `29bb286`, where `npm run check`
passed.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — the rule to rank review attention by the cost of a
  missed defect led the body to name one real inconsistency: in a docs
  task with a shared name, the `Next` line shows the raw role
  (`reviewer`), while attention shows the template's label (`editor`).

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
- `pr-guide` (beta) — the body of PR #64.
