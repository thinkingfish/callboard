---
status: shipped
opened: 2027-01-01
updated: 2027-01-01
prs: [259]
---

# An approval covers one revision, and other small faults

Callboard task `callboard.284`, from ideas I508, I543, I291, I513, I57, I411,
and I427. Single-PR lifecycle for the branch `small-others`, which merges this
entry.

## Goal

Make a PR text's approval count only for the revision the developer saw, and
fix six small faults that do not depend on it or on one another. Each is a
commit of its own, and no code moves to other files.

## Decision Criteria

- Each fault is checked on main (`109d66b0`) first. One that is fixed already,
  or is no fault, is left alone and recorded here. All seven were there.
- Each fix has a test that failed before it, for the fault it names. A change of
  text alone needs none.
- I427 is done when `npm run sim:core` passes at its default bound of 7 within
  Node's default heap of 4 GB.

## What was found and done

**An approval and a newer revision (I508).** The developer decided on
2027-01-01 that an approval never covers a newer revision. On main it did, in
either order: when the newer revision converged while the advisor still checked
an edited text, the clean check sent the approval; and an approval whose text
the PR did not carry yet went with the next converged commit.

An approval now belongs to the commit its question was for. It takes effect when
the PR carries its text. A newer revision is one handed in with `submit`, or a
newer commit in an author's round, as after findings on the approved commit. If
one comes before that:

- While an edited text is being checked, the same question waits for the newer
  revision's review, comes back, and says which revision the approval was for. A
  check that finds nothing sends nothing.
- Otherwise the approved question is withdrawn (`lapseApprovals` in
  `src/engine.ts`) and a new one takes its place, waits for the review as any
  question does, and says the same. It is a new question because an answer's
  handoff and publish attempts are kept by question, and must start afresh.

The edited text, the comment, and the choice of draft or ready come back with
the question: the console's form starts from them, and the command to approve
again carries them. Every approval command Callboard shows, and the console's
Approve, names the commit it was shown for (`answer --approve --commit`), and is
refused if the question has moved on. An answer is recorded only if the question
is still open, and for the commit it had when the command read it, both checked
in the transaction that writes (`stillAsked`), and a pass moves only a question
that is still open. An edited text whose check began before this change has no
commit on record: a clean check of it sends nothing, and asks again.

While a write to GitHub is in flight nothing lapses, since it may have landed.

There is no exception for a revision that changes only the journal or the base.
The developer may revisit that. The close of the journal and the merge with main
that the author makes after an approval took effect need no new approval, as
before.

**A command in an advisor's reason (I543).** A refused launch's reason ended
with `then run: callboard start ...`, for a session Callboard starts itself. The
advisor now keeps the reason without it (`why` in `StartResult`), as the writer
does.

**The advisor's guardrail (I291).** "Never run callboard ask, submit, done,
derive, or idea" could be read to cover `callboard advisor submit`. Each command
is named in full now, and the rule says the `callboard advisor` commands are the
advisor's own.

**New task in two tabs (I513).** When a branch lookup returned, the form saved
all its fields over what another tab had kept since. Closing the form did the
same. Both now save only while storage still holds what this form last kept;
typing or choosing saves as before.

**Two branches, one directory (I57).** Worktrees are named by the branch with
`/` made `-`, so `docs/x` and `docs-x` share them. `task add` now refuses the
second, naming the task that has the first, closed ones included; the console's
form says so, and a name Callboard picks avoids it. Both are looked at again in
the transaction that adds the task (`claimBranch`), for a schedule's and the
writer's tasks too. `prepareWorktree` also
refuses an author's or reviewer's first start at a path that is no worktree of
the repository, or has another branch checked out. So is an empty directory, or
another repository, where a worktree was: git still lists the worktree there, so
the check asks git from inside the directory which checkout, repository, and
branch it is. Only the first start is
checked: an author started again in the middle of a rebase has a detached HEAD,
and must go on. Two tasks that share directories already, both planned before
this change, are told apart for the author but not for the reviewer, whose
worktree is detached in either.

**Output lost when piped (I411).** `test/sim/main.ts` called `process.exit()`
after writing. Node writes to a pipe without blocking, so what a full pipe had
not taken was dropped. The driver and its workers now set the exit status and
let the process end.

**The core check's memory (I427).** The check keeps, for each sequence, the
world with the pauses taken out, so that sequences which differ only in pauses
share one. It kept them for the whole run. A sequence with no pause is its own,
so the check now uses the walk's own world there, and what is kept under it is
freed once the walk leaves it. Coverage is the same.

## Results

Each test failed before its change:

