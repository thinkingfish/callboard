---
status: shipped
opened: 2026-11-29
updated: 2026-11-29
prs: [14]
---

# Queued and planned tasks: honest states, --after, and [ready]

## Goal

Give a task that is waiting its turn an honest state. Such a task must never
show as waiting on the developer, or as an agent working. The developer
reported it on 2026-11-29. `callboard.17` was added with `callboard task add`
to wait behind `callboard.16`, because both change `src/console.html`:

- Not planned, `status` said "Next: nobody, waiting on Yao (missing-role)",
  and `attention` listed `[hold-missing-role] … fill the role: callboard plan
  …`. The cause was `src/core/predict.ts`: a task with no participants got
  the same hold as a task that has lost one of its roles mid-review.
- Planned and never started, `status` said "claude-author … is working: no
  submission yet; the author is working" while the participants read
  "planned/unknown, seen never". No session existed.

This is Callboard task `callboard.18`. Lifecycle mode: single-PR.

## Decision Criteria

From the task brief, written before the work:

- A task with no participants that has never started is `queued` in
  `status`, `attention`, and the console, with no hold and no attention item.
- A task whose participants are all planned, none started, shows "planned,
  not started" with the command to start it, and no attention item.
- `missing-role` stays for a task that has started and lacks a role it needs.
- `callboard task add … --after <task>` and `callboard task after <task>
  <other>` to set or clear one later. `status` shows "queued after
  callboard.16".
- When every task it waits for has closed or merged, attention raises
  `[ready]` with `callboard start <task>`, or `callboard plan` first. Callboard
  does not start the task itself.
- The console's workstreams view shows queued and planned tasks dimmed, with
  their dependency; the attention view leaves them out until `[ready]`.
- Tasks added before the change with no participants become `queued` with no
  migration beyond reading.
- `src/core/predict.ts` stays pure. `npm run check` passes.
- Done when: `callboard.17`, as it stood when reported, would show as "queued
  after callboard.16" or "planned, not started", and would not appear in
  `attention` until `callboard.16` merges, then as `[ready]`.

## Scope

The prediction core, `status`, `attention`, the console's view model and
page, the `task` command, a note on `start`, the schema (one new table), and
the design docs. `callboard.16` (resource manager) changes `src/view.ts` and
the console's status line at the same time, so the changes there are kept
small: the dependency logic lives in a new module, `src/queue.ts`.

## Evidence

- **Unit tests** (`test/predict.test.ts`, `test/solo.test.ts`): a task with
  no roles and nothing on it is queued, with the prediction key `queued`; a
  planned, unstarted task (pair, one role alone, or solo) is planned, and the
  same task once started has the author working; a submission with no
  reviewer, an author round with no reviewer, and a started reviewer with no
  author all hold as `missing-role`.
- **Views against a real repository** (`test/queue.test.ts`): the console's
  task state and stage for queued and planned tasks; no attention item while
  the task waited for is open; an empty branch and unmerged work are not
  merged; after `git merge --no-ff` into `main`, the waiting task gets
  `[ready]` with `callboard start cb.17` and stays dimmed in workstreams; a
  started task with a submission and no reviewer holds.
- **CLI end to end** (`test/e2e-queued.test.ts`, no sessions started): the
  reported scenario, from queued through `--after`, `plan`, and the first
  task's close, to `[ready]`, with no predictions recorded and no session
  started; `task after` adds, refuses a duplicate, a loop, itself, and an
  unknown task, and `--clear` removes one or all.
- **Console page** (`test/console-page.test.ts`): the workstreams pane renders
  queued and planned tasks with the dim tone and their stage.
- **Changed tests.** `notify-command pushes each new item once …`
  (`test/e2e-converged.test.ts`) used the queued task's `[hold-missing-role]`
  as backlog; it now uses two rejected signals and checks that the queued
  task lists nothing. `watch --console serves the console from the watcher
  …` (`test/e2e-console.test.ts`) took a recorded prediction as proof that
  the watcher ticked; a queued task records none, so it now waits for a
  question signal to be taken in.
- **`npm run check`** (measured by the author, on a machine with load average
  12 to 14 while `callboard.16`'s sessions ran): typecheck passed; 129 of 130
  tests passed, twice. The failure both times was `exchange runs to
  convergence without a relay, forwarding only explicit context` ("every
  handoff acted on"). It passes alone, three runs of three. `main` at
  5dae53a, run the same way in a temporary worktree, failed it too, with
  two other end-to-end tests, so it is load-sensitive and predates this
  change; this change does not touch delivery.
- **Review round 1** (codex-reviewer, findings): with the branch deleted, the
  merge check always took the last round's commit, even when a later
  submission had replaced it. Fixed: the newest of the last round and the
  latest submission, ordered by `rounds_before`. `with the branch gone, the
  newest recorded revision decides whether the task merged`
  (`test/queue.test.ts`) covers both directions; it fails against 350006c
  and passes with the fix (measured by the author). `npm run check` after
  the fix: 130 of 131, with the same load-sensitive exchange test failing;
  it and the two others the reviewer saw fail under load passed in a
  sequential run (`--test-concurrency=1`).

## Design and Implementation

- `predict()` returns two new answers, `queued` and `planned`, before any
  hold or turn, and only while the task has no round, no submission, and no
  open question. `queued` needs no author and no reviewer. `planned` needs
  `started === false`, a new optional input; callers that do not pass it are
  treated as started, so the existing behavior holds for them.
- `taskSnapshot` passes `started`: any participant past `planned`, or any
  launch ever recorded for one. A reopened task's roles are planned again,
  but it has launches, so it is started.
- Queued and planned predictions are not recorded, so the shadow review never
  asks the developer to judge a non-turn.
- `src/queue.ts` holds the dependencies (`task_after` table), the done check,
  the status lines (`Stage`, and a new `Start` line), and the `[ready]` item.
  A task waited for is done when it is closed, or when its branch tip (or,
  with the branch gone, the commit of its newest round or submission, ordered
  by the submission's `rounds_before`) is an ancestor of the local base or
  `origin/<base>`, and only if it has work recorded. Callboard does not
  fetch, and a squash merge counts only once the task is closed.
- The console's `TaskState` drops `unplanned` and gains `queued`. A `[ready]`
  item does not turn the task to `you`; another item (such as `[profile]`)
  still does. The console does not run `plan` or `start`, so `[ready]` shows
  its shell command.

## Outcome

Shipped on branch `queued-tasks`: the `queued` and `planned` predictions,
with no hold and no attention item, and `missing-role` kept for a started
task that lacks a role; `task add --after`, `task after`, and `[ready]`
once every task waited for has closed or merged; and queued and planned
tasks dimmed in the console's workstreams view. Agent review converged at
round 3 on 40304f8, after one finding (the merge check's fallback with the
branch gone) was fixed in round 2. Opened as #14 (`queued-tasks` into
`main`). No real queued task has been through `[ready]` yet.

## Derived Documents

- `docs/design-m1.md`: new section "Queued and planned tasks", the missing
  role note under roles, the workstreams mode, and stored data.
- `docs/design.html`: "Whose turn it is", the hold table and diagram label,
  a "Queued and planned tasks" subsection, the console's modes, and stored
  data.

## Deferred or Reopen Items

- An auto-start preference for `[ready]` tasks, which the brief leaves for
  later.
- Merge detection by pull request state (`gh`) for squash merges, if closing
  the task after a squash merge proves to be a burden.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
