---
status: shipped
opened: 2026-12-03
updated: 2026-12-04
prs: [94]
beta_skills: [pr-guide]
---

# Follow a docs request after its writer session ends

The [walkthrough](../demo-m1.md#follow-a-docs-request) starts from a direct
request so the client owner can follow either decision. The port numbers
and guide are fictional. Keeping the W number visible on both paths gives
a returning reader a place to start without the original session.

## Evidence

- The drift check searches docs for the changed path and, for a file name
  containing a dot and at least six characters, the file name alone
  (`callboard@bacb8c3:src/core/writer.ts:93`, `callboard@bacb8c3:src/writer.ts:393`).
- The queue and recent decisions use the same input line in the console
  and CLI (`callboard@bacb8c3:src/console.html:1307`,
  `callboard@bacb8c3:src/core/writer.ts:318`, `callboard@bacb8c3:src/writer.ts:1285`).
  The end-to-end test reads the decision after the writer exits
  (`callboard@bacb8c3:test/e2e-writer.test.ts:87`).
- A direct request gets a writer-filed idea and a linked docs task
  (`callboard@bacb8c3:src/writer.ts:967`, `callboard@bacb8c3:test/writer.test.ts:237`).
  The idea shows its brief and tasks, and the docs task lists its readers
  (`callboard@bacb8c3:src/ideas.ts:514`, `callboard@bacb8c3:src/docs.ts:811`).
- The task stage follows the launch wait, running task, and recorded PR
  (`callboard@bacb8c3:src/writer.ts:1166`). Attention explains a memory wait
  (`callboard@bacb8c3:src/gate.ts:657`). The approval dialog sends the
  author's answer, and status shows the recorded PR URL
  (`callboard@bacb8c3:src/console.html:2731`, `callboard@bacb8c3:src/view.ts:211`).

The ID diagram follows the writer question, closure, idea source, task,
and PR-body question in this example (`callboard@bacb8c3:src/writer.ts:1391`,
`callboard@bacb8c3:src/writer.ts:1055`, `callboard@bacb8c3:src/writer.ts:979`,
`callboard@bacb8c3:src/view.ts:657`).

## Outcome

The `follow-docs-request` branch carries the walkthrough into main through
[PR #94](https://github.com/thinkingfish/callboard/pull/94). The README links
directly to it. A client owner can use the request number to find the closing
reason or the resulting PR. The author and editor can recover the need and
check the edit against the named readers' goals.

After the branch incorporated `066da1e`, the editor verified the walkthrough
against that revision, including Callboard's publication and recording of the
approved PR (`callboard@066da1e:src/publish.ts:354`). Both reader trials
reached their goals from the text. At the converged revision `22d5512`,
`npm run check:quick` passed typechecking, all 65 unit files, and all 15 CLI
files.

## Skill Feedback

### pr-guide (beta)

The PR body distinguished what the reader trials and source checks established
from running the example with a live writer.

## Appendix: Skills Invoked

- `technical-prose` for the client owner's steps and the author and editor's reader check.
- `engineering-journal` for this single-PR entry.
- `dataflow-diagram` for the example request and its two endings.
- `review-exchange` for the editorial findings and their dispositions.
- `pr-guide` (beta) for the PR body and its verification summary.
