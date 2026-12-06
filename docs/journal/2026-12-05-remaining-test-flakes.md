---
status: open
opened: 2026-12-05
updated: 2026-12-05
---

# Fix the last known flaky tests and the failing simulator seed

## Goal

Three failures made a check fail without a regression. Each has an idea:

- **I129**: `test/e2e-advisor.test.ts`, "a convergence with a PR open is
  briefed too, without holding the push, a journal-only change included",
  failed once with `callboard answer Q1 open it` refused: `Q1 withdrawn: a
  newer revision of feat/demo is under review` (the callboard.100
  reviewer's full run, 2026-12-04, at `bbaa29b`).
- **I35**: `test/e2e-agents.test.ts`'s `[stopped]` check expected a bare
  clock time. `clock()` (`src/view.ts:54`) adds the date once the test
  clock has crossed midnight since the recorded time.
- **I107**: `npm run sim -- --seed 148` failed the memory invariant:
  `change 1 (N2 change) touched a note in the developer's own words citing
  only advisors' inferences (P1)` (on main at `bacb8c3`, 2026-12-03).

## Decision Criteria

From the task's brief, written before the work:

1. Each failure has a cause found before anything changes.
2. Each is reproduced before and after the fix: I129 under load (8 copies
   at once) or with a deterministic stand-in at the race; I35 with the
   clock set a minute before midnight; I107 with its seed.
3. `npm run sim -- --seeds 200` passes, or lists only failures in
   `test/sim/known.ts`.
4. A full `callboard check` passes on the final commit.

## Scope

In: the three failures, and the rest of `test/` for assertions on a bare
time of day. Out: other flakes, which go to ideas.

## Evidence

Measured on 2026-12-05, on main at `e9e235b` unless a tree is named.

### I35: two bare times in the file, one already fixed

The `[stopped]` assertion the idea names (`test/e2e-agents.test.ts:84`)
already accepts both forms: `341b89f` (2026-11-30, the day the idea was
filed) changed its `\S+` to `(?:\d{4}-\d\d-\d\d )?\d\d:\d\d`. Two
assertions in the same test still had the old pattern: the "Waiting on
work they started" lines of `attention` and `status`, at lines 69 and 70,
match `idle on its turn since \S+` followed by a newline or a comma.
`clock()` gives `2026-12-05 23:59` there once the clock has passed
midnight since the session went idle, and `\S+` stops at the space.

Reproduced by a scratch copy of the file whose test writes an offset into
its clock file at the start, so Callboard's clock reads a set time before
the next local midnight (the test then advances 31 s, then 31 min):

| Start | Tree | Result |
| --- | --- | --- |
| 60 s before midnight | main | passes; the `[stopped]` line reads `stopped on its turn at 2026-12-05 23:59`, which the pre-`341b89f` `\S+` pattern does not match |
| 10 s before midnight | main | fails at line 69: `idle on its turn since 2026-12-05 23:59` |
| 10 s before midnight | this branch | passes |
| 60 s before midnight | this branch | passes |

The sweep of `test/` for the rest: every assertion on a time `clock()`
formats was read against its message. One more takes only a bare time:
`HHMM` in `test/cli-ack-close-all.test.ts`, for "already acknowledged at",
"already answered at", "already released at", and "set at". That test
does not advance the clock, so it fails only if the real clock crosses
midnight between the record and the read. It now accepts both forms. Not
reproduced: it needs a real second at midnight. The console page's times
(`clock` and `clockText` in `src/console.html`) never add a date, and
park's deadline is an ISO time; their tests stand.

### I129: Q1 was the no-pr question

The refusal's words come from a withdrawn `no-pr` question, not a PR-body
one. `callboard answer` on a withdrawn question repeats its
`question-withdrawn` event (`src/cli.ts:3246`), and only `noPrStale`
(`src/engine.ts:778`) writes "a newer revision of feat/demo is under
review". A PR-body question under a newer revision waits instead; it is
not withdrawn.

At `bbaa29b` the test ran the whole exchange. Its fake reviewer's script
matched `Review request|answered in round|review`, and `review` matches
the reviewer's own launch text ("Do not start reviewing yet"). When the
reviewer's launch prompt landed before the author's first submission, it
signed a converged round on the bare base. A convergence with nothing
beyond the base raises the no-pr decision (`raiseNoPr`), which took Q1.
The author's submission then put a newer revision under review, which
withdrew Q1, and the review of that submission raised the PR-body question
as Q2. The test waited for any open PR-body question, then answered the
hard-coded Q1. Whichever session the machine ran first decided the order.

#79 (`705c567`, merged 2026-12-04 02:45) narrowed the reviewer's script to
review prompts, answered the question by its ID, and asserted that no
round was signed before the first submission. #85 (`3e2a8c1`) seeded the
first convergence, so no session runs before it. `bbaa29b` predates both.

A deterministic stand-in on main: the old reviewer script, and an author
that waits at a gate before its first commit until the no-pr question
exists. Questions when the test's wait ended, and the two answers:

```
[{"id":1,"kind":"no-pr","status":"withdrawn",...},{"id":2,"kind":"pr-body","status":"open",...}]
answer Q1 → 2 "callboard: Q1 withdrawn: a newer revision of feat/demo is under review. ..."
answer Q2 → 0 "Q2 answered; Callboard delivers it to the asker when that session is idle"
```

The test still waited for any open PR-body question. It now waits for the
one on the seeded convergence's commit, answers it by its ID, and asserts
that no no-pr question was raised. 8 copies of the test at once (the
file's other tests skipped), on this branch: 8/8 passed, in 123 s.

### I107: the invariant read a note's source as it is now

TODO: the shrunk run.

## Design and Implementation

- `test/e2e-agents.test.ts`, `test/cli-ack-close-all.test.ts`: a recorded
  time matches with or without its date.
- `test/e2e-advisor.test.ts`: the PR-body question on the first
  convergence's commit, by ID, and no no-pr question.
- `test/sim/invariants.ts`, `test/sim/scheduler.ts`: TODO.

## Outcome

Open.

## Deferred or Reopen Items

None yet.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging` — cause before change, for all three.
- `engineering-journal` — this entry.
