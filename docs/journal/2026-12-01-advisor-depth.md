---
status: open
opened: 2026-12-01
updated: 2026-12-01
---

# Briefings that fit what the developer knows, cover docs tasks, and hand notes to the docs

## Goal

Part 3 of 3 of idea I1 (Callboard task `callboard.55`), after
`2026-11-30-advisor-core.md` and `2026-12-01-advisor-console.md`. The design
document's part 3 and questions 2, 6, and 7:

1. **Depth from context.** The advisor reads what the developer already knows
   of a change and sets each briefing's depth; `briefing.depth = short |
   normal | deep` sets the default.
2. **Docs tasks' briefings** (question 6): what the docs now say and for whom,
   what they were checked against, the reader trials, the text-only and
   skills checks and any acceptances, and what the developer should read
   themselves.
3. **The "for the docs" handoff at close** (question 7, as the developer
   refined it on 2026-11-30: "part of the briefing can survive as an idea
   brief for the docs agent"). Before the briefing is deleted, its
   documentation-worthy part becomes an idea labeled `docs`, proposed to the
   developer, whose brief starts a docs task when queued. With nothing worth
   documenting, nothing is proposed, and the close says why.
4. **Evidence for "dial back"** (question 2): per client, how often each
   briefing was read or questioned, and how many questions to the author it
   took.

Lifecycle mode: single-PR.

## Decision Criteria

No GO/NO-GO gate: the developer decided the design on 2026-11-29 and
2026-11-30. The work is done when each of the four parts is visible from the
developer's side and covered by a test, and `npm run check` passes.

## Scope

In: the advisor's briefing prompt and case, `briefing submit`, close, `briefing
show`, `advisor status`, a new `advisor briefings`, the console's briefing pane
and new-task form, `task add` from a docs-labeled idea, and the
`briefing.depth` preference.

Out: revising the note for the docs after the briefing (from a conversation
session); showing the evidence in the console. See Deferred.

## Design and Implementation

### Depth

`case.md` gains "What the developer already knows" (`knowsOf` in
`src/advisor.ts`, rendered by `knowsLines` in `src/core/advisor.ts`): the
default depth and where it is set; how many of their questions on the task are
answered or open; when they last looked at it and what they did then; earlier
briefings on the task and whether they read them; and which of the advisor's
notes came from briefings on other tasks of the same repository. The brief and
the answers were already in `case.md`, and the memory in the prompt.

"Last looked" (`lastLooked`) is the latest of: an answer to a question on the
task, a read of its briefing, a question to the advisor about it, an
acknowledgement by `callboard ack` (not by close, which acknowledges without
looking), a docs read, or typing into one of its sessions.

The advisor decides the depth, not Callboard: Callboard gives it the facts,
and `briefing submit --depth` is required and stored. `briefing show` and the
console's briefing pane show the chosen depth against the developer's default,
and how to ask for more.

### Docs tasks

`isDocsTask` decides the briefing's kind. A docs briefing has its own sections
(`DOCS_SECTIONS`): the five of question 6, then the code briefing's last two,
"Questions the advisor couldn't settle" and "What collaborators need to know",
because the PR-body prompt quotes the latter. `advisor ask --section` takes the
kind's keys. A docs task's `case.md` adds `callboard docs show`'s full text
(readers, tracked repositories and pins, checks and the developer's decisions,
skills used, reads); the reader trials are in the editor's rounds, in
`thread.md`.

### The note for the docs

Judgment call: the brief says the advisor proposes the idea with `callboard
idea propose` before the briefing is deleted. At close, no advisor session is
working on the task, and starting one would make close wait on a model. So the
advisor writes the note when it writes the briefing (`briefing submit --docs
<file>`, or `--no-docs "<why>"`; one is required), and close files it
synchronously as a proposed idea in the task's client and initiative, labeled
`docs`, with the advisor as proposer and source. The close output says what
became of it, and why when nothing was proposed. The advisor's guardrail
against running `callboard idea` stays.

The note is a docs task's brief: a `# <title>` line, which becomes the idea's
title, then "The key insight", "The behavior, as users and agents see it",
"Concepts the docs do not explain" (each with the file and section where it
belongs), and "Readers". `parseDocsNote` checks it at submit.

An abandoned task proposes nothing: the change its note describes did not
land.

Queuing an idea labeled `docs` adds a docs task unless `--template` names
another (`taskAdd` in `src/cli.ts`), and the console's new-task form starts
from the docs template for such an idea.

### Evidence

`briefings.reads` counts every read by the developer (`read_at` keeps the
first); briefings read before this change count as read once. `advisor
briefings [--client C]` lists each written briefing with its depth, reads, the
developer's questions about it (a question about `briefing:<task>` counts for
the latest briefing on that task when it was asked), the questions to the
author it took, and what it handed to the docs; a summary line counts
convergences not briefed, by why. `advisor status` carries the summary line.

### Prompt length

The advisor's first prompt grew by about 1.6 KB (measured: 6,368 bytes on
`main` to 7,977 on this branch, for a code briefing with one note and the
paths of `test/advisor.test.ts`'s case), close to `INLINE_BRIEFING_MAX`
(8,192). A client with a few notes goes over it, and the
prompt goes in a file, as long briefs already do. The e2e test's
`firstPrompt` follows that file.

## Evidence

Tests:

- `test/advisor.test.ts`: the depth instructions and `knowsLines`; the docs
  sections, `missingSections` by kind, `bySectionOf`; `parseDocsNote` and the
  prompt's note instructions.
- `test/advisor-depth.test.ts` (new): `ingestBriefing` refusals and storage,
  a docs task's sections, `depthDefault` by layer, `lastLooked`, the close
  proposal (once, labeled, in the client and initiative; `--no-docs`;
  abandoned), and the evidence counts and text.
- `test/e2e-advisor.test.ts`: the case's knowledge section, `briefing show`'s
  depth and docs lines, counted reads, `advisor briefings`, and the idea close
  proposes.
- `test/e2e-ideas.test.ts`: queuing a docs-labeled idea adds a docs task;
  `--template pair` overrides.
- `test/prefs.test.ts`: `briefing.depth`.

## Outcome

Open: implemented, in review.

## Deferred or Reopen Items

- The advisor cannot revise its note for the docs after the briefing, though
  the developer's questions in the console may surface concepts the docs lack.
- The evidence is in the CLI only, not the console.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.

The implementation was resumed in a second author session; the roster above
covers the first session as the entry recorded it, and the second session
invoked `engineering-journal` again to check the entry.
