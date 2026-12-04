---
status: shipped
opened: 2026-12-04
updated: 2026-12-04
prs: [91]
beta_skills: [pr-guide]
---

# Drop tests another test covers, and test the behavior none asserts

Callboard task `callboard.106`, from the 2026-12-04 test-suite assessment
(`.callboard-worktrees/reports/test-assessment.md`, §3.2, §4.1, §4.5, §5).
The developer asked for its recommendations to be done in priority order.
Single-PR lifecycle.

## Goal

Remove the tests whose assertions another test already makes, so the
end-to-end tier stops paying for them, and add tests for the behavior in
`src/` that no test asserts, each at the cheapest tier that can assert it.

## Decision Criteria

Written after the work started.

1. A test is dropped or trimmed only when a named test on current main
   asserts the same thing. Where the covering test is weaker, the
   assertion moves there first, or the test stays and this entry says why.
   A candidate §4.1 marks "likely" stays, as the brief says.
2. Each gap §5 names in the brief's list (publish failures, derive,
   writer failure and retry, `briefing skip`, repository search, the
   engine's refused sends and failed launches, a publish invariant in the
   simulator) gets a test, in a unit or CLI file unless only a session
   can show it.
3. A new test fails when the rule it covers breaks. Checked by breaking
   the rule for derive, repository search, and the simulator invariant;
   the rest assert text only the failing branch produces.

## Evidence

- §4.1's line numbers came from main at a2f39c2. Since then #85
  (seeded convergence) and #89 (test tiers) moved tests: e2e-restart's
  :284 and :373 are now `test/cli-restart.test.ts`, e2e-lanes:345 is
  `test/cli-lanes.test.ts`. Each candidate was re-read on main at
  984f033.
- `initiative archive --close-tasks` closes each task with `runClose`, the
  function `callboard close` uses (`src/cli.ts`, the archive branch).
- The unknown-participant refusal is one string, built in one place
  (`resolveCaller`, `src/cli.ts`), for every command.
- `approvedAnyway` cancels an advisor check's handoff only while it is
  pending or uncertain (`cancelOwn`, `src/advisor.ts`).

## Design and Implementation

### Dropped or trimmed (§4.1)

| Test | Action | Covered by |
| --- | --- | --- |
| `e2e-typed-internal.test.ts` (both tests) | file removed | `typed-hold.test.ts`, which gains a Claude `UserPromptSubmit` case through the real hook command: a task notification does not hold, typed text after one does |
| e2e-close-race: archive `--close-tasks` during a close | removed | the `close <task>` test beside it (same `runClose`); `e2e-close.test.ts` runs archive `--close-tasks` |
| cli-restart: a submission during a re-review | merged into the catch-up test, as a second task in one home | `predict.test.ts` for the prediction; the relay text (`git checkout --detach`) is kept |
| e2e-resources: the unknown-participant block | removed | `cli-lanes.test.ts`'s unknown-session test |
| e2e-advisor: prompt texts and the idea's fields | trimmed to one wiring check each | `advisor.test.ts` (question, answer, PR-body text); `advisor-depth.test.ts`, which now also asserts the idea's `source` |
| e2e-agents: the usage block | trimmed to the tokens reaching the report, pricing, and the CSV export through the CLI | `usage.test.ts` (pivot, export, coverage); the CLI's own refusals (`usage export` with no format, an unknown `--cols` or `--by` dimension, a bad `--where`, `--coverage`, `--since`, a price without its parts) moved to the new `cli-usage.test.ts` |
| e2e-advisor-pool: nothing found | merged into the edited-body check test, as demo.2 beside demo.1 | — |
| Convergence tails in e2e-typed, e2e-launch, e2e-long-briefs, e2e-restart | removed | e2e-restart now waits for the reviewer's round on H1, not convergence, before counting deliveries; e2e-long-briefs closes with `--abandon` |

Kept, against §4.1:

