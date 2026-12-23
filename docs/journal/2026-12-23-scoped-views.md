---
status: open
opened: 2026-12-23
updated: 2026-12-23
prs: []
---

# Show only the task or workspace asked for in status and gc

Callboard task `callboard.186`, branch `scoped-views`. Fixes ideas I331 and
I325.

## Goal

A lead that asks about its own work is not shown another workspace's.
`callboard status <task>` dropped the task without a word and printed every
workspace, and `callboard gc --dry-run` gave a lead every workspace's task
IDs. Both are one kind of bug: a view that ignores what it was given, or
has no way to be told, falls back to the machine-wide list.

## Evidence

Before the change, with two workspaces in a test home:

- `status orchard.1` printed the other workspace's initiative, goal, and
  tasks, and `status orchard.9`, which does not exist, did the same.
- `gc --dry-run` from a launched session was refused as a developer
  action, and so was `gc --dry-run --as <agent>`. So the only list a lead
  could get was the one from a terminal without `--as`, where Callboard
  cannot tell it from the developer. That is where the leak was; the brief
  names launched sessions too.
- `attention`, `delegated`, `agents`, and `schedule list` dropped a
  positional argument. `idea list` dropped `--all` beside `--status`.
  `usage export` and `usage --list-missing` dropped the pivot's flags.

## Decisions

- **`status <task>`** prints the task's own lines, open or closed, under
  its initiative's name. The initiative's goal, lane, progress, and scope
  are left out, since progress text often names other tasks. The lines are
  those of `status --workspace W`: a task of another workspace that this
  one waits for is said only to be another workspace's.
- **`gc --dry-run` is a read; `gc` stays the developer's action.** A
  launched session's list is its own workspace's. `--as <agent>` covers
  every workspace where the agent holds a delegation. A sweep under `--as`
  is refused and names the dry run.
- **A delegate that leaves out `--as` in a terminal still sees every
  workspace.** Nothing there tells it from the developer, whose unscoped
  view must not change. The help and the guide say to name `--as` or
  `--workspace`.
- **Refusals name what to run instead**, for a word or a flag the view does
  not take (`viewArgs` in `src/cli.ts`). To a launched session, another
  workspace's task is refused in the same words as one that does not exist.
- **An empty value is refused** (review round 1). `status --workspace "$W"`
  with `W` unset printed every workspace, as did `attention`, `delegated`,
  and `idea list`, and an empty `--task`, `--profile`, or `--label` dropped
  its filter. `viewArgs` refuses an empty value in all eight views.

## Tests

`test/cli-scoped-views.test.ts`: two workspaces, each with an open and two
closed tasks. Nine of its ten tests failed before the change; the
other, that the developer's `gc --dry-run` lists both workspaces, holds
before and after. `test/cli-lanes.test.ts` counts `gc --dry-run` among the
reads that show a session nothing of another workspace.
