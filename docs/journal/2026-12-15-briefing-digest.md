---
status: shipped
opened: 2026-12-15
updated: 2026-12-15
prs: [139]
beta_skills: [pr-guide]
---

# Move briefings into the PR and a daily digest

Callboard task `callboard.155`, on the branch `briefing-digest`. Intent-first:
this entry opens with the plan, which is reviewed before any code, and
closes in the PR that lands the work.

## Goal

The developer, 2026-12-04: "reading briefing in PR is enough, plus a daily
digest after the writer has run all the tasks for the day is enough for
me."

Today a converged task asks the developer for up to three separate actions:
read the advisor's briefing (`callboard briefing show`), say whether a docs
task's docs helped (`callboard docs helped`), and acknowledge it
(`callboard ack`). For a docs task the `docs helped` read is a gate: the
watcher's close of a merged docs task waits on it, and a delegate may
neither ack nor close it until it is recorded. On 2026-12-04, merged docs
tasks waited hours to a day on that read alone (callboard.89 merged 19
hours before it could close), with their idle sessions and worktrees.

After this change:

1. Callboard posts the briefing on the PR it opens, so the developer reads
   it where they review.
2. Nothing waits on a briefing read or a `docs helped` read. Both commands
   stay, as optional records.
3. Once a day, after the writer has worked through the day's inputs,
   Callboard writes one digest per workspace: what merged or closed, each
   briefing in brief with its PR, the writer's docs proposals and drift,
   and what the briefings left for the developer's judgment. It records
   `docs helped` for several tasks in one step.
4. `advisor briefings` says how each read is counted now.

## Decision Criteria

The change ships when all of these hold, each shown by a test:

- A merged docs task with no `docs helped` read closes when a delegate
  with the `converged` kind acknowledges it (`ack --as`), with no
  developer action. On main today the delegate's ack is refused.
- A PR Callboard opens carries the briefing, as a comment, without the
  section written as input for the body; a briefing that holds a name
  marked private is not posted, and the developer is told where, never
  what. A briefing written, or a body approved, before the upgrade is
  never posted, and no briefing is ever posted twice.
- The day's digest lists the tasks whose PR merged that day, each with its
  PR link and its briefing in brief, and writes nothing on a day with
  nothing to say. No task or drift outcome falls between two windows.

There is no cost claim to measure.

## Scope

In: where the briefing is published, every read gate, the digest (its
timing, storage, console and terminal views, and its `docs helped` step),
`advisor briefings`, the advisor's prompt line that says who reads the
briefing, and the guide modules that teach the gate.

Out (from the brief): what the briefing contains and how deep it goes
(`briefing.depth`); the writer's queue itself. Acknowledgment
(`callboard ack`) stays: the brief removes the read gates, not the ack.

## Plan

### 1. The briefing on the PR: a comment, not a body section

**Decision: a PR comment that Callboard posts itself**, once per written
briefing, after the PR is open on the briefing's commit.

Why a comment rather than a section of the body:

- The body is the developer's edited, approved text. `bodyDrift`,
  `restoreBody`, `keepBody`, and the advisor's check of an edited body all
  compare GitHub's body to the approved document. A briefing section
  appended by Callboard would have to be cut back out of every one of
  those comparisons.
- The developer asked for short PR bodies (under about 400 words,
  decisions first). A normal-depth briefing alone is longer than that.
- A later convergence (a catch-up after the PR opened) gets its own
  briefing. As a comment it is one more comment, in order, and earlier
  ones stay as they were; as a body section it would rewrite an approved
  body with no approval.

What is posted: the briefing's text without its last section, "What
collaborators need to know", which is the advisor's input for the body and
already reflected there. A short header names the round, the commit, the
advisor, and the depth. For a docs task the same rule applies (its last
section is the same one).

When:

