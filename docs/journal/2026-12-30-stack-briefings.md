---
status: shipped
opened: 2026-12-30
updated: 2026-12-31
prs: [240]
---

# The advisor explains the whole stack, and each PR keeps its own question

Callboard task `callboard.239`. Single-PR lifecycle: the branch
`stack-briefings` merges it. The plan below is built. [Outcome](#outcome) says
where the code differs from it.

## Goal

A developer who approves one PR of a stack sees what the stack is for, what is
already there, what this PR adds, and what comes later, without leaving the
question. Each PR still has one question of its own.

This is the third of three tasks agreed with the developer on 2026-12-29. The
queue and its links shipped as #221
([entry](2026-12-30-queue-and-stacks.md)), and tasks that build on each
other's branches as #230 ([entry](2026-12-30-stacked-work.md)).

**It is built on `callboard.258`**, which decides which changes the advisor reads
and sends its points to the author first
(`docs/journal/2026-12-30-advisor-routing.md` on the branch `advisor-routing`,
read at bdb2b2a). The developer decided on 2026-12-30 that it goes first. No code
is written here until it is on main, and this plan is then checked against what
merged. *Point*, *batch*, *look*, and *second read* mean here what they mean
there.

In this entry, a *member* is a task of a stack, and the *overview* is the
advisor's page about the whole stack.

## Decision Criteria

Written before the implementation.

1. The PR-text question of any member shows its place in the stack, and opens
   the overview in the same dialog, with the text being edited kept. Refuted
   by a page test in which either is missing or a draft is lost.
2. No text of the overview, no place line, and no `[stack]` point reaches
   GitHub. Refuted by a test in which a posted comment holds any of them.
3. What a session is told to read whole about the stack, the overview included,
   is at most 24 KiB in UTF-8, for a stack of any length. Refuted by a test with
   100 members whose overview alone is larger.
4. No overview session starts for a rebase, a poll, or a briefing whose session
   is still there. Refuted by a test that counts sessions over a stack's life.
5. A task that is in no stack gets the prompts, the `case.md`, and the
   briefing it gets today. Refuted by an existing test that has to change for
   a reason other than its text.
6. Nothing waits for an overview: no start, question, approval, or close.
7. The stack adds one line to the question, and nothing to a briefing's limit of
   250 words. Refuted by a test with a longer line, or a raised limit.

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
- **A briefing has two sections and 250 words at most** since #220, and is one
  line when there is nothing to add. "Action Items", which the task's brief
  mentions, is one of the old sections.
- **Under `callboard.258`** each item of "Where I disagree" is a point. It goes
  to the author once, and the developer sees it with the author's answer. The
  question waits at most 15 minutes for the advisor. A task that builds on an
  open one, or has one built on it, is read (its rule 3).
- **Stacks fork.** Two tasks that depend on the same one both build on its branch
  (#230). The queue draws one of them elsewhere, "in another stack".

- **A posted briefing is posted whole** today. `callboard.258` stores the comment
  with the question, and leaves out the points that count as fixed.
- **The console shows one dialog at a time.** The PR-text dialog's editor takes
  more views beside the body (`views` in `Editor`); the code diff is one. A
  change of view keeps the drafts.
- **The console renders Markdown itself**, with no diagram format. A fenced
  block keeps its spacing and scrolls sideways (`.md pre`).
- **The console can show an SVG without cleaning it.** Its content policy allows
  `img-src data:` and nothing else for images (`src/console.ts`). I tried a
  hostile SVG in Chromium 158, with a script, an `onload`, an imported style, an
  outside image, an outside `use`, and an HTML image in a `foreignObject`, all
  pointing at a local server. In an `img` with a `data:` address, under a copy of
  the console's policy, it was drawn, ran nothing, and made no request. The same
  SVG put in a page with no policy ran its script, which changed the page's
  title, and made all six requests.
- **`timg` can show an SVG in a terminal**, as the developer suggested. By its
  documentation it uses librsvg where built with it (Ubuntu's 1.6.3 package
  depends on that), and needs a size when its output is no terminal. In tmux it
  draws with blocks of characters, unless the terminal is kitty and `-pk` is
  set, so small text there cannot be read. It is not installed here, and I have
  not tried it.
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

At most 250 words, plus the entries of the members, and one diagram. Callboard
refuses another form, as it does for a briefing:

- `## What it is for`: the outcome, and what the design rests on.
- `## What each PR adds`: one list item per member,
  `- demo.2 (work on the branch below): …`, with a label of at most eight words
  and then at most 40 words. Every member must have one, and no other task may.
  The label is what the place line shows (section 5).
- `## The finished design`: a few sentences if it needs them, and one diagram,
  as text or as SVG. Each part of the diagram names the task that adds it.

**Callboard draws the order**, above the advisor's diagram, from the links, so it
is right when they change:

    main
    └─ demo.1  queue and links          merged, PR #7
       ├─ demo.2  work on the branch below   PR #9 open    ← this PR
       │  └─ demo.4  stack briefings         not started
       └─ demo.3  merge order                in progress

**The advisor never writes which parts exist.** That would be wrong by the next
merge. Callboard reads each member's state when the page is shown: merged with
its PR, PR open, in progress, not started, or dropped. The diagram's parts carry
the same task IDs.

**The diagram is text or SVG, as the advisor picks.** The prompt says to use text
while it stays readable: a few parts, one direction. It says to draw an SVG
otherwise, as for a design with several layers or crossing lines.

- *Text* is a fenced block in the section, at most 100 columns by 40 lines.
- *SVG* is a file handed in beside the text (`--svg F`), at most 32 KiB, with a
  `viewBox` and a background of its own, so it reads in every theme.
- *In the console,* an SVG shows as an image, which opens at full size.
- *In a terminal,* `callboard stack show` writes the SVG to a file and prints its
  path, and the console's address where one runs. If `timg` is installed and the
  output is a terminal, it also draws the image there, with whatever settings
  `timg` has. In tmux it says that small text may not be readable and points to
  the console. `timg` is never required, and the order above always shows as
  text.
- `stack submit` refuses an SVG with a script, a style that imports, an embedded
  image or foreign object, a document type, or a link to anything but a part of
  itself. The console does not rely on that: it only ever puts the SVG in an
  `img` element, as a `data:` address, which its policy already allows, so the
  policy does not change. The check is for programs such as `timg`.

### 3. When it is written

- **First:** once a stack has two open tasks, and in step with how it came to
  be. Callboard tells the two ways apart by one fact, whether a member has
  started:
  - *None has: a planned stack.* The overview is written beside the plan, from
    the briefs, before any task starts. It is due once the plan has been still
    for ten minutes, or an hour after the second task was linked if it never is.
  - *One has: a grown stack.* The link that joins the second task makes it due in
    the next pass, with no wait, since a question may be near. It catches up with
    what exists: the first task's plan, change, and PR.

  A planned stack whose first task starts before the overview is written is due
  at once too. If a question comes first, the question says that the overview is
  not written yet.
- **A queue still being arranged starts no session for each change.** What
  resets the ten minutes is a link made or cleared, a task added to the stack or
  dropped, and an edited brief. Moving the stack in the queue changes nothing
  in it, so it does not count. However many changes there are, one stack gets at
  most one session an hour for them.
- **After each briefing of a member**, the session that wrote it gets one more
  prompt: check the overview against that change. It hands in a new version, or
  says that the present one still holds. The prompt goes out only once the batch
  of points has closed, so it never takes time from the 15 minutes in which the
  question waits. If the session is gone by then, the check becomes an update of
  the kind below.
- **Not for a change the rules skip.** Its entry stays marked (section 5) until
  the next session that works on the overview takes it in.
- **On its own**, when members, links, or the brief of a member that has not
  started change, or when a member's plan converges, since that decides the
  design. This is under the limits above: ten quiet minutes, and one an hour.
  While a briefing of a member is due or in progress, the check after it does
  this instead.
- **When asked:** `callboard stack ask <task>`, or the button in the console.

It goes through the advisor's pool like a briefing, behind any briefing,
question, or check that waits. It is not a read of a change under
`callboard.258`: it raises no point, and does not count toward the two reads.
Where the `advisor` preference is off for every open member, none is written.

An overview needs a checkout to read. It uses the case of one member: the
highest one with a converged change, whose branch holds those below it, or
else the lowest open one. If that member closes first, the overview is due
again with another member's case.

**A session answers for what it was given, and no more.** Each time Callboard
writes the stack's files to a case, it stores a *reading*, `V7`: the overview's
version, the members and links, and for each member the brief, plan, and commit
that the files show. `stack submit` and `stack same` both name it (`--from V7`).

- **Only what the reading holds counts as taken in.** If a member got a new
  commit, plan, or brief since, its entry stays "as planned", the change stays
  marked as new, and the update it asks for stays due. This holds when the
  overview's version is still the same, as with `same`.
- **A member the index left out for lack of room** (section 4) does not count as
  taken in either.
- **If members or links changed since,** the text is judged against those of the
  reading. A member added since has no entry yet and waits for the next update;
  the entry of one that left is not shown.
- **If the overview has a newer version, or another overview replaced it,**
  Callboard refuses the answer. It writes the files again, as a new reading, and
  tells the session to work from that.

### 4. Reading the whole stack

`case.md` gets a section "The stack", with the place line, and the case directory
a folder `stack/`:

- `index.md`, the one file a session is told to read whole: from the overview,
  what the stack is for, the entries, and the diagram; and for each member its
  state, PR, brief, and plan, the files it changes with line counts, and which
  of them this PR changes too. The last matters most for a member beside this
  one, whose code this branch lacks. It marks what the overview has not taken
  in yet: a new brief, plan, or commit.
- `overview.md`: the whole latest version. A session that hands in a new version
  edits a copy of it.
- `members.md`: every member, one line each.
- `<task>/brief.md`, `plan.md` (the files its latest plan submission named, at
  that commit), and `change.patch` (its own change, from its cut to its latest
  converged commit, or the latest submitted one).

A merged member has its approved PR text in place of a patch, since the code is
in the checkout or the base already.

**How this stays within a session's context.** `index.md` is at most 24 KiB,
counted in UTF-8 bytes, about 6,000 tokens. The overview can be larger than that
alone, in a long stack or with a wide diagram, so the index holds as much of it
as fits. One function fills it in this order, and leaves out an item that would
pass the limit:

1. What the stack is for, and this PR's own entry. The form limits both in
   characters too (1,200, and 80 for a label with 300 for an entry), so these
   always fit.
2. The nearest three members on each side, then the members with something new:
   entry, state, files, and up to 1,200 characters of the brief.
3. A text diagram. For an SVG, its path and size: a session opens it only to
   change it.
4. The other members, nearest first: one line each, with the entry's label.
5. In room kept for it from the start: what was left out, as counts, and the
   path and size of the full file that has it.

Nothing is cut in the files behind the index.

**The overview carries what earlier sessions read.** Each change is read whole
once, by the session that briefs it, which puts what matters to the others in
the overview. A later session is told to open another member's patch only where
the index marks it as new, or where both change the same file, and then only
those files. So the reading for one briefing depends on what changed, not on
the length of the stack.

**Quota.** One session for the first overview, at most one for each member's
plan, and one more turn for each briefing. An hourly update is added only where
a link or a brief changed, or where a briefing's session was gone before its
check. A stack that is planned over several hours can so cost a few updates
before its first start. The briefings are those `callboard.258` starts anyway.

### 5. The place in the stack: one line

Callboard writes it, from the labels and the present state, so it takes none of
the advisor's words and is right after a merge below:

    In the stack, 2 of 3: on "queue and links" (merged); adds "work on the branch below"; later "stack briefings" (not started). Overview: s

- **It is one line of at most 240 characters.** It names the nearest member on
  each side, then counts: "and 2 more". What each PR adds in full is on the
  overview. Without a label, a member shows its title.
- **It does not depend on the briefing.** It shows when the advisor has nothing
  to add, is not done, or skipped the change: in the PR-text dialog, the
  briefing pane, `callboard briefing show`, and `attention`'s PR-text item.
- **"As planned"** follows a label that no session has checked against that
  member's present change.
- **It says when the overview changed** since the developer read it.

In the PR-text dialog, the overview is one more view of the editor beside the
diff, opened with `s` or from the line. Elsewhere it is a dialog of its own
with the ask box (`:stack`, or `s` on a task). In a terminal it is
`callboard stack show <task>`. The advisor can be asked about it as
`overview:O<n>`.

**When the stack forks**, there is still one overview, for the whole tree, since
the finished design is one. What changes:

- *The order* is the tree of section 2. Two tasks on the same one are two
  branches under it.
- *The line* has no "2 of 3", which means nothing in a tree. It says what this PR
  stands on, what is beside it, and what comes later on its own branch:

      In the stack: on "queue and links" (PR #7); beside "merge order" (in progress); adds "work on the branch below"; later "stack briefings" (not started). Overview: s

  A member is *beside* when neither depends on the other, directly or through
  others. If the line is too long, the ones beside are counted first.
- *After the shared one merges,* the two go into the base, in either order. They
  still share the overview, since the merged one stays a member.
- *Neither may count on the other's code,* which its branch lacks. A PR that does
  is a point (section 6).
- *A task that depends on two* is drawn under the one it builds on, with "also
  after demo.3". While it waits to know which that is, it stands under the one
  linked first.

### 6. When the advisor speaks up

Under `callboard.258` this needs no new section and no new way to the developer.
It is a point under "Where I disagree" when a PR no longer matches the overview,
limits a later PR, or counts on code beside it. The point starts with `[stack]`,
and gives its evidence like any other: a file and line here, and the brief or
plan there.

- **A point in the batch goes to the author first,** who answers `fixed` or
  `kept`, and the developer sees it with that answer. If the choice is the developer's, as when it would change
  what a later PR is to do, the author says so in `kept`.
- **A later one goes to the developer as open, with no answer,** as any point
  does under `callboard.258`: one that comes after the batch closed, at the 15
  minutes or before, and one from the second read. After the approval it is an
  `[advisor]` item. It stays out of the public comment all the same (section 7).
- **So the developer has something to decide only when a point is kept or still
  open.** That is the brief's rule for Action Items.
- **A harmless difference is no point.** The advisor updates the overview.
- `[stack]` is refused on a task in no stack.

### 7. What goes on the public PR

**Nothing of the overview, the place line, or a `[stack]` point** (choice 1).

- The comment that `callboard.258` stores with the question leaves out every
  `[stack]` point. With nothing left, no comment is offered.
- In what can be posted, the other points and "The bigger picture", `briefing
  submit` refuses the ID, branch, or full title of a member that has no PR. It
  says to make the item a `[stack]` point, or to leave the name out. The prompt
  gives the rule in full, since a check of names cannot find a plan told in
  other words.

### 8. What changed since the developer read it

Each version is kept while the stack is open, with one sentence from its author
on why it changed (`--why`). Callboard records which version the developer
read: in the console when the view shows it, and in a terminal with
`callboard stack show`, under the rule `briefing show` uses, so an agent's read
does not count.

When there is a newer version, the page opens with "What changed since you read
it": the reasons, then the changed lines, old and new, by section. A changed SVG
shows as the old image and the new one. The full text follows. Changed states, such as a merge, are not a new version. Opening it
records the read, and the changes stay shown until the page is closed.
`callboard stack show <task> --since <version>` shows them again.

The advisor edits the present text and leaves alone what is still true. So the
changed lines are few, and mean something.

A new version raises no attention item.

### 9. What is stored, and where the code goes

- `overviews`: workspace, status, reason, session, and the version last read.
- `overview_tasks`: the members, when each joined, and the brief, plan, and
  commit that the overview has taken in.
- `overview_versions`: the text, the SVG, why, who wrote it, in which briefing, when.
- `overview_readings`: what each session was given (section 3), deleted with the
  overview's text.
- `advisor_points`, which `callboard.258` adds, gains whether a point is a
  `[stack]` one. One new schema fixture.
- `src/core/overview.ts`: membership, the form, the tree, the line, the
  changes, and the index's limit, all pure. `src/overview.ts`: the rows, the triggers,
  and the case's files. `src/advisor.ts` gets one more kind of work.
- Commands: `callboard stack show | ask | skip` for the developer, and
  `callboard stack submit --from V7 --why "…" --file F [--svg F]` and
  `callboard stack same --from V7` for an advisor.

**At the end**, when the last member closes, the versions' text is deleted, as a
briefing's is at its task's close. The journal is the lasting record.

## The developer's choices

Answered on 2026-12-30 (Q372), after this plan had converged in round 3. The
second and third answers changed sections 2 and 3.

1. **What of the stack goes on the public PR:** nothing, as recommended.
2. **How diagrams are drawn:** the recommendation was text alone. The developer
   finds text "fairly limited", and it "shouldn't be the only thing we allow";
   they named `timg` for the terminal. So a diagram can be SVG too. The question
   said that the console would have to clean an SVG first. That was wrong: see
   Evidence.
3. **When the first overview is written:** the recommendation was the first
   start. The developer: "we should maintain overview the same way the stack
   comes to be". So a planned stack gets it beside the plan, and a grown one
   catches up when it becomes a stack.

## Not in this task

- No change to which changes the advisor reads, or to how points travel.
- No review of the plans of tasks not started, and no change to their briefs.
- No overview for a task that stands alone, or across workspaces.
- The queue's drawing of stacks stays as it is.

## Tests first

Each fails before its change; the output goes with the first submission of the
implementation.

- **Unit**, `test/overview.test.ts`: membership (siblings, a merged member in
  the middle, old links through closed tasks, joins, splits, another
  workspace); the form; the tree and the line, in a straight stack, a fork,
  and a task that depends on two; the line's limit; the changed lines; the
  index's size in bytes with 100 members, with an overview that alone passes the
  limit, and with a diagram of three-byte characters, each naming the full file.
- **CLI**, `test/cli-overview.test.ts`: each trigger, with a planned stack before
  any start and a grown one; ten links in ten minutes, which start one session,
  and a queue move, which starts none; no session for a rebase or a poll; an SVG accepted, refused for each reason, and shown with a fake
  `timg`, with none, and with output that is no terminal; the check after a briefing, sent only once the batch closed,
  with its session there and gone; a skipped change; the hourly limit; the
  readings: with the overview's version unchanged, a member's new commit, brief,
  or plan stays marked after `same` and after `submit`, as does a member the
  index left out, and a newer version refuses both; the case's files; the reads; the end. In
  `test/cli-overview-briefing.test.ts`: `[stack]` points accepted, refused, and
  answered by the author; the names check; and a posted comment that holds none
  of it, also when a `[stack]` point is the only one. A `[stack]` point after the
  15 minutes, one from the second read, and one after the approval: each reaches
  the developer as open, the last as an `[advisor]` item, and none the comment.
- **End to end**, `test/e2e-overview.test.ts`: a planned stack of two gets its
  overview before either task starts, and the first briefing's session
  hands in the second version.
- **Page tests**: the line, the view with a draft kept, the changes, and an SVG
  shown in an `img` and never put in the page itself. A hostile SVG (a script, an
  `onload`, an outside image, a style that imports) is stored without the check
  of `stack submit`, and its text must appear only in the `data:` address.
  Those tests start no browser. So `test/layout.chromium.ts`, the optional check
  in a real one, gets the trial under Evidence against the console itself.

The test files are named again when the code starts, if `callboard.258` has moved
what they cover. The change touches the schema and the engine's pass, so its
scope is a full check, which CI runs. The simulator holds one task, so it cannot cover stacks.

The guide's pages change with it (`advisor.md`, `publication.md`,
`attention.md`), and so do `AGENTS.md` and `test/areas.json`.

## Risks

- **An SVG may be drawn badly**, and the advisor may not be able to look at it.
  The developer can say so in the ask box, and the order as text is always there.
- **An overview written from briefs can be wrong.** "As planned" marks each
  entry until a session has checked it against the change.
- **`callboard.258` may merge in another form** than the plan read here. Sections
  3, 6, and 7 rest on its points, its batch, and its stored comment. If one of
  those changes, this plan is revised and reviewed again before the code.
- **The advisor may ignore the prompt to check the overview.** The mark then stays, the next session's index shows the change as new, and
  `callboard stack ask` starts one.
- **A plan told in other words could still be posted** in one of the two public
  sections. The developer reads the text before approving it, and the line
  beside Approve says that it goes public.

## Outcome

Built as planned, on `callboard.258` as it merged (#237), with the differences
below. The full check has not run on it: CI runs that once the review converges.

### Where the code differs from the plan

- **What a member changed is told by a hash of its diff's text**, with the index
  lines and hunk line numbers left out, and not by `git patch-id`. A clean rebase
  gives the same hash, so it makes no update due.
- **`advisor_points` has no new column.** The tag at the start of the point says
  that it is about the stack, wherever it is read.
- **Readings are stored for work on an overview only.** A briefing's session gets
  the same files, but hands in nothing that a reading would settle.
- **An answer first brings the members up to date**, so a link made since the last
  pass counts as changed when the answer is judged.
- **An overview gives its session up** when the pool is full and a briefing, a
  question, or a check waits. The plan put it behind them in the queue only,
  which would have left a question waiting for a page that nothing waits for.
- **A briefing is refused when a public part names a member that has no PR**, by
  ID, branch, or title. The plan left that to the developer's eye (Risks). The
  refusal tells the advisor to put it in a `[stack]` point.
- **A name of one word is refused too**, like any title, and so is the short name
  the developer gave a task (round 5). A task called "Queue" so costs its
  neighbors' briefings that word. A name let through would stay public.
- **Other work goes before an overview on the same task as well** (round 5). A
  session already told of the overview is replaced by a fresh one. One not told
  yet keeps its case, and the overview goes behind the new work.
- **`stack same` is held to the form** as `stack submit` is, against the members of
  its reading (round 5). A version that lacks a task that joined cannot be kept.
- **An index entry has a most in bytes**: 1,500 for each list of files. So one
  always fits, and every reading takes something in. A session that works on the
  overview reads what is new before what is near. A stack too large for one
  reading is so read in several, at most one an hour, and then no more (round 5).
- **`callboard stack read`** exists as well, for the console to record a read. It
  names the overview and the version (round 7): two overviews that a link joins can
  have the same version number. The console records one only of a version that is
  before the developer, and not of one that came after they closed its dialog.
- **The end-to-end test** covers a session started for the overview, one taken
  from standby, and a second look on request. The check after a briefing is
  tested in the CLI file, where the session's steps are set by hand.

### The criteria

| Criterion | Held by |
| --- | --- |
| 1. Place and overview in the question, draft kept | `test/console-page.test.ts`, "the PR text's question says its place in the stack…" |
| 2. Nothing of it on GitHub | `test/cli-overview-briefing.test.ts`: points alone, beside others, after the 15 minutes, after the approval, and from the second read |
| 3. 24 KiB for any length | `test/overview.test.ts`, "the index of 100 members…" |
| 4. No session for a rebase, a poll, or a briefing whose session is there | `test/cli-overview.test.ts`, "no session starts for a rebase…" and "after a briefing of a member…" |
| 5. A task in no stack is unchanged | "a task in no stack…" in three files. Two lines of one existing test changed, in `test/cli-lanes.test.ts`: the list of items an advisor may name, which now has overviews |
| 6. Nothing waits for it | No start, question, approval, or close reads whether one is written; "a question or a briefing takes the session…" |
| 7. One line, and 250 words as before | `test/overview.test.ts`, "the line is one line of at most 240 characters…"; the limit in `src/core/advisor.ts` is unchanged |

### Failing first

| Tests | Before the code | After |
| --- | --- | --- |
| `test/overview.test.ts` | 2 passed, 21 failed | 27 pass, with those of round 5 |
| `test/cli-overview.test.ts` | 2 passed, 18 failed ("no such table: overviews") | 26 pass, with those of rounds 5 and 7 |
| `test/cli-overview-briefing.test.ts` | 0 passed, 7 failed | 9 pass, with that of round 5 |
| The first eight page tests, and the place line | 7 failed. The one that passed says that a task in no stack has nothing | pass |
| `s` on a task; the place in the briefing pane | each failed | pass |

Four tests were written with or after their code, which was a lapse: nothing made
a failing test impractical. Each was run later against the code from before its
behavior, in a scratch worktree, and failed there:

| Test | Run on | Failure |
| --- | --- | --- |
| The line that names no overview | 4df596c | "The overview is not written yet: null" |
| The page rebuilt by member | 4df596c, with the stored text as the page, as it was shown then | no "as planned" on the entry |
| `test/cli-overview-console.test.ts` | 88c5a67 | the board has no `stack` for the task |
| `test/e2e-overview.test.ts`, both tests | 4df596c | "no such table: overview_versions" |

The last says little of how a session gets the work, so single behaviors were
also taken out of the finished code:

- With no overview handed to a session, both end-to-end tests time out waiting for
  the overview.
- Without `GET /api/stack`, the console test gets 404 for it.
- With a change told by its commit and not its text, the rebase test fails on the
  changed hash.
- Where other work does not take over from an overview under way, the end-to-end
  question gets no answer in 120 s.

**Round 5.** Tests of the one-word title, the version that lacks a member, the
oversized entry, the question and the look on the same task, the merge, and the
replaced overview each failed before their fix. The new rebase test passed at once, since
the code was right. The new plan test found a bug that the review had not: a
member's plan never reached the advisor's files, because Callboard keeps an input
as "plan.md at <commit> (git show ...)" and the whole of that was taken for a path.

**Round 7.** Tests of a read that comes after its overview was replaced, of an
overview that comes when its dialog is closed or the PR's text shows, and of the
board's key when an entry goes back to "as planned" each failed before their fix.

**The advisor's read of the PR** found two more faults. A task moved to an older
stack between two passes left its old overview open with nothing in it settled.
The names check missed a branch written as Git writes it, such as
`origin/feat/three`. Both have tests that failed first. The move had a related
fault: where the task that moved had joined first, its old neighbors came with it
for a pass.

**Round 10** found two like it, with closed tasks: one that another stack took came
along with a replaced overview, and two new stacks on one closed task became two
overviews for a pass. My check over random stacks had missed both. Its number
generator lost precision in JavaScript, so its 5.3 million passes were likely few
different ones. The rule is now in two steps: the stacks are worked out whole, and
then each is given to an overview. A sound random check is part of
`test/overview.test.ts`. On the old rule it failed at its fifth seed, with a third form of
the fault.

**Main was taken in again** after round 12, with #239: one rule for an advisor
that cannot work, because its sessions do not start or its account is at a usage
limit. An overview follows it as a briefing does. Its session did not start, or
Callboard ended it: the overview goes back to wait, and uses up none of its two
tries. At a limit the workspace's one attention item names it among what waits.
A session at work on an overview is not ended for a briefing while no session
starts. `callboard stack ask` has the advisor try at once, as `briefing ask`
does. The tests are in `test/advisor-down.test.ts`; five of the six failed on the
merge before this handling.

**Round 13** found that a question or check on that session's task was still put
behind the overview, and stayed there once sessions could start again. It now
stays in line: that session takes it when the overview is done, or a fresh one
when they start.

**The advisor's second read** found that a branch after another remote's name,
such as `fork/feat/three`, still passed. The check now takes the names of the
remotes that the stack's repositories have. A folder that is no remote, as in
`src/feat/three`, is still let through. While one of the repositories cannot be
read, the remotes are not known, and the branch is held after any name (round 16).

### The hostile SVG, in the console itself

`node test/layout.chromium.ts` puts the SVG of Evidence in the console's own
page, stored without the check of `stack submit`. Repeated on the console as of round 7,
it was drawn, ran nothing, and
requested nothing. Opened by itself, the same file made nine requests, so the
trial could have seen one.

`timg` was tested with a stand-in program only. It is still not installed here.

### Left open

- What an overview costs, and whether it is there at the first question, is known
  only after the first stacks (Decision Criteria).

## Appendix: Skills Invoked

- `brainstorming`: read for the design step; the task's brief replaces its
  approval by the developer with the plan's review.
- `superpowers:receiving-code-review`, `review-exchange`: review round 1, and the
  developer's answers.
- `engineering-journal`: this entry.
- `technical-prose`: the wording of this entry.
- `superpowers:test-driven-development`: the implementation. "Failing first" says
  where it was not followed.
