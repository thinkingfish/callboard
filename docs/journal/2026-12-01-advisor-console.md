---
status: shipped
opened: 2026-12-01
updated: 2026-12-01
prs: [55]
---

# The advisor beside everything the developer reads, as a pool of sessions

## Goal

The developer asked, on 2026-12-01, that once there is an advisor, "we
should show the brief/report/whatever with the advisor available to answer
questions". This is part 2 of 3 of idea I1 (Callboard task `callboard.54`):
the advisor in the console, beside the briefing, a solo task's report, the
PR-body approval dialog, an idea, and a task's brief; the briefing beside the
PR body; the advisor's correctness check of a body the developer edited
(design question 5); and a read-only view of its memory with the log of
changes (question 8). Part 1 (`2026-11-30-advisor-core.md`) is merged.

During the work the developer widened the scope (their answer to Q70, then
relayed by the lead): one session per client cannot serve concurrent tasks,
and "advisor is more like a continuously curated collection of memory, and
multiple instances can read from / write to it". So the advisor becomes a
pool of sessions per client sharing one memory, and a briefing stuck on an
author must no longer hold up the client's queue, as one did on the morning
of 2026-12-01. Lifecycle mode: single-PR.

## Decision Criteria

Written after the work started, from the brief and the developer's answers:

1. One "ask the advisor" panel, beside each thing the developer reads: the
   briefing, a solo task's report, the PR-body dialog, an idea (its answer
   dialog and its pane), and a task's brief. The question reaches the
   client's advisor as the developer's words, with the item's kind and ID;
   the answer shows in the panel; the advisor asks the author when it cannot
   settle something; questions and answers are kept with the item while it
   exists.
2. The briefing pane: rendered, with its sections and the count of
   questions it took; follow-ups through the panel.
