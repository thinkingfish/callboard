---
status: shipped
opened: 2026-12-24
updated: 2026-12-25
prs: [166]
beta_skills: [pr-guide]
---

# Refuse an unknown workspace name in the read-only views

Callboard task `callboard.193`. Single-PR lifecycle: the branch
`unknown-workspace` merges it, as PR #166. Fixes idea I332, which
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

## Outcome

Shipped in 88ba327 (the fix and its test) and cf4f03b (the six scoping
tests).

- The new test failed on `main`'s code for the five commands above, and
  passes with the fix.
- `callboard check` passed at cf4f03b: `npm run check` on a clean tree, in
  23m 26s, with 88 unit, 35 CLI, and 41 end-to-end files.
- The review converged on that commit in round 1 with no findings. It reused
  the recorded check, and did not exercise `schedule show` itself.
- PR #170 documented the old behavior in `docs/guide/delegation.md` while this
  PR was open. After a merge of `main`, that paragraph says that an unknown
  name is refused.

## Deferred or Reopen Items

- `ack --all` and `close --all` take an unknown `--workspace` as one with
  nothing to do. They are actions, not views, so they are proposed as an idea.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: its rule to separate an observed check from an
  independent review made the PR body say that the reviewer relied on the
  recorded run rather than repeating it.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: the failing test before the fix.
- `pr-guide` (beta): the PR body.
- `engineering-journal`: closing this entry.
