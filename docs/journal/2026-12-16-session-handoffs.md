---
status: shipped
opened: 2026-12-16
updated: 2026-12-17
prs: [149]
beta_skills: [sharable-artifact, pr-guide]
---

# Explain when to release a session and when to wait on resume

The M1 references left two decisions unclear. A developer could close a
conversation without releasing the author. A returning participant could
wait indefinitely when no prompt was due. This single-PR update puts the
instructions beside the controls and the resume briefing.

## Evidence and changes

- In `docs/design.html`, distinguish editing the PR body from sending a
  message to the author. The pane offers **release** and sends the
  participant ID (`callboard@8fc4cb6:src/console.html:814`,
  `callboard@8fc4cb6:src/console.html:4818`,
  `callboard@8fc4cb6:src/console.ts:326`). A successful send makes the
  conversation wait for the new hold. Board updates check that hold,
  the question, focus and drafts (`callboard@8fc4cb6:src/console.html:3263`,
  `callboard@8fc4cb6:src/console.html:4759`,
  `callboard@8fc4cb6:src/console.html:5714`). Any session hold blocks
  automatic closure (`callboard@8fc4cb6:test/console-page.test.ts:1305`).
  Switching views or changing stages can remove the pane while the
  hold remains. Attention's `[typed]` action still offers release
  (`callboard@8fc4cb6:src/console.html:4800`, `callboard@8fc4cb6:src/board.ts:741`).
  Codex reports a message at turn end (`callboard@8fc4cb6:src/speakers.ts:40`).
- In `docs/design-m1.md`, separate the first check from the decision to
  end the turn. The note selects the check. Unfinished and waiting prompts
  determine whether to wait (`callboard@8fc4cb6:src/core/prompts.ts:859`).
  Demo 6 illustrates both endings with a note
  (`callboard@8fc4cb6:docs/demo-m1.md:545`).
- Both references give the Normal mode keys. Agents follows
  Attention (`callboard@8fc4cb6:src/core/views.ts:6`). The keyboard
  handler maps Shift+Tab to a backward step with wraparound
  (`callboard@8fc4cb6:src/console.html:5412`,
  `callboard@8fc4cb6:src/console.html:5376`). The regression visits all
  seven views (`callboard@8fc4cb6:test/console-page.test.ts:1481`).

## Reader trials

Readers needed a way to keep watching and a concrete release command.
The conversation now gives the focus key and an author ID
(`callboard@8fc4cb6:src/console.html:5384`, `callboard@8fc4cb6:src/launch.ts:343`).
The resume instructions point to the first prompt, account for cancelled
prompts and identify what to check in Attention
(`callboard@8fc4cb6:src/launch.ts:777`, `callboard@8fc4cb6:src/engine.ts:1843`,
`callboard@8fc4cb6:src/view.ts:721`, `callboard@8fc4cb6:src/view.ts:1092`).
The watcher starts a queued retry when resources allow
(`callboard@8fc4cb6:src/launch.ts:887`, `callboard@8fc4cb6:src/gate.ts:152`).

The second trial exposed a timing problem in both references. Release
covers prompts reported by then. Codex reports at turn end, so releasing
mid-turn can leave delivery paused when the turn ends
(`callboard@8fc4cb6:src/engine.ts:321`, `callboard@8fc4cb6:src/engine.ts:345`,
`callboard@8fc4cb6:src/engine.ts:366`).

## Outcome

PR #149 merges `session-handoffs` into `main`. The two M1 references now
explain how to return to Attention, release the author after a follow-up
and decide whether to wait on resume. Reader trials covered all three
goals. Review converged on `505265c`, where the quick check passed
typechecking, all 86 unit files and all 31 CLI files.

## Skill Feedback

### sharable-artifact (beta)

- **Friction** — The page ships through repository review. The journal
  records this revision's evidence so the existing page keeps its layout.
- **Confirmation** — The existing theme colors applied to both revised
  passages in Chromium. Neither overflowed at 375 or 1280 pixels in
  light or dark mode.

### pr-guide (beta)

- **Confirmation** — Leading with the problem worked for a docs-only PR.
  In PR #149, I described how a hold can outlast the conversation and
  why a resumed participant might wait indefinitely. The next sentence
  made clear that only the documentation changed.

## Appendix: Skills Invoked

- `technical-prose` — separate each reader's decisions.
- `sharable-artifact` (beta) — check the revised HTML in both themes.
- `engineering-journal` — record the evidence for the two references.
- `review-exchange` — answer the editor’s findings.
- `pr-guide` (beta) — draft the pull request description.