- `publishPass` (`src/publish.ts`) gains a step after `open` and on every
  later pass: for each written, undeleted, unposted briefing that may be
  posted (below) and is not waiting on a retry, of a task whose PR Callboard opened (`prs.recorded_by = 'callboard'`), oldest round
  first, once the PR is open and the briefing's commit is on the PR's head
  (equal to, or an ancestor of, `prs.head_oid`), post it with
  `gh pr comment <url> --body-file <file>`. A PR recorded by hand
  (`callboard pr --url`) gets no comment: Callboard did not open it.
- New columns on `briefings`: `audience` (below), `posted_at`,
  `posted_url` (the comment's URL), `post_error` (the last failure, in
  words), `post_attempts`, and `post_retry_at`.

Which briefings may be posted. A briefing written before this change was
written under "The briefing is for the developer alone", and a body
approved before it was approved without being told the briefing goes with
it. Unmarked personal context passes the name check, so neither may be
posted on upgrade. A briefing is posted only when both hold:

1. Its `audience` is `pr`. Callboard stamps it when it composes the prompt
   that tells the advisor to write that briefing (`advisorBriefing` at a
   fresh launch, `takePrompt` when a standby takes the case), since that
   prompt now carries the new audience line. The migration leaves every
   existing row's `audience` NULL, including a briefing being written at
   the upgrade: its session already read the old line.
2. The PR's body was approved at or after the setting
   `briefings_posted_since`, which the migration records once, as
   `publishes_since` was recorded for publishing. A PR approved earlier
   never gets a comment, even for a later briefing: its approval did not
   disclose it.

A briefing that is not posted for either reason says so in `briefingLine`
("kept local: written before briefings were posted"), and is read in
Callboard and the digest as before.

One comment per briefing, even when an attempt's outcome is unknown. Each
comment's first line is a marker, `<!-- callboard briefing B<id> -->`.
Before every attempt Callboard lists the PR's comments
(`gh api repos/<owner>/<repo>/issues/<n>/comments --paginate`) and, when
one carries the marker, records it as posted (its URL) instead of posting
again. That covers gh failing after GitHub accepted the comment, and the
watcher exiting before it saved `posted_at`.

Retries. The existing `waiting()` holds a failed publish step until
`callboard pr retry`; it has no back-off of its own. A failed post instead
retries on its own schedule: 5 minutes, 30 minutes, then 2 hours after
the first, second, and third failures (`post_retry_at`). After the fourth
it holds, `briefingLine` says why, and `callboard pr retry <task>` re-arms
it with the other steps. A failure is listed in `briefingLine` and the
task's status, not as a publish problem, because nothing else waits on it.

The private-name check: the comment's text goes through `privateInBody`
with the PR's own repository (`prRemote(pr)`), the same function and the
same rule (public or possibly public) as the body. On a hit the briefing is
not posted, `post_error` records the places (`the briefing:<line>`), never
the names, and the briefing stays readable in Callboard (`briefing show`,
the console, and the digest). A hit is final for that briefing: no retry,
since its text does not change. Names marked private after a post do not
recall it; that is the same as a body Callboard already set.

The approval: the console's PR-body dialog already shows the briefing above
the body (`src/console.html`, "your briefing"). Its heading becomes "your
briefing, which Callboard posts as a comment on the PR", so the developer
approves the body knowing the briefing goes with it. The terminal's
pr-body question text (`src/core/prompts.ts`, the pr-body question) gets the
same sentence, with `callboard briefing show <task>`.

The advisor's prompt (`briefingSteps` in `src/core/advisor.ts`) says today
"The briefing is for the developer alone." It becomes: the briefing is for
the developer, and Callboard posts it, all but its last section, as a
comment on the task's PR, which anyone who can read the repository sees.
This is a change of audience, not of content, so it is in scope; the
sections, depth, and the "for the docs" note are unchanged. "Briefings are
deleted when the task closes" stays true of Callboard's copy, and the
prompt says the PR comment stays.

### 2. No read gate

Every place that gates on a read today, and what changes:

