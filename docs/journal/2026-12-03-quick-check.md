---
status: open
opened: 2026-12-03
updated: 2026-12-03
---

# A quick check for rounds, the full check once at convergence

Rounds before convergence pass `npm run check:quick`, which runs outside
the test queue; the reviewer runs the full `npm run check` once, on the
commit it converges on. Callboard task `callboard.101`. Single-PR
lifecycle.

## Goal

An author or reviewer between rounds waits for its own tests, not for
the test queue, and the suite still runs in full on the commit that
merges.

## Decision Criteria

Written at the start of the work:

1. `npm run check:quick` with no files named runs the typecheck and every
   unit file, and no end-to-end file; with end-to-end files named, it
   runs those too.
2. It starts at once while a full run holds the only place and another
   waits: it writes no ticket, takes no lock, and adds no line to the
   admission log.
3. It fails when a file it runs fails, and its last lines say what ran
   and how each part ended.
4. `AGENTS.md` and Callboard's prompts say which check each round needs,
   and the reviewer's full check comes before `--verdict converged`.

## Evidence

From the task's brief (not re-measured here): a three-round task cost
about seven full runs of 16 to 21 minutes each, one at a time through
`test/admission.ts`; on 2026-12-03 full runs waited 30 to 80 minutes
each. The developer asked "is it possible to bypass e2e check while
author/reviewer have not yet converged?", agreed to the lead's proposal,
and added: "quick check doesnt enter the test queue and is allowed to run
freely".

Seen in this effort: a one-file unit run (`npm test --
test/runner.test.ts`) waited over ten minutes behind "1 earlier run
waiting first" at a CPU of 9 to 12 of 16 cores before it was stopped.

## Design and Implementation

- `test/run.ts --quick` (`npm run check:quick`) is the same runner with
  three differences: it skips `admit` entirely, it runs `tsc --noEmit`
  (resolved from the `typescript` package) before the unit files, and
  its file list is every unit file in `test/` plus the files named, so
  naming end-to-end files adds them and naming none runs none.
  End-to-end files run two at once by default instead of four, since the
  quick run is not counted by admission; `CALLBOARD_TEST_CONCURRENCY`
  still overrides. Named paths are normalized (`./test/x.test.ts` and an
  absolute path read as `test/x.test.ts`), so a named unit file does not
  run twice. A named file that does not exist stops the run before it
  starts (exit 2, "no such test file: …"): `node --test` skips a path
  that matches nothing when another path matches, so a typo in a round
  would otherwise pass and be listed as run (found in review round 1).
  `npm test` keeps passing its arguments to `node --test` as they are,
  so a quoted glob and `--test-name-pattern` still work there (review
  round 3).
- Every group runs whatever the one before returned, as `npm test`
  already did for its two groups, so one run reports every failure.
- Isolation is unchanged: the run's `cb-run-*` root, the busy file the
  waits stretch by, a tmux server per test home, the orphaned-root sweep,
  and `test/leftovers.check.ts`.
- It ends with a summary block: the result, the typecheck, the unit
  files (how many, and any named outside `test/`), each end-to-end file
  by name, and whether anything was left behind.
- `CALLBOARD_TEST_PROJECT` points the runner at another project's
  `tsconfig.json` and `test/` directory. `test/runner.test.ts` uses it
  with `test/fixtures/quick/`, whose three files record that they ran; a
  quick run of the real project from inside the suite would run the
  suite again.
- `AGENTS.md`: the Commands section describes `check:quick`; Review
  exchange gains "Which check a round needs" (an author round passes the
  quick check with the end-to-end files that cover the change; the
  reviewer reviews with it and runs the full check on the exact commit
  before converging, a failure being a finding; a docs-only commit needs
  only the quick check; the lead's pre-merge check is unchanged).
- Prompts (`src/core/prompts.ts`): no prompt named `npm run check`, and
  Callboard serves repositories that keep other commands, so the new
  lines point at the repository's agent instructions instead: the
  author's briefing and findings prompt ask for the author-round check,
  and every review request says that a full check kept for convergence
  runs on the exact commit before `--verdict converged`.
- `docs/design-m1.md`: a "Quick check" paragraph after Test admission.

## Outcome

Open: in review.

## Deferred or Reopen Items

- Admission does not see quick runs, so a full run that measures its
  windows as alone may count a quick run's CPU and memory as its own,
  and the next projections run high. Reopen if the `finished` lines'
  `added-cpu` drifts up once quick checks are common.
- `callboard.99` (a recorded check the reviewer reuses) also edits
  `AGENTS.md` and the prompts. Whichever lands second rebases; with this
  rule, the check worth recording is the reviewer's convergence check.

## Appendix: Skills Invoked

- `engineering-journal`: this entry.
