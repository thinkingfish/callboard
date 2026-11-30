---
status: shipped
prs: [20]
opened: 2026-11-29
updated: 2026-11-29
---

# Delegations: attention keeps what you delegated apart from what needs you

## Goal

Show which attention items the developer has delegated to an agent, and
keep them apart from what genuinely awaits the developer's own judgment.
This is Callboard task `callboard.24`, requested by the developer on
2026-11-29: "looks like the attention entry in 18 was handled by you
because I authorized you to. Can we distinguish that kind of delegation
from what genuinely awaits my (user) opinion? E.g. we can label it as
'delegated to <agent name>'".

When callboard.18 converged, `attention` listed `[converged] … → callboard
ack callboard.18` among the items that need the developer. The developer
had delegated everything after convergence to the lead agent: the journal
nudge, the PR body draft, the PR once the developer approves the body,
the merge under a standing grant, and closing the task. The one thing
that awaited the developer, approving the PR body, had no item. As
delegation grows, "N items need you" stops meaning that.

## Decision Criteria

From the task brief, written before the work:

- With `delegate add claude-lead --what converged,ready,own-holds,cleanup
  --initiative callboard`, a converged callboard task shows under
  "Delegated" as `delegated to claude-lead`, with the delegate's status.
  The request to approve the PR body is the only item counted as needing
  the developer.
- Tests: a covered item moves to Delegated and is not counted; a request
  counts; a stale delegation returns to the developer; a never-delegable
  action is refused even with a delegation; an action without a covering
  delegation is refused for `--as`; a `--client` view shows only that
  client's delegations.
- `npm run check` passes.

The brief's addition of 2026-11-29 changes the second half of the first
criterion: the PR body request is the author's question (`callboard ask`
on its own task), not a delegate's request.

## Scope

In: delegations (`delegate add|rm|list`), the delegate's status line
(`note`), announced typing (`typing`), `--as` on developer actions and the
lane rule for launched sessions, the Delegated section in `attention`,
`status`, the console, and notify-command, and the design notes. Out:
`callboard request` (see Design), the console's Accept for a decision and
its file viewer (callboard.21 and callboard.26), and any change to how a
question holds a task.

## Evidence

- The brief's account of callboard.18's `[converged]` item, above.
- `src/core/predict.ts`: an open question holds a task (`hold('question',
  …)`) ahead of every other prediction, converged included. So while the
  author's PR-body question is open, the task's `[converged]` item is not
  listed at all; it returns once the developer answers.
- Agent names are per role, not per session: every author Callboard
  launches is `claude-author` unless the template says otherwise. A
  delegation to such a name covers every session with that name in its
  scope; it is the developer's choice to make.

## Design and Implementation

`src/delegate.ts` holds the logic; `docs/design-m1.md` ("Delegations")
holds the full design. In brief:

