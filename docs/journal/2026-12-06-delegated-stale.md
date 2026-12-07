---
status: shipped
opened: 2026-12-06
updated: 2026-12-06
prs: [116]
---

# Delegated items stop going stale when the delegate has nothing to do

## Goal

Stop sending a delegated attention item back to the developer as stale
when its delegate had nothing to act on. This is Callboard task
`callboard.134`, which fixes two ideas:

- I194: a newly converged task delegated to the lead went straight to the
  developer as `no update for 7234 min`, about the age of the lead's
  delegation (2026-12-05, `callboard.111`).
- I115: parked tasks, and a converged task whose PR waited on the
  developer's merge, went back to the developer every `delegate-stale`
  minutes (30 by default) unless the lead re-posted an unchanged note
  (2026-12-03).

Mode: single-PR. The entry opens and closes in the implementation PR.

## Decision Criteria

From the task brief, written before the work. The change ships when:

1. a task delegated long ago that converges now is on the delegate's list
   with the full `delegate-stale` window left;
2. a parked delegated item stays delegated past `delegate-stale` with no
   notes;
3. an item whose status horizon has expired returns to the developer;
4. a change on the task that needs the delegate still returns the item.

## Scope

`markDelegated` and the delegated listings (`src/delegate.ts`,
`src/view.ts`, `src/console.html`), the parked and converged items that
feed them (`src/park.ts`, `src/view.ts`), `callboard note --until`
(`src/cli.ts`), and one column, `delegate_notes.good_until` (`src/db.ts`).
Who may act under a delegation is unchanged.

## Evidence

