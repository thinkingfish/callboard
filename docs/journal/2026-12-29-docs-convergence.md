---
status: shipped
opened: 2026-12-29
updated: 2026-12-30
prs: [209]
---

# Fewer review rounds for docs, and a journal close without a review

Callboard task `callboard.240`. Single-PR lifecycle: the branch
`docs-convergence` merges it. The plan was reviewed before any code; what was
built, and where it differs, is under [Outcome](#outcome).

## Goal

1. A docs review ends when nothing stops or misleads a reader, not when a
   fresh reader stops finding places to guess.
2. The commit that closes a journal entry with its PR number gets a check by
   Callboard in place of a review.

The developer agreed to both on 2026-12-29, and the brief lists the terms.
They added one the same day: a merge need not wait for CI on such a commit
when CI passed just before it, as [Merging before CI
ends](#merging-before-ci-ends) says.
This plan settles how.

## Decision Criteria

Written before the implementation.

- The finding that callboard.210's guide blocked recovery once a new tmux
  server had started still blocks under the new wording, and the reader
  trial that found it still runs. Refuted by either failing.
- No commit is pushed unless a reviewer converged on it, or Callboard's
  check accepted it as the one commit after a commit that stands. Refuted by
  any other push, in the tests or in the simulator.
- Everything the check does not recognize goes to a normal review. Refuted
  by an accepted commit that changes anything else.
- A journal close that passes starts no reviewer turn and no second
  briefing. Refuted by a `re-review` handoff or a `briefings` row for it.
- The `Check` line lets a merge go ahead before CI ends on the final commit
  only when all four conditions under [Merging before CI
  ends](#merging-before-ci-ends) hold. Refuted by a line that does so with
  one missing.
- Whether docs tasks then take fewer rounds is not measured here. It needs
  finished tasks: compare reviewer rounds per docs task with the brief's 5.4.

## Evidence

### What the two threads show

The brief calls callboard.210's finding "round 9". It is round 17 in the
thread, the reviewer's ninth round (reviewer rounds are the odd ones up to
19). I sorted the findings by the rule in Part 1 below, reading the rounds in
`.git/review-feedback/threads/`.

callboard.81, `follow-docs-request`, from round 13:

| Round | Finding | By the new rule | Why |
| --- | --- | --- | --- |
| 13 | X1: the editor is sent to a brief its prompt lacks | blocks | false for that reader, whose goal was only partly reached |
| 13 | X2: "holds convergence" against "once the editor converges" | blocks | the docs contradict themselves |
| 13 | X3: which directory `DIR` is | note | guessed right |
| 13 | X4: the recorded check failed | blocks | the check rule, unchanged; withdrawn in round 15 |
| 15 | Y1: `DIR` on Claude's default profile | blocks | the reader could not tell, and the round does not say the guess was right |
| 15 | Y2: two sentences for a case no active session meets | note | wording |
| 15 | Y3: whether `[docs-scope]` holds the PR | note | guessed right |
| 17 | Z1, Z2, Z3 | notes | each guessed right |
| 19 | AA1, AA2 | notes | AA1 guessed right; AA2 has a working fallback |
| 22 | BB1: `reviewer` against `editor` | note | wording; found by reading, after a merge of main |

Round 17 would have converged, where round 21 did. The findings of rounds 19
and 22 would not have sent the docs back.

callboard.210, `tmux-recovery`, whose steps recover sessions and end
processes, so the strict rule covers most of it:

| Round | Finding | By the new rule | Why |
| --- | --- | --- | --- |
| 13 | 1: the checks before a `kill` cannot be followed | blocks | a wrong action, in a strict step |
| 15 | 1: nothing to do when `kill` is ignored | blocks | the reader stopped |
| 15 | 2: no way to tell that the search is complete | blocks | risks two agents in one worktree |
| 17 | 1: a new server at the old path blocks every later recovery | **blocks** | the lead's trial stopped |
| 17 | 2: an empty search gives no point to resume | blocks | the developer's trial stopped |

Rounds 3 to 11 each also hold at least one blocking finding: a wrong claim, a
possible second delivery, or a trial that stopped. So this task would have
taken as many rounds. The trial behind round 17's finding would still run: the
section's steps had changed in substance since round 15, and round 15 had
sent both goals back.

### What closing commits change

I read the commits in this clone, on any ref, that only modify files under
`docs/journal/` and add a PR number. Of 67 distinct ones, 41 change only
`status`, `updated`, and `prs`, and 26 also change text. The recent practice
is the second kind. All five found since 2026-12-04 add text, four of them an
Outcome or test figures. Those four also add `beta_skills: [pr-guide]` and
feedback on that skill, which first runs after convergence. So the check alone would rarely
apply: the instructions must move the text before convergence, and say what
becomes of feedback on `pr-guide`.

## Part 1: what blocks a docs review

### The rule

The charter's Editor paragraph (`DOCS_CHARTER`, `src/core/docs.ts`) becomes:

> Editor. Give the exact replacement text wherever a rewrite is the fix, and
> check that text against the source yourself. The editor does not commit.
>
> Findings block; notes do not. A finding is one of these: a reader did not
> reach a goal; a reader did something wrong or risky, or would have; the
> docs say something false, or contradict themselves; a check or a required
> skill failed. Where a wrong guess can lose work, as in recovery, deletion,
> ending a process, or a forced push, every guess is a finding, right or
> not. A guess you cannot show to be right against the source is a finding
> too. Everything else is a note: a guess that was right, or wording that
> could be better. List findings under "## Findings" and notes under
> "## Notes", and for each finding name which of these it is. A round with
> notes and no findings converges.
>
> A note must be safe to take or leave by itself. It keeps the steps, their
> order, their conditions, and every claim as they are; a rewrite that
> changes one is a finding. Put edits that depend on each other, such as a
> heading and the links to it, in one note: the author takes all of a note or
> none of it.
>
> Reader trials. In your first round, run one for each stated reader goal, at
> most three per round: give a fresh subagent only the docs and that one goal
> (no repository, no session, no thread), and have it try to reach the goal;
> for a tutorial, it runs the steps in a sandbox. Report whether the reader
> reached the goal, and each guess with whether it was right. In a later
> round, run a trial only for a goal no trial has covered yet, one whose last
> trial failed, or one whose section changed in substance since: its steps,
> their order, their conditions, or what it claims. Check every other fix by
> reading it against the source. Before you converge, every goal needs a
> trial it passed on text that has not changed in substance since. Say which
> trial covers each goal.

The author's part, a new paragraph in the same charter:

> Author. Answer each finding. A note is yours to take or leave: say in one
> line which you took.

### Taking notes without another round

- **With findings.** The author takes notes in the commit that answers the
  findings, and the next round checks both.
- **In a converged round.** The author may take notes that carry exact text,
  in one commit, before asking for approval of the PR body. Callboard checks
  the commit, and the convergence then carries over to it, by the same record
  as Part 2. No reviewer runs, since the editor wrote and checked every word,
  and each note is safe by itself. CI runs on it like on any push.

An editor writes such a note so that Callboard can read it. Each `old` block
names its file, and a note may hold several pairs:

````markdown
### N1. Name the round in the heading and its link

```old docs/guide/review.md
## Read the round
```

```new
## Read round 3
```

```old docs/guide/README.md
[Read the round](review.md#read-the-round)
```

```new
[Read round 3](review.md#read-round-3)
```
````

Callboard accepts the commit when all of these hold:

1. The task is a docs task, its review has converged with no round signed
   since, and this round has not carried a commit of notes or a journal close
   already.
2. The commit is the branch's tip, and its only parent is the converged
   commit. The submission has no `--plan`, `--rebase-of`, or `--note`.
3. It only modifies regular files, each with its mode unchanged, read as in
   Part 2 with `git diff-tree -r -z --raw --no-renames`. So a changed
   executable bit fails even where the text matches.
4. Each file is named by a note, is documentation by the behavior-change
   check's rule, and is not under `docs/journal/`. An entry changes only by a
   review or by Part 2's close.
5. In the converged files, the `old` text of every note taken occurs exactly
   once, and no two of them overlap.
6. The new files equal the converged ones, byte for byte, with some of the
   notes applied, each in all its pairs or in none.

A git failure or an unreadable file counts as a refusal. So do a note without
that form, a note adapted by the author, half a note, and a change to a
source file's comment: each goes to review.

The alternative is to leave a converged round's notes undone unless some
later commit gets a review anyway. It needs no code, but the improvements are
lost or cost the round the developer wants to save. This piece is a commit of
its own, after Part 2's, so it can be dropped without touching the rest.

### Where the rule is repeated

- `src/core/docs.ts`: the charter, as above.
- `src/core/prompts.ts`: on a docs task, `reviewerSteps` says that notes do
  not block and where they go; `findingsPrompt` says a note may be left; the
  PR-body prompt says how to take a converged round's notes.
- `src/core/advisor.ts`: the docs help for "Double-check risks" names a goal
  whose reader did not reach it, and one with no trial since its section
  changed. It says a note left out is not an action item. The case's
  description of `thread.md` says trials are in some rounds, not each.
- `docs/design-m1.md`, "Docs tasks": the charter bullet.
- `docs/guide/writer.md`: under "If you are the author or editor", and in
  the steps where the developer reads the outcome. `docs/guide/review.md`,
  step 2, says any finding blocks, which stays true; it gains the docs notes.

Nothing in Callboard assumes a trial in each converged round. No code reads
trials: the only mentions outside the charter are the advisor's texts above,
a comment in `src/advisor.ts`'s case file, and the title of a section kept
for old briefings. A test pins the converse: a converged docs round that has
no trial in its text converges the task.

## Part 2: the journal's close

### What Callboard records

`submissions` gains four nullable columns:

| Column | Holds |
| --- | --- |
| `carry` | `journal` or `notes` when Callboard's check accepted the commit; null otherwise |
| `carry_round` | the converged round whose verdict carries over |
| `carry_from` | the commit that stood before it, the submission's parent |
| `carry_note` | what the check saw: the files, or, when it refused, why |

The reviewer's round is never copied or restamped. In the core, `converged`
gains two fields beside `round`: `commit`, the commit the convergence stands
on now, and `carried`, the accepted submissions behind it. With none, `commit`
is the round's own. `predict` honors a carry only while the round it names is
the last one, still an accepted convergence, and the chain of parents starts
at that round's commit. Otherwise the submission is an ordinary one and goes
to review. `TaskSnapshot.converged` takes the same shape.

A carried submission is not part of an exchange. It leaves the submissions
handed to the round cap, the catch-up rule, and the docs skills check, so a
close raises no `[skills]` item and does not reopen the review.

These readers move from the round's commit to `converged.commit`: the publish
pass, the follow-ups (private names, checks, conflicts, journal state), the
PR-body question, the no-PR decision, the merge wait, a scheduled run's
merge, and `ack` and `close`. The advisor's briefing keeps the round's commit:
it is keyed by round, so a carried commit starts no second one, and it posts
once the PR's head contains its commit, as today. The private-name follow-up's
key names the commit when it is a carried one, so a name in the closing
commit's message is told even if the round had one before.

How each view tells the two apart:

- `status`, Stage: `review converged at round 3 (commit 1a2b3c4d5e); the
  journal close 6f7a8b9c0d was checked by Callboard, not by a reviewer`.
- `status`, Next, and the `[converged]` item: the same distinction in their
  own sentence.
- `callboard log`: a `convergence-carried` event with the round, both
  commits, and the files; `convergence-not-carried` with the reason when a
  commit that touches only the journal, or only noted files, goes to review.
- The console's task view: the submission's row says `S14 closed the journal
  at 6f7a8b9c0d; checked by Callboard, round 3's convergence carries over`.
- The `Check` line judges the PR's head as it does today. A local run on the
  parent does not count for the closing commit. The one addition is the
  exception under [Merging before CI ends](#merging-before-ci-ends).

### What the check accepts

`src/carry.ts` reads git; `src/core/carry.ts` compares text and is pure.
Callboard runs the check once, when it takes in the submission. All of these
must hold:

1. The task's review has converged (not on a plan, not held by a docs check)
   and no round was signed since. An open question to the developer does not
   matter.
2. The task's PR is recorded and open, and its text is approved: the state in
   which Callboard asks for the close.
3. The submission has no `--plan`, no `--rebase-of`, and no `--note`. A note
   asks a reviewer something, so it is the author's way to ask for a review.
4. The commit is the branch's tip. Its only parent is the commit that stands,
   read with replacement refs off. So a merge or a second commit fails.
5. This round has not carried a journal close already.
6. `git diff-tree -r -z --raw --no-renames` against the parent lists only
   modified regular files with the same mode. A rename shows as a deletion
   and an addition, and fails.
7. Each file is a journal entry the branch had already added or changed at
   the parent, as `journalState` reads it. `README.md` never is.
8. In each file, compared as bytes, everything outside the frontmatter is
   identical. In the frontmatter only `status`, `updated`, and `prs` lines
   differ, each key at most once; `updated` and `prs` may be added.
9. `status` goes from `open` to `shipped` or `no-go`, or stays closed as it
   was. `updated` is a real date, not before the old one. `prs` is a
   one-line list holding the old numbers and this PR's, and nothing else.
   Only a trailing comment may be dropped.
10. After the commit, every entry the branch added or changed is closed with
    this PR's number. The entries are listed with `-z` at the parent and at
    the commit, and the two lists are the same. An entry that cannot be read
    refuses the commit.

The last condition needs a fix first. `journalState` and `branchEntries`
(`src/followup.ts`) split `git diff --name-only` by line, and git quotes a
path such as `docs/journal/é.md`. The quoted name ends in `"`, not `.md`, so
the entry is dropped: a branch with that entry open and another one closed
reads as closed. The reviewer found this, and I reproduced it. A scheduled
auto-merge relies on the same answer. Both functions move to `-z`, with the
failing test first.

Any git failure, unreadable file, or exception counts as a refusal. The
submission is recorded before the check's result, so a crash between the two
leaves an ordinary submission. The commit's message is not reviewed. The
private-name check still reads it before the push.

### When things moved

- **The target branch moved, with no conflict.** The check compares the
  commit with its parent only, so nothing changes. CI tests the PR merged
  with its base.
- **The target branch moved, with a conflict.** The merge commit gets a
  normal review, as now. A close made on top of it before that review
  converges is not a child of a converged commit, so it is reviewed with it.
  A close made after is carried.
- **A result changed after convergence.** New text is a normal review. The
  entry reports what was known when the review converged. CI's result, or the
  reviewer's last run, is not copied into it: the PR and the thread hold
  them. If a later figure matters to the record, the author commits it with
  the close, and that one commit is reviewed.
- **The PR was replaced.** The new number needs a second close for the same
  round, which is reviewed.

### Merging before CI ends

CI still runs on the final commit. The merge need not wait for it when all of
these hold:

1. CI passed in full on an earlier commit of the PR: its run ended in
   success, and every job named the same head and base.
2. That commit is an ancestor of the PR's head, and the two differ only in
   files under `docs/journal/`.
3. The base that run merged with is the target's tip, as last polled. Whoever
   merges confirms it again with the command the line gives.
4. The latest check recorded for the PR's head, quick or full, passed on a
   clean tree and in full.

If the target moved, the merge waits for a test against its new tip: CI, or a
local check of the merge. If CI has failed on the final commit, or ended
there in anything but success, the exception does not apply. Nor does it when
git or the record cannot be read.

- **The earlier pass is kept.** Each poll replaces the jobs of the head it
  read (`prs.ci_json`), so today a push loses the pass before it. A new
  column, `prs.ci_passed_json`, keeps the last full pass: head, base, and
  run.
- **The line.** `src/core/ci.ts` holds the rule and `src/scope.ts` gathers
  its facts. When it holds, the line names both commits and the run, and
  gives the commands that confirm the head and the target's tip. When only
  some of it holds, the line says what is missing.
- **The quick check.** In the closing turn the author runs `callboard check
  --task <task> --quick` on the commit, then submits it. The carry does not
  depend on that run. Without it the merge waits for CI.
- **A run cut short.** A push cancels the PR's CI run in progress
  (`cancel-in-progress` in `check.yml`). A close pushed before CI passed on
  the converged commit leaves no earlier pass, so the merge waits for CI.
- **Notes.** A commit that takes the editor's notes never changes the journal,
  so it always waits for CI.
- **Scheduled auto-merge is not included.** `mergeStand` keeps waiting for CI
  on the final commit, since nobody is there to confirm the target's tip. The
  lead confirmed this.

### Text before convergence

- The author's briefing says to finish the entry's text, with its results and
  the branch that merges it, before submitting the revision expected to
  converge, and to leave `status: open` and `prs: []`.
- The reviewer's steps, in a repository with a journal and not for a plan,
  say that an entry whose text is unfinished is a finding.
- The close prompt asks for the three fields only, the quick check, and a
  submission with no note. It says what follows: Callboard checks the commit and pushes it, and any other
  change is reviewed.
- **Skill feedback.** The roster and the feedback cover the effort up to
  convergence. A beta skill first used after it, which here is `pr-guide`, is
  not added at the close. Concrete friction with it goes to `callboard idea
  propose`. This drops the routine confirmations that most entries now carry
  for `pr-guide`. It follows from the developer's second point, which leaves
  no room for text in the close, and I will name it in the PR body so that
  they can object. `AGENTS.md` and `docs/journal/README.md` state it as this
  repository's convention, which overrides the skill's.

### The author's turn stays

I recommend that the author still writes the three fields.

- Callboard would have to commit to a branch that is checked out in the
  author's worktree. Moving the ref under it leaves that worktree's index
  behind, and the author's next commit would undo the close. Committing
  inside the worktree can catch the author's uncommitted work.
- Whether the work is `shipped` or `no-go` is the author's to say.
- The check is needed in either case, and the reviewer's turn is the larger
  part: a full reread, a check run, and a wait for both.

If usage later shows the author's turn matters, Callboard can write the
fields and run the same check. That is out of scope here.

### Where the text says a close is reviewed

- `src/core/prompts.ts`: the author's briefing (`PR_BODY`), the `journal`
  stage of `convergedPrompt`, the "Leave the journal entry open" sentence,
  and the approval's answer.
- Comments: `ensureFollowUps` in `src/engine.ts`, `mergeStand` in
  `src/schedule.ts`, `src/briefingpost.ts`, and `phaseTimeline` in
  `src/core/usage.ts`.
- `AGENTS.md`: "Review exchange" (a carried commit needs the quick check
  and no reviewer, and when a merge need not wait for CI), "Engineering journal", and "Layout" for the new files.
- `docs/journal/README.md`: when `prs` is filled, and by which commit.
- `docs/design-m1.md`: "After convergence" (step 2, and the paragraph on the
  journal step), and the schedules' `auto-merge` bullet.
- `docs/guide/checks.md`, steps 4 and 5, and the comment in
  `.github/workflows/check.yml`: merging before CI ends.
- `docs/guide/review.md`, `docs/guide/publication.md`, and
  `docs/guide/schedules.md` (the passage "If auto-merge waits"): the close,
  and how to tell a carried convergence from a reviewer's.

## Tests

Each is written first and shown failing.

- `test/docs.test.ts`: the charter names what blocks, the strict steps, when
  a trial runs, and that a note is safe by itself. It no longer makes every guess a finding.
- `test/followup.test.ts` and `test/journal-wording.test.ts`:
  `journalState` with an entry whose name git quotes, the prompts, and none of the journal's wording in a repository without one.
- `test/carry.test.ts`, new, on real git repositories: one accepted close,
  then one refusal for each numbered condition above, including CRLF, a
  duplicate key, a wrong PR number, a changed mode, a rename, a merge, a
  second commit, git failing, and a branch whose other entry, `é.md`, is
  still open. For notes: some of them applied; then a refusal for an adapted
  text, half of a note with two pairs, an `old` text that occurs twice, an
  exact replacement in a journal entry, a matching text with the executable
  bit changed, a merge, and git failing.
- `test/predict.test.ts`: a carry on the last converged round stands; one on
  another round, or with a broken chain, goes to review; the round cap and
  the catch-up rule are as if the carried submission were not there.
- `test/ci.test.ts` and `test/scope.test.ts`: the `Check` line when all four
  conditions hold, then with each one missing, with CI failed or cancelled on
  the final commit, and with the target moved. A poll of a new head keeps the
  earlier pass.
- `test/cli-schedule.test.ts`: auto-merge still waits for CI in that state.
- `test/cli-carry.test.ts`, new: `status`, `log`, attention, and the
  console's rows for a carried and for a refused close.
- `test/e2e-followup.test.ts`: the close is pushed with no second review and
  no second briefing. A second case adds a line of text and gets a review.
- The simulator: an author that closes with and without extra text, and the
  publishing invariant recomputed from git: a pushed commit was converged on,
  or is the one permitted child.
- `test/fixtures/schemas/`: a fixture for the new schema.

The engine and the schema change, so the implementation needs the full check.

## Order of commits

1. Part 1: the rule, its prompts, and its docs.
2. Part 2: the record, the check, the prompts, and the docs.
3. Part 2's merge before CI ends.
4. Part 1's notes in a converged round, on Part 2's record.

## Outcome

Built as planned, in the four commits above, and merged by the branch
`docs-convergence`.

- **callboard.210's finding.** The charter keeps it blocking: every guess in
  recovery is a finding, and the first round still tries every goal.
  `test/docs.test.ts` holds the wording. Whether an editor applies it so is
  for the next docs tasks to show.
- **Pushes.** The simulator closes an entry with and without extra text and
  judges each accepted commit from git. 24 random seeds found no wrong push.
  With `closeProblem` broken on purpose, it failed with "S2 kept round 1's
  convergence with no review, but it changes more of the entry than its
  status and prs".
- **Refusals.** `test/carry.test.ts` has one refusal for each condition, for
  both kinds of commit, and `test/cli-carry.test.ts` follows each kind through
  to the push.
- **No second briefing or reviewer turn.** `test/cli-carry.test.ts` counts
  both.
- **Merging before CI ends.** `test/ci.test.ts` holds the line with all four
  conditions and with each one missing, and `test/cli-ci.test.ts` reads it
  from polls of a real repository.

Differences from the plan:

- The second case planned for `test/e2e-followup.test.ts`, a close with a
  line of text added, is in `test/cli-carry.test.ts` instead, which needs no
  session.
- `test/scope.test.ts` gained nothing: the facts `src/scope.ts` gathers are
  tested through `status` in `test/cli-ci.test.ts`.
- With an earlier pass that only lacks the base or the head's own check, the
  `Check` line says which. When more than the journal changed since, it says
  nothing of the earlier pass, as before.

- Main gained a rule while this was built (#202): docs added after a passing
  full check need only the quick check of a docs change. A journal close is
  such a commit, so its own check takes under a minute. When that check is
  what the merge waits for, the `Check` line names the quick command if an
  earlier full check allows it, and the full one if not.

- The prompt for the close asks for the quick check only where one can run on
  it. Where CI alone ran the full check, nothing recorded lets the close
  build on it, and the merge waits for CI.
- Review found that a local replacement ref could make a changed file look
  unchanged to parts of the checks. The carry, the fork point, the private-name
  scan, and the `Check` line's journal comparison now read the commits a
  push sends, without replacement refs or grafts (`exactGit` in
  `src/spawn.ts`).

- Main divided CI into six parts (#206). A run missing one is no full pass
  either (`fullPass` in `src/core/ci.ts`), so no journal close rests on it.

Not known yet: whether docs tasks take fewer rounds.

### Commands

- `node --test test/carry.test.ts test/cli-carry.test.ts test/predict.test.ts`
- `npm test -- test/ci.test.ts test/cli-ci.test.ts test/cli-schedule.test.ts`
- `npm run sim -- --seeds 24 --from 200 --journal --jobs 6`
- `CALLBOARD_SIM_BOUND=6 node --test test/sim-predict.test.ts`: 2,221,862
  sequences pass. `npm run sim:core`, whose bound is 7, ran out of Node's
  4 GB heap here. At bound 6 the base commit uses the same memory (780 MB
  against 785 MB); bound 7 was not run on it.

## Appendix: Skills Invoked

- `engineering-journal`: this entry.
- `technical-prose`: the entry's wording.