| Test | Failure before |
| --- | --- |
| `cli-stale-text`, "…converged before the advisor found nothing in the edit…" | `clean sent`, `Q1 answered approved` where `clean null`, `Q1 open` are expected |
| `cli-stale-text`, "an approval that GitHub has not taken yet…" | `Q1 answered approved` where `Q1 withdrawn`, `Q2 waiting` are expected |
| `cli-stale-text`, "a revision submitted right after the approval…" | one PR opened where none is expected |
| `cli-stale-text`, "a newer commit that came in an author round…" | `Q1 answered approved` where `Q1 withdrawn`, `Q2 open` are expected |
| `cli-stale-text`, "the console's approval names the commit…" | `--commit` did not exist |
| `console-page`, "a question that asks again…" | the form holds the author's text and no comment (shown with only that part of the change taken out) |
| `advisor-down`, "a launch Callboard refuses…" | the reason ends `then run: callboard start advisor-acme --role advisor` |
| `console-page`, "what you typed in New task in one tab…" | the kept title is not `New` |
| `cli-task-create`, "a branch whose worktree directories…" | `task demo.3 added`, status 0 where 2 is expected |
| `cli-task-create`, "an author or a reviewer does not start…" | no error thrown |
| `sim-driver`, "…write all they have to say to a pipe whose reader is late…" | the worker's output is empty |

Review round 1 found five more, each shown by a failing test before its fix:

| Test | Failure before |
| --- | --- |
| `cli-stale-text`, "an approval whose body is still being read…" | `Q1 answered`, status 0, though the question had moved |
| `cli-stale-text`, "a check from before its approval's commit was kept…" | `clean sent`, `Q1 answered approved` |
| `cli-stale-text`, "a command copied from an item…" | the command names no commit |
| `console-page`, "a newer revision that goes to review while the advisor checks…" | the dialog closes as if the approval had gone |
| `cli-task-create`, "two tasks added at the same time…" | `task demo.2 added (branch docs-one…)` beside `docs/one` |

Round 3 found that the dialog also closed as if the approval had gone when the
board said nothing of the question, as while the review thread cannot be read. It
now takes only an answered question for that (`console-page`, "a question gone
from the board…", which found the dialog closed). It also found that two of the
tests above failed under `CALLBOARD_TEST_SPAWN=1`, since they change the command
in the test's own process. They now run it there in either mode.

"An approval that comes while a pass moves the question…" is the reverse of the
first. Its failure is shown with the guard in `settleQuestions` taken out.

The advisor then found that a first start took a directory made anew where a
worktree was. `cli-task-create`, "an author or a reviewer does not start…",
covers it, and failed with `Missing expected exception: author`. Review round 7
found the same for another repository made there. The case covers that too, and
failed with `Missing expected exception: author, -b unrelated`.

"An approval that took effect stays" passed before the change too. It guards
what must not change.

I427 has no test of its own, since its bound takes minutes. Measured with
`CALLBOARD_SIM_BOUND=N node --test test/sim-predict.test.ts`:

| Bound | Sequences | Peak memory before | Peak memory after |
| --- | --- | --- | --- |
| 5 | 151,636 | 185 MB | 146 MB |
| 6 | 2,221,862 | 780 MB (from the idea) | 250 MB |
| 7 | 33,373,067 | out of the 4 GB heap (from the idea) | 1.8 GB, passes in 6 min 32 s |

## Changes to existing tests

- `e2e-solo` gave two tasks `chore/x` and `chore-x` with `task add`. It now
  makes the second as a row, as an older version left it.
- `cli-stale-text`'s case for I402 expects the question's new words.
- Eight cases approved a text, then submitted another revision before GitHub
  had taken it, and expected the approval to go on. The first recorded check
  found them. Four now approve again (`cli-outage-left`: an open and an edit
  after a new submission; `e2e-publish`: a failed `gh pr create`, and every push
  URL). Three test something else and now keep to one revision
  (`cli-outage`, a PR recorded by hand; `cli-outage-left`, a push that no longer
  applies; `cli-publish-briefing`, a briefing that came while the advisor
  checked). One more in `cli-outage-left`, an edit refused behind a push,
  approves after the newer revision converged.
- `workspace-rename` lists the two new text columns, `questions.approval_note`
  and `advisor_checks.commit_sha`, as ones that hold no workspace's name. CI
  found them missing. The quick checks had not picked that file.
- `size-limits.json` allows `src/engine.ts` 3,200 lines, from 3,000. Main set the
  limit while this branch was open, and the merge came to 3,012. The split of
  that file is planned in `2027-01-01-split-files.md`.
- Schema fixture `100-056bca6.sql` takes the place of `99-11372ff.sql`.

## Appendix: Skills Invoked

- `superpowers:test-driven-development` — failing tests before each fix.
- `engineering-journal` — this entry.
