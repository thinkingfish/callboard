---
status: shipped
opened: 2026-12-29
updated: 2026-12-29
prs: [204]
beta_skills: [pr-guide]
---

# Run the simulator with draft PRs on

Callboard task `callboard.230`, branch `sim-drafts`. Single-PR lifecycle.
callboard.215 (#197) landed first and added closing, not drafts.

## Goal

`npm test` and CI run a simulator seed with `pr.draft-at-convergence` on, so
the `publish` invariant judges what Callboard does before the developer
approves a PR body. No seed in use changes, and the tests stay about as fast.

## Why no seed had drafts on

- `configFor(seed)` never drew it. #188 added `--drafts` and one scenario.
  Its entry (`2026-12-28-draft-pr.md`) lists the option and gives no reason.
- `2026-12-29-sim-close.md` gives the reason for `--closing`, and names
  `--drafts` as the same case: existing seeds must keep their runs.
- The code agrees. A draw from a separate stream leaves the other draws alone,
  but the setting itself changes the run: one more setup command, an earlier
  push, a draft PR, and a PR marked ready later.

So drafts are not a matter of a missing draw. They need runs of their own.

`--drafts` also had a gap. In none of the 27 runs measured (seeds 1 to 60 with
the PR flow) did a second commit reach the draft before the approval. Two rules
had little to judge there: only accepted commits are pushed, and the branch
only moves forward.

## What changed

- `withDrafts(cfg)` in `test/sim/scheduler.ts` turns on the PR flow and
  drafts. In two runs of three the developer also has the author revise now
  and then (the `revise` action, until now only in a scenario). It draws from
  a stream of its own. `configFor` is untouched.
- `npm run sim -- --drafts` uses it, alone or with `--closing`. It used to
  leave the half of the seeds without the PR flow as they were.
- `test/sim-draft-seeds.test.ts` runs seed 58 with it. That run holds a private
  name off a public origin and pushes a revision to the draft before any
  approval. The test asserts both, so a later change cannot quietly turn it
  into a run without them.

## Evidence

Measured on 2026-12-29 at a load average of 17 to 29 on 16 cores.

**Exploration.** No new failure, so there was no bug to fix and no seed to keep.

| Runs | Result |
| --- | --- |
| Seeds 1 to 160, the old `--drafts` | none failed |
| Seeds 1 to 160, the old `--drafts` with `--closing` | only the known I399 and I400 |
| Seeds 1 to 162, `withDrafts` | none failed |
| Seeds 1 to 100, `withDrafts` with `--closing` | 0 failed, 8 known (I399, I400, I401) |

Of seeds 43 to 162, 7 stalled: a handoff waited on a session Callboard held to
be working. Runs without the PR flow stall that way too (seeds 76, 122, and
147). Making a stall fail is part 3 of the simulator's growth, idea I394.

**Bugs put back**, each in a scratch copy. Seed 58 fails on all three.

| Put back | Seed 58 | `test/sim-publish.test.ts` |
| --- | --- | --- |
| The private-name check is skipped while no body is approved | origin's feat/demo is at a commit holding a name marked private | passes |
| With a draft open, a submission is pushed before its review | origin's feat/demo is at a commit whose convergence was never accepted | passes |
| The PR opened before the approval is not a draft | `gh pr create` ran before the approval | fails |

The forced-push rule is checked on the second push, but no simulated author
rewrites a commit already pushed, so no run would tempt Callboard to force one.

**Existing seeds.** The seven seeds of `test/sim/seeds.ts` and closing seeds 5
and 15 give the same configuration, event log, and event counts as at
`617756e`. The regressions carry their own configuration and log.

**Time.** The new file took 10.9 s by itself, most of it seed 58. The
simulator's files took 145 s between them before #197 added its own, and they
run up to eight at once. The longest of them, `test/sim-scenarios.test.ts`,
took 38 to 89 s in recent runs, so this file should not lengthen the tier. A
first version ran seeds 2 and 19 for the same two cases, in 21 s.

## Tests first

With `withDrafts` a stub that returned its argument, both tests failed:

```text
not ok 1 - draft seed 58: ...
  error: 'no draft PR opened: {"ack":1,"advisor":1,...
not ok 2 - drafts change nothing in the run a seed names: ...
  error: 'seed 1: {"prFlow":true}'
```

## Left for later

Proposed as ideas, not fixed here:

- `npm run sim` can lose the end of its output, the result included, when that
  is a pipe.
- A park test in `test/e2e-park.test.ts` fails when the test files are in
  `/dev/shm`, because it depends on the length of the temp path.

## Outcome

Shipped: branch `sim-drafts` merges as PR #204. `npm test` and CI now run seed 58
with draft PRs on, no seed in use changed, and nothing in `src/` changed.

- The review converged in round 1 on `2a33890`, with no findings.
- The reviewer's full check passed on that commit in 12m 26s, with the default
  temp root. The author's full check there, with the test files in `/dev/shm`,
  failed one test, the park test above. Run alone, that file fails under
  `/dev/shm` and passes under `/tmp`.
- The new file took about 11 s by itself. The time of a whole run before and
  after was not compared.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — "Report validation at its actual strength" kept the
  author's failed full check in the body, beside the reviewer's pass.

## Appendix: Skills Invoked

- `superpowers:test-driven-development` — the tests against a stub first.
- `pr-guide` (beta) — the PR body.
- `engineering-journal` — closing this entry.