3. The PR-body dialog shows the briefing beside the body.
4. The check: when the developer approves an edited body, the advisor checks
   each claim before the approval goes, and reports unsupported claims,
   overstatements, and left-out judgment calls or behavior changes, with
   evidence. Findings show in the dialog; the developer fixes the body or
   approves anyway, which is recorded. With nothing found, the approval goes
   at once (the developer's answer to Q70). It never rewrites for style.
5. The memory view: read only, with each change and what prompted it.
6. Up to `advisor.max-sessions` (default 3) advisor sessions per client at
   once, one per briefing or conversation, each fresh with the memory and
   its own case. One memory store per client: changes applied in order, each
   logged with the briefing or conversation that prompted it, and sessions
   never overwrite each other.
7. A briefing waiting on a busy or held author does not block the others,
   and one waiting too long is flagged to the developer.
8. A dialog opened from an attention item (a question, the PR-body
   dialog, a report) whose task an advisor has already taken in (a briefing
   written or in progress, or a question or check of the developer's that a
   session took) shows which advisor holds it, what it has read, and how to
   ask it, with the panel at hand; with none, it says nothing of the
   advisor and starts nothing. Added by the developer during the work.
9. Advisor sessions count apart from the client's session limit
   (`resources.max-sessions`), still subject to the machine's memory; when
   every advisor session is busy and work waits, the developer is told at
   once and can free a busy session for it (the developer's answer to Q78).
10. Tests for each, following the console's tests; `npm run check` passes.

## Scope

In: `src/advisor.ts` (the pool, questions, checks, memory conflicts),
`src/core/advisor.ts` (items, findings, prompts), the schema, the engine's
ingest and handoff sending, the CLI (`advisor consult|consults|item|check|
reply|checked`, `ask --consult|--check`, `briefing read`, `answer --anyway`),
attention's `[advisor-waiting]`, the board's briefing and advice, the console
server's routes and the page, `advisor.max-sessions`, and the fake agent's
substitutions. Out (part 3): depth from context and `briefing.depth`, docs
tasks' own briefing sections, and the "for the docs" note at close.

## Evidence

- Part 1 drove one session per client through `driveAdvisor`, which
  returned while the briefing in progress was unwritten, so every later
  briefing of the client waited (`src/advisor.ts` before this change).
- Typing into a session sets a typed hold (`noteTypedPrompt` in
  `src/engine.ts`): Callboard then types nothing into it until
  `callboard release`. Part 1's journal lists this for the advisor.

## Design and Implementation

**How the developer's question reaches the advisor.** The brief says it is
"typed into the advisor's session as the developer". Typing would set a
typed hold on the advisor, which stops every later delivery to it (authors'
answers, checks, the next briefing) until the developer releases it, and it
needs a live, idle session, which often does not exist. With a pool, the
question goes to "a free advisor session for that item, or start one", which
typing cannot do. So Callboard delivers it, as a handoff whose prompt quotes
the developer's words and says they are the developer's
(`consultPrompt`), and the advisor answers with `callboard advisor reply`,
which the panel shows. The developer's Q70 answer did not settle this
choice; the pool they then asked for decides it. Judgment call: the advisor
reads the words as the developer's but they come tagged by Callboard, so its
speaker rule names that case.

**The pool.** Each slot is a participant in a task of its own
(`advisor-<client>`, `advisor-<client>-2`, ...), all in the client's advisor
initiative: participants are unique per task and role, and tasks per
repository and branch, so slot k's branch is `advisor-k`. A row per slot in
`advisor_sessions` says what its current session serves: a task (its case
and checkout) or, for an idea, the item. Each pass (`driveAdvisor`) settles
the briefings in progress, then takes each briefing due, question, and check
oldest first and gives it to the live session serving its task (or idea),
or to a free slot in a fresh session: a slot with no session first, then the
idle one that started longest ago. One that cannot be placed waits, with
its reason, and the loop goes on. One session per task at a time, so one
checkout per task: a new briefing on a task whose session is busy waits for
that session.

**The memory, shared.** Notes stay one table per client. A change to a note
(`--replaces` or `forget`) is refused when another session changed that
note after this session started, or after the session's own latest change
to it (`memoryConflict`): the refusal quotes what the note now says, names
that change, and tells the advisor to read again and decide again. To make
its change over what it read, the advisor repeats the command with
`--over <change>`; a change that came after that one is still refused. (Round
1 of the review found that without `--over` a refused session could never
change the note again.)
The CLI checks it first, so the advisor hears at once, and ingest checks it
again. Each change is logged with what its session served (`item`) and the
briefing it wrote (`briefing_id`). Alternative considered: merging both
changes; rejected, since two notes about the developer cannot be merged
without judgment.

**Flagging.** A briefing, question, or check waiting more than 30 minutes
becomes an `[advisor-waiting]` attention item with what it waits on: the
author's answer to A<n>, the developer's typed hold on the author with the
release command, a busy pool, or a held handoff.

**The check.** `callboard answer Q<n> --approve --body F` with an edited body,
on work the advisor is on for, saves the body as the developer's version and
records a check instead of answering. The advisor reads the body and the
author's draft (`callboard advisor item pr-body:Q<n>`) and answers
`advisor checked K<n> --file F` (a Markdown list, each item tagged
`[unsupported]`, `[overstated]`, or `[left out]`, checked by
`parseFindings`) or `--none`. With none, ingest answers the question with
that same saved version (`answerWithDocument`, which no longer copies a
version already saved). With findings, the question stays open; the
developer approves a new body (the check is recorded `revised`, a new one
starts) or approves `--anyway` (recorded `anyway`). Judgment call: a check
that fails (no session, the session ended) does not send the approval by
itself; the dialog says why, and Approve anyway goes on.

**Items.** A question about a queued task's brief, before its branch
exists (`task add` only reserves the name), reads the task's base: the
case says the branch does not exist yet, and the checkout is the code the
task will change. Each assignment of a question or check is a handoff of its
own (`consult:C<n>`, then `consult:C<n>#2`, ...), so one given again after
its session was freed or restarted is typed into the new session, even in
the same slot. What the developer reads is named `kind:id`: `briefing:<task>`,
`brief:<task>`, `report:R<n>`, `pr-body:Q<n>`, `idea:I<n>`
(`parseItem`). `callboard advisor item` prints one for the advisor, only
within its client, never echoing another client's identifier. Questions
about a task's items are deleted at close, as the briefing is; an idea's
stay with the idea.

**The console.** `askPanel(key)` in `src/console.html` is the one panel:
the questions and answers from the board (`advice.consults`), and Ask, which
runs `advisor consult` with the text on stdin. The briefing dialog (b, or
`:briefing`), the PR-body dialog (the briefing and the panel beside the
body, the check's state and findings, Approve anyway), the report dialog,
the idea answer dialog and the `b` dialog for an idea, and a task's brief
(edited while queued, read once started, from `GET /api/brief`) each carry
it. `:memory` reads `GET /api/memory`. Opening the briefing records the
first read (`briefing read`). A dialog that shows two columns falls to one
below 1000 pixels.

**The advisor on attention dialogs.** `advisorHold` (in `src/advisor.ts`,
on the board as each task's `advisor`) names the session that holds a task:
the one serving it now, else the one that wrote or is writing its briefing,
else the one that last took a question or check of the developer's on it.
It lists what that session has read (the briefing, the case at its round
and commit, the developer's questions to it, the bodies it checked, the
notes) and the item a question from the dialog is about: the briefing once
written, else the brief. A session that has moved on still holds the task
in this sense, and the dialog says a question goes to a fresh session,
which reads the same case. `advisorHoldBlock` shows it in the question
dialog (beside the answer, with the panel, only when held), the PR-body
dialog, and the report dialog; the attention pane gets one line. Judgment
call: the PR-body and report dialogs keep their panel when no advisor holds
the task, since criterion 1 puts the panel beside them; only the "holds
it" block is left out.

**Out of advisors.** The developer's answer to Q78: "count advisor
sessions separately from the normal cap, but subject to machine level
resources", and "if I run out of advisors, I should be notified and can
decide to release/repurpose an busy one". `sessionCount` leaves out
sessions of advisor initiatives unless asked for them, so they neither fill
`resources.max-sessions` nor wait for it; `launchGate` still holds an
advisor's launch for memory and pressure. Work that waits because every
slot is busy gets an `[advisor-full]` attention item at once (one per
client; it replaces `[advisor-waiting]` for that work), with what each
session does and two ways out: `callboard advisor free <session>` or a
higher `advisor.max-sessions`. Free ends the session and puts what it was
doing back to wait (a briefing it was writing is queued again; a question
or check goes to the next session), then places the waiting work with that
session's own work left out of the pass, so the freed slot goes to the
work that waited for it. Sessions are named by participant ID, since the
agent names repeat across clients. An author's answer to a question the
freed session asked is no longer wanted (`stillWanted` now requires that
the session that asked still holds the work), so it is never typed into a
session doing something else; the fresh session asks again if it needs to.

The answer also asked whether a few advisor sessions should wait on
standby, given their context when work arrives. Not done here: a session's
permissions are fixed at launch, and a standby session knows neither the
case's checkout nor its directory, so it would prompt the developer or need
every repository of the client; its notes would also go stale while it
waits. Proposed as an idea with that analysis, as is the memory-maker the
developer suggested in Q71 (Q78's second question, which the answer left
open: the memory stays as built, each session writing it with conflicting
changes refused).

## Outcome

Shipped from branch `advisor-console`, which merges it. The review
converged at round 3 on c54d608 after one round of findings (round 1, three
P2s): a question or check given again to the same slot after its session
was freed or restarted was never typed into the new session (each
assignment is now a handoff of its own); a question about a queued task's
brief failed because its branch did not exist yet (the case now reads the
base); and a refused memory change could never be made, even after the
advisor read the note again (`--over`, and a session's own latest change
counts as read).

main was then merged in (#52, #53). The conflicts, in `src/board.ts` and
`src/console.html`, kept both sides: `[advisor-full]`'s console command
beside #53's `behavior-change` (the old `text-only`); the help rows for
`a`, `:brief`, and the advisor's commands; the PR-body dialog's help with
#53's preview-first drafts; and the brief dialog opening rendered (#53)
with the advisor's panel and `b` beside it, and a started task's brief
opening to read (this branch). Under #53 a conversation pane closes once
its question is answered, so a clean check now closes the PR-body dialog
and says the approval went, instead of opening a conversation that would
close at once.

Against the decision criteria:

1. Met. The panel sits beside the briefing, a report, the PR-body dialog,
   an idea's answer dialog and its `b` dialog, and a task's brief;
   questions reach the advisor as Callboard prompts that quote the
   developer (`test/e2e-advisor-pool.test.ts`, `test/console-page.test.ts`).
2. Met: the briefing dialog, with its round, sections, and questions taken
   (`test/console-page.test.ts`).
3. Met: the PR-body dialog shows the briefing beside the body.
4. Met: an edited body is checked before the approval goes; findings hold
   it, a newer body is checked again, Approve anyway is recorded, and a
   clean check sends the approval at once (`test/e2e-advisor-pool.test.ts`).
5. Met: `:memory` and `GET /api/memory`, read only, each change with what
   prompted it and what its session was doing.
6. Met, with the memory as each session's own writes: conflicting changes
   are refused, never applied over (`test/advisor-memory.test.ts`). The
   developer's alternative, one memory-maker session as the only writer,
   is proposed as an idea.
7. Met: a briefing waiting on a held author holds up no other, and is
   flagged after 30 minutes (`test/e2e-advisor-pool.test.ts`).
8. Met: question, PR-body, and report dialogs show the advisor holding the
   task, and say nothing without one (`test/advisor-hold.test.ts`,
   `test/console-page.test.ts`).
9. Met: advisor sessions count apart from `resources.max-sessions`
   (`test/resources.test.ts`); `[advisor-full]` and `advisor free`
   (`test/e2e-advisor-pool.test.ts`). Standby sessions, which the
   developer's answer also raised, are proposed as an idea instead.
10. Met: `npm run check` passed at c54d608 (392 unit tests, 134 end-to-end
    tests, and the leftover check), run by the author; the reviewer ran
    typecheck and the advisor memory and pool tests at that commit.

Not exercised: real Claude or Codex advisor sessions, and the page in a
browser; the tests use the fake harness and the page in a VM.

## Derived Documents

- `AGENTS.md` layout notes for `src/advisor.ts` and `src/core/advisor.ts`.

## Deferred or Reopen Items

- Part 3 of I1 (above).
- Standby advisor sessions, and one memory-maker session per client as the
  memory's only writer: both proposed as ideas from this task.
- The schema fixtures (`test/fixtures/schemas/generate.ts`) are regenerated
  after this merges, as for every schema change.
- A lowered `advisor.max-sessions` stops new sessions in the slots above it;
  sessions already running there run until replaced or their task closes.
- An advisor session that stops without answering a question is flagged
  only by `[advisor-waiting]`, after 30 minutes: attention's `[stopped]`
  covers active tasks, and the advisor's are not.

## Appendix: Skills Invoked

The session's context was compacted during the work; this roster is what
its record shows.

- `engineering-journal` — this entry, opened, updated, and closed.
- `review-exchange` — answering the review's round 1.
- `pr-guide` — drafted the PR body.
