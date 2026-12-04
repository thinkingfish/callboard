---
status: shipped
opened: 2026-12-03
updated: 2026-12-04
prs: [88]
beta_skills: [sharable-artifact, pr-guide]
---

# Explain who publishes a converged pair task

The HTML guide still asked the author or a delegate to open the PR. A
developer following it could also close the journal before there was a PR
number to record. The revised guide follows one approval from the proposed
copy to the recorded PR, then through review of the journal commit. It places the
three publication problems beside the steps they interrupt.

## Evidence

- The author checks the draft and requests approval. An empty branch gets a
  decision of its own. See `callboard@4f4b9c0:src/core/prompts.ts:490`,
  `callboard@4f4b9c0:src/engine.ts:1471`, and
  `callboard@4f4b9c0:test/e2e-publish.test.ts:524`.
- Callboard checks GitHub’s branch head, opens the PR, and records it.
  The PR number lets the author close the journal in one reviewed commit.
  See `callboard@4f4b9c0:src/publish.ts:291`,
  `callboard@4f4b9c0:src/publish.ts:394`,
  `callboard@4f4b9c0:src/followup.ts:55`, and
  `callboard@4f4b9c0:src/engine.ts:1447`.
- The private-name check and dismissal appear in
  `callboard@4f4b9c0:src/privacy.ts:142` and
  `callboard@4f4b9c0:src/view.ts:544`.
- The recovery commands and their effects appear in
  `callboard@4f4b9c0:src/cli.ts:361` and
  `callboard@4f4b9c0:src/view.ts:564`. The failure, rebase, and body-edit
  cases start at `callboard@4f4b9c0:test/e2e-publish.test.ts:66`,
  `:103`, and `:128`. The detailed publishing rules begin at
  `callboard@4f4b9c0:docs/design-m1.md:1809`.

## Verification

At a 640-pixel viewport width, Chromium rendered all four steps and all three
recovery items within the reading column in light and dark modes. The
approval link reached the existing dialog keyboard walkthrough.

## Outcome

Review converged at `030b945`. Typechecking, 523 unit tests, 198 end-to-end
tests, and the cleanup check passed on that commit. After the developer
approved the title and body, Callboard pushed the reviewed guide and opened
[PR #88](https://github.com/thinkingfish/callboard/pull/88). The guide and
this journal entry merge together from `pr-publication-guide`.

## Skill feedback

### sharable-artifact (beta)

The two-theme check covered the command text in Attention as well as the
numbered steps. The overview fits the existing reading column. The two new
`h4` headings needed their own spacing rule because the stylesheet previously
styled only `h1` through `h3`.

### pr-guide (beta)

The approval decision gave the PR body its opening. The recovery section in
the guide includes individual commands. For the PR reviewer, the body
could name the decisions about remote history and edits on GitHub in two
sentences.

## Appendix: Skills Invoked

- `technical-prose` for the developer’s decisions and command descriptions.
- `sharable-artifact` (beta) for page structure and rendering checks.
- `review-exchange` for the editor’s findings and their dispositions.
- `engineering-journal` for the evidence and verification record.
- `pr-guide` (beta) for the title and body submitted for approval.
