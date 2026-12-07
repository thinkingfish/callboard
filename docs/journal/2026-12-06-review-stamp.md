---
status: shipped
opened: 2026-12-06
updated: 2026-12-06
prs: [113]
beta_skills: [pr-guide]
---

# Stamp a reviewer round with the commit it reviewed

A reviewer round can now name the commit it reviewed (`git review-note
--commit <rev>`, bridge format 4). The bridge stamps the round with that
commit, records the branch tip beside it, and says when the tip has moved
past it. Callboard reads both fields and sends any newer commits for
review as a catch-up. Every review request also says that a moved branch
needs no question to the developer. Callboard task `callboard.131`, the
developer's idea I202. Single-PR lifecycle on the branch `review-stamp`.

## Goal

In callboard.114 (2026-12-06, around 06:00Z), the reviewer was handed
9b407a8 (the journal close). It reviewed that commit and recorded a
passing full check on it. Meanwhile the author merged main as 10b726e.
`git review-note` stamped round 4 with 10b726e, a commit the round never
covered. The reviewer raised Q181 to ask the developer to hold the merge,
and whether Callboard should send a fresh handoff for 10b726e.

Goal: a round says which commit it covers, and a branch that moved
during a review reaches a fresh review with no question to the developer.

## Decision Criteria

Written after the cause was found, before the fix:

1. A reviewer round can be stamped with the commit its request named,
   whatever the branch tip is when it is signed.
2. A converged round whose stamped commit is behind the tip it was signed
   at is not accepted as convergence. The reviewer gets a catch-up of the
   diff from that commit to the tip.
3. Every review request tells the reviewer that a moved branch needs no
   question.
4. A round signed without the flag, or by a format-3 bridge, is predicted
   as before.

## Scope

- `bridge/install.sh`: format 4, with `--commit` and the `tip:` header.
- `src/core/thread.ts`: reads format 4 and the optional `tip`.
- `src/core/predict.ts`: which commit a reviewer round covers, and where
  the branch was when it was signed.
- `src/core/prompts.ts` and `src/engine.ts`: `--commit` in each review
  request when the repository's bridge is format 4; the moved-branch
  line; the catch-up's text and the commit its handoff carries.
- Out of scope: the upstream review-exchange skill (see Deferred).

## Evidence

The idea blamed Callboard's reading of the round. Part of that account
was wrong. These facts come from the live database and the thread
`tests-in-agent-sandboxes`:

- The bridge sets `commit=$(git rev-parse "$branch^{commit}")`, the tip
  when the note is written. A reviewer has no way to stamp anything else.
- Callboard already noticed the gap. Round 4 was read at 06:04:28.788Z.
  At 06:04:29.383Z `predict` returned a catch-up (`handedCommit`: handed
  9b407a8, stamped 10b726e), and handoff H1835 (`round:4:catch-up`)
  asked for a review of 9b407a8..10b726e.
- H1835 was held ("codex-reviewer is working") while the reviewer, still
  in its turn, raised Q181 at 06:04:43Z. From then on the open question
  paused H1835 until the developer answered "sure" at 06:22:20Z.
  Meanwhile the author submitted 10b726e (S395), which superseded H1835
  with a re-review.
- Nothing in Callboard would have treated round 4 as convergence:
  `snap.converged` comes only from a `converged` prediction.

So the developer was asked only because neither the bridge nor the
request told the reviewer that the moved branch would be handled. The
cost was a question and an 18-minute pause, not an unreviewed merge.
What remained wrong: the round file, the `rounds` table, and the event
log all said round 4 converged at 10b726e.

## Design and Implementation

**Bridge format 4.** `--commit <rev>` is valid only with `--role
reviewer`, like `--verdict`, and fails on a revision that does not
resolve. The round is stamped with the named commit, which also goes into
its file name and merge base. A `tip:` line records the branch tip
whenever `--commit` is given. When the tip differs, the bridge prints
`review-bridge: <branch> is at <tip>, past <commit>, the commit this
round reviewed: the round is stamped with <commit>, and the commits after
it still need review`. The bridge does not refuse such a round, so the
review is kept and the newer commits go to a catch-up. Refusing would
throw away a finished review whenever the author pushed during it,
rebases included.

