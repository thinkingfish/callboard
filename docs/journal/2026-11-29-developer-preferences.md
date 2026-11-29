---
status: shipped
opened: 2026-11-29
updated: 2026-11-29
prs: [11]
---

# Developer preferences carried into every briefing

## Goal

Let the developer set standing conventions once and have every Callboard
briefing carry them: which skill to use for which kind of work, how
commits and PRs end, whether agents may push without asking, and short
notes. Until now these were typed into each task's brief. A brief that
left one out got a task that ignored it, and changing a convention meant
editing every queued brief. This is Callboard task `callboard.14`,
decided with the developer on 2026-11-29.

## Decision Criteria

From the task brief, written before the work (kept outside the
repository; restated here):

- `callboard pref set|unset|show` stores layered preferences in SQLite
  (global, client, initiative, repository; the most specific wins), logs
  each change as an event, and `pref show [--for <task>]` gives each key's
  effective value and the layer it came from.
- Unknown keys are refused, and the keys are listed in one place.
- Author, reviewer, and worker briefings carry a "Developer preferences"
  section; a preference set after a session started reaches it only
  through its next handoff prompt, and `pref show` says so.
- Agents never set preferences, and their signals cannot change them.
- A client-level preference never appears in another client's views or
  briefings.
- `npm run check` passes.

## Scope

In: the `prefs` table, the key list in `src/core/prefs.ts`, the `pref`
commands, the briefing section, the section appended to a handoff after
a change, and the design notes. Out: the console's preferences pane. The
console (`callboard.12`) is not merged; `prefsFor` in `src/prefs.ts` gives
it the values and their layers.

## Evidence

- **Tests.** `test/prefs.test.ts` covers the key list and value checks,
  layer precedence, client isolation, the event log, and the section in
  each role's briefing, including the worker guardrail under
  `push.policy allowed`. `test/e2e-prefs.test.ts` runs a pair task with
  the fake harness in tmux. It checks that both briefings carry the
  section recorded for their launch. A note set after both sessions
  started reaches each session with its first handoff after the change
  and not again. `handoff show`, `shadow prompt`, and `pref show --for`
  show the same. `pref set` is refused from a Callboard-launched session.
  Another client's note appears in no prompt, `pref show`, or `log`.
- **Review findings:**
  1. **P2, round 1, at c83c106. A recovered send was credited to the
     wrong session.** `prefsReceived` decided by `sent_at` whether a
     handoff belonged to the latest launch. `reconcileSending` sets
     `sent_at` when it confirms a send interrupted by a crash, which can be
     after a relaunch. Then the old session's preferences were reported
     for the replacement session, and a later change back to them would
     not have been sent. The reviewer reproduced the database state.
     Fixed in the next revision: a handoff records the launch it was sent
     to (`handoffs.launch_id`), and only the latest launch's handoffs
     count, ordered by their last send attempt. The regression test
     `receipt follows the launch a handoff was sent to` fails on the
     c83c106 logic (`ASK2` reported instead of `ALLOWED`) and passes with
     the fix.
- **Review result.** Converged at round 3 on 3582dcc, with no findings
  on the round 1 fix.
- **Rebase onto #9 and #10.** Both added schema changes to `src/db.ts`,
  and so did this branch; the rebase keeps every migration. A new test in
  `test/migration.test.ts` opens a database at each of the 12 distinct
  schemas that the 14 commits on `main` changing `src/db.ts` created
  (fixtures in `test/fixtures/schemas/`, written by `generate.ts` there).
  Each upgrades to the fresh schema and keeps its rows. One leftover is
  allowed by name: `predictions.relayed_at`, created only at 1428277 and
  unused since 87e8ba3; it is nullable and nothing reads it. The test fails
  when the `handoffs.launch_id` or the `submissions.warning` migration is
  removed (checked by the author).
- **Check.** `npm run check` passed with 91 tests at c83c106 (measured
  by the author and the reviewer) and 92 with the round 1 fix (measured
  by the author), 2026-11-29.

## Design and Implementation

The design is in `docs/design-m1.md`, section "Developer preferences".
The choices that were not dictated by the brief:

- **Handoffs carry only a change.** Repeating the section in every
  handoff would add the same lines to every prompt. Instead Callboard
  records the section each launch's briefing carried (`launches.prefs`)
  and the section appended to each sent handoff (`handoffs.prefs`). At
  send time it appends the current section only when it differs from the
  last one the session received. The comparison happens at send time, not
  when the handoff is created, so a change made while a handoff waits
  still rides it. The stored prompt stays the base text, so a resend
  recomputes the appendix instead of doubling it. Receipt is tied to the
  launch a handoff was sent to, not to timestamps (see the review finding). A session launched
  before this change has `launches.prefs` NULL and gets the section with
  its next handoff.
- **The section is never empty.** `push.policy` defaults to `ask`, and
  that default is a preference in effect, so every briefing states it.
- **Agents are refused by environment.** `pref set` and `pref unset` exit
  with an error when `CALLBOARD_PARTICIPANT` is set, which every
  Callboard-launched session has. A session Callboard did not launch is
  not marked, so the refusal does not cover it; the developer's CLI is
  the only writer otherwise.
- **Repository preferences are not per client.** A repository preference
  applies to every task in that repository. The brief's isolation rule
  is about client-level preferences; the design notes state this scope.

## Outcome

Shipped on branch `preferences`: `callboard pref set|unset|show`, the
`prefs` table, the key list in `src/core/prefs.ts`, the "Developer
preferences" section in author, reviewer, and worker briefings, and the
section appended to a session's next handoff after a change. Agent review
converged at round 3 on 3582dcc. The console's preferences pane is
deferred. Opened as #11 (`preferences` into `main`).

## Deferred or Reopen Items

- The console's preferences pane, once `callboard.12` merges.

## Appendix: Skills Invoked

- `engineering-journal` — this entry and its index row.
- `technical-prose` — word pass over this entry and the design notes.
