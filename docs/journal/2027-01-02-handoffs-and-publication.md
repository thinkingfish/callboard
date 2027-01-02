---
status: shipped
opened: 2027-01-02
updated: 2027-01-02
prs: [268]
beta_skills: [sharable-artifact]
---

# Trace handoffs and resolve startup and publication holds

## Goal and evidence

On `handoffs-and-publication`, give operators a way to identify one
assignment, developers a way to tell which decision is needed, and
contributors a way to verify a move. The guide links pin the checks to
`callboard@0896ede`. Earlier links still describe their own revisions.

## Decisions and outcome

- The guide and design notes match a trigger before opening a prompt.
  First pair separates directory names reserved at task creation from
  checkout ownership at first start.
- Lanes and the design page separate a held branch from text already
  on GitHub. Publication follows the approval until the PR carries its
  text. A newer submission can invalidate even an edit to an open PR.
- The contributor notes give the extensions and fixture boundary for
  file limits. Waiting uses #261 to show what an area check misses,
  from paths built in pieces to local records keyed by test path.

The branch changes documentation only. The publishing move supplies
the example and changes none of the publication decisions.

During review, a scratch Git repository confirmed that a moved
worktree still holds its branch and a plain amend keeps the author.
The guide now distinguishes solo workers from pair roles and checks
both Git identities. The filename search also covers the third path
built in `test/cli-gh-here.test.ts`.

## Skill Feedback

### sharable-artifact (beta)

- **Confirmation** — links to numbered steps keep recovery commands near
  the checks that make them safe.
- **Friction** — the skill assumes direct publication. This page travels
  with the repository through Callboard review.

## Appendix: Skills Invoked

- `technical-prose` — separate decisions by the evidence a reader sees.
- `sharable-artifact` (beta) — check the design page and its themes.
- `engineering-journal` — record the scope and outcome.
- `review-exchange` — track the editor’s findings and the fixes.