**I194's cause.** `markDelegated` counts quiet time from the newest of the
delegate's latest note, the item's `at`, and the delegation's `set_at`. A
`[converged]` item's `at` is `rounds.seen_at`, which only the watcher's
pass writes (`recordRounds` in `processTask`, `src/engine.ts`).
`attention` reads the thread itself, so a read between the reviewer's
converged note and the next pass found the convergence but no `rounds`
row. `at` was null, and quiet time fell back to the delegation's
`set_at`. That explains why `callboard.113`, converged 20 minutes earlier
and already recorded by a pass, was listed as expected. The idea's
account (the item's `at` missing, or older than the convergence) was
right: it was missing.

The new CLI test reproduces it on the base (`452ace6`): five days after
the delegation, a convergence read before any tick is listed as
`delegated to claude-lead, no update for 7200 min` (measured in the test
run).

**I115.** `delegate-stale` applied to every delegated item alike, so an
item with no step for its delegate (a parked task waits on a resume, and
a PR waiting on the merge waits on the developer) came back once the
window passed without a note.

## Design and Implementation

- **The convergence's time.** `convergedItem` times an item whose round no
  pass has recorded at Callboard's clock now (`nowIso()`), instead of
  null. The pass that records the round a moment later writes the same
  time, near enough, so the window does not move.
- **Items that wait.** `AttentionItem.waitsOn` names what an item waits on
  when its next step is no delegate's, in words. `markDelegated` never
  marks such an item stale, and `Delegated.waits` carries the words to
  `callboard delegated` and the console's delegated pane (`waits on …, so
  it stays with <agent> without a status`). The producers set it:
  - `parkedItem`: a task parked on purpose, with no PR review since the
    developer last looked and no advisor question for its author, waits
    on `a resume (callboard resume <task>)`. While it is being parked, it
    waits on its handoff notes, the watcher ending its sessions, or the
    developer's release of a session they typed into. A task whose
    sessions were lost does not wait: resuming it is the delegate's.
  - `convergedItem`, through `developerWait`: an open question for the
    developer waits on `your approval of the PR body (Q<n>)` for the
    author's pr-body question, or `your answer to Q<n>`. Otherwise,
    through `mergeWait`, an open PR at the converged commit, with no
    failing check, no conflict, no gh error, and no review since the
    developer last looked, waits on `your merge of PR #N` (or `its
    checks, then your merge of PR #N` while checks are pending). The
    pr-body wait came from review round 1: between convergence and the PR
    opening, the author's pr-body question is the developer's (`answer`
    is never delegated), yet the `[converged]` item went stale beside the
    question's `[decision]` item, two items for one decision.
  - When the developer answers, the item stops waiting, and
    `AttentionItem.waitEnded` (the latest `answered_at` since the
    convergence) restarts the delegate's window, as a note would.
    Without it, quiet time counted from the convergence, and the item came
    back stale the moment the answer landed.
  What needs the delegate raises an item that does not wait. For a parked
  task the item's key and `at` change with the PR review, so the window
  starts at the review. For a converged task a failing check or a moved
  head only drops `waitsOn`, so quiet time counts from the delegate's
  latest note and the item may come back at once. The brief asked for the
  item to return, and the PR row keeps no time for when its checks began
  to fail.
- **A status's horizon.** `callboard note <task> "<status>" --until <time>`
  stores `good_until`: how long from now (`90m`, `4h`, `2d`, `1w`) or a
  date and time, which must be ahead. The items the note was posted on
  are held until then, and `delegate-stale` counts from it. It does not
  hold an item raised after the note. The quiet minutes shown (`no update
  for … min`) still count from the note itself. The brief offered horizons
  as an alternative to inferring waits, with events (`--until resumed`,
  `--until pr-merged`) as examples. Callboard now infers those two waits,
  so `--until` takes only times. A horizon covers a wait Callboard cannot
  see, such as an upstream release. The option is taken out of the
  arguments by hand, so the status's own words are left as written.

## Outcome

Shipped on branch `delegated-stale`, PR #116, which merges it. Criteria
1 to 4 hold, each shown by a new CLI test. Six new CLI tests in
`test/cli-delegation.test.ts`: one per criterion, one for a horizon that
predates its item, and one for the pr-body wait (review round 1). Each
failed before its fix: the I194 test on the base (`452ace6`) read `no
update for 7200 min`, and the pr-body test failed on `494386420f9e`,
first with the item stale beside the question, then, once it waited,
with the item stale the moment the answer landed.

Revision `494386420f9e`: `npm run check:quick` passed (893 tests), and
the full check (`callboard check`) passed on a clean tree in 19m 23s
(76 unit, 22 CLI, and 38 end-to-end files). Revision `291a404`: `npm run
check:quick` passed in 159s, and the full check passed on a clean tree in
12m 05s (the same files). The review converged at round 3 on `291a404`.

## Derived Documents

- `docs/design-m1.md`, delegations: the item's time, items that wait, and
  a status's horizon.
- `callboard help` (`note`), the console's help for `:delegated`, and the
  last line of `callboard delegated` and `callboard delegate list`.

## Deferred or Reopen Items

- A converged item stays the delegate's while the author works on a
  follow-up (PR body, journal close), and it can go stale meanwhile. That
  wait is the author's, not the developer's, so this change leaves it
  alone.
- Who owns the merge. `mergeWait` (`src/view.ts`) shows a ready PR as
  waiting on the developer's merge, so the item never goes stale. But
  the converged delegation's own description (`KIND_HELP.converged`,
  `src/delegate.ts`) includes "the merge under your merge policy", and
  Callboard records no such policy. Where the delegate owns the merge,
  nothing reminds anyone of a ready PR. The advisor raised it (A17) after
  the review converged; PR #116's body puts it to the developer, with two
  alternatives: drop the merge wait for delegated items, or record who
  merges and have `mergeWait` read it. The developer approved the body
  without choosing. No test covers a delegate-owned merge. Reopen when
  the developer chooses, or when a ready PR under a delegation sits
  unmerged.

## Appendix: Skills Invoked

- `superpowers:test-driven-development` — failing tests first for each
  idea.
- `engineering-journal` — this entry, opened and closed.
- `pr-guide` — PR #116's body.
