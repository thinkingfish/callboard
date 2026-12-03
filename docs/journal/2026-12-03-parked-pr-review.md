---
status: shipped
opened: 2026-12-03
updated: 2026-12-03
prs: [68]
---

# Walk through a parked PR review

## Goal and scope

Demo 6 follows the retry-policy PR from a developer freeing two sessions
to an author returning to the budget paragraph. The example uses fictional
feedback so readers can work through the decision without requesting a
GitHub review. Callboard task `callboard.79` follows the single-PR journal
lifecycle.

## Evidence

- The parked line gives the PR link, the advisor answer command, and the
  conditions for a push. Status previews each note and park show prints it
  in full. See `callboard@bacb8c3:src/park.ts:619`,
  `callboard@bacb8c3:src/advisor.ts:1414`,
  `callboard@bacb8c3:src/view.ts:215`, and
  `callboard@bacb8c3:src/park.ts:696`.
- The watcher records review activity. Acknowledgment advances the time
  the developer last saw it. See `callboard@bacb8c3:src/prwatch.ts:168`
  and `callboard@bacb8c3:src/cli.ts:3337`.
- The console combines requested and previous reviews in one repository
  section. See `callboard@bacb8c3:src/board.ts:956`,
  `callboard@bacb8c3:src/console.html:1026`, and
  `callboard@bacb8c3:test/e2e-console.test.ts:731`.
- The resume briefing gives the note's first check priority, then tells the
  recipient whether to wait for a prompt. The paired test redelivers an
  internal review request to the replacement reviewer. See
  `callboard@bacb8c3:src/core/prompts.ts:629` and
  `callboard@bacb8c3:test/e2e-park.test.ts:112`.

## Outcome

The merge branch `parked-pr-review` carries Demo 6 and the design note's
corrected notification rules. The walkthrough shows where to read a change
request, how to give it to the resumed author, and when that author should
wait for a prompt. The editor converged in round 7 at `f50ec4c`.
`npm run check` passed on a full rerun after a scratch tmux server exited
during the first run.

## Appendix: Skills Invoked

- `technical-prose` — developer instructions and returning-author first steps.
- `engineering-journal` — single-PR record and source references.
- `review-exchange` — checked the editor's findings against the source.
