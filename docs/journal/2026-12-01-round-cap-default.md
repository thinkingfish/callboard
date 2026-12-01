---
status: shipped
opened: 2026-12-01
updated: 2026-12-01
prs: [48]
---

# Raise the default reviewer-round cap to 10, set by a preference

## Goal

Callboard holds a task after a number of reviewer rounds without
convergence and asks the developer, unless the developer raised that
task's cap with `callboard cap <task> <n>`. The default was 5, a constant
(`REVIEWER_ROUND_CAP` in `src/core/predict.ts`), so changing it needed a
code change. The first docs task (callboard.56) reached it while its
editor's findings were down to one sentence: an editor refines wording
one finding at a time, so docs tasks take more rounds than code reviews.

On 2026-12-01 the developer decided "I think we should set the default
to 10". This is Callboard task `callboard.59`. Lifecycle mode: single-PR.

## Decision Criteria

Written after the work started, from the task brief:

1. A task without its own cap is held after 10 reviewer rounds without
   convergence, and not after 9. Refuted by a test where either fails.
2. `callboard pref set review.max-rounds <n>` changes the cap on every
   layer `pref` supports (global, client, initiative, repository), the
   most specific winning, and another client's value never applies.
   Refuted by a test where a task gets the wrong layer's value.
3. `callboard cap <task> <n>` still overrides the preference on every
   layer. Refuted by a test where a preference change moves a task that
   has its own cap.
4. The hold's attention item names the cap in effect, where it came
   from, and both ways to change it; `callboard cap <task>` and `status`
   say which cap applies and where it came from.
5. Prediction stays pure: `src/core/` reads no preference.

## Scope

In: the `review.max-rounds` key; resolving the cap outside `src/core/`;
`cap <task>` with no number; the `Cap` line in `status`; the hold's
attention text and action; the `pref set` follow-up line for this key;
tests and simulator code that assumed 5; `docs/design-m1.md`,
`docs/design.html`, and help text.

Out: a way to remove a task's own cap so the preference applies to it
again (`cap` sets it; nothing clears it); `docs/kickoff-m1.md`, which
records the developer's original instruction ("five reviewer rounds") as
written.

## Design and Implementation

- **The key.** `review.max-rounds` in `PREF_KEYS` (`src/core/prefs.ts`),
  a whole number from 1 to 9999, default `DEFAULT_MAX_ROUNDS` (10). No
  briefing carries it: `renderPrefs` lists only the keys agents act on,
  so setting it never sends running sessions a "preferences changed"
  note. `pref set` says instead that Callboard applies it on its next
  pass to every task it reaches without its own cap.
- **Resolution.** `roundCapFor` in `src/prefs.ts` returns the task's own
  cap, else the preference's value on the most specific layer that sets
  it, else the default, with where it came from as a tagged union
  (`task`, `default`, or `pref` with layer and scope). It picks the layer
  with `winningRow`, factored out of `resolvePrefs`, so the rule the
  simulator checks exhaustively (`test/sim-prefs.test.ts`) is the one it
  uses.
- **Prediction stays pure.** `taskSnapshot` (`src/engine.ts`) resolves
  the cap and passes it to `predict` as `cap`, as it passed the task's
  own cap before, and returns it in the snapshot for `status` and
  attention. `predict` still falls back to `DEFAULT_MAX_ROUNDS` when a
  caller passes no cap, so the pure tests and the core simulator need no
  database; the constant replaces `REVIEWER_ROUND_CAP`, so the
  preference's default and the fallback cannot differ.
- **Attention.** The `[hold-round-cap]` item's text appends "The cap of
  N is <source>." Its action names `callboard cap <task> <reviewer
  rounds>` and the `pref set` command for the layer the value came from
  (for example `--initiative demo`), with the tasks that layer reaches.
  For a task with its own cap it says the default does not reach it.
  The layer's scope is quoted for the shell when it needs it
  (`shellWord`), so a repository path with a space or an apostrophe
  still names one argument; review round 1 found the unquoted form.
- **CLI.** `cap <task>` prints the cap and its source, and both commands.
  `cap <task> <n>` names the cap it replaced and says the preference no
  longer changes this task. `n` must now be a whole number from 1 to
  9999, as the preference requires; before, `Number(n) > 0` accepted
  `2.5`. `status` gains a line per reviewed task:
  `Cap     3 of 10 reviewer rounds without convergence; the cap is the default of review.max-rounds`.
- **Tests.** `test/predict.test.ts` passes `cap: 5` where a test is about
  the cap's behavior, and checks the default separately. The end-to-end
  test in `test/e2e-restart.test.ts` writes ten reviewer rounds and
  checks the default, each layer, the task override, and the text.
  `test/prefs.test.ts` checks the key, `roundCapFor` across layers and
  clients, and that no briefing carries the key. The core simulator
  (`test/sim/events.ts`, `test/sim/predict-props.ts`) uses
  `DEFAULT_MAX_ROUNDS` where it assumed 5; its low-cap configurations
  keep their explicit cap of 2. The simulator's prediction-history
  invariant (`test/sim/invariants.ts`) resolves the cap the way the
  engine does. The engine simulator's reviewers converge within two
  findings rounds, so it never reached either default.

## Evidence

The default of 5 is the decision this replaces: `docs/kickoff-m1.md`
("If an exchange reaches five reviewer rounds without converging, stop
and ask me"). The trigger is the developer's report of callboard.56 in
the task brief; this entry has no other record of that task's rounds.

## Outcome

Shipped on branch `round-cap-default`, which merges this entry. Each
criterion is met and checked by a test:

1. `test/e2e-restart.test.ts` writes nine reviewer rounds with findings
   and finds no hold, then a tenth and finds `[hold-round-cap]` with
   "10 reviewer rounds without convergence (cap 10)". `test/predict.test.ts`
   checks the same boundary in the pure prediction.
2. `test/prefs.test.ts` resolves the cap from the global, client, and
   repository layers, the most specific winning, and shows that another
   client's task keeps the global value. The end-to-end test raises the
   cap on the initiative layer over a lower global value, releasing the
   hold, then lowers it to hold the task again.
3. With the task's own cap set, the unit test sets values on the global,
   client, and repository layers and the end-to-end test lowers the
   initiative layer; the task keeps its own cap in each.
4. The end-to-end test matches the attention item's text and action for
   the default, an initiative-layer value, and a task's own cap, and the
   output of `cap <task>` and `status`. A test in `test/prefs.test.ts`
   runs the suggested `pref set --repo` command through `sh` for paths
   with spaces, quotes, and shell metacharacters.
5. `src/core/` imports no preference reader: `predict` takes `cap` from
   `taskSnapshot`, and falls back only to the constant `DEFAULT_MAX_ROUNDS`.

Verification at `1fd2903`: `npm run check` passed (typecheck; 339 unit,
122 end-to-end, and the cleanup check), and `npm run sim:core` passed
(11 tests) at `e405695`, the last commit that changed the simulator.
Review: round 1 found the unquoted repository path (fixed in `1fd2903`);
round 3 converged.

## Deferred or Reopen Items

- Nothing clears a task's own cap, so after `callboard cap` a task never
  follows `review.max-rounds` again.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