| Place | Today | After |
| --- | --- | --- |
| `mergedCloseWaits` (`src/close.ts:171`) | a merged docs task waits on `your read of the docs converged at round N` | the wait is gone; the ack, a park, and sessions ready for `/exit` remain |
| `awaitsRead` (`src/delegate.ts:337`) | used by `coverOf` for `[converged]` and `[merged]` items, and by the `ack`/`close` check for a delegate | removed, with its three callers' branches; a delegate with `converged` covers a docs task as any other |
| `convergedItem` text and action (`src/view.ts:500-515`) | the text asks "Read it as its reader: did it help?"; the action starts `read your briefing: … then record your read: callboard docs helped …; then callboard ack` | the text says the briefing goes on the PR and the day's digest, and a docs task's `docs helped` is optional there; the action is `callboard ack <task>` for both kinds |
| `briefingLine` (`src/advisor.ts:1966`) | `briefing ready…: callboard briefing show` | adds where it went: `posted on PR #N`, `posts when the PR opens`, or `not posted: <why>` |
| the console's `[converged]` row and task row (`src/console.html:787,1139`) | a briefing written and not read is styled `hold` | styled `dim`: an unread briefing holds nothing |
| `src/core/writer.ts:202` | lists `docs helped` among what stays the developer's | unchanged: it is still never a delegate's or the writer's to record |
| `docs helped` (`src/cli.ts:4256`) | refuses a task that has not converged | also accepts a closed task (its last converged round), so a read from the digest of a task closed earlier that day still records |

`docs helped` and `briefing show`/`read`/`skip` keep their behavior as
records. `neverDelegated` still refuses `docs helped` to a delegate.

### 3. The daily digest

**When.** A new workspace preference, `digest.at`: a time `HH:MM`,
optionally followed by an IANA zone (`18:00 America/Los_Angeles`), or
`off`. The default is `18:00` in the machine's zone (Intl's resolved
zone), not UTC as schedules default to, because the digest follows the
developer's working day.

**Cuts.** Each day's `digest.at` is a cut. Callboard records every cut it
settles, per workspace, whether or not it wrote a digest, in a table of
its own:

```sql
CREATE TABLE IF NOT EXISTS digest_cuts (
  client      TEXT NOT NULL REFERENCES clients(name),
  day         TEXT NOT NULL,         -- YYYY-MM-DD, local, of the cut
  cut_at      TEXT NOT NULL,         -- the cut, as an instant
  settled_at  TEXT NOT NULL,         -- when Callboard settled it
  digest_id   INTEGER,               -- the digest it wrote; NULL for a quiet window
  PRIMARY KEY (client, day)
);
```

A window runs from the workspace's last settled cut (exclusive) to the
next one (inclusive). The first window of a workspace starts at
`digests_since`, a setting the migration records once, so a quiet first
day loses nothing: a task that merges at 19:00 after a quiet 18:00 cut
falls in the next window, because that quiet cut was settled and recorded.

On each watcher pass, for each workspace, Callboard takes the earliest cut
after the last settled one and settles it when:

1. the clock is at or past it, and
2. the writer has finished that window: the `writer` preference is off, or
   no writer input created at or before the cut is `waiting` or
   `working`, or six hours have passed since the cut.

The pending cut is the earliest unsettled one, not today's, so a wait that
crosses midnight still settles the previous day's cut first, and today's
cut after it. A watcher that was down for days settles each missed cut in
order, one window a day. A window with nothing to report (no task merged
or closed, no writer activity) records its cut with no digest and raises
nothing. A digest written at the six-hour limit says which inputs the
writer still had.

**What it covers.** Its window, as above. Nothing falls between two
windows.

- Each task of the workspace whose PR merged in the window
  (`prs.merged_at`) or that closed in it (`tasks.closed_at`, any outcome),
  once: its title, outcome, PR link, and, from its latest written
  briefing, the briefing in brief (below), and where the full briefing is
  (the PR comment's URL, or `callboard briefing show` while the task is
  open). A docs task is marked, with its readers and any read already
  recorded.
