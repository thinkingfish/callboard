---
status: open
opened: 2026-12-24
updated: 2026-12-24
prs: []
---

# Refuse an unknown workspace name in the read-only views

Callboard task `callboard.193`, branch `unknown-workspace`. Single-PR
lifecycle: the branch merges this entry. Fixes idea I332, which
[the scoped views entry](2026-12-23-scoped-views.md) deferred.

## Goal

A misspelled `--workspace` is refused, so nobody reads "Nothing needs your
attention" about a workspace that does not exist and concludes that nothing
waits.

## Evidence

On `main` at 7dcc662, `--workspace acmee`, which names no workspace, exits 0
as an empty workspace in `status`, `attention` (with and without
`--delegated`), `delegated`, `idea list`, and `derive list`, which the report
did not name. `status <task> --workspace acmee` was refused, but as "no task
<task> in workspace acmee", with a hint to list that workspace's tasks. The
other read-only views the test runs refused the name already.

## Decisions

- **The words are those `agents` and `usage` use**: `no workspace acmee`,
  exit 2, through one helper (`knownWorkspace` in `src/cli.ts`). The views
  that already check keep their own line, to keep the change small.
- **`derive list` also refuses an empty value**, which used to list every
  workspace's derived tasks.
- **A launched session sees no change**: naming any workspace but its own
  was already refused before the view ran.

## Tests

`test/cli-scoped-views.test.ts` runs every read that a session's lane limits
with `--workspace`, taken from the `LANES` table, so a view added later is
held to the same rule. It adds the views with a scope of their own and the
developer's lists. `schedule show` is left out: it refuses the name, but from
inside a `try`, which the in-process test run cannot follow. A workspace that
exists and is empty still reads as empty.

The first full check, at 88ba327, failed six tests in five files. Each showed
that an item stays out of another workspace's `attention` by reading a
workspace that was never created, so they passed because of this bug. Each now
creates that workspace first.

## Deferred or Reopen Items

- `ack --all` and `close --all` take an unknown `--workspace` as one with
  nothing to do. They are actions, not views, so they are proposed as an idea.
