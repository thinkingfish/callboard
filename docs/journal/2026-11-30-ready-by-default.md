---
status: shipped
opened: 2026-11-30
updated: 2026-11-30
prs: [45]
---

# Ready by default: a task with nothing to wait for can start, and --hold keeps one back

## Goal

A task with nothing to wait for is `[ready]` as soon as it is added, so a
delegate holding the `ready` kind can plan and start it. A lead reported
that tasks added without `--after` never appeared as `[ready]`: a lead with
the `ready` delegation was refused ("<task> is not [ready]"), and the
developer had to start such tasks by hand.

The developer decided this on 2026-11-30: "since we developed ideas tab,
task is more about shovel-ready work, so this has shifted." `readyItem`
(`src/queue.ts`) listed a task as `[ready]` only when it waited for other
tasks and all of them had closed or merged. That encoded "starting new work
is the developer's decision". Since the ideas table (callboard.44), the
decision is made when an idea becomes a task.

This is Callboard task `callboard.51`. Lifecycle mode: single-PR.

## Decision Criteria

From the task brief, written before the work:

- A task added without `--after` or `--hold` is `[ready]` at once, and a
  delegate with `ready` can plan and start it.
- `task add … --hold`, `task hold`, and `task unhold` hold a task back
  before it starts; a held task is not `[ready]`, shows as held in status,
  the console, and attention's text, and a delegate's `plan` and `start` of
  it are refused, naming the hold. Holding is the developer's alone.
- `--after` behaves as before.
- The console's new-task form keeps Start now, Queue (now a ready task),
  and Discard, and gains a way to add the task held.
- Callboard still never starts a task by itself.
- `npm run check` passes.

## Scope

`src/queue.ts` (ready, held, and the stage and Start lines), `src/tasks.ts`
(`setHeld`), the schema (`tasks.held_at`), `src/cli.ts` (`--hold`,
`task hold|unhold`, help, and `start` ending a hold),
`src/delegate.ts` (the refusal and the kind's help), `src/notify.ts`,
`src/console.ts` and `src/console.html` (Hold in the plan step, `:hold`,
`:unhold`), and `docs/design-m1.md`.

## Evidence

- `src/queue.ts` `readyItem` before the change: `if (!ws.length || ws.some((w) => !w.done)) return null;`.
- `src/delegate.ts` refused `plan` and `start` with "a delegate starts
  only a task whose waited-for tasks have all closed or merged".

## Design and Implementation

- **Ready.** `readyItem` returns an item for any task that has not
  started, is not held, and has no unfinished waits; no waits counts the
  same as all waits done. Its text says why: "nothing to wait for", or the
  finished waits as before, and still that Callboard does not start it by
  itself. A no-wait item's time is the task's creation.
- **Stage.** The stage line marks the state: "queued, ready", "queued after
  callboard.16 (merged into main), ready", "queued, held", "planned, held,
  not started". A task still waiting has no mark, as before. The console's
  task pane and dimmed task row show the same stage.
- **Hold.** `tasks.held_at` (added by `addColumn`, null for existing
  tasks, so they become ready with no migration). `setHeld` in
  `src/tasks.ts` refuses a closed task and one that has started
  (`startedReason`), and logs a `task-hold` event. The developer may still
  start a held task; the start ends the hold and says so. `task` is no
  delegation's action, so a delegate cannot hold or release.
- **Held in attention.** The brief asks that a held task show as held in
  "attention's text". A held task raises no attention item: the developer
  held it on purpose, and a `[held]` item would ask for a decision just
  made. The hold shows in status's and the console's stage ("queued,
  held") and `Start` line, in the reply to `task add --hold`, and in a
  delegate's refusal. This is an interpretation, open to review.
- **Delegation.** `checkDelegated` asks `notReadyReason` why a task is not
  `[ready]`: the hold, or the open waits (named within the delegate's
  client lane).
- **Pushes.** With every new task now `[ready]`, notify-command would push
  one for each `task add` the developer just ran. A no-wait `[ready]` item
  carries `noPush`, so it is not pushed when it appears; a `[ready]` that
  came from a wait ending is pushed as before. This was not in the brief;
  it keeps the push for news, not for the developer's own action. Review
  round 1 found that the first version never pushed such an item, even
  after a delegate holding it went stale and it came back to the
  developer, which is news. `noPush` now gives way once the item's
  delegation is stale (`src/notify.ts`), and an end-to-end test covers
  the handback.
- **Console.** The plan step offers Start now, Queue, Hold, and Discard.
  `:hold` and `:unhold` act on a named task or the one in view. In the
  first version, Add and plan ran a plain `task add`, and Hold ran `task
  hold` afterwards. Review round 1 found the gap: with a `ready`
  delegation, the delegate could plan and start the new task while the
  developer read its plan, and Hold and Discard were then refused. The
  form now adds the task with `--hold` (the console passes `--hold=yes`);
  Queue runs `task unhold`, Hold runs nothing more, and Start now's start
  ends the hold. Queue (and Esc) closes the dialog at once and then
  releases; a release that fails leaves the task held and says so.

## Outcome

Shipped on branch `ready-by-default`, which merges it. The review
converged at round 3 (codex-reviewer, commit `6da1e39`), after two
findings in round 1, both fixed in `ceae7e1`: the console form added the
task ready, so a delegate could start it while the developer read its plan
(the form now adds it held), and a no-wait `[ready]` was never pushed, even
after its delegate went stale (it now is). Against the criteria:

1. Met. A task added without `--after` or `--hold` is `[ready]` at once
   (`test/queue.test.ts`, `test/e2e-queued.test.ts`), and a delegate with
   `ready` plans and starts it (`test/e2e-delegation.test.ts`).
2. Met. `--hold`, `task hold`, and `task unhold` hold and release a task
   before it starts, and are refused after; a held task is not `[ready]`,
   shows as held in status and the console, and a delegate's `plan` and
   `start` of it are refused, naming the hold (`test/queue.test.ts`,
   `test/e2e-delegation.test.ts`, `test/e2e-console.test.ts`). Attention
   lists no item for a held task; see "Held in attention" above.
3. Met. `--after` behaves as before (`test/e2e-queued.test.ts`,
   `test/e2e-lanes.test.ts`), with "ready" added to the stage once the
   waits are done.
4. Met. The plan step offers Start now, Queue, Hold, and Discard, and the
   task is held until the developer chooses (`test/console-page.test.ts`,
   `test/e2e-console.test.ts`).
5. Met. Nothing in the change starts a task; `test/e2e-queued.test.ts`
   checks that no session starts.
6. Met. `npm run check` passed on `6da1e39` (the change merged with main
   at `39501af`): 329 unit tests and 121 end-to-end tests.

## Deferred or Reopen Items

- Automatic dispatch of `[ready]` tasks under a session cap stays a
  separate idea.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
