---
status: shipped
opened: 2026-12-18
updated: 2026-12-18
prs: [151]
beta_skills: [pr-guide]
---

# Restructure the advisor's briefing: TL;DR, audiences, Action Items, validation addendum

Callboard task `callboard.177`, on the branch `briefing-structure`.
Intent-first: this entry opens with the plan, which is reviewed before any
code, and closes in the PR that lands the work.

## Goal

The developer should get a briefing's point first, see everything that may
need their action in one place, and be able to skip the validation detail.
The developer designed the structure with the lead, and approved a
hand-rewritten copy of callboard.173's briefing in it ("much better"); the
brief carries that copy as the reference.

Today a code briefing has eight sections (`SECTIONS`,
`src/core/advisor.ts:52-68`): why, insight, behavior, judgment calls,
correctness assurance, risks, open questions, and what collaborators need
to know. A docs briefing has seven (`DOCS_SECTIONS`, `:74-95`). What the
developer has to act on is spread over three or four of them, and the
evidence of testing sits in the middle.

## Decision Criteria

Written before the work. The change ships when all of these hold:

1. A briefing in the new structure, code or docs, passes `briefing submit`
   (the command's check and ingest's); one in the old structure is refused,
   naming the sections it lacks.
2. A briefing stored in the old structure still shows (`briefing show`, the
   console), still posts on the PR without its "What collaborators need to
   know" section, and its questions still count by section in `advisor
   briefings`, `briefing show`, and the console.
3. The PR-body request no longer quotes anything from the briefing, for a
   new briefing or an old one.
4. The digest quotes a new briefing's TL;DR and its Action Items, and an
   old briefing's behavior (or "says") section and its open questions, as
   today.
5. At `short` depth the developer's copy (`briefing show`, the console's
   briefing pane and PR-body dialog) leaves the validation addendum out;
   the copy posted on the PR keeps it.

There is no cost or performance claim.

## Scope

In: the section lists and their help, the briefing prompt, `briefing
submit`'s check, `advisor ask --section`'s keys, the readers in the
advisor's case, the PR-body request's briefing line, the PR-body check,
the digest's brief and flag, the short-depth view, the docs that name any
of these, and the tests.

Out: the "for the docs" note (`FOR_DOCS_SECTIONS`) is unchanged, as the
brief says. No schema change: `briefings.brief` and `briefings.flagged`
keep their meaning ("the briefing in brief", "what it left for the
developer"), filled from the new sections.

## Plan

### 1. The sections

One list for both kinds of briefing, in this order, each with a key that
`advisor ask --section` takes. Help differs by kind where the brief says so
(a section entry carries `help`, and `docsHelp` where it differs):

| key | heading | code help | docs help, where it differs |
| --- | --- | --- | --- |
| `tldr` | `TL;DR` | the idea and the work done, in a few lines, before any detail; when Action Items holds something the developer must not miss, say so here | |
| `why` | `Why it exists` | as today | |
| `insight` | `The key insight` | as today | the one idea the docs turn on, as their reader needs it (new for docs) |
| `audience` | `If you …` (one section per audience) | how the change affects that reader: what they see and do now, not a tour of the files | what the docs now give that reader: where they start, and what they can now do |
| `actions` | `Action Items` | see below | see below |
| `validation` | `Addendum: validation (optional)` | terse: what was tested, by whom, at which commit; the reviewer's findings and how each was resolved; what remains unverified | terse: what the docs were checked against (pinned revisions, which claims, by whom); the reader trials; the text-only and skills checks, and each failed check the developer accepted |

**Audience sections.** Their headings start with "If you" ("If you run
leads across workspaces", "If you are new to Callboard"). The check
requires at least one `## If you …` heading. The audiences come from the
task's declared readers; for a task with none, the advisor names the
readers the change affects. The advisor's case gains a `## Readers`
section for every task (today only a docs task's case lists them, inside
`docs show`'s block): the readers from the `readers` table, or "None
declared: name the readers the change affects, one section each."

**Action Items.** The help names the kinds, each a bold line followed by
its items as a list, each item ending with a suggested action, as in the
reference briefing:

- **Review judgment calls**: decisions the author or reviewer made that the
  developer might have made differently, each with its alternative (accept
  or overrule).
- **Double-check risks**: what to check or watch after the merge.
- **Read for yourself**: passages or code worth the developer's own read,
  and why. For a docs task, the developer's own read is still the final
  judgment on whether the docs are clear and helpful.
- **Decide open questions**: what the advisor couldn't settle.
- **Review a mistake**: something the advisor found wrong.

The list is open: the advisor may add a kind a change calls for. A kind
with no items is left out; with no items at all, the section says "None."
Callboard does not parse the kinds; it reads the section whole (the digest)
and leaves the rest to the advisor (the PR-body check, below).

**Removed:** "What changed, as behavior", "Judgment calls", "Correctness
assurance", "Risks and what to watch", "Questions the advisor couldn't
settle", "What collaborators need to know", and the docs sections "What
the docs now say, and for whom", "What they were checked against", "The
reader trials", "The text-only and skills checks", and "What to read
yourself". Their content moves: behavior and "says" to the audience
sections; judgment calls, risks, open questions, and "what to read
yourself" to Action Items; assurance, "checked against", trials, and checks
to the addendum; collaborators is gone (the PR body's job).

### 2. What reads old briefings

The old sections stay in `src/core/advisor.ts` as `LEGACY_SECTIONS` (code
and docs, with their keys and titles), used only to read what was stored:

- `sectionOf(key)` stays the lookup for a section a briefing can be asked
  about now (new keys only), so `advisor ask --section` takes only `tldr,
  why, insight, audience, actions, validation`, in the command and at
  ingest. A new function, `sectionTitle(key)`, resolves any key, old or
  new, for what reads stored rows: `bySectionOf` (`advisor briefings`,
  `briefing show`, the console) and `advisorQuestionPrompt` (a question
  stored before the change and delivered after it). `bySectionOf` orders
  the new keys first, then the old.
- `sectionText(text, key)` takes old keys too, so the digest's fallbacks
  read old briefings.
- `postedText` still drops a "What collaborators need to know" section,
  found by its legacy title, so an old briefing posts as today. A new one
  has none, and posts whole, addendum included.
- `briefing show` and the console show the stored text as is; an old
  briefing has no addendum to hide at short depth.
- `missingSections` checks only the new structure: it serves `briefing
  submit` and ingest, which take only new briefings. An advisor that
  started before the upgrade with the old prompt is refused once, with the
  message listing the new sections in order, and rewrites.

`missingSections(text, kind)` keeps its `kind` argument (both kinds now
need the same headings), and `briefing submit --kind` stays: the prompt
passes it, it is still refused when it disagrees with the task, and it
picks nothing else now. The submit command's "neither kind" branch
(`src/cli.ts:2353-2357`) collapses into one check.

### 3. The PR-body request

`BriefingNote`'s `ready` case loses `collaborators`, and `noteOf`
(`src/advisor.ts:483`) stops reading the section. `briefingLines`
(`src/core/advisor.ts:536-544`) says, for a written briefing: "The advisor
briefed the developer on this change; they read it beside your body. Write
the body from your own work." The `none` line drops "without its
suggestions". An old briefing's collaborators section is never quoted.

### 4. The PR-body check

`checkPrompt`'s `[left out]` line (`src/core/advisor.ts:685`) becomes:
each judgment call the briefing lists under Action Items, or behavior
change, that the body leaves out. So the checking advisor has the list
wherever it runs (in a lane it reads the item from a file, not with
`advisor item`), the `pr-body:Q<n>` item (`src/advisor.ts:2516`) carries
the Action Items of the briefing the developer saw when they approved, in
its `extra` lines, after the author's draft, under "The briefing's Action
Items (B<n>), as you saw it when you approved:". An old briefing carries
its "Judgment calls" there instead.

**Which briefing** (round 1's finding). Not the latest written one: if B1
was written and B2 failed, the approval showed no briefing (the dialog
shows the task's latest briefing, `src/board.ts:693-701`), and a B2 written
while the check waits was never shown. The item takes an as-of time: the
`requested_at` of the question's check still waiting, if any, else now.
At that time, the briefing shown is the task's latest by round
(`created_at` at or before it, ordered as `latestBriefing`, the same cut
`keptHere` uses, `src/briefingpost.ts:41-51`), and its section is included
only if it was written by then (`status = 'written'` and `written_at` at or
before the as-of time). Otherwise the extra says "The approval showed no
briefing." Both the lane file (`item-K<n>.md`, written by `itemText` at
`src/advisor.ts:1104`) and a live `advisor item pr-body:Q<n>` go through
`itemText`, so both read the same selection. A consult on a `pr-body` item
with no check waiting reads as of now, which is what the dialog shows now.

### 5. Depth

`DEPTH_HELP` (`src/core/advisor.ts:122`):

- `short`: TL;DR and Action Items in full; every other section in a few
  lines. Write the addendum anyway: Callboard leaves it out of the
  developer's copy at this depth, and the copy on the PR keeps it.
- `normal` and `deep`: unchanged.

A new pure function, `shownText(text, depth, task)`, returns the developer's
copy: at `short`, the text with the addendum's body replaced by one line,
"Left out at short depth: `callboard briefing show <task> --full` shows it,
and the copy on the PR keeps it." The heading stays, so the developer sees
there is one. `showBriefing` uses it, and takes `full` for the new
`briefing show <task> --full`; the board's `BriefingView.text` uses it, so
the console's briefing pane and PR-body dialog follow with no page change.
`postedText` does not use it. `advisor item briefing:<task>` (the advisor's
own read) shows the whole text.

### 6. The digest

`briefOf` and `flagOf` (`src/core/digest.ts:38-48`), called at ingest and,
for a briefing written before the digest existed, at close and in the
digest (`src/advisor.ts:1585, 2402`, `src/digest.ts:84`):

- `briefOf`: a briefing with a TL;DR quotes it, every paragraph joined,
  cut on a word at 800 characters (the reference's TL;DR is about 560, and
  400 would cut its last sentence, which points at Action Items). Without
  one, the first paragraph of behavior (code) or "says" (docs) at 400, as
  today.
- `flagOf`: a briefing with Action Items returns that section, unless it
  says there are none; without one, its open questions, as today.
- `renderDigest`: under "Left for your judgment", a flag of more than one
  line is listed under its task with its lines indented, bold kind lines
  turned into "Kind:", instead of being joined into one line; a one-line
  flag stays on the task's line. `digestMarkdown` turns those indented
  lines into a nested list. `digestSummary` says "1 briefing left you
  action items" in place of "1 question a briefing left for you".

### 7. The prompt

`briefingSteps` and `briefingWork` (`src/core/advisor.ts:362-410`):

- The section list with each kind's help, the audience rule (where to find
  the readers in case.md), the Action Items kinds and the "suggested
  action" rule, and that the addendum is terse and optional for the reader.
- "Callboard posts ... all but its last section" becomes "posts the
  briefing ... whole".
- The docs paragraph ("your briefing tells them what the docs now say, how
  they were checked, and what to read themselves") follows the new
  sections.
- `advisor ask --section`'s key list follows.

### Tests first

Each written first and shown failing on `d4ab2fe`, then passing:

Unit (`test/advisor.test.ts`, `test/advisor-depth.test.ts`,
`test/digest.test.ts`):

1. `missingSections`: the reference briefing (from the brief) passes for
   both kinds; an old-structure briefing is refused, listing TL;DR, the
   audience section, Action Items, and the addendum; a briefing with no
   `## If you …` heading lists the audience section.
2. `ingestBriefing` refuses an old-structure briefing and stores a new one
   (`advisor-depth.test.ts`).
3. An old briefing stored directly in the database (as one written before
   the change would be): `showBriefing` shows it, its questions under old
   keys (`judgment`, `open`, `says`) count in `bySectionOf` and in
   `briefingEvidence`, and `advisorQuestionPrompt` names an old key's
   section.
4. `postedText` keeps a new briefing whole, addendum included; drops an
   old one's collaborators section (the existing test).
5. `briefingLines` and `convergedPrompt`: a written briefing's line quotes
   nothing; `noteOf` on an old stored briefing with a collaborators
   section quotes nothing.
6. The briefing prompt lists the new sections and keys, the Action Items
   kinds, the readers rule, the short-depth addendum rule, and says the
   briefing posts whole; a docs case gets the docs help; case.md has a
   Readers section, with the declared readers or the "none declared" line.
7. `checkPrompt` names Action Items. The `pr-body` item, for a check,
   carries the Action Items of the briefing shown as of the check's
   request, with distinct judgment calls in each briefing so the test
   tells them apart: B1 written, then B2 failed, gives "showed no
   briefing", not B1's; B1 written, check requested, then B2 written,
   gives B1's, not B2's; an old briefing gives its judgment calls. The
   same cases hold for the lane file (`item-K<n>.md`) and the live
   `advisor item pr-body:Q<n>`.
8. `shownText` at `short` replaces the addendum's body with the pointer;
   at `normal` and `deep`, and for an old briefing, the text is unchanged.
   `showBriefing` at short leaves it out, and with `full` keeps it.
9. `briefOf` quotes a new briefing's TL;DR (all of the reference's), an
   old one's behavior; `flagOf` returns Action Items, null for "None.",
   and an old one's open questions; `renderDigest` and `digestMarkdown`
   list a multi-line flag under its task.

CLI (`test/cli-publish-briefing.test.ts`, `test/cli-digest.test.ts`):

10. A new short-depth briefing posts with its addendum; an old one still
    posts without its collaborators section (existing).
11. `briefing show --full`, and a digest of a new briefing, end to end
    through the commands.

End-to-end: the fake advisors' briefings in `e2e-advisor`,
`e2e-advisor-pool`, `e2e-advisor-standby`, `e2e-agy`, `e2e-namespace`, and
`e2e-park` move to the new structure (they would be refused otherwise);
`e2e-advisor`'s PR-body assertion that the author's prompt quotes the
suggestion becomes an assertion that it quotes nothing.

The scope will need the full check (core advisor code reaches the engine's
paths); I run `callboard check --task callboard.177` before the revision I
consider ready.

### Docs

- `docs/design-m1.md`, "Which sections a briefing needs": one structure for
  both kinds, `--kind` kept for the mismatch check, the old sections read
  only from storage.
- `docs/guide/advisor.md` step 2 and `docs/guide/publication.md` step 1:
  the briefing posts whole (an older one without its input for the PR
  body); a sentence naming the sections; `short` depth and `--full`.
- The CLI help for `briefing show` and `pref set briefing.depth`.

### Judgment calls for the review

- **The addendum at short depth** is hidden from the developer's copy by
  Callboard, not left unwritten by the advisor. The brief asks both that
  `short` leaves it out and that the posted briefing keeps it; only the
  first reading satisfies both. The alternative, a collapsible block in
  the console, needs a page change for little gain over the pointer line.
- **`advisor ask --section` takes only new keys.** Old keys resolve only
  for stored rows. An advisor mid-briefing at the upgrade asks with an old
  key at most once and is told the new ones.
- **The digest's TL;DR cut** is 800 characters, not 400.
- **Readers in every case**, not only a docs task's: the brief's
  audiences come from the declared readers, and any task may have them.

## Evidence

Plan review round 1 (codex-reviewer, at `aeb48b2`): one finding, that the
check's Action Items must come from the briefing shown at approval, not
the latest written; section 4 and test 7 now say so. Round 2 was the
author's revision, and round 3 converged on the plan at `2be50d5`.

### The implementation, against the plan

- `src/core/advisor.ts`: `SECTIONS` is the one list, each with `help` and,
  where a docs task needs other words, `docsHelp`; `ACTION_KINDS` the
  Action Items kinds; `LEGACY_SECTIONS` the old sections, read only from
  storage. `DOCS_SECTIONS` is gone. `sectionsFor(kind)` resolves each
  section's help; `sectionOf` finds only the new keys; `sectionTitle`
  any key. `bySectionOf` lost its `kind` argument: the order no longer
  depends on it. `missingSections` treats any `## If you…` heading as the
  audience section; `sectionText(text, 'audience')` joins them all.
  `postedText` and the new `shownText` share `spanOf`. `readersLines`
  writes case.md's Readers section.
- `src/advisor.ts`: `noteOf` returns `{ kind: 'ready' }`; `showBriefing`
  takes `full`; case.md gets the Readers section; the `pr-body` item gets
  `shownCalls`, the selection the plan's section 4 describes. With no
  check waiting, its line says "as the developer sees it beside the body"
  rather than "when they approved", since nothing was approved yet.
- `src/cli.ts`: `briefing submit` makes one check (both kinds need the
  same headings), still refusing a `--kind` that disagrees with the task;
  `advisor ask --section` takes the new keys; `briefing show --full`.
- `src/board.ts`: `BriefingView.text` is `shownText`, so the console's
  briefing pane and PR-body dialog follow with no page change.
- `src/core/digest.ts`: `briefOf`, `flagOf`, and `flagLines` as planned;
  `TLDR_CHARS` is 800.
- `src/view.ts`: the PR-body item's line no longer says the posted
  briefing leaves out "its input for the PR body".

### Tests first

Each test below was written before its code and failed on `d4ab2fe`:
`test/advisor.test.ts` failed to load (no `ACTION_KINDS`); in
`test/advisor-depth.test.ts`, ingest refused the new structure ("the
briefing has no ## heading for What changed, as behavior, …") and the
item, `full`, and old-key cases failed on their assertions; in
`test/digest.test.ts`, the TL;DR, Action Items, and rendering cases; in
`test/cli-publish-briefing.test.ts`, `briefing show` still showed
`VALIDATION-NEW` at short depth; in `test/cli-digest.test.ts`, the
summary had no "1 briefing left action items for you". The six end-to-end
files' fake briefings moved to the new structure, since ingest now
refuses the old; `e2e-namespace`'s laned check now also asserts that the
item file carries the shown briefing's Action Items.

Correction (review round 4): `test/advisor.test.ts` failing to load on
`d4ab2fe` showed nothing about `briefing submit` itself, whose CLI test
lived in that file. It moved to `test/cli-briefing-submit.test.ts`, which
imports nothing the old code lacks, as two tests: one input each way. Run
on `d4ab2fe` (a detached worktree with only that file and
`test/briefing-fixtures.ts` added), both fail on their assertions: the old
structure is accepted ("an old code briefing, without --kind"), and the
new one is refused ("the briefing has no ## heading for: What changed, as
behavior; …"). Both pass on the revision.

### Review round 4

- A `#` line inside fenced code counted as a heading: a shell comment in
  the addendum's code block ended the addendum there, so short depth
  showed the rest of it, and one in Action Items cut that section short.
  `outline` now skips fenced lines for every heading read
  (`missingSections`, `sectionText`, `postedText`, `shownText`, and the
  "for the docs" note).
- The digest's Action Items gave a kind's line and its items the same
  indentation, so the console's Markdown put the next kind inside the
  previous item. Each kind is now an item of the task's (`- Kind:`), its
  items nested under it; the test reads the parsed tree.

### Review round 6

- A fence opened on a list bullet (`- ```sh`) was missed, and its
  indented closing fence then opened one, hiding every heading after it:
  an old briefing posted its "What collaborators need to know", and a new
  one's addendum went missing at submit. `outline` now opens a fence after
  indentation, list markers, or quote marks, and closes it on a fence line
  of the same character at any indentation. Tested on the old briefing's
  posting, on `briefing submit`, and with numbered, nested, tilde, and
  quoted fences.

### Review round 8

- With CRLF line ends, a line split on LF keeps its CR, so a bare closing
  fence never matched and the same headings went missing. `outline` reads
  each line without its CR; the text itself is left as it is. Tested with
  CRLF fixtures for the old briefing's posting and `briefing submit`.

## Outcome

Shipped in #151, which merges the branch `briefing-structure` (the plan,
2be50d5; the implementation, a975546; the review fixes 18db2da, 051b6df,
and 7f677bc; and this entry's close). Each decision criterion is tested:

1. `test/cli-briefing-submit.test.ts` (the command) and
   `test/advisor-depth.test.ts` (ingest): the new structure is taken, code
   and docs, with fenced code and CRLF line ends; the old one is refused,
   naming the sections it lacks.
2. `test/advisor.test.ts`, `test/advisor-depth.test.ts`, and
   `test/cli-publish-briefing.test.ts`: a stored old briefing shows, posts
   without "What collaborators need to know" (with fenced code and CRLF
   too), and counts its questions by old section keys.
3. `test/advisor-depth.test.ts`, `test/e2e-advisor.test.ts` (the PR-body
   request quotes nothing from the briefing), and `test/e2e-namespace.test.ts`
   (in a lane): the PR-body request says only whether the developer was
   briefed; the check reads the Action Items of the briefing shown at
   approval.
4. `test/digest.test.ts` and `test/cli-digest.test.ts`: TL;DR and nested
   Action Items for a new briefing, the old sections for an old one.
5. `test/advisor-depth.test.ts` and `test/cli-publish-briefing.test.ts`:
   at `short` depth `briefing show` leaves the addendum out, `--full`
   shows it, and the PR comment keeps it. The console's board calls the
   same `shownText`; no test reads the board at short depth.

- **Failing first (measured).** The `briefing submit` tests failed on
  d4ab2fe, taking the old structure and refusing the new one; each fence
  test failed on the commit before its fix (see Tests first and the review
  rounds above).
- **Review.** The plan converged at round 3 on 2be50d5. The implementation
  had findings at rounds 4, 6, and 8, each about headings that fenced code
  hid or forged, or the digest's nesting, and converged at round 10 on
  7f677bc.
- **Checks (measured).** `npm run check` passed on a clean tree at
  7f677bc: 1161 unit and CLI tests and 165 end-to-end tests, in 6m 10s.
- **Not measured.** No real advisor session has written a briefing in the
  new structure; the end-to-end tests use the fake advisor.

## Deferred or Reopen Items

None.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — the rule to keep an author report, an observed check,
  and an independent review apart held: the body states the full check at
  7f677bc as observed and names the one gap (no real advisor session)
  instead of claiming the structure works in use.

## Appendix: Skills Invoked

- `engineering-journal` — opened this entry.
- `superpowers:test-driven-development` — the tests-first order of the implementation.
- `pr-guide` (beta) — the body of #151.
