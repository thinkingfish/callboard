---
status: open
opened: 2026-12-30
updated: 2026-12-30
prs: []
---

# The advisor explains the whole stack, and each PR keeps its own question

Callboard task `callboard.239`. Single-PR lifecycle: the branch
`stack-briefings` merges it. The plan below is reviewed before any code.

## Goal

A developer who approves one PR of a stack sees what the stack is for, what is
already there, what this PR adds, and what comes later, without leaving the
question. Each PR still has one question of its own.

This is the third of three tasks agreed with the developer on 2026-12-29. The
queue and its links shipped as #221
([entry](2026-12-30-queue-and-stacks.md)), and tasks that build on each
other's branches as #230 ([entry](2026-12-30-stacked-work.md)).

In this entry, a *member* is a task of a stack, and the *overview* is the
advisor's page about the whole stack.

## Decision Criteria

Written before the implementation.

1. The PR-text question of any member shows its place in the stack, and opens
   the overview in the same dialog, with the text being edited kept. Refuted
   by a page test in which either is missing or a draft is lost.
2. No text of the overview, and nothing a briefing says about the stack,
   reaches GitHub. Refuted by a test in which a posted comment holds either.
3. What a session is told to read whole about the other members is at most
   24 KiB, for a stack of any length. Refuted by a test with 30 members.
4. Overviews start no session for a briefing, a rebase, or a poll. Refuted by
   a test that counts sessions over a stack's life.
5. A task that is in no stack gets the prompts, the `case.md`, and the
   briefing it gets today. Refuted by an existing test that has to change for
   a reason other than its text.
6. Nothing waits for an overview: no start, question, approval, or close.

Reported after the merge, with no target: over the first three stacks, the
sessions each overview cost, and whether it was there at the first question.

## Evidence

Read on commit a2dc9b7.

- **A stack is worked out from the links, among one initiative's open tasks**
  (`chains`, `queueOf`). A task leaves it when it closes. So after the lowest
  PR merges, nothing says that it was part of the stack.
- **Old links join almost everything.** Before "later" became a place in the
  queue, a link also meant "start after". In this workspace, following links
  through closed tasks connects dozens of unrelated ones.
- **`case.md` names no stack.** It lists the repository's other open tasks by
  ID, title, branch, and state (`openTasksLines`).
- **`diff.patch` is measured from a stacked task's cut**, so it holds only that
  task's own change.
- **One change can fill a session.** The diff of #230, the task below this one,
  is 500 KB, roughly 125,000 tokens at four bytes a token. A stack's diffs
  cannot all be read in one session.
- **A briefing has two sections and 250 words at most** since #220. "Action
  Items", which the task's brief mentions, is one of the old sections. What
  the developer must decide now stands in the PR's own text. An unread
  disagreement becomes an `[advisor]` item after the approval.
- **A posted briefing is posted whole.** `postedText` can already leave out one
  section, for briefings in an older form.
- **The console shows one dialog at a time.** The PR-text dialog's editor takes
  more views beside the body (`views` in `Editor`); the code diff is one. A
  change of view keeps the drafts.
- **The console renders Markdown itself**, with no diagram format. A fenced
  block keeps its spacing and scrolls sideways (`.md pre`).
- **Advisor commands go through the spool.** In a lane, a session cannot read
  the database, so what it needs is written to its case directory.

## Plan

### 1. Which tasks an overview covers

An overview is stored, with its members, because a stack worked out from open
tasks forgets what merged.

- **Members are the open tasks of one workspace that links join, directly or
  through others.** That includes two tasks that depend on the same one, which
  the queue draws apart. Links may cross initiatives and repositories. A linked
  task of another workspace is not a member; the overview's facts say only "a
  task of another workspace".
- **A member that closes stays a member** and still joins the others, so two
  tasks that stood on a merged one remain in one overview.
- **A closed task joins only when the overview is first made**, and only if an
  open member links to it directly. No link is followed through it. This keeps
  the old links out.
- **When a link joins two overviews**, the older one goes on with all members,
  and the other is marked as replaced by it.
- **When a cleared link splits a stack**, the part with the member that joined
  first keeps the overview. Another part with two open tasks gets its own.
- **It ends when its last open member closes.**

### 2. The overview

At most 250 words, plus 40 for each member, and one diagram. Callboard refuses
another form, as it does for a briefing:

- `## What it is for`: the outcome, and what the design rests on.
- `## What each PR adds`: one list item per member, `- demo.2: …`, at most 40
  words each. Every member must have one, and no other task may.
- `## The finished design`: a diagram in a fenced block, at most 100 columns by
  40 lines, with a few sentences if it needs them. Each part of the diagram
  names the task that adds it.

