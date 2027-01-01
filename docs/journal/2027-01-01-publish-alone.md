---
status: shipped
opened: 2027-01-01
updated: 2027-01-01
prs: [250]
---

# Publish without waiting on the developer when nothing is wrong

Callboard task `callboard.275`, ideas I540 and I539. Single-PR lifecycle: the
branch `publish-alone` merges it. Both faults exist at `113b91df`, the tip of
main on 2027-01-01.

## I540: a push that timed out waited for a manual retry

GitHub answers 408 when a request takes too long to arrive, as on a slow
upload. `UNREACHABLE` in `src/core/ghwrites.ts` lacked it, so a timed-out push
counted as a refusal and went to the developer.

- **408 now counts as 499 does**, for git and gh, and only with no message of
  GitHub's own. Callboard reads what GitHub has before it tries again.
- **`the remote end hung up unexpectedly` needs no change.** Alone it already
  counts as a broken connection. Beside an HTTP status or a line from GitHub it
  does not, since git also prints it after a refusal. With a 408, the status
  line decides.

## I539: a passing run someone asked for did not release the PR text

`ciHold` read only the PR's own run until the text was approved.

**Why asked runs were left out.** The entries `2026-12-30-ci-run.md` and
`2026-12-30-ci-retest.md` give one reason: a draft is never retested by itself.
What that protects is that an asked run which fails, is cancelled, or is
refused neither holds a text nor reaches the author or attention before the
approval. That stays: only a pass is read now.

**What changed**

- **A pass on the converged commit releases the text and the advisor** unless a
  later run of the PR's own there outweighs it (`laterPass` in `src/cirun.ts`).
- **The older failure is not told to the author again** while such a pass stands.
- **The PR line and the approval say both**: "checks failing; requested CI run
  9501 passed on this commit". GitHub's own list still shows the failure, and
  another workflow may be the one that fails. The words give no order: "a later
  run passed", as first written, was wrong once a rerun of the old run, or
  another workflow, failed after the pass. The advisor found that. Nor does it
  say that a requested run failed after the one that passed, since two can overlap.

**Decisions**

- **The pass stands after the base moves.** The idea asks for a pass "on the
  base as polled". A run is always asked for on the base's current tip, but
  requiring that it still be the tip would take the text back from the
  developer at each merge to main, with no retest to bring it back. The PR's
  own pass already counts on whichever base. The merge still needs a test of
  the current base.
- **Which run is later.** On the same base, the order the `Check` line uses. On two
  bases, the newer run. The exception: a pass on the base as polled is not outweighed
  by the PR's own run on another base, which the `Check` line ignores too.
- **A failure asked for after an asked pass does not hold the text again.**
  The first version did, and the review found that nobody was told: the author
  had been sent the older failure already, and `[ci]` left it to the author. Where
  the PR's checks fail, the PR line names the later failure; where they pass,
  only the `Check` line does, while the base is as it was tested. A newer failure of the PR's own run does
  hold the text, and is a prompt of its own.
- **A run with another PR merged first (`--after`) counts** once main has been
  exactly what it tested, and goes on counting when main moves on. Found while
  fixing the point above: its pass vanished with the next merge, as silently.
  The match is kept on the request (`ci_runs.matched_tip`) when a pass sees that
  tip on the request's own base branch. Looking it up later in `base_commits`, as the
  second version did, took another branch's tip for main's, since that table
  does not say where a commit was the tip. The review found that.

## Evidence

Each test failed on main's code first:

| Test | Failure before |
| --- | --- |
| `test/ghwrites.test.ts`, the filed error text, and 408 in each form gh and git print | `null` for `error: RPC failed; HTTP 408 ...` |
| `test/cli-ci-gate.test.ts`, an asked pass after the PR's own failure | `the advisor reads it: 0 !== 1` |
| `test/cli-ci-gate.test.ts`, an asked failure, then an asked pass, then a failure | `'waiting' !== 'open'` at the asked pass |
| The same, on the first version, with the author's prompt delivered | `nobody would be told why it waits again: 'waiting' !== 'open'` |
| `test/cli-ci-gate.test.ts`, a pass with another PR merged first, on the first version | `'waiting' !== 'open'` once main moved on |
| The same, on the second version, with another branch's tip what it tested | `not on main: 1 !== 0` |

The second test also starts the PR's old run again, moves main again after the
pass, and then has a newer run of the PR's own fail. The third starts with a check that held before too: an
asked failure holds nothing the PR's own pass opened.

No 408 was provoked from GitHub: the text is the one filed on 2026-12-31, and
gh's forms follow those of the other statuses.

## Appendix: Skills Invoked

- `systematic-debugging`: the cause of each fault before its fix.
- `test-driven-development`: the order of the work.