- The briefings' flags: each briefing's section "Questions the advisor
  couldn't settle", unless it is empty or says there are none.
- The writer's day: each drift input that is new or changed since the
  last digest reported it (repository, its range, and what became of it:
  waiting, the docs task it started, or why it was closed), and ideas
  labeled `docs` proposed in the window (by the advisor at a close, or by
  the writer), each with its ID. A drift input grows in place while it
  waits (`checkDrift`, `src/writer.ts:480`, moves its `to_rev` and keeps
  its `created_at`), so its creation time cannot say whether it changed.
  Callboard keeps what it last reported of each input,
  `digest_inputs (input_id PRIMARY KEY, to_rev, status, digest_id)`. A
  window's digest includes a drift input when either holds:
  - it has no row and was created at or before the window's cut
    (`created_at <= cut_at`): a new input, in the window it arrived in.
    One created after the cut, while the writer finished earlier work
    before a delayed settle, waits for the next window;
  - it has a row, and its `to_rev` or `status` differ from it: a change
    since it was last reported. Growth has no time of its own, so a change
    is reported in the first window settled after Callboard sees it,
    which may be the window before the one the change happened in, never
    a later one, and never twice.

  Settling a cut writes or updates a row for each input it included. A
  window can include an input and still write no digest only if nothing
  else happened and that input is the whole report, which is a report: so
  a window that includes any input writes a digest.

  The migration seeds the baseline: a row, with `digest_id` NULL, for
  every drift input that exists when the table is created, at its
  current `to_rev` and `status`. Old inputs, closed or tasked long ago,
  never appear; one still waiting at the upgrade appears once it grows or
  is decided. An input reported as waiting yesterday that grew overnight
  and was tasked today appears again today, with its whole range and its
  outcome.

**The briefing in brief.** No model writes it: Callboard takes the first
paragraph of "What changed, as behavior" (code) or "What the docs now say,
and for whom" (docs), cut at 400 characters on a word. The briefing's text
is deleted when its task closes (`briefingsOnClose`), and most tasks now
close within a pass of their merge, so the brief and the flags are taken
when the briefing is written (`ingestBriefing`) into two new columns,
`briefings.brief` and `briefings.flagged`, which close keeps. This keeps a
short excerpt past the close; the full text is deleted as before, and its
public copy is the PR comment.

**Storage.** A new table:

```sql
CREATE TABLE IF NOT EXISTS digests (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client      TEXT NOT NULL REFERENCES clients(name),
  day         TEXT NOT NULL,         -- YYYY-MM-DD, local
  since       TEXT NOT NULL,         -- the window it covers
  until       TEXT NOT NULL,
  body        TEXT NOT NULL,         -- JSON: the tasks, flags, and the writer's day, as written
  writer_wait TEXT,                  -- the writer inputs still open when it was written anyway
  written_at  TEXT NOT NULL,
  read_at     TEXT,                  -- the developer first read it
  last_read_at TEXT,
  reads       INTEGER NOT NULL DEFAULT 0,
  skipped_at  TEXT,                  -- or dismissed it unread
  UNIQUE (client, day)
);
```

The body is a snapshot, so a digest reads the same tomorrow. A
`digest-written` event is logged. Pure rules (the window, whether it is
due, the excerpt, the render) go in `src/core/digest.ts`; the I/O in
`src/digest.ts`, called from the watcher's pass beside `writers(c)`.

**The terminal.**

- `callboard digest [show] [D<n>] [--workspace W]`: the latest digest (or
  the one named), rendered. Run by the developer, it counts a read, as
  `briefing show` does; run in a session (`CALLBOARD_PARTICIPANT`), not.
- `callboard digest list [--workspace W]`: each digest, its day, its
  counts, read or not.
