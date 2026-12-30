---
status: shipped
opened: 2026-12-30
updated: 2026-12-30
prs: [214]
---

# A launch that only waits its turn does not ask for the developer

Callboard task `callboard.236`. Single-PR lifecycle: the branch
`launch-waits` merges it.

## Goal

A delegate started a task while its workspace was at the session limit the
developer had set. Callboard held the launch and would start it by itself,
yet attention showed the developer two `[waiting: memory]` items, one for
each role. Tell a shortage from a policy, and ask the developer only when
they can or must do something.

## Decision Criteria

From the brief:

1. The code itself says which kind of reason holds a launch, and
   `resources`, `status`, attention, and the guide use the same words. When
   both hold, both are said.
2. A wait on the session limit is never an alert by itself. It becomes an
   item only when it cannot end by itself, and is then about the work that
   holds the places.
3. An item goes to the delegate that started the task, names the cause, is
   one for a task, and suggests what fits the cause.

## Evidence

Reproduced in `test/launch-waits.test.ts` on the code before the change:
every test failed on its assertion. The gate gave each reason as text, so
three more things treated the session limit as memory:

- The oldest waiting launch held every launch behind it, of every
  workspace. One workspace at its limit kept another, with room, from
  starting.
- A launch waiting on the limit had an advisor on standby ended "to free
  memory".
- The reason shown was the one from the launch's last try. Only the first
  in line is tried on each pass, so the others' reasons could be old.

## Decisions

- **Two kinds of reason.** `WaitReason` has a kind, `shortage` or `policy`,
  and a cause: memory, pressure, or session limit. Memory another workspace
  reserved is a shortage. The reserve is a setting, but what is short is
  memory, and what ends the wait is the same.
- **The reason is worked out when shown,** not stored: the stored text is
  from the last try. Since when a shortage has held a launch cannot be
  worked out later, so each pass keeps it in `launch_waits.short_since`.
- **Items by who can act.** A shortage is an item as before. For the session
  limit alone, a delegate that started the task gets an item only while it
  may close a finished task. Otherwise there is none.
- **An item is dated from when someone could first act.** The first version
  dated a shortage from when the launch began to wait, and a close from when
  the task went quiet. Review found that both could be past `delegate-stale`
  the first time the delegate saw them, so they went straight to the
  developer. The same held for time a task spent parked, so no item is older
  than the task's last resume.
- **A prompt for a session whose launch waits is no `[handoff-blocked]`
  item.** Review found that a pair whose reviewer waited its turn still
  raised one. The one real block is an author that holds a place its
  reviewer needs. That counts as waiting on the developer, and the item
  offers to start the reviewer now.
- **Standby refills after waiting work.** Once a place frees, the waiting
  launch starts before one more advisor goes on standby. An agent can read
  why standby waits, or was ended, so that text names a launch only in the
  advisor's own workspace.
- **`[waiting: you]` is one for the workspace,** not one for each waiting
  task: they all wait on the same work. It needs every session that holds a
  place to wait on the developer. A session that works, was just prompted,
  or went quiet within `stopped-after` may still go on. A PR with a failing
  check is its author's, and a follow-up a delegate holds is the delegate's.
- **An idle turn does not count as waiting on the developer.** Attention
  lists it by itself after `idle-after`. The cost: when every place is held
  by idle turns, only those items show, and none says that a launch waits
  on them.
- **The limit holds only its own workspace's launches.** This changes the
  order launches start in, which the brief did not name. Without it, hiding
  the item would have hidden another workspace's stall too.
- **Under Housekeeping,** both session limit items: nothing went wrong.
- **The raise command** names the layer that set the limit. A global limit is
  raised for the one workspace.

`resources.max-sessions` is a candidate for the reason and revisit date that
callboard.235 added to policies (`NEEDS_REASON` in `src/core/prefs.ts`).
Neither is added here. If it becomes one, it can no longer be set globally,
and the commands these items offer to raise it need `--because`.

## Outcome

Attention lists a waiting launch only when someone can do something about
it, and lists it once, for the one who can. The tests are in
`test/launch-waits.test.ts`. The two gaps above, and an advisor on standby
ended just as a place freed, were found in review and have tests there.

Not covered: a workspace whose places are all held by idle turns. Its idle
items show, but none says that a launch waits on them.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: the failing tests came first.
- `superpowers:receiving-code-review`: each finding was checked against the
  code and given a failing test before its fix.
