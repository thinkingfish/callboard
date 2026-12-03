---
status: open
opened: 2026-12-03
updated: 2026-12-03
---

# Review a returning PR-body draft

The worked example in `docs/design-m1.md` follows one sentence from the
author’s file to the public PR body. A revision adds a file write that
the sentence omits. The developer can correct the sentence or ask the
author to revise it. An author who spots the omission first can replace
the unanswered question. Task `callboard.92` uses the single-PR journal
lifecycle on `returning-pr-draft`.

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

## Appendix: Skills Invoked

- `technical-prose` — wording for the developer and pair-task author.
- `engineering-journal` — single-PR record and pinned evidence.
- `review-exchange` — checked the editor’s findings against the implementation.