- `callboard digest helped D<n> <task>=yes|partly|no ...`: records
  `docs helped` for each named docs task in the digest, in one
  transaction, through `recordRead`, for each one's last converged round.
  A task not in the digest, or not a docs task, is refused before anything
  is recorded.
- `callboard digest skip D<n>`: dismiss it unread.

All four, but `show` and `list`, are the developer's: `neverDelegated`
refuses `digest helped` and `digest skip` to a delegate.

**Attention and the console.** One `[digest]` item per workspace, for its
latest digest that is neither read nor skipped, under "Finished work to
read": "Your digest for D: N tasks merged or closed, M flags, K docs
proposals", with the count of older unread digests if any. Reading or
skipping clears it; `docs helped` is never required to clear it. Its
action is `callboard digest show D<n>`. In the console, `a` on the item
opens a dialog that renders the digest (opening it counts a read, through
`digest read D<n>`, as the briefing pane uses `briefing read`), with, for
each docs task, a yes / partly / no / no answer choice and one Record
button, which runs one `digest helped`. A `:digest [D<n>]` command opens
the same dialog. No view of its own: one item a day does not need one.

### 4. How `advisor briefings` counts reads

Callboard cannot see whether the developer read a comment on GitHub, so it
does not count one. The table's `Reads` column becomes three, and the
summary line says which is which:

- `Opened`: reads in Callboard: `briefing show` and the briefing pane, as
  today, and now also the PR-body dialog, which shows the briefing above
  the body but records no read on main. It records one, through
  `briefing read <task> B<n>`, when it shows a briefing, since that dialog
  is where the developer reads it before approving.
- `Digest`: whether a digest that carried its brief was read.
- `On PR`: `posted`, `not posted` (the reason is in `briefing show`), or
  `-` (no PR opened by Callboard).

The summary: "you opened N of them (M times in all), read K in a digest;
P were posted on their PR, where Callboard does not see reads". The
`briefing-read` event is unchanged.

### Tests first

Each fails on main for the reason named, before any code:

1. `test/cli-close-merged.test.ts`: replace "a merged docs task waits on
   the developer's read once acknowledged…" with "a merged docs task
   closes under a delegate with no docs helped read": a docs task, a
   `converged` delegation for `claude-lead`, `ack demo.1 --as claude-lead`,
   merge, tick; the task is closed and `docs_reads` is empty. On main the
   ack is refused ("the developer's read of it comes first").
