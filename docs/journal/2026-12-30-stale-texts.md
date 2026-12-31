---
status: shipped
opened: 2026-12-30
updated: 2026-12-31
prs: [236]
---

# Tell an author, a reviewer, and the developer what changed since they were last asked

Callboard task `callboard.261`, from ideas I402, I152, I485, I406, I407,
I408, I240, I425, and I357. Single-PR lifecycle: the branch `stale-texts`
merges this entry.

## Goal

A PR text, a review request, or a question says what holds now. When it no
longer does, whoever can correct it hears first.

## Decision Criteria

- Every idea is reproduced by a test that fails before its fix, or left out.
- A PR text whose change moved on reaches the developer only after its author
  saw it again, wherever Callboard can prompt that author.
- A review costs one more round only for something the reviewer was not sent.
- Nothing here changes what becomes public, a setting, or what a delegate may
  do.

## What changed

All nine problems still existed on main at `9d1f6d3`. None is left out.

| Idea | Before | Now |
| --- | --- | --- |
| I402 | An old PR text came back for approval as if new | Its author is asked to renew or confirm it. Where nobody would prompt them, the developer is told its age |
| I152 | A question that came back was never pushed again | It is, when it comes back for another commit |
| I485 | `[ci]` counted from the PR's opening | From the push, and never before the convergence |
| I406 | A note sent after the request was lost if the reviewer converged | One more request carries it |
| I407 | "answered in round 0" | "submitted a revision ... for review" |
| I408 | Only the submission under review said it was a rebase | Every rebase the request covers is named, in catch-ups too |
| I240 | The launch prompt left out `--note` | It names it, and what a first submission says there |
| I425 | An author could wait in its chat unnoticed | Each message says where work and questions go, and `[stopped]` names a draft in Claude Code's plan folder |
| I357 | A settled question still needed an answer | `callboard ask --withdraw` |

## Decisions

**Ask the author first (I402).** The idea offered two ways: tell the developer
the text's age, or ask the author. On 2026-12-30 four texts came back with old
wording in one evening, and the lead asked the author each time. The author
confirms by asking again with the same text, so there is no new command.

**Only the latest text can return.** A newer PR-body question withdraws every
older one that was not answered, and a withdrawn one never comes back. A test
now holds this for a newer one answered with a comment. A text the author
wrote but never asked with is unknown to Callboard: the prompt to renew the
older one is where it comes in.

**What counts as a change.** Callboard puts the older change on what the newer
commit stands on, as a rebase would, and compares the files. Comparing the added
and removed lines alone, as the first version did, took the same edit in another
function for no change. A merge of main or a clean rebase then
costs no prompt. Such a text can still name an old commit or check result, so
the developer is told its age.

**A late note costs a review round; late inputs do not (I406).** The first
version also asked again for inputs. The simulator's saved history
`prediction-history-seed10.json` objected: an author who signs a round and then
submits the same commit with its files would get a second review each time.
Inputs name files of a commit the reviewer read anyway.

**A withdrawal is logged, not announced (I357).** The question leaves
Attention. The reason is in the task's log, and a late answer is refused with
it. A PR body is replaced by asking again, never withdrawn.

**Plan drafts elsewhere (I425).** Codex 0.179.0 has no plan folder on this
machine, so there is no file to name. Antigravity serves only as an advisor
and authors nothing. A draft that Claude Code writes through a shell command is
not seen: the hook reads the path of its file tools alone.

## Next to callboard.258

That task's plan (at `334f4dd`) withdraws a waiting question when the author's
fix of an advisor's point changes the code, and asks for a new text after the
review converges. It leaves other cases to this task. Here the old question
waits until the new one replaces it. The two meet in `settleQuestions` and
`ensureFollowUps`, and each adds a schema fixture, so whichever merges second
settles both.

## With stacked work (#230)

Main was merged in once #230 was there. Each of the two commits is measured
from what the task built on at that commit, so a clean rebase onto a changed
branch below sends no text back. #230 also tells the reviewer of a rebase
nobody named. That holds where no submission the request covers names one.

A test of that case found one more way for a text to age. Callboard accepts
some commits with no review: a clean rebase, or an editor's notes taken. An
open question then stayed on the older commit, so neither its age nor its
diff was right. It now moves to the commit that stands, or goes back to its
author when the change differs.

## Results

- Each fix has a test that failed first; the submission quotes the failures.
- One schema column, `questions.text_commit`, with its fixture. It replaces
  `96-21e2a4c.sql`, whose upgrade steps the others take.

## Outcome

All nine ideas are done, and the branch `stale-texts` merges them. An outdated
PR text goes to its author first. A reviewer hears of a late note or a rebase
before its verdict stands. A session can take back a question that no longer
matters.

The type check and the unit, CLI, and end-to-end tests that the changes affect
passed on each submitted commit, as `callboard check --quick` picked them. The
full check is CI's.

CI's first full check, on `a61fa70`, failed in five tests. One, in
`cli-publish-briefing`, found a fault: a text the developer had edited and
approved, while the advisor still checked it, went back to the author when a
newer round converged, and the approval was lost. Such a text now stays the
developer's. When its check ends while the question waits, the approval does not
go by itself once the newer revision converges: the developer has not seen that
revision, and what becomes public is theirs to choose. The question says so, and
gives the command. Sending it by itself is left to them as an idea. The change had made the other four out of date: one in
`cli-briefing`, and one each in `e2e-publish`, `e2e-docs`, and `e2e-advisor`. Two
of their fake reviewers matched the old words of a re-review request, and two
tests expected an old PR text back without its author. No quick check had picked
them, and I had not named them. A pick takes a changed area's light tests and
the cheapest test known to run each changed block. These files are neither. A
fake agent's rule depends on a prompt's words, which no record of the lines a
test runs shows. `test/areas.json` puts a file in one area alone, so
`src/core/prompts.ts` cannot be listed for these files as it is. That is
proposed as an idea. Until then, a change to a prompt's words needs a search of
the fake agents' `match` rules.

Known limits: a plan draft that Claude Code writes through a shell command is
not named, and git older than 2.40 cannot compare a change across two bases, so
the author is then always asked.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: each test was run before its fix. For
  two rules the first test passed without the fix, or the failure hid behind an
  earlier one, so the rule was taken out again to see the test fail.