**The advisor never writes which parts exist.** That would be wrong by the next
merge. Callboard puts the state of each member above the diagram, read when the
page is shown: merged with its PR, PR open, in progress, not started, or
dropped. The diagram's parts carry the same task IDs.

The diagram is text because the console has no diagram renderer, a library is
ruled out by the zero-dependency rule, and text also shows in a terminal
(choice 2).

### 3. When it is written

- **First:** as soon as a stack has two open tasks and one of them has started.
  A planned stack so gets it when its first task starts, normally hours before
  that PR's question. If it is late, the question says it is being written.
  A stack that formed later gets it when the second task is linked, if one
  has started, and otherwise at the first start.
- **With each briefing:** the session that briefs a member checks the overview
  against that change after it submits the briefing. It hands in a new version,
  or says that the present one still holds. This costs no session.
- **On its own**, when members or links change, when the brief of a member
  that has not started changes, or when a member's plan converges, since that
  decides the design. Callboard waits until nothing has changed for ten
  minutes, and writes at most one such update an hour. While a briefing of a
  member is due or in progress, that briefing does it instead.
- **When asked:** `callboard stack ask <task>`, or the button in the console.

It goes through the advisor's pool like a briefing, behind any briefing,
question, or check that waits. Where the `advisor` preference is off for every
open member, none is written.

An overview needs a checkout to read. It uses the case of one member: the
highest one with a converged change, whose branch holds those below it, or
else the lowest open one. If that member closes first, the overview is due
again with another member's case.

**Two sessions may write at once.** Each version names the one it started from
(`--from 3`). If that is no longer the latest, Callboard refuses it, writes the
latest to the session's case, and tells the session to work it in.

### 4. Reading the whole stack

`case.md` gets a section "The stack", and the case directory a folder `stack/`:

- `overview.md`: the latest version, with each member's state.
- `index.md`: for each member, its state, PR, brief, and plan, the files it
  changes with line counts, and which of them this PR changes too. It marks
  what the overview has not taken in yet: a new brief, plan, or commit.
- `<task>/brief.md`, `plan.md` (the files its latest plan submission named, at
  that commit), and `change.patch` (its own change, from its cut to its latest
  converged commit, or the latest submitted one).

A merged member has its approved PR text in place of a patch, since the code is
in the checkout or the base already.

**How this stays within a session's context.** `index.md` and `overview.md` are
what every session reads whole, 24 KiB together at most, about 6,000 tokens.
The three members on each side of this one, and any that changed since the
overview, get up to 1,200 characters of their brief; the others get one line.
When the limit is still reached, entries shrink to one line, farthest first,
and past that to a count. The files behind them are not cut, and the index
gives their sizes.

**The overview carries what earlier sessions read.** Each change is read whole
once, by the session that briefs it, which puts what matters to the others in
the overview. A later session is told to open another member's patch only where
the index marks it as new, or where both change the same file, and then only
those files. So the reading for one briefing depends on what changed, not on
the length of the stack.

**Quota.** For a stack of n members whose links do not change after the first
start: one session for the overview, and at most one for each plan. The
briefings are the ones written today.

### 5. The place in the stack

