---
status: shipped
opened: 2026-11-30
updated: 2026-11-30
prs: [31]
---

# The shadow review asks only about predictions made while delivery was off

## Goal

Ask the developer to judge a prediction only when judging it informs a
decision. This is Callboard task `callboard.38`, requested by the
developer on 2026-11-30: "Shadow tab has a bunch of marks for me to
judge, I don't think this is that useful for initiatives where delivery
is turned on?"

Shadow review exists so the developer can trust an initiative's
predictions before turning delivery on. Once delivery is on, Callboard
acts on each prediction and its outcome is visible: a wrong handoff shows
up as a hold, a `[handoff-unconfirmed]` item, or a stalled turn.

Mode: single-PR. The entry opens and closes in the implementation PR.

## Decision Criteria

From the task brief, written before the work. The change ships when,
with one initiative delivering and one in shadow:

- the console's shadow tab and `callboard shadow review` list only the
  shadow initiative's predictions and say how many others are hidden;
- `--all` lists both;
- a prediction made before delivery turned on stays listed;
- `shadow report` still reports every marked prediction, scoped as before;
- `npm run check` passes.

## Scope

In: `shadow list`, `shadow review`, the console's shadow view (both
levels), the board's shadow counts, the `predictions` table, and
`docs/design-m1.md` and `docs/design.html` where they describe shadow
review.

Out: `shadow report` (unchanged by design); what counts as right or
wrong (`judge` in `src/core/shadow.ts`); the `[relay]` items, which
already appear only with delivery off.

## Evidence

- Before this change, `predictions` did not record the delivery state
  (`src/db.ts`), so the view could scope only by the initiative's
  delivery now. That would drop predictions made in shadow mode once
  delivery turned on, which the brief rules out.
- `processTask` (`src/engine.ts`) already receives the initiative's
  delivery for the pass and records the prediction before it decides
  whether to deliver, so the recorded value is the one that pass acted
  on.
- `callboard delivery on|off` has logged `delivery turned on|off for
  <initiative>` since the first commit (f17f0c4), and `initiative add`
  always creates an initiative with delivery off. Older predictions'
  state can therefore be recovered exactly from the event log.
- `shadow review --all` already meant "revisit marked predictions"
  (`src/cli.ts`, tested in `test/e2e-restart.test.ts`), which collides
  with the brief's `--all`.

## Design and Implementation

- **Recorded state.** `predictions.delivery` (0 or 1) is written by
  `recordPrediction` from the pass's delivery. `openDb` adds the column
  to older databases and fills it in with `backfillPredictionDelivery`:
  the latest delivery event for the task's initiative at or before the
  prediction, or 0 when there is none. The event text is matched exactly,
  so an initiative whose id starts with another's is not confused with
  it.
- **CLI.** `shadow list` and `shadow review` filter on `delivery IS NOT
  1` unless `--all`. Each prints "Not shown: N unjudged predictions made
  while delivery was on. To judge them too: callboard shadow <cmd>
  --all" when it left any out. "Unjudged" means unmarked with the step
  after it already happened, the same predicate as a card or the
  console's "to judge", so every surface gives the same number.
  `list --all` tags delivery-on rows. The old `review --all` became
  `--marked`. `report` ignores delivery. A task's heading names the
  delivery now and, when they differ, the delivery its cards were made
  under.
- **Board and console.** `shadowTasks` and `shadowDetail` take an
  `every` flag. The board carries `shadow` (the default), `shadowAll`,
  and `counts.shadowHidden`, so toggling the list of tasks needs no
  request; a task's predictions are fetched again with `&all=1`. `A` and
  `:shadow all` toggle. The tab count, the crumbs, each task pane, and
  the empty view follow the toggle and name what is hidden.
- **Stale timelines (review round 1).** The reviewer found that an
  `all=1` read still in flight when the developer pressed `A` could
  answer last and replace the scoped timeline, showing delivery-on
  predictions, which could still be marked, under the "delivery off"
  heading. `loadShadow` now drops an answer whose filter is not the
  current one, or that is older than a read already shown. Pressing `A`
  in a task clears the timeline until the new read answers, so nothing
  can be judged in between. A console-page test answers reads out of
  order; it fails without the fix.

## Outcome

Shipped on branch `shadow-scope`, which merges it. Agent review by
codex-reviewer took two rounds. Round 1, on `acf4f4f`, had one finding:
a timeline read for the other delivery filter could replace the scoped
one ("Stale timelines" above). It was fixed in `5d65d90`. Round 3, on
`f41524f`, converged with no findings. The reviewer ran typecheck,
`git diff --check`, and the console-page, board, and migration tests
(48 passed, with the leftover check). It did not rerun the end-to-end
tests or the full suite, and its review rests on the author's full run
below. Nobody exercised the console in a real browser; the page tests
run it in a VM.

The criteria hold:

- With one initiative delivering and one in shadow, `shadow review` and
  `shadow list` list only the shadow-mode predictions and say how many
  others are hidden, and `--all` lists both. A prediction made before
  delivery turned on stays listed. `test/e2e-shadow-scope.test.ts`
  shows each, through the real engine.
- The console's shadow tab does the same, with `A` or `:shadow all` as
  the toggle. The board test and the console-page tests show this.
- `shadow report` still counts every prediction, whatever the delivery
  when it was made (the same e2e test).
- `npm run check` passed in full on `5d65d90`. The two commits after it
  change only this entry.

`npm run check` on 276c7f0 did not pass in full: typecheck passed, and
three tests failed, all in files this change does not touch:

- `test/runner.test.ts`, "a run that ends logs what it added, and the
  next run projects from it": it expected `projected-disk=0%` and got
  `1%`. That figure comes from this machine's disk use.
- `test/e2e-converged.test.ts`, "notify-command pushes each new item
  once…": `database is locked` while reading rows in the test helper.
- The leftover check then found that test's `cb-e2e-*` directory.

Run alone with `node test/run.ts test/runner.test.ts
test/e2e-converged.test.ts`, both files passed: 14 of 14 and 3 of 3,
and the leftover check passed. Every other test passed in the full run,
including the four new or changed shadow tests.

`npm run check` on 5d65d90 (the round 1 fix) passed in full: 229 unit
tests, 96 end-to-end tests, and the leftover check.

Tests added: `test/e2e-shadow-scope.test.ts` (the brief's done-when
scenario through the real engine), a board test in `test/board.test.ts`,
a backfill test in `test/migration.test.ts`, and a console-page test of
the toggle in `test/console-page.test.ts`.

## Deferred or Reopen Items

- None.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
