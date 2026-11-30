---
status: shipped
opened: 2026-11-30
updated: 2026-11-30
prs: [34]
---

# Count a submission's earlier rounds when the author submits

## Goal

Stop Callboard from sending an already-converged commit back for review
when a reviewer round is signed between `callboard submit` and the pass
that reads the submission. This is Callboard task `callboard.40`. The
simulator found the bug (`callboard.35`, the known issue
`rounds-before-at-ingest`; see `2026-11-30-sim-engine.md`), and the lead
deferred it from #30 under the developer's overnight grant.
Lifecycle mode: single-PR.

## Decision Criteria

From the task brief, written before the work:

1. A submission's `rounds_before` is the round count when the author
   submitted it, not when a pass ingests it. Every other place that counts
   rounds, or orders a signal against rounds, at ingest time is checked.
2. `rounds-before-at-ingest` is removed from `test/sim/known.ts`, and its
   shrunk regression (`test/sim/regressions/prediction-history-seed10.json`)
   passes as a plain test.
3. `npm run sim -- --seeds 2000` finds no invariant failure.
4. `npm run check` passes, and prediction stays pure in `src/core/`.

## Scope

In: the submit signal (`src/cli.ts`), its ingest (`src/engine.ts`), a list
reader in `src/core/thread.ts`, the known-issue list and the regression's
`todo`, and tests. Out: prediction logic, which is already correct when it
gets the right count.

## Evidence

- **Mechanism** (from `2026-11-30-sim-engine.md`, Found item 1):
  `ingestSubmit` set `rounds_before` to `readThread(...).length` during the
  pass. In the minimal run, the author signs round 2 and submits, a pass
  between the two sends the re-review on round 2, and the reviewer
  converges in round 3 before the next pass. That pass records the
  submission with 3 rounds before it, so `submissionIsLatest` holds
  (`src/core/predict.ts`) and the converged commit goes out for review
  again.
- **Reproduced** (measured, this session): with the known entry and the
  regression's `todo` removed, `test/sim-engine.test.ts` fails on the
  regression with the `prediction-history` invariant. With the fix it
  passes.

## Design and Implementation

**Where to count.** The brief says to count "as of the submission's own
time (the signal's timestamp)". Comparing round `written:` stamps with the
signal's `at` would do that in principle. This change counts in
`callboard submit` itself, when the author runs it, because the timestamps
are not reliable for this:

- The bridge stamps `written:` to the second with the machine's `date`
  (`bridge/install.sh`). A round and a submission in the same second tie.
- `at` comes from Callboard's clock (`src/clock.ts`), which tests and the
  simulator move. The bridge's stamp does not follow that clock.
- The count the CLI reads is the count the invariant checks: the
  simulator records `host.thread().length` just before the author's
  `callboard submit` (`test/sim/harness.ts`).

This is the fix the sim-engine entry proposed under Deferred items.

**What the CLI sends.** The CLI never opens the database, so it does not
know the task's branch. It sends every thread's round count, by slug, from
the bridge's read-only `git review-feedback --as callboard-observer
--list` (`readThreadCounts` and `parseThreadList` in `src/core/thread.ts`),
as `thread_rounds` in the spool entry. `readPosition` now shares the list
parser's line pattern and `threadSlug`.

**What ingest records** (`roundsAtSubmit` in `src/engine.ts`):

- the count for `threadSlug(task.branch)`, or 0 when the bridge listed no
  thread for it (the bridge lists only threads that hold a round);
- the thread's length at the pass, when the signal has no
  `thread_rounds` (an older callboard, or a checkout whose bridge could
  not list): the old behavior, kept so an upgrade does not refuse
  signals already in the spool;
- at most the thread's length at the pass, so a stale or malformed count
  cannot place a submission after rounds that do not exist; a count that
  is not a non-negative integer is refused.

**Slugs are own keys** (review round 1). A slug is any branch name. In
the first revision a plain object held the counts. On a branch named
`constructor` with no thread yet, the lookup found the inherited
`Object` and refused the submission ("counts undefined rounds"), on
every retry. Parsing `__proto__ — 2 rounds` set the prototype instead
of a key, so that thread's count was lost. The parser now builds a
record with no prototype, and ingest reads the count only when
`Object.hasOwn` finds it; `JSON.parse` makes `__proto__` an own key
again, so the count survives the spool. Both cases are tested
(`test/thread.test.ts`, `test/e2e-submit.test.ts`), and both tests fail
without the fix (measured, this session).

When a round landed in between, the submission event says so: "submitted
before round 3, signed before this pass read it".

**Which way a race leans.** The CLI lists before it writes the spool
entry. A reviewer round signed between those two steps counts as after
the submission. That reviewer did not see the submission, and
`handedCommit` then hands it the submitted commit, so the worst case is a
catch-up review, not an unreviewed commit.

**Other places checked** (criterion 1). `ingestSubmit` was the only
ingest that counted the thread. Handoffs record `base_round` in the pass
that creates them, which is their own time. Questions, reports, and PRs
store the signal's `at` and count no rounds. The `rounds.seen_at` that
follow-ups read is when Callboard saw a round, and no signal is ordered
by it.

## Outcome

Shipped on branch `rounds-before`, which merges it. The review converged
at round 3 (codex-reviewer, commit `c400e1e`), after round 1's one
finding (branch names that are `Object.prototype` members) was fixed in
`ced18a7`. Against the criteria:

1. Met. `rounds_before` is the count `callboard submit` read when the
   author ran it. `ingestSubmit` was the only ingest that counted the
   thread; the other places checked are listed under Design and
   Implementation.
2. Met. `test/sim/known.ts` is empty, and the regression passes as a
   plain test.
3. Met. 2,000 seeds, no invariant failure (below).
4. Met. `npm run check` passes (below); `src/core/predict.ts` is
   unchanged, and the new code in `src/core/` only reads and parses the
   bridge's list.

Measured in this session on 2026-11-30:

- **The regression** passes as a plain test; `test/sim/known.ts` lists
  nothing.
- **`npm run sim -- --seeds 2000`** (4 jobs, 1,585 s): 0 failed, 0 hit a
  known issue. Compared with the post-#29 run in
  `2026-11-30-sim-engine.md` (`11119f7`):

  | | After #29 | This change |
  | --- | --- | --- |
  | Failed, not a known issue | 0 | 0 |
  | Hit the known issue (invariant 6) | 52 | 0 |
  | Closed by the developer | 1,894 | 1,945 |
  | Converged, left open | 7 | 8 |
  | Stalled | 47 | 47 |
  | A session stuck working | 26 | 28 |

  The 52 seeds that hit the known issue now run to a close. The stalled
  seeds and stuck sessions are the sim-engine entry's deferred items (a
  lost `Stop` hook, a crash mid-turn), not this change.
- **`npm run check`** at `504e68c`: typecheck clean; unit files 246
  passed, 0 todo; end-to-end 100 passed, 0 failed (265 s); nothing left
  behind. At `ced18a7`, after review round 1: unit files 246 passed;
  end-to-end 101 passed, 0 failed (255 s); nothing left behind.

## Deferred or Reopen Items

- **A round signed while `callboard submit` runs**, between its list and
  its spool write, counts as after the submission (see "Which way a race
  leans"). The simulator does not interleave inside one CLI command, so
  this narrower case was reasoned about, not exercised. Reopen if
  interleaving inside a command is added to the simulator and it fails
  there.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
