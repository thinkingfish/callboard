---
status: shipped
opened: 2026-12-23
updated: 2026-12-24
prs: [163]
beta_skills: [pr-guide]
---

# Show only the task or workspace asked for in status and gc

Callboard task `callboard.186`. Single-PR lifecycle: the branch
`scoped-views` merges it, as PR #163. Fixes ideas I331 and I325.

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
closed tasks. On `main`, eight of its first nine tests failed; the other,
that the developer's `gc --dry-run` lists both workspaces, holds before and
after. The tenth, on empty values, came with review round 1 and failed at
972e589. Test 3, on a wait for another workspace's task and on the advisor's
and writer's tasks, was written after the code and then run against `main`.
`test/cli-lanes.test.ts` counts `gc --dry-run` among the
reads that show a session nothing of another workspace.

## Outcome

Shipped in 111bc05, 972e589, and af264e9.

- `callboard check` passed at af264e9: `npm run check` on a clean tree, in
  7m 53s, with all ten tests of `test/cli-scoped-views.test.ts`.
- Review round 1 had two findings, both fixed in af264e9: the empty flag
  value, and a launched session's `gc --dry-run --as` accepted with the name
  missing or repeated. The review converged on that commit in round 3.
- The assertion that a repeated `--as` is refused was not seen failing by
  itself: before the fix, its test stopped at the missing name.

## Deferred or Reopen Items

- A misspelled `--workspace` reads as an empty workspace in `status`,
  `attention`, `delegated`, and `idea list`. It shows too little, not too
  much.
- `resources`, `derive list`, `initiative list`, `workspace list`,
  `delegate list`, `template list`, `message list`, `config show`,
  `instruction list`, and `worknote list` still drop an extra word.
- A delegate in a terminal without `--as` still sees every workspace. Reopen
  if Callboard gains a way to tell it from the developer.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: its rule to name the gaps that affect the claims kept the
  delegate without `--as` in the PR body, beside what the change scopes.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: the tests before the change.
- `superpowers:receiving-code-review`: checking round 1's findings.
- `review-exchange`: the round that answered them.
- `pr-guide` (beta): the PR body.
- `engineering-journal`: closing this entry.