Callboard writes this part, from the overview's entries and the present state.
It takes none of the advisor's words, and is right after a merge below:

    In the stack: 2nd of 3 from the bottom.
    Already there: demo.1 (merged, PR #7): a queue for each initiative.
    This PR adds: a task starts from the branch below it.
    Comes later: demo.3 (not started): the advisor explains the stack.

- It shows at most two members before and two after, then "and 3 more".
- Without an entry, a member shows its title. An entry that no session has
  checked against the member's present change is marked "as planned".
- When a stack is not one line, "already there" is what this task builds on or
  waits for, "comes later" is what depends on it, and the rest is counted as
  "beside it".
- It shows above the briefing, also when the advisor has nothing to add or is
  not done: in the PR-text dialog, the briefing pane, `callboard briefing
  show`, and `attention`'s PR-text item, there as one line.

In the PR-text dialog, the overview is one more view of the editor beside the
diff, opened with `s` or from the place. Elsewhere it is a dialog of its own
with the ask box (`:stack`, or `s` on a task). In a terminal it is
`callboard stack show <task>`. The advisor can be asked about it as
`overview:O<n>`.

### 6. When the advisor speaks up

A briefing of a member may have a third section, `## In the stack`, within the
same 250 words. It holds only two things: this PR no longer matches the
overview, or a choice in it limits a later PR. Each item gives the claim, then
the evidence: a file and line here, and the brief or plan there.

- An item that leaves the developer something to decide starts with
  `**Decide:**`. Only those are treated like a disagreement: the approval line
  quotes the first, and one not read by the approval becomes an `[advisor]`
  item. Any other item is only shown.
- When the PR differs from the overview and nothing is wrong with that, the
  advisor updates the overview and says nothing here.
- A task in no stack may not have the section.

### 7. What goes on the public PR

**Nothing of the overview, the place, or `## In the stack`** (choice 1).

- `postedText` leaves the section out, and a briefing with only that section is
  not offered for posting. The line beside Approve says what stays here.
- In the two sections that are posted, `briefing submit` refuses the ID, branch,
  or full title of a member that has no PR, and points to `## In the stack`. The
  prompt gives the rule in full, since a check of names cannot find a plan
  told in other words.

### 8. What changed since the developer read it

Each version is kept while the stack is open, with one sentence from its author
on why it changed (`--why`). Callboard records which version the developer
read: in the console when the view shows it, and in a terminal with
`callboard stack show`, under the rule `briefing show` uses, so an agent's read
does not count.

When a newer version exists, the place says "the overview changed since you
read it". The page then opens with "What changed since you read it": the
reasons, then the changed lines, old and new, by section. The full text
follows. Changed states, such as a merge, are not a new version. Opening it
records the read, and the changes stay shown until the page is closed.
`callboard stack show <task> --since <version>` shows them again.

The advisor edits the present text and leaves alone what is still true. So the
changed lines are few, and mean something.

A new version raises no attention item.

### 9. What is stored, and where the code goes

- `overviews`: workspace, status, reason, session, and the version last read.
- `overview_tasks`: the members, when each joined, and the brief, plan, and
  commit that the overview has taken in.
- `overview_versions`: the text, why, who wrote it, in which briefing, when.
- `briefings` gains `stack` and `decides`, kept past the close like
  `disagrees`. One new schema fixture.
- `src/core/overview.ts`: membership, the form, the place, the changes, and the
  index's limit, all pure. `src/overview.ts`: the rows, the triggers, and the
  case's files. `src/advisor.ts` gets one more kind of work.
- Commands: `callboard stack show | ask | skip` for the developer, and
  `callboard stack submit --from V --why "…" --file F` and
  `callboard stack same --from V` for an advisor.

**At the end**, when the last member closes, the versions' text is deleted, as a
briefing's is at its task's close. The journal is the lasting record.

## Choices for the developer

I go on with the recommendations unless told otherwise. Each can be changed
later without a change to stored data.

1. **What of the stack goes on the public PR.** Recommended: nothing. The
   alternative is to post the "already there" and "this PR adds" lines, which
   name only public work. But the PR's text says what it adds, and GitHub
   shows what it is based on.
2. **Diagrams as text.** Recommended. An SVG drawn by the advisor would look
   better, but the console would have to clean it before showing it, and a
   terminal could not show it.
3. **The first overview at the first start**, not when the links are made.
   Recommended, since a queue is still being arranged before that.
   `callboard stack ask` gives it earlier.

## Not in this task

- No review of the plans of tasks not started, and no change to their briefs.
- No overview for a task that stands alone, or across workspaces.
- The queue's drawing of stacks stays as it is.

## Tests first

Each fails before its change; the output goes with the first submission of the
implementation.

- **Unit**, `test/overview.test.ts`: membership (siblings, a merged member in
  the middle, old links through closed tasks, joins, splits, another
  workspace); the form; the place in a line and in a branched stack; the
  changed lines; the index's limit with 30 members.
- **CLI**, `test/cli-overview.test.ts`: each trigger, and no session for a
  rebase, a poll, or a briefing; the hourly limit; `--from` refused after a
  newer version; the case's files; the reads; the end. In
  `test/cli-overview-briefing.test.ts`: `## In the stack` accepted and refused,
  the names check, the `[advisor]` item only for `**Decide:**`, and the posted
  comment.
- **End to end**, `test/e2e-overview.test.ts`: a planned stack of two gets its
  overview before the first PR's question, and the first briefing's session
  hands in the second version.
- **Page tests**: the place, the view with a draft kept, and the changes.

The change touches the schema and the engine's pass, so its scope is a full
check, which CI runs. The simulator holds one task, so it cannot cover stacks.

The guide's pages change with it (`advisor.md`, `publication.md`,
`attention.md`), and so do `AGENTS.md` and `test/areas.json`.

## Risks

- **An overview written from briefs can be wrong.** "As planned" marks each
  entry until a session has checked it against the change.
- **The advisor may skip the check of the overview** after a briefing. The mark
  then stays, the next session's index shows the change as new, and
  `callboard stack ask` starts one.
- **A plan told in other words could still be posted** in one of the two public
  sections. The developer reads the text before approving it, and the line
  beside Approve says that it goes public.

## Outcome

Open: the plan is under review, and nothing is implemented.

## Appendix: Skills Invoked

- `brainstorming`: read for the design step; the task's brief replaces its
  approval by the developer with the plan's review.
- `engineering-journal`: this entry.
- `technical-prose`: the wording of this entry.
