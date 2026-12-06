---
status: shipped
opened: 2026-12-05
updated: 2026-12-05
prs: [108]
beta_skills: [pr-guide]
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

Seed 148 passes on main at `e9e235b`: its run has changed since
`bacb8c3`, and no longer makes the two changes below. At `bacb8c3` it
still fails. The memory log and notes at the failure, dumped from a
scratch copy of the invariant there:

```
change 1  N2 change  "asks [tests] Asks which tests ran." → "... as of L3."  cites P1 (advisor)
change 2  N2 change  "... as of L3." → "... as of L4."                      cites P2 (developer)
notes now: N1 retries, source developer; N2 tests, source developer
```

The simulator seeds two notes (`test/sim/scheduler.ts`): N1 in the
developer's own words, N2 an advisor's inference. An advisor proposed a
change to N2, and the memory-maker applied it as change 1. The developer's
consult on idea I1 then led to a proposal in the developer's words, also a
change to N2, applied as change 2. That change set N2's `source` to
`developer`, as it should: N2 now rests on the developer's words.

The invariant (`memoryRules`, `test/sim/invariants.ts`) started its set of
the developer's notes from every note whose `source` reads `developer`
now, less those a logged change added. N2 was in it from the start, so
change 1 read as an advisor rewriting the developer's words. When change
1 was made, N2 was the advisor's. The product's own check
(`ingestMemory`, `src/advisor.ts`) reads the note's source at the time of
the change, and was right to let change 1 through. The invariant was
wrong, not the product.

What the idea's shrunk run shows (a consult while the memory-maker's
launch is unconfirmed past 60 s, then confirmed) is the order that lets
the two proposals reach the memory-maker one after the other; the launch
timing is not the cause.

| Run | Tree | Result |
| --- | --- | --- |
| `npm run sim -- --seed 148` | `bacb8c3` | fails memory; shrunk to 56 events after 300 replays |
| the 56-event regression, replayed | `e9e235b` | fails memory, the same violation |
| the 56-event regression, replayed | this branch | passes |
| `npm run sim -- --seed 148 --no-shrink` | `bacb8c3` with this branch's invariant | closed, 104 events |
| `npm run sim -- --seeds 200` | this branch | 0 failed, 0 known; 195 closed, 1 converged and left open, 4 stalled (520 s) |

## Design and Implementation

- `test/e2e-agents.test.ts`, `test/cli-ack-close-all.test.ts`: a recorded
  time matches with or without its date.
- `test/e2e-advisor.test.ts`: the PR-body question on the first
  convergence's commit, by ID, and no no-pr question.
- `test/sim/scheduler.ts`: the world records the notes it seeds in the
  developer's own words (`developerNotes`).
- `test/sim/invariants.ts`: the memory invariant starts from those, and
  adds a note to the set only when a change citing a proposal of the
  developer's writes it, in the order the changes were made.
- `test/sim/regressions/memory-seed148.json`: the shrunk run from
  `bacb8c3`, which `test/sim-scenarios.test.ts` replays.

## Outcome

Shipped on branch `remaining-test-flakes`, in PR #108. Each failure has a
cause and a before-and-after reproduction above. I35 and I129 were mostly
fixed by earlier PRs (`341b89f`, #79, #85), which landed after the
failures were seen. This branch fixes the assertions those PRs missed and
makes the I129 test wait for the question it means. I107 was a fault in
the simulator's invariant, not in Callboard.

Verified at `9a3507e`: `callboard check` passed on a clean tree (72 unit,
18 CLI, and 38 end-to-end files, nothing left behind), and
`npm run sim -- --seeds 200` had 0 failures and 0 known issues.
codex-reviewer converged at round 1. The lead marks I35, I107, and I129
done once the PR merges.

## Deferred or Reopen Items

- The `HHMM` case in `test/cli-ack-close-all.test.ts` was fixed without a
  reproduction: it fails only when the real clock crosses midnight during
  the test. Reopen if a check fails there on a recorded time.

## Skill Feedback

### pr-guide (beta)

- **Friction** — Asked for the PR body. The skill says "Do not impose a
  fixed word count"; the developer's standing preference is a body under
  about 400 words, with detail in the journal. The first draft ran to 501
  words. It was cut to 408 by moving the per-failure reproductions to this
  entry and keeping only their results in the body.
- **Confirmation** — "Report validation at its actual strength" kept the
  one case without a reproduction (`cli-ack-close-all`) in the body's
  validation rather than under a blanket "reproduced before and after".

## Appendix: Skills Invoked

- `superpowers:systematic-debugging` — cause before change, for all three.
- `engineering-journal` — this entry.
- `pr-guide` (beta) — the body of PR #108.