- e2e-docs' test that a docs task is published like any pair task. §4.1
  says only "likely" covered, and the brief keeps those. It is the one
  end-to-end assertion that the docs template's tasks go through
  `publishPass`.

- e2e-advisor-pool's freed-session test stays apart from the busy-pool
  test, and e2e-park's `--resend` test apart from the relaunch test. The
  flows share only the home's setup: each needs the other's sessions
  gone first, and the park pair would need the agent's script swapped
  between launches. A merge would save a setup, about 2–3 s, for one
  long test harder to read.

### Idea I131

`e2e-advisor-pool.test.ts`'s comment said the K2 check's handoff was
cancelled while its assertion expected `sent`. The assertion is right:
the advisor had the check typed in already, and `approvedAnyway` cancels
only a handoff still pending. The check itself is marked replaced, which
is why its late answer is refused. Comment fixed; no code change.

### New tests (§5)

- `test/cli-publish.test.ts` (CLI): the PR opens only on the converged
  commit as GitHub has it. A branch gh cannot read, one GitHub does not
  have, one at another commit, and a `gh pr create` that prints no URL
  each hold the open with its reason. A failing `gh pr edit` leaves the
  new body for the developer, with the command, and goes on retry. A
  merged PR takes no new body, and a body approved before
  `publishes_since` is pushed but not opened. `test/fake-gh.ts` gains
  `fail-ref` and `create-prints`; `fakeGh` gains `failRef` and
  `createPrints`.
- `test/derive.test.ts` (unit): who may derive, the note, the byte limit,
  the target repository, branch names, base, an existing task's branch,
  and `--add-scope repo` with and without an origin.
- `test/writer.test.ts` (unit): each way an input fails, the
  `[writer-failed]` and stalled `[writer-waiting]` items, `writer retry`,
  and `writer restart`.
- `test/advisor-depth.test.ts` (unit): `briefing skip` of a briefing
  being written or only queued, what the PR-body prompt then says, and
  the refusal with nothing to skip.
- `test/reposearch.test.ts` (unit): `searchRepos`' ranking and tie-breaks,
  and the directories `scanRoots` skips.
- `test/engine-refusals.test.ts` (unit): a send tmux refuses goes back to
  pending, saying why; a session replaced, or carrying another launch,
  between the pass's refresh and the send is not typed into; a launch
  recorded as requested with no session fails, and one whose session
  carries another launch is ambiguous.
- `test/cli-launch.test.ts` (CLI): a launch tmux fails partway, with a
  stand-in `tmux` on `PATH`: recorded failed with its cause, its half-made
  session killed by exact name, its briefing file removed.