**Callboard.** `Round.tip` is set only when the header has a `tip:` line.
`tipOf(r)` is `r.tip ?? r.commit`. A round that names its commit is taken
at its word (`reviewedCommit`). A round that names none is still
inferred by `handedCommit`, as before. A converged round is accepted only
if the commit it covers equals its tip. A catch-up hands its round's tip,
both in `handedCommit` and in the handoff's `commit_sha` (`handoffCommit`).
`TaskCtx.bridge` carries the repository's format. From format 4 on,
`reviewerSteps` writes `--commit <the request's commit>` into the
signing command (the tip, for a catch-up). Every review request says: "If
the branch moves while you review, sign your round as usual: Callboard
then sends you the newer commits to review, so there is nothing to ask
the developer."

**Tests.** Each was seen failing on the base (main at 452ace6) before
the fix:

- `test/thread.test.ts`: the bridge stamps the named commit, records the
  tip, and prints the notice; it rejects `--commit` on author rounds and
  on unresolvable revisions.
- `test/predict.test.ts`: two new tests. A named round behind its tip
  asks for a catch-up and is accepted once caught up. A named round is
  taken at its word over the commit first handed.
- `test/review-stamp.test.ts`: the prompt text, with format 4 and 3.
- `test/cli-restart.test.ts`: the callboard.114 sequence through the CLI
  and the real bridge: a catch-up, `git diff A B`, `--commit B`, no
  question, then convergence.
- `test/handoff-revive.test.ts`: the catch-up handoff carries the tip,
  both when created and when revived.
- `test/sim/`: a new event, `review:converged@named`, names the latest
  submission's commit, and the oracle (`reviewState`) learned named
  rounds. With `predict` ignoring the named commit, `converged-stays`
  fails at `start submit commit review:converged@named`, the callboard.114
  sequence. The `readBack` cache key now includes the tip.

## Outcome

Shipped on branch `review-stamp`, PR #113, which merges it. Resolves
I202. The review converged at round 3 on bd8366c. Round 1's one finding
(`AGENTS.md` told every reviewer to pass `--commit`, which the installed
format 3 bridge refuses) was fixed in bd8366c. A full `callboard check`
passed on a clean tree at bd8366c (5m 41s), and at 4a56f7c (16m 35s).
The decision criteria:

1. Met. `git review-note --commit` stamps the named commit whatever the
   tip (`test/thread.test.ts`).
2. Met. A converged round behind its tip gets a catch-up of the diff to
   the tip (`test/predict.test.ts`, `test/cli-restart.test.ts`, and the
   simulator's `converged-stays`).
3. Met. Every review request carries the moved-branch line, with format 4
   and format 3 (`test/review-stamp.test.ts`).
4. Met. A round without `tip:` goes through `handedCommit` as before, and
   the existing prediction and simulator tests pass unchanged.

Not yet observed: no review has run with format 4 installed in a live
repository. The first one comes after the lead reruns
`bridge/install.sh` here (see Deferred).

## Derived Documents

- `AGENTS.md`: format 4, and reviewers pass `--commit` when the request gives it.
- `docs/design-m1.md` and `docs/design.html`: format 4.

## Deferred or Reopen Items

- Format 4 is not upstream. `bridge/install.sh` no longer matches the
  skills-mcp installer byte for byte. The review-exchange skill should
  gain `--commit` so agents outside Callboard's prompts learn it.
- A repository's installed bridge stays at format 3 until
  `bridge/install.sh` runs there again. Until then, requests omit
  `--commit`, and catch-ups work as before. In this repository, rerunning
  it after the merge is the lead's step. It is safe while reviews are
  under way, because a round signed without `--commit` keeps the
  format 3 header.
- `AGENTS.md` ties `--commit` to the request rather than telling every
  reviewer to pass it (review round 1), so a format 3 bridge never sees
  it.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: pinning the code references to the reviewed commit
  held for PR #113. Its two references, `src/core/predict.ts:183-193` and
  `src/engine.ts:1394` at bd8366c, still land on `reviewedCommit` with
  `acceptedConvergence` and on `handoffCommit`, and the PR opened on
  that commit.

The author's session was compacted after the PR body was drafted, so
this section records only what can still be checked.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: each new test was seen failing
  first.
- `engineering-journal`: this entry.
- `pr-guide` (beta): the PR body.
