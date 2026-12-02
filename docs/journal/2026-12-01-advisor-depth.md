---
status: shipped
opened: 2026-12-01
updated: 2026-12-02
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
task, the latest read of its briefing (`last_read_at`), a question to the
advisor about it, an acknowledgement by `callboard ack` (not by close, which
acknowledges without looking), a docs read, or typing into one of its
sessions. Each must be the developer's own. `acks.by_agent` names the
delegate that acknowledged a convergence; acknowledgements made before the
column existed take it from the `ack` event's text. Typing is read from the
sessions' prompt hooks (`developerTypedLast` in `src/speakers.ts`), not from
`participants.typed_at`: that column also moves on a delegate's `callboard
say` and is cleared on release (review round 1, finding 4). Only each
launch's own thread counts (`ownThread`, through `ownThreadOf` for a query
over several launches), so a prompt from another thread of the harness, such
as Codex's title generation or a subagent, does not (round 3, finding 1);
before a Codex launch is confirmed, a turn end counts only once its thread is
known to be the session's (round 6).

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

Close resolves every written briefing's note, not only the latest's: a later
briefing on the task covers what changed since the one before it, so a
catch-up with `--no-docs` leaves an earlier note standing (review round 1,
finding 1). Each briefing ends with one disposition: an idea (`docs_idea`),
nothing to document (`docs_none`), or dropped with the reason
(`docs_dropped`). An abandoned task drops its notes, since the change they
describe did not land, and so does a note that cannot be read as an idea.
The case tells the advisor which earlier briefings handed over a note, so a
later note carries only what is new. Each note is claimed inside the
transaction that inserts its idea, so two closes that overlap propose it once
(finding 5). The note is cleared with the briefing's text.

Queuing an idea labeled `docs` adds a docs task unless `--template` names
another (`taskAdd` in `src/cli.ts`), and the console's new-task form starts
from the docs template for such an idea.

### Evidence

`briefings.reads` counts every read by the developer (`read_at` keeps the
first, `last_read_at` the latest); briefings read before this change count as
read once. The console counts each opening of the briefing pane, and a
briefing first shown while the pane is open, but not a redraw on a board
refresh (finding 2). It names the briefing it shows (`briefing read <task>
B<n>`), so a read counts for that briefing even when a newer one has come
since the board was read (round 3, finding 2). `advisor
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
  a docs task's sections, `depthDefault` by layer, `lastLooked` (a delegate's
  ack and say, another harness thread's prompt, and an unconfirmed Codex
  launch's subagent or unclassified turn end do not count; a reread
  moves it), a console read of a briefing older than the latest, the close
  proposal (once,
  labeled, in the client and initiative, and once again when a second close
  read the briefing before the first deleted it; `--no-docs`; abandoned; an
  earlier round's note beside a later `--no-docs`), and the evidence counts,
  dispositions, and text.
- `test/console-page.test.ts`: each opening of the briefing pane is a read;
  a board refresh is not; a briefing first shown while it is open is.
- `test/e2e-advisor.test.ts`: the case's knowledge section, `briefing show`'s
  depth and docs lines, counted reads, `advisor briefings`, and the idea close
  proposes.
- `test/e2e-ideas.test.ts`: queuing a docs-labeled idea adds a docs task;
  `--template pair` overrides.
- `test/prefs.test.ts`: `briefing.depth`.

## Outcome

Shipped from branch `advisor-depth`, which merges it. The review converged
at round 8 on 62d5cfe. Three rounds carried findings (1, 3, and 6); rounds 5
and 8 converged.

- Round 1 (five findings): close resolved only the latest briefing's note;
  the console counted only a first read; depth read the first read, not the
  latest; a delegate's ack or say, and a release, misattributed when the
  developer last looked; and two overlapping closes could propose a note
  twice. 228da79 addressed these; the attribution of typing and of console
  reads had cases left, which rounds 3 and 6 found.
- Round 3 (two): another Codex thread's prompt counted as the developer's,
  and a console read could be credited to a newer briefing than the one
  shown. Fixed in 6b83648. Round 5 converged on the merge of `main`.
- Round 6 (one), after the merge of `main` with #56 (8a8ca77): before a
  Codex launch is confirmed, a subagent's turn end counted as the
  developer's. Fixed in 62d5cfe through `ownThreadOf`.

Verified by `npm run check` on 62d5cfe: 437 unit and 141 end-to-end tests
passed, and the run left nothing behind. All four parts of the goal are
visible from the developer's side (`briefing show`, the console's briefing
pane, close's output, `advisor briefings`) and covered by the tests listed
under Evidence. The prompt-length figure in "Prompt length" was measured
before review and not measured again.

## Deferred or Reopen Items

- The advisor cannot revise its note for the docs after the briefing, though
  the developer's questions in the console may surface concepts the docs lack.
- The evidence is in the CLI only, not the console.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.

The implementation was resumed in a second and then a third author session;
the roster above covers the first session as the entry recorded it, and each
later session invoked `engineering-journal` again, the third to close the
entry.
