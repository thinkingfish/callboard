---
status: shipped
opened: 2026-12-03
updated: 2026-12-03
prs: [74]
beta_skills: [sharable-artifact, format-layout-diagram, pr-guide]
---

# Follow a named session from Agents

## Goal

A developer who knows an advisor's name can inspect the case it keeps
while idle, open its task, read it with the advisor, or attach in a
terminal. An agent answering a console question can give directions
starting at the session row. Callboard task `callboard.89`, single-PR.

## Design and implementation

The Agents reference walks through one advisor by name. Each action starts
from the pane that accepts it. The writer section puts older tasks under
the same heading the reader will see in the console. The six-view HTML
overview points to the row action in one sentence.

## Evidence

The implementation and tests were checked at
`35f63b6fc07e2a8802e77464c045f7712722e56e`.
The [implementation journal](2026-12-03-agents-view-standing.md) records
why the standing sessions need their own destinations.

| What the reader can verify | Pinned source |
| --- | --- |
| Row tooltips, row destinations, movement and Enter | `callboard@35f63b6:src/console.html:1742`, `callboard@35f63b6:src/console.html:1760`, `callboard@35f63b6:src/console.html:1801` |
| Pane order and navigation past the session list | `callboard@35f63b6:src/console.html:2202`, `callboard@35f63b6:src/console.html:2386` |
| Advisor and memory-maker names, case labels and typed holds | `callboard@35f63b6:src/advisor.ts:195`, `callboard@35f63b6:src/advisor.ts:359`, `callboard@35f63b6:src/advisor.ts:653`, `callboard@35f63b6:src/advisor.ts:2057` |
| Task view, idea reading and client memory dialog | `callboard@35f63b6:src/console.html:2282`, `callboard@35f63b6:src/console.html:3768`, `callboard@35f63b6:src/console.html:3792` |
| Numbered pane focus and Escape back to sessions | `callboard@35f63b6:src/console.html:4496`, `callboard@35f63b6:src/console.html:4443` |
| Task links, advisor fields and memory actions | `callboard@35f63b6:src/console.html:1825` |
| Reading an open task from the advisor pane | `callboard@35f63b6:src/console.html:3761` |
| Attach command availability and standing session type | `callboard@35f63b6:src/agents.ts:775` |
| Retained case, standby, typed hold, ended slots and client memory | `callboard@35f63b6:src/advisor.ts:2085`, `callboard@35f63b6:test/advisor-memory.test.ts:303` |
| Writer session, queue and task links | `callboard@35f63b6:src/console.html:1308`, `callboard@35f63b6:test/console-page.test.ts:1757` |
| Older started task after ten later decisions | `callboard@35f63b6:src/writer.ts:1333`, `callboard@35f63b6:test/writer.test.ts:126` |

## Outcome

The guide shows how to follow a named advisor to its case, open its task
in Workstreams, or read it with the advisor. It also shows where the
writer lists older tasks, including closed ones. Editorial review
converged in round 9 at `51ef741`, where `npm run check` passed.
[PR #74](https://github.com/thinkingfish/callboard/pull/74) carries the
guide and this entry for merge from `agents-session-navigation`.

## Skill feedback

### sharable-artifact (beta)

The task called for one cue in an existing overview, so the page kept its
existing structure. The inline key uses the page's existing code styling
in both themes.

### format-layout-diagram (beta)

The ordered text figure follows the pane list in `agentsPanes`. Its fixed
order shows where the optional pane goes. The byte-offset rules apply to
binary layouts, so this console figure uses focus positions.

### pr-guide (beta)

Opening the PR body with the two reader lookups kept it short. The
pinned revision fit on its own line beside the validation result.

## Appendix: Skills Invoked

- `technical-prose` for the walkthrough and writer directions.
- `sharable-artifact` (beta) for the HTML overview.
- `engineering-journal` for this entry.
- `format-layout-diagram` (beta) for the focus-order figure.
- `review-exchange` for editorial findings and their dispositions.
- `pr-guide` (beta) for the PR body.
