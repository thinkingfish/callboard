---
status: shipped
opened: 2026-12-03
updated: 2026-12-04
prs: [87]
beta_skills: [pr-guide]
---

# Review a returning PR-body draft

The worked example in `docs/design-m1.md` follows one sentence from the
author’s file to the public PR body. A revision adds a file write that
the sentence omits. The developer can correct the sentence or ask the
author to revise it. An author who spots the omission first can replace
the unanswered question.

## Evidence

- Asking stores a read-only copy of the submitted body and withdraws earlier unanswered drafts.
  Reopening a waiting question updates its commit. A waiting draft also suppresses the prompt for a new body.
  The console uses that
  commit for the diff. See `callboard@4f4b9c0:src/documents.ts:18`,
  `callboard@4f4b9c0:src/engine.ts:660`,
  `callboard@4f4b9c0:src/engine.ts:738`, `callboard@4f4b9c0:src/engine.ts:1477`, and
  `callboard@4f4b9c0:src/console.ts:876`.
- Approval records the chosen document version. A comment answers the
  question without approving a document. PR creation takes the approved
  file as its body. See `callboard@4f4b9c0:src/documents.ts:67` and
  `callboard@4f4b9c0:src/publish.ts:297`.

## Outcome

[PR #87](https://github.com/thinkingfish/callboard/pull/87) carries the example
and the corrected description of the approval dialog’s diff on the merge
branch `returning-pr-draft`. In the editor’s reader trials at `edbc763`,
the developer identified which wording approval would publish, and the
author described how to replace an unanswered draft. Review converged in
round 5. The full repository check passed on that commit.

## Skill Feedback

### pr-guide (beta)

The guide’s focus on consequences kept the PR opening on the change a
developer could miss when approving the saved wording. The pinned revision
needed a separate evidence line to meet this repository’s docs-task convention.

## Appendix: Skills Invoked

- `technical-prose` — wording for the developer and pair-task author.
- `engineering-journal` — single-PR record and pinned evidence.
- `review-exchange` — checked the editor’s findings against the implementation.
- `pr-guide` (beta) — drafted the PR body.
