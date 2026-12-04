---
status: shipped
opened: 2026-12-03
updated: 2026-12-03
prs: [78]
beta_skills: [pr-guide]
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

Shipped on branch `quick-check` in PR #78, at commit `7ab06fe`. All four
criteria are met, as observed in tests and review rather than over a day
of real rounds:

1. `test/runner.test.ts` runs the runner on `test/fixtures/quick`: with
   no files named, the typecheck and the unit file ran and no
   end-to-end file did; with one named, it ran too.
2. The same file's "a quick check starts at once while a full run holds
   the only place and another waits, and leaves no trace in admission":
   the quick run finished while the waiting run still waited, the
   admission log was unchanged, and no file in the lock directory named
   its pid.
3. A failing named file failed the run, with every group still run, and
   the summary said which part failed. A missing named file stops the
   run with exit 2, and `npm test` still takes globs and
   `--test-name-pattern`. Both came from review findings.
4. `test/check-rules.test.ts` checks the `AGENTS.md` rules and the
   prompt lines.

Measured: the author's quick checks with three end-to-end files took 152
to 180 s and never waited. The reviewer's full `npm run check` on
`7ab06fe` passed (typecheck, 534 unit tests, all 199 end-to-end tests,
the leftovers check) after waiting 30 min 49 s in the queue, then ran
814 s. Review converged on round 5, after findings in rounds 1 and 3. Not
measured: how much shorter a whole task takes under the new rule.

## Deferred or Reopen Items

- Admission does not see quick runs, so a full run that measures its
  windows as alone may count a quick run's CPU and memory as its own,
  and the next projections run high. Reopen if the `finished` lines'
  `added-cpu` drifts up once quick checks are common.
- `callboard.99` (a recorded check the reviewer reuses) also edits
  `AGENTS.md` and the prompts. Whichever lands second rebases; with this
  rule, the check worth recording is the reviewer's convergence check.

## Skill Feedback

### pr-guide (beta)

- **Friction**: asked to draft the body of PR #78. The skill says "Do not
  impose a fixed word count", but the developer asks for bodies under
  about 400 words. The first draft ran to 509 words; I cut it to 464,
  mostly by folding the test list into one sentence and shortening
  two decisions, and kept the quoted summary.
- **Confirmation**: putting the reviewer's full check in the opening,
  beside the quick check, kept the opening from implying that no full
  run happens before merge.

## Appendix: Skills Invoked

- `engineering-journal`: this entry.
- `review-exchange`: the author's rounds.
- `pr-guide` (beta): the body of PR #78.