- `test/sim/invariants.ts`: invariant `publish`. Nothing reaches origin or
  GitHub (`pr create`, `pr edit`) before a PR body is approved; origin's
  branch only moves forward; each commit on it is one whose convergence
  the review history accepted, as `predict()` read it at the time, so a
  converged round still waiting for a catch-up review does not count. An
  open question holds the turn, not the outcome, so a convergence under
  one counts, as the engine publishes it (`taskSnapshot`'s `review`); and
  while origin is public, no commit on it holds a name marked private, in
  its diff, its message, or its author.
- The simulator's private-name runs: with the PR flow, half the seeds
  (a new `privacy` fork of the seed, so earlier seeds draw as before) mark
  a name private, make origin public, and put the name in the author's
  first draft. The simulated author answers Callboard's private-name
  prompt by rewriting the branch as one commit and submitting it.
- `test/sim-publish.test.ts` runs two scenarios in `npm test`
  (`test/sim/scenarios.ts`). In the first, a draft holding a private name
  converges on a public origin; only its rewrite is pushed. In the
  second, the PR is open on W when the developer has the author revise
  twice (X, then Y), and the reviewer converges on X after Y is
  submitted; nothing is pushed until Y's catch-up review converges. A
  question the author asks before the catch-up signs is still open when
  Y is pushed. The second uses two new developer acts, `revise` and
  `author-asks`, which only a configuration that sets `dev.revise`
  offers, so no seed draws them.

### Review round 1

- The test environment: `typed-hold.test.ts` and `engine-refusals.test.ts`
  set `CALLBOARD_HOME` and `TMPDIR` and now restore the values from
  before the file's first test, so a file run alone does not leave
  `TMPDIR` at a removed directory. `writer.test.ts` times its retries on
  an in-process clock (`useClockSource`) rather than the test clock file,
  which Callboard reads only under a test run's temp root.

## Outcome

Shipped on branch `test-pruning-gaps`, which merges it, in PR #91, at
commit `12e27cb` (review converged at round 5). The full `npm run check`
passed on a clean tree of that commit, recorded by the reviewer through
`callboard check`. `src/` is unchanged. Against the criteria:

1. Met. Each removal names the test on main that covers it, in the
   table above. e2e-docs' publish test, which §4.1 marked only "likely",
   stays.
2. Met. Each gap in the brief's list has a test in a unit or CLI file,
   except the publish invariant, which is the simulator's.
3. Met. The helper that wrote the derive and repository-search tests
   reports breaking each rule and seeing its test fail. The simulator's
   rules were checked as below.

- 100 simulator seeds (`npm run sim -- --seeds 100 --no-shrink`) pass
  with the new invariant. 23 of them run the private-name hold. The
  invariant's first version took the rounds table's verdict and missed one
  the developer set (`verdict_overrides`); review round 1 found it also
  accepted a converged round still waiting for a catch-up review, and
  round 3 that it refused a valid push made while a question was open.
  It now takes what `predict()` accepted, with a question's hold lifted.
- Each rule was checked by breaking `src/` and reverting:
  - `publishPass` pushing before the approval: seed 16 fails `publish`
    ("reached origin's feat/demo before the developer approved a PR
    body").
  - `blocks()` always false, which bypasses the private-name hold: seeds
    1, 2, and 6 fail ("whose commits hold a name marked private, and
    origin is public").
  - `processTask` publishing the latest converged round rather than the
    accepted one: no seed in 1–100 fails, since none reaches that
    interval. The catch-up scenario does ("whose convergence the review
    history never accepted").
- Time saved was not measured on a like-for-like run. The assessment's
  verify-98 figures for what was removed sum to about 50 s of end-to-end
  time (e2e-typed-internal 25.3 s, e2e-docs 10.0 s, close-race 6.0 s, and
  the tails, estimated at 3–5 s each), a derived figure. Refuted: that
  sum counts e2e-docs' 10.0 s, but the test was kept (review round 1).
  Without it, the figure is about 40 s, still derived, not measured.

## Deferred or Reopen Items

- Found while testing, proposed as an idea: a writer input whose launch
  was blocked quotes advice to run `callboard start writer-<client>`,
  while its item's action says `callboard writer retry`.
- Not proposed: `src/derive.ts` resolves a missing `repo` with
  `repoRoot('')`, the current directory. The CLI always passes `--repo`,
  so no caller reaches it today.
- §5's other gaps (prwatch's polling schedule, privacy's unknown
  visibility, notify, close and park refusals, `discardTask`, `setTitle`,
  `removeEndedScratch`, `claimTyping`) were outside the brief's list.

## Skill Feedback

### pr-guide (beta)

- **Friction**: asked to draft the PR body. The skill sets no word
  count, but the developer asks for bodies under about 400 words. The
  draft ran to 444. I shortened one sentence, to 438, and kept the rest,
  because each remaining passage was a decision, a place to look, or
  validation.
- **Confirmation**: the skill separates an observed check from the
  author's report. That led the body to name the reviewer's recorded
  full check on `12e27cb` as the evidence, not a general "the check
  passes". Its rule to read each cited line before publishing confirmed
  `test/sim/invariants.ts:371` at that commit.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
- `pr-guide` (beta) — the body of PR #91.