2. `test/cli-publish-briefing.test.ts` (new, CLI tier): with a written
   briefing on the converged round, approve the body and tick; fake `gh`
   (which gains `pr comment`, appending to the PR's comments) shows one
   comment that holds the briefing's sections but "What collaborators need
   to know", and `briefing show` says where it was posted. A second case
   marks a name in the briefing private on a public repository: no
   comment, and `briefing show` names the line, not the name. On main no
   comment is posted. Further cases, each added with the code it tests:
   - Upgrade: an open PR whose body was approved before
     `briefings_posted_since`, with a written briefing (`audience` NULL)
     holding no marked name, gets no comment over several passes; so does
     a briefing with `audience` NULL on a PR approved after it.
   - Unknown outcome: a fake `gh pr comment` that appends the comment and
     then exits non-zero; the next pass finds the marker, records the
     comment's URL as posted, and the PR has one comment, not two.
   - Retry: a `gh pr comment` that fails is tried again only once each
     back-off has passed (`advance`), holds after the fourth failure, and
     posts after `callboard pr retry`.
3. `test/cli-digest.test.ts` (new, CLI tier): a task merged and closed
   before 18:00; `advance` past 18:00; tick; `digest show` lists the task
   with its PR URL and its briefing in brief. Further cases: the writer on
   with a waiting input holds the digest until it is done or six hours
   pass; a day with nothing writes none; `digest helped` records two docs
   tasks at once and refuses a task not in it; `[digest]` clears on read.
   On main there is no `digest` command. The window cases, with the clock
   advanced:
   - A quiet first day: nothing by 18:00 (its cut is settled with no
     digest), a task merges and closes at 19:00, and the next day's digest
     lists it.
   - Across midnight: a waiting writer input holds day 1's 18:00 cut; the
     input settles at 01:00 on day 2, and day 1's digest is written then,
     covering up to day 1's cut; a task that merged at 20:00 on day 1
     appears in day 2's digest, not day 1's, and in no other.
   - Upgrade with old drift: closed and tasked drift inputs exist before
     the migration; a quiet first day writes no digest and raises no
     `[digest]` item, and no later digest lists them.
   - Delayed cut: day 1's 18:00 cut waits on the writer until 20:00; a
     drift input created at 19:00 is not in day 1's digest and is in day
     2's.
   - Grown drift: a drift input reported as waiting in day 1's digest
     (written at the six-hour limit) grows to a new commit and is tasked on
     day 2; day 2's digest lists it with the grown range and the task.
4. Unit tests for `src/core/digest.ts` (window, due rule, excerpt) and the
   delegate tests (`test/delegate.test.ts`): the two that assert a docs
   task stays the developer's until its read flip to the delegate's.
   `test/e2e-docs.test.ts` lines 104-108 assert the old action text and
   are updated with it.

### Docs

The guide modules that teach the gate change in the same commit as the
behavior: `docs/guide/advisor.md` (step 6: no read before close; reads now
counted per column), `publication.md` (step 1: the briefing is posted with
the PR; step 9: `docs helped` is no longer awaited), `writer.md` (step 6:
the read is optional, from the digest), `first-pair.md` (step 6: the
briefing is on the PR), and `attention.md` (the `[digest]` item). Each
module's `teaches:` list gains `digest show` and `digest helped` where it
teaches them. `AGENTS.md`'s layout gains `src/digest.ts` and
`src/core/digest.ts`, and the console's help table its `:digest` row.

### Judgment calls for the review

- A comment, not a body section (above).
- The briefing becomes public on a public repository. The private-name
  check is the only filter, as for the body. A preference to keep
  briefings off the PR is left out until wanted.
- A short excerpt of each briefing outlives its task, in the digest.
- The digest clears on a read; `docs helped` is never awaited anywhere.
- `digest.at` defaults to 18:00 local and waits at most six hours for the
  writer.

## Evidence

- The gates: `src/close.ts:171`, `src/delegate.ts:337-354` and `:588`,
  `src/view.ts:510-514`, as read at `99057a7`.
- Briefing text deleted at close: `briefingsOnClose`, `src/advisor.ts`.
- The PR-body dialog already shows the briefing: `src/console.html`,
  "your briefing".

### The implementation, against the plan

The plan converged at `6945c2e`; the implementation follows it, in three
commits (the gate, the post, the digest), each test shown failing before
its code. Where it differs, or adds what the plan left open:

- `digest_tasks` (task, digest): a task is listed in one digest only,
  even when its merge and its close fall in different windows. The plan
  bounded the window by time alone, which would list such a task twice.
- The CLI tests and the window tests split by tier: the window cases
  (quiet first day, across midnight, the six-hour limit, grown drift,
  upgrade, delayed cut) run in `test/digest.test.ts`, a unit file with
  a frozen clock and no CLI; `test/cli-digest.test.ts` holds the
  commands, the attention item, and the merged-task case.
- A briefing written before the upgrade, which has no `brief` or
  `flagged`, gets both at close, from its text, before the text is
  deleted, so its digest still has it.
- The console's digest dialog (`openDigest`), the `[digest]` item's
  `digest` on the board, and the console action `digest read|skip|helped`,
  scoped to the console's workspace like any other target.
- The page reads the digest as Markdown made from the lines the terminal
  prints (`digestMarkdown`), so the two say the same.

Review round 6 found four gaps, each fixed with a regression test:

- The private-name check now covers every line the comment sends, its
  header (the advisor's name, the depth) as well as the briefing, with a
  place of its own (`the comment's header:2`).
- The terminal's PR-body item says, whatever the author's question says,
  that approving also posts the briefing where anyone who can read the
  repository sees it, with the command to read it. The console's dialog
  already said so.
- The briefing is posted in the pass that opens the PR, from the head
  Callboard pushed, and on a PR that merged already. Before, a PR that
  merged before the watcher's first poll never got it. No close gate is
  added: the post's last chance is the pass before close deletes the text.
- A task is listed when it merged or closed by the cut, at any time since
  digests began, unless a digest listed it already. A merge the watcher
  first saw after the cut it happened before is in the next digest, even
  with the task still open. Before, the window's lower bound dropped it.

Round 8: only the task's latest briefing is posted, the one the PR-body
approval announces in the terminal and shows in the console. Before, every
written round was posted, so a written round 1 followed by a round 2 whose
advisor failed posted a briefing the approval had neither announced nor
shown. An earlier round's unposted briefing stays here. `briefing show`
says a later round's briefing took its place, and `advisor briefings` says
`kept here`.

## Outcome

Shipped: the branch `briefing-digest` merges it, in PR #139. The plan
converged at review round 5 (6945c2e), and the implementation at round 10
(50a2815), after two rounds of findings (round 6's four, round 8's one),
each fixed with a test that failed first. The full check
(`callboard check --task callboard.155`: 83 unit, 28 CLI, and 39
end-to-end files) passed on a clean tree of 50a2815.

Against the decision criteria:

1. Met. A merged docs task closes under a delegate's ack with no
   `docs helped` read (`test/cli-close-merged.test.ts`, "a merged docs
   task closes under a delegate with no docs helped read"); on main the
   ack was refused.
2. Met. The PR Callboard opens carries the latest briefing as a comment,
   without its input for the body (`test/cli-publish-briefing.test.ts`).
   A private name in the briefing or the comment's header keeps it off
   the PR and names only the place; a briefing written, or a body
   approved, before the upgrade gets no comment; a comment GitHub took
   though `gh` failed is found by its marker and not posted again.
3. Met. The day's digest lists the tasks that merged or closed by its
   cut, each with its PR link and its briefing in brief, and a quiet day
   writes none (`test/cli-digest.test.ts`, `test/digest.test.ts`). Each
   task appears in exactly one digest: a quiet first day, a cut held past
   midnight, and a merge seen after its cut each move it to the next
   digest, never into two. Drift is reported by change, not once: drift
   unchanged since the upgrade never appears; an input created after a
   delayed cut waits for the next digest; and an input reported as
   waiting appears again when its range or outcome changes, and not
   after that.

Not verified: no briefing has been posted to a real GitHub PR. The fake
`gh` stands in for `gh pr comment` and the comments API, so the first PR
Callboard opens on a live repository after this merges is the first real
post.

## Deferred or Reopen Items

- No close gate on the post. If `gh` fails on every attempt until the
  task closes, close deletes Callboard's copy and the briefing never
  reaches the PR; its brief and flags survive in the digest. Reopen if a
  briefing is lost this way in practice.
- A preference to keep briefings off the PR (for a repository where the
  private-name check is not enough) is left out until wanted.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — "validation with its limits": the body states that
  no comment was posted to a real GitHub and that a briefing can miss its
  PR, rather than listing the passing checks alone. The developer approved
  it unchanged.
- **Confirmation** — "where to look closely": citing four functions by
  line, pinned to the reviewed commit ("at 50a2815"), kept the citations
  true as later commits move the lines.

## Appendix: Skills Invoked

- `superpowers:writing-plans` — the plan above.
- `superpowers:test-driven-development` — each test shown failing
  before its code.
- `review-exchange` — the plan's and the implementation's rounds.
- `engineering-journal` — this entry, opened with the plan and closed
  with PR #139.
- `pr-guide` (beta) — the PR body for #139.
