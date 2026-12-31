---
status: shipped
opened: 2026-12-31
updated: 2026-12-31
prs: [245]
beta_skills: [sharable-artifact]
---

# Decide when to wait, intervene or publish

The branch `december-operator-guide` merges this documentation for
Callboard task `callboard.265`.

## Goal

Let the person looking at a task decide what can proceed, what needs a
decision and how to check the result before repeating an action.

## Decisions and evidence

I checked the guides against `callboard@fe26427`. The worked examples
separate decisions that can look identical in status.

- The fifth sampled fix changes the verdict only for an objection from
  the briefing. A text check has its own record. See
  `callboard@fe26427:src/points.ts:406` and
  `callboard@fe26427:test/cli-digest.test.ts:224`.
- A review can stand while publication waits. The review diagram shows
  where a late note requires another review. Checks separates the
  pre-approval wait from testing the actual merge target
  (`callboard@fe26427:src/cigate.ts:91`).
- Recovery starts with the evidence that distinguishes a slow operation
  from a lost one. The guides link to the worktree checks before
  abandoning a launch and to the saved edit before approving again.

## Outcome

The guide, demo, design references and contributor instructions now cover
these paths. No runtime behavior changed. The briefing validator accepted
the demo's 11-word example. I checked local links in rendered Markdown and
inspected the turn diagram in both themes. The nested test filter excluded
both named siblings and retained the early merge case. The sandbox run had
24 failing subtests. With sockets and queue access, the runner reported
28 passes and a clean leftovers check, though the shell exited 143.
The recorded check accompanies the submission.

## What readers needed in review

The first trials exposed guesses about which commits to replay, who
pushes a rewritten branch and what happens to live work on abandon or
restart. The guides now separate those decisions by role and show how
to check the destination before confirming a remote. The pinned parser
accepted all four answer forms. The briefing validator rejected prose
under the disagreement heading and accepted the same point as a list.

## Skill Feedback

### sharable-artifact (beta)

The rendered fit check helped verify that the revised labels fit the
existing boxes in both themes. The page lives in the repository, so its
publication follows the branch's review and merge.

## Appendix: Skills Invoked

- `technical-prose` for the operator walkthroughs and captions.
- `dataflow-diagram` for the review flow in Markdown and HTML.
- `sharable-artifact` (beta) for the design page and theme checks.
- `engineering-journal` for this record.
- `review-exchange` for checking and answering the editor’s findings.
