---
status: shipped
opened: 2026-12-16
updated: 2026-12-17
prs: [147]
beta_skills: [pr-guide]
---

# Post one briefing per PR-body approval, not one per converged round

Callboard task `callboard.166`, on the branch `briefing-reposts`. Single-PR
lifecycle. It corrects a rule from
[`2026-12-15-briefing-digest.md`](2026-12-15-briefing-digest.md) (PR #139).

## Goal

PR #139's body says "Only the latest briefing is posted, the one the
approval shows." In practice each round that converged after the PR opened
posted its briefing too. A PR should carry the briefing its approval showed,
and no more.

## Evidence

- **PR #140 has three briefing comments (measured, `gh pr view 140 --json
  comments`).** B247 on round 3 at 00:28:13Z on 2026-12-16 (13,243
  characters), when the PR opened; B249 on round 4, the docs-only close of
  the journal, at 00:39:32Z (5,021); and B250 on round 5, a merge of main,
  at 01:11:11Z (12,955).
- **Cause (read in the code).** `keptHere` (`src/briefingpost.ts`) compared
  a briefing with the task's latest one at the time of each pass. Once a
  later round converged, its briefing was the latest, so it was due. The
  rule covered only rounds that converged before the approval.

## Design and Implementation

**The briefing posted is the task's latest one when the developer approved
the PR body.** `keptHere` takes the time of the latest approval
(`questions.answered_at`) and the briefings created by then
(`briefings.created_at`), so there is no schema change, and rows from
before the change follow the rule too.

- A briefing created after the approval stays in Callboard, and `briefing
  show` and `status` say so.
- An edited body's approval goes only once the advisor's check of it finds
  nothing, so `answered_at` can be later than the developer's approval. The
  time used is then the check's `advisor_checks.requested_at`. With
  `answered_at`, a catch-up that converged while the check ran was posted
  though no approval had announced it (review round 1). An approval given
  directly, or despite a check (`--anyway`), keeps `answered_at`.
- If the approved briefing's post fails, a later round does not take its
  place: the retries still post the approved one.
- When the author asks for approval of a newer body, the question says that
  approving it posts the latest briefing, and the approval posts it as a
  second comment. Nothing is posted while the question is open.
- The digest took its link from the task's latest briefing, which may now
  have no comment. It links the latest comment the PR carries instead. The
  brief beside the link is still the latest briefing's.

Alternatives not taken:

- **Edit the one comment in place.** The PR would carry a follow-up such as
  B249 ("nothing new") in place of the full briefing. It would also publish
  text that no approval announced.
- **Do not brief a docs-only catch-up.** It would leave the comment for a
  merge of main (B250). It is a separate question of advisor cost.

## Outcome

Shipped: the branch `briefing-reposts` merges it, in PR #147. The review
converged at round 3 (e8e4317), after one finding in round 1 (the approval
sent by the advisor's check). The full check (`callboard check --task
callboard.166`: 86 unit, 31 CLI, and 40 end-to-end files) passed on a clean
tree of e8e4317.

Tests in `test/cli-publish-briefing.test.ts` (two
catch-ups add no comment; a failed post is not replaced; a newer body posts
only on its approval) and `test/digest.test.ts` (the link) each failed on
8fc4cb6 and pass with the change. The test of a catch-up during the
advisor's check failed on 5022273, the first revision, and passes now.

Not verified: the tests use a fake `gh` and a seeded advisor session. No
catch-up after a real PR opened has run under the new rule yet.

**A flaky test, fixed in the same PR.** Round 5's full check failed once in
`test/e2e-agy.test.ts` (`'working' !== 'idle'`), a test this change does not
touch otherwise. A briefing's `done_at` needs only the session's Stop hook;
the participant's state also reads the screen, where "working" wins. The
fake agent redraws after its Stop hook returns, so a pass between the two
sets `done_at` and still reads `working`. The test now waits for both. Its
last wait had the same cause behind it: the memory-maker ends on a pass that
finds it idle, and that wait ran no passes. With the redraw delayed by 4
seconds the test failed each time before, first at the one and then at the
other, and passes with both fixed. The delay was for the diagnosis only.

## Deferred or Reopen Items

- If the branch is rebased after the approval and before the PR opens, the
  approved briefing's commit is not on the PR, so no briefing is posted,
  where a later round's was before. Reopen if it happens in practice.
- The three comments on PR #140 stay as they are.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — "open with the concrete change": the before state was
  one real PR with its three comments, which states the problem in two
  sentences. The developer approved the body unchanged.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging` — the cause, before the fix.
- `superpowers:test-driven-development` — the five tests, each seen failing first.
- `superpowers:receiving-code-review` — review round 1's finding, checked before the fix.
- `engineering-journal` — this entry.
- `pr-guide` (beta) — the PR body.
