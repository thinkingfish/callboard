---
status: shipped
opened: 2026-12-30
updated: 2026-12-30
prs: [220]
---

# Let the advisor say little by default, and the PR text carry the rest

Callboard task `callboard.250`. Single-PR lifecycle: the branch
`short-briefing` merges it. The plan converged in review round 3 and is kept
below as reviewed; [As built](#as-built) says where the code differs.

## Goal

The developer reads one short text before approving a PR: the PR's own. The
advisor adds only what that text cannot: where it disagrees, and what the
change means beyond this PR. In the developer's words (2026-12-30): "just keep
briefing very short, unless there's disagreement, or there's a bigger picture
to be aware of. Otherwise, having the opportunity to talk to the advisor, but
very little to read by default, seems fine."

## Evidence

Measured in one workspace's database, 2026-12-22 to 2026-12-30.

| What | Number |
|---|---|
| Briefings written | 130; from due to written, mean 5.2 min, median 4.6 |
| From the briefing being due to the PR-text question, 57 PRs | mean 7.3 min, median 6.2 |
| From the briefing written to that question | median 0.6 min |
| Questions the developer answered within 6 min of being asked | 17 of 57 |
| Questions to the advisor answered, ever | 3; mean 0.8 min, longest 1.3 |

From the task's brief, for the same period: 68 briefings were written after
the approval, and the developer opened one.

Two things follow:

- The wait is nearly all the briefing. It is one condition in
  `ensureFollowUps` (`src/engine.ts`): no prompt while `briefingGate` says
  `wait`.
- If the text stops waiting, a briefing that lands after the approval will be
  common. The design has to treat it as a normal case.

## Decision criteria

Written before the work. Over the first ten tasks whose implementation
converges after the merge:

- From the briefing being due to the PR-text question: median under 2.5 min.
  A median over 4 min means that something else holds the question.
- From the convergence to that question, which the brief asks for: reported
  beside it, with no target, since it includes CI's run and any fix CI asks
  for. Before the change, over 57 tasks: median 6.7 min, mean 31.6.
- No PR has a briefing Callboard started after its text was approved.
- No briefing is over 250 words.
- Every disagreement was read, or is still in attention.

How many briefings had something to say is reported, with no target: a target
would teach the advisor to find something.

## Plan

### 1. The PR text

- It opens with `## TL;DR`, at most three sentences. When the developer must
  decide or check something, a `## To decide or check` section follows, one
  line per item. With nothing, the section is left out.
- **The rule goes in the prompt that asks for the text** (`convergedPrompt`)
  and in the prompt that asks for a revision (`prBodyAnswerPrompt`).
- **`callboard ask --kind pr-body` checks the TL;DR**: it is the first
  heading, there is one, it is not empty, and it has at most three sentences
  and 75 words. It counts as the briefing's TL;DR is counted today
  (`src/core/prose.ts`). The word limit stops one very long sentence, as in
  `2026-12-29-short-tldr.md`. It does not check the second section: only the
  author knows whether it is missing. A text the developer edits is not
  checked.

### 2. The briefing

- Two sections, each only when there is something in it: `## Where I disagree`
  and `## The bigger picture`. A disagreement covers the author, the reviewer,
  and a risk none of them names. Each item opens with the claim and then gives
  the evidence: a file and line, a round, a test.
- **Limit: 250 words in all**, and no other section or preamble. `briefing
  submit` refuses more. A longer case is made when the developer asks.
- With neither: `callboard briefing submit --task T --nothing`. Callboard
  writes the line itself: "The advisor read the change, its brief, and its
  review, and has nothing to add." So it cannot grow.
- The prompt says what does not belong: a summary, "wait for CI", "read this
  yourself", and what the PR text or the review already says.
- Docs tasks get the same two sections. `--kind`, `--depth`, the six sections,
  and the docs pair go. Stored briefings still show, post, and count.
- `case.md` gains the other open tasks of the same repository and workspace
  (ID, title, branch, state): the bigger picture needs them, and nothing gives
  them today. A stack's plan would be one more section there; it is not built
  here.

### 3. Side by side

- At the convergence, and after CI's pass where `check.full` is `ci`, one pass
  records the briefing as due and sends the author the prompt for the text.
- The advisor may still ask the author something. It reaches the author when
  its turn ends, also while the developer's question is open: advisor prompts
  are not held by an open question (`deliverPending`).
- **The look at the text.** When the question arrives, the session that has
  the briefing gets one more prompt: check this text against what you read.
  It answers with findings or none, in the form the check of an edited body
  uses (`[unsupported]`, `[overstated]`, `[left out]`). It is a row in
  `advisor_checks` with a new `purpose`, `look`, and it never holds the
  approval. A new question gets a new look. With no briefing (off, failed,
  called off) there is none. An edited body gets today's check, which
  replaces a look still waiting.
  A look that finds nothing is only recorded: the question stays open. The
  check of an edited body still sends the approval by itself when it finds
  nothing, so the two take different paths in `ingestChecked`.
- **The approval shows one advisor line**, in the console, `attention`, and
  `status`: on its way, nothing to add, what it says, or why there is none;
  then the same for the look. The briefing's box appears only when it says
  something.

**What the approval offers to post.** The approval names the briefing, so
posting never rests on comparing times: a form opened while the briefing was
on its way would otherwise post a disagreement it never showed.

- The console sends the ID of the briefing its form shows, as `--briefing B12`,
  and nothing when it shows none. The form names that comment beside Approve.
- In a terminal, the command that `attention` prints carries `--briefing B12`
  when there is one to post. An approval without it posts none, and says so.
- The ID is kept with the approval (`questions.briefing_id`). For an edited
  body it is kept with the check, when the developer asks for it
  (`advisor_checks.briefing_id`), and goes with the approval that check sends:
  what arrives while the check runs is not posted. This is today's cutoff,
  by ID.
- A briefing that arrives unseen stays here and never delays or refuses the
  approval. If it disagrees, it becomes the item below.
- Approvals from before the upgrade, whose date the database records, have no
  ID and keep today's rule (`keptHere`). A later one with no ID posts nothing.

**After the approval.** A disagreement, or a finding of the look, that the
developer has not read once the text is approved becomes an attention item,
`[advisor]`. It quotes the first claim and names the command that reads it.
Reading it, in the console or with `briefing show`, clears it.

- Each is read on its own: the briefing and each look keep their own read time,
  and a read records only what was on the screen (`briefing read T B12 K7`).
  So reading the briefing never clears a finding that comes later.
- It stays after the task closes: close keeps the text of an unread
  disagreement until it is read.
- Callboard's own close of a merged task waits for a briefing or look in
  progress, at most 30 minutes. `callboard close` does not wait, and says what
  it cut off.
- A bigger picture alone raises no item. It goes to the digest.
- A scheduled auto-merge does not wait either: the developer chose to merge
  without looking.

### 4. One briefing for a PR

- After the approval of the text, Callboard starts none.
- `callboard briefing ask <task>`, and a button in the console, asks for one on
  the latest converged round. If that round has one, it says so and points at
  `advisor consult`.
- Before the approval, a new converged round still gets one, which replaces the
  earlier (3 of 125 in the brief's table): an opinion on code that has changed
  would mislead at the approval. An earlier one not started yet is dropped.

### 5. No test suite

The guardrail "Running the tests in your checkout is fine" becomes: run no test
suite, type check, or check command; rely on the author's evidence and CI, and
say what is missing. As for a reviewer, a small experiment to show a suspected
fault is allowed, with only the files it needs.

### 6. Talking to the advisor

- `briefing:<task>` can be asked about at any time, with a briefing or not. The
  console's briefing pane shows the ask box from the start, where today it says
  to wait. The approval and the task's brief already have it.
- **What it has read when asked:** the brief, the diff, the review thread, the
  developer's answers on the task, and the workspace's memory. The session that
  wrote the briefing has them in context. A fresh one reads them first.
- **A fault this change would expose:** a fresh session reads the commit last
  briefed (`caseCommit`). With no briefing after the approval, that commit would
  be old. It will read the latest converged one, and a live session gets its
  case brought up to date, and is told so, before the question.
- **How long the first answer takes:** about a minute from a session that has
  the task (the three on record: 0.8 min on average). From a fresh session
  nothing is on record; it adds a start and the reading. I will measure it on
  one real question and put the number here.

## Settled questions

| Question | Answer |
|---|---|
| How does it judge a text it did not wait for? | The look, above. |
| The daily digest | "In brief" is the approved PR text's TL;DR. "Left for your judgment" is what the briefing says, if anything. |
| The PR comment | Only the briefing the approval names, so nothing the developer was not shown goes public. Nothing to add: no comment. Any other stays here. Findings of the look are never posted. |
| The advisor's memory | Unchanged: it proposes after the briefing, only what it learned. |
| Docs ideas | Kept, but after the briefing and only when there is one: `callboard briefing docs --task T --file F`. Silence means none. Today the note must be written before the briefing can be submitted. |
| `briefing.depth` | Removed, with the stored values. The `depth` column stays for old rows. |
| Solo tasks and reports | No briefing, as today; ask about `report:R<n>`. |
| A pair task with no commits, so no PR | One briefing, as today, beside the question whether to close it. |
| Plans under review | None, as today; ask about `brief:<task>`. |
| `briefing skip` | Stays, to call off one that is not wanted. Nothing waits for it. |

## Schema

`briefings` gains `disagrees`, `bigger`, `words`, and `asked_by`, and
`advisor_checks` gains `purpose`, `briefing_id`, and `read_at`, and `questions`
gains `briefing_id`. The first four outlive the text, which close deletes,
so the measurement can read them. One new schema fixture.

## Tests first

Each fails before its change; the output goes with the first submission of the
implementation.

- CLI and unit: the text's TL;DR check; the briefing's form, limit, and
  `--nothing`; the prompts; `briefing ask`; no briefing after an approval; the
  comment's rule, with a form opened before the briefing came and approved after
  it, and an edited body whose briefing comes during its check; a clean look
  that leaves the question open; a look's finding after the briefing was read;
  the digest; `consult` with no briefing and at the latest
  commit; the `[advisor]` item before and after a read and a close.
- End to end: the text is asked for while the briefing is still being written;
  the look reaches the same session; a disagreement after the approval reaches
  attention.
- The simulator's advisor uses the new form. New invariant: after an approval,
  no briefing starts that the developer did not ask for.

The change touches the engine and the schema, so its scope is a full check,
which CI runs. Here: the type check, the quick check, and
`e2e-advisor`, `e2e-advisor-pool`, `e2e-publish`, `e2e-docs`, `e2e-agy`, and
`e2e-console`.

The guide's pages change with it: `advisor.md`, `publication.md`,
`attention.md`, `first-pair.md`, and `review.md`, and so do `AGENTS.md` and
`docs/design-m1.md`.

## How to measure it

`callboard advisor briefings` will show, for each briefing, its words and
whether it disagreed, gave a bigger picture, or had nothing to add, and in its
summary the briefings for each PR. The time to the question, per task:

```sql
WITH conv AS (          -- each task's first converged round that is no plan's
  SELECT r.task_id, MIN(r.n) AS n
  FROM rounds r JOIN tasks t ON t.id = r.task_id
  JOIN initiatives i ON i.id = t.initiative_id
  LEFT JOIN verdict_overrides o ON o.task_id = r.task_id AND o.n = r.n
  WHERE i.client = :workspace AND COALESCE(o.verdict, r.verdict) = 'converged'
    AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.task_id = r.task_id
      AND s.commit_sha = r.commit_sha AND s.plan = 1 AND s.id = (
        SELECT MAX(id) FROM submissions
        WHERE task_id = r.task_id AND rounds_before < r.n))
    AND NOT EXISTS (SELECT 1 FROM questions x      -- no commits, so no PR text
      WHERE x.task_id = r.task_id AND x.kind = 'no-pr' AND x.round = r.n)
  GROUP BY r.task_id
), firsts AS (          -- the first ten since the merge, finished or not
  SELECT c.task_id, r.seen_at AS converged
  FROM conv c JOIN rounds r ON r.task_id = c.task_id AND r.n = c.n
  WHERE r.seen_at >= :merged ORDER BY r.seen_at LIMIT 10
), times AS (
  SELECT f.*,
    (SELECT MIN(created_at) FROM briefings
      WHERE task_id = f.task_id AND created_at >= f.converged) AS due,
    (SELECT MIN(created_at) FROM questions WHERE task_id = f.task_id
      AND kind = 'pr-body' AND created_at >= f.converged) AS asked
  FROM firsts f
)
SELECT task_id, converged,
  ROUND((julianday(asked) - julianday(converged)) * 1440, 1) AS from_convergence,
  ROUND((julianday(asked) - julianday(due)) * 1440, 1) AS from_due,
  CASE WHEN asked IS NULL THEN 'pending' ELSE '' END AS state
FROM times ORDER BY converged;
```

- It takes the first ten implementation convergences first, then looks for
  their questions, so a task with no question yet shows as `pending` instead
  of giving its place to a later one.
- `from_convergence` starts when Callboard saw the converged round
  (`rounds.seen_at`). `from_due` starts when the briefing was due, after CI's
  pass where CI runs the full check, and isolates this change.
- A convergence on a plan does not count, nor does one with no commits.

Run on the same workspace from 2026-12-22, with no limit of ten: 57 tasks, none
pending; `from_convergence` median 6.7 min and mean 31.6, `from_due` median 6.3
and mean 10.4. One task shows the difference: 213.2 min from its convergence
and 5.0 from its briefing.

## Risks

- A session writing a briefing when this lands has the old prompt. Its
  submission is refused with the new form named, as in `2026-12-29-short-tldr.md`.
- An advisor told to be brief may leave a real doubt out. The prompt says a
  doubt with evidence is a disagreement, whatever its size, and the evidence
  table shows how often each kind comes.
- The look costs one more turn for each text asked about.

## As built

The code follows the plan. What it adds or settles:

- **A look whose session is gone** goes to a fresh session with the same case,
  so freeing an advisor does not lose the check of the text.
- **A kept disagreement** is deleted a day after it is read, not at the read:
  the developer may want to open it twice.
- **The prompt for the text** can name the advisor although its launch fails
  later in the same pass. The author loses nothing: no step of theirs waits.
- **An approval in a terminal** may name any written briefing of the task that
  has something to say, not only the latest. `attention` prints the latest.
- **The digest labels what a briefing says** ("Where the advisor disagrees"),
  since "I" there would read as the digest's own.
- **Each unread disagreement is an item of its own.** Once a text is approved,
  a later briefing, written, failed, or called off, never hides an earlier
  disagreement: its item names it (`briefing show T B1`), the console's pane
  shows it beside the latest, and a close keeps it. The review of the
  implementation found that the first version lost one there (round 4).
  Asked beside it, the advisor gets all it said on the task, read or not
  (round 6), as the developer reads the advice first and then asks.
- **New files:** `src/core/sections.ts` (a text's `##` sections) and
  `src/core/prtext.ts` (the rule on how a PR text opens).

### Failing first

| Tests | Before the change |
|---|---|
| `cli-briefing-submit`, `cli-pr-text` | 7 of 8 fail; the eighth is a text the old code took too |
| `cli-briefing`, the 12 cases written first | all fail |
| `console-page`, the advisor's part | 8 fail |
| `board`, the `[advisor]` item's command | 1 fails |

### What the simulator found

The new invariant says that no briefing starts after an approval unless the
developer asked for it. With the old behavior put back where the engine
follows an open PR, 19 of 100 seeded runs fail, as in "B2 on demo.1 was queued
… after Q1 approved the PR's text, and nobody asked for it". With the change,
none of 40 seeds with drafts on fails, nor any seed in `npm test`.

The same rule has a second guard, for an approved text whose PR is not open
yet, as while GitHub fails. The simulator does not catch its removal, and at
first no test did. A case in `cli-briefing` now does: with the guard out, the
later round gets a second briefing.

### The first answer

A fresh Claude session, with no context, read a merged change of 37 files
(`bde7fcd`) and its journal entry, and answered a question about it with
sources in 27 s. This is one run without Callboard: it leaves out the watcher's
pass, the terminal session's start, and a lane's, and the harness may differ
from a workspace's own advisor. With the 0.8 min from a session that has the
task, I expect the first answer within one to two minutes, and the consults'
recorded times will show it.

## Outcome

Built, and waiting for its measurement: the first ten tasks after the merge,
by the query under [How to measure it](#how-to-measure-it), against the
[decision criteria](#decision-criteria). Until `check.full` is `ci` in a
repository, `from_convergence` there includes no CI.

## Appendix: Skills Invoked

- `engineering-journal`: opened this entry.
- `review-exchange`: answered the review's rounds.
- `superpowers:test-driven-development`: ordered the implementation, tests
  first.