- **Delegations** name an agent, a kind, and a scope within one client:
  a client, an initiative, or a repository (with `--client` when the
  repository holds more than one client's work). A delegation without a
  scope is refused, so none covers every client. Changes are logged as
  `delegation` events.
- **Kinds** (`converged`, `ready`, `own-holds`, `cleanup`) map attention
  items to the actions a delegate may take: `ack` and `close` a converged
  pair task; `plan` and `start` a `[ready]` task without `--force`;
  `release` a hold the delegate caused; `close` an ended task whose
  sessions sit idle, and `cleanup temp` for a Callboard session's temp
  files with a `--client` delegation.
- **Never delegated** (`NEVER_DELEGATED`): `delivery`, `client`, `pref
  set|unset`, `answer`, `answered`, `verdict`, `delegate add|rm`, and
  another client's work.
- **`--as`** on a developer action runs it only under a covering
  delegation (`checkDelegated`); it is logged as a `delegated` event, "by
  <agent> under delegation (<kind>)", and the action's own event names the
  delegate. From a session Callboard launched, the session's agent name
  stands in for `--as`, within its own client.
- **Attention.** `markDelegated` marks covered items with the delegate,
  the kind, and its latest note. They are listed in a Delegated section,
  not counted, not pushed, and return to the developer after
  `delegate-stale` minutes (default 30) with no update.
- **Own holds.** `callboard typing <participant> --as <agent>` before the
  delegate types; a hold that begins at most 10 minutes later is the
  delegate's. `participants.hold_since` keeps when a hold began.

Decisions made in the work, against the brief's text:

1. **No `callboard request`.** The brief's addition makes the PR body
   approval the author's `callboard ask`, which is a `[decision]` and
   counts. Nothing else in the brief needed a delegate's request, so the
   command and its `[approve]` item are not built.
2. **`[ready]` is covered by `ready` only.** The brief listed `[ready]`
   "for tasks waiting on it" under `converged` too. Such a task is
   `[ready]` only once the converged task closes or merges, and starting
   it is a `ready` action, so under `converged` alone the delegate could
   not act on the item it held.
3. **`cleanup` covers only what Callboard created for a known client.**
   Tmux sessions and test directories the sweep finds have no client, so
   their `[cleanup]` items stay the developer's; temp files of a Callboard
   session with a known client, and an ended task's idle sessions, are
   covered.
4. **Stale is counted from the newest of** the delegate's latest note on
   the task, the item's own time, and the delegation's time.
5. **A cleanup finding keeps its first-found time.** Review round 1
   found that the sweep rewrote every finding's `found_at` every five
   minutes, so a delegated temp-directory item never went stale. The
   sweep now keeps `found_at` for a key it finds again
   (`test/delegate.test.ts` runs the sweep twice; the test fails on the
   old sweep).
6. **Rebased onto #17 (the decision dialog).** A `[decision]` item,
   including an author's `--kind pr-body` question, is never marked as
   delegated (`markDelegated` skips it outright), tested with a real
   pr-body question on a task whose converged follow-up is delegated.
   The console's attention panes keep #17's dialog and conversation
   panes, with the Delegated group after the developer's items. At the
   developer's direction, `delegate list` is a developer action like
   `add` and `rm`, so a launched session can no longer list delegations.
7. **Rebased onto #18 (the docs template).** A converged docs task's
   item asks for the developer's read ("did it help?"). That is the
   developer's judgment, so the item stays theirs, and a delegate may not
   `ack` or `close` the task, until the read is recorded for the
   converged round (`awaitsRead`). `docs helped` and `docs readers` are
   never delegated; `verdict`, including a docs task's
   `text-only|skills` verdict, already was.
8. **Rebased onto #19 (the convergence prompt and PR watch).** A
   `[merged]` item asks only for closing the task, the converged
   follow-up's last step, so `converged` covers it (after a docs task's
   read, as for `[converged]`). `[pr-closed]`, `[pr-review]`, and
   `[private-name]` stay the developer's, and `private-name dismiss` and
   `pr seen` are never delegated. #19's private names (an item's
   `secret` line) still print in `attention`.

## Outcome

Shipped on branch `delegation` (PR #20): delegations (`delegate add|rm|list`),
`--as` and the lane rule for launched sessions, `note` and `typing`, the
Delegated section in `attention`, `status`, the console, and
notify-command, in `src/delegate.ts` and its callers. Agent review
converged at round 3 on 2c0756d, after one finding (a cleanup finding's
first-found time, decision 5). `npm run check` passes (measured
2026-11-29 after the rebase onto #19: 130 unit tests, 87 end-to-end tests, and the
leftovers check). The new tests are `test/e2e-delegation.test.ts`
(the brief's criteria: covered items move to Delegated and are not
counted, the author's question counts, a stale item returns, never-delegable
actions are refused, an uncovered `--as` is refused, `--client` scoping,
and a launched session acting under its own name) and
`test/delegate.test.ts` (whose typed hold it is).

## Derived Documents

- `docs/design-m1.md`: "Delegations (decided with Yao)", and the lanes and
  stored-data sections.
- `docs/design.html`: a Delegation section, the lanes table, and stored
  data.

## Deferred or Reopen Items

- A delegated `[converged]` item disappears while the author's PR-body
  question is open, because a question holds the task. Showing it under
  Delegated meanwhile would need the hold to name the convergence it
  holds; not done here.
- Authentication of delegate names waits for namespaced lanes.

## Appendix: Skills Invoked

- `engineering-journal` — this entry and its index row.
