---
status: shipped
opened: 2026-12-27
updated: 2026-12-28
prs: [184]
beta_skills: [architecture-diagram, pr-guide]
---

# Follow a pending close and restart after a park

Callboard task `callboard.208`. [PR #184](https://github.com/thinkingfish/callboard/pull/184)
merges the guides and this entry from `pending-closes-and-reopening`.

[The close changes in PR #176](2026-12-26-close-answers.md) leave two gaps
in what an operator can infer from a list. A developer can see convergence
disappear before close, and a lead can lose sight of merged work while
only the developer can act.

The publication guide separates waiting for close from cleanup after close.
The delegation guide follows the question back to the developer and the
remaining work back to the lead. The Attention guide pairs reopening with
the start command for participants planned again.

Checked against callboard@7536c5e, including the quiet period in
`test/e2e-publish.test.ts:650`, the merged item in
`test/cli-close-answers.test.ts:127` and fresh sessions in
`test/e2e-park.test.ts:625`. Each guide links to its evidence.

## Result

Review converged on `ce0058a`. The guides now show when to wait for
the watcher, who can clear a blocking question and when to start fresh
sessions. They recommend a new task after merge because the watcher can
close a reopened merged task again.

The quick check passed typechecking, 91 unit files and 38 CLI files.
The docs-only scope required no end-to-end files. The decision chart
rendered in both light and dark themes.

## Skill Feedback

### architecture-diagram (beta)

The chart follows decisions a developer can make from status and
Attention. A chart of runtime components would have left those decisions
implicit. Checking the branches against the code caught a case where
shutdown can still be quiet after close. In the final reader trial,
the developer used the chart and step headings to distinguish a merged
task from one awaiting close without a PR.

### pr-guide (beta)

Opening with the disappearance of `[converged]` gave the reader a symptom
to follow into the guide. The developer approved the body as written.

## Appendix: Skills Invoked

- `technical-prose` — guide wording and journal edits.
- `architecture-diagram` (beta) — the decision chart in the publication guide.
- `review-exchange` — review rounds and responses to findings.
- `engineering-journal` — opening and closing this entry.
- `pr-guide` (beta) — the description for PR #184.
