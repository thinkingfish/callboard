---
status: shipped
opened: 2026-12-31
updated: 2026-12-31
prs: [246]
---

# Show what is still open of the advisor's points, and no unseen wait for it

Callboard task `callboard.272`, ideas I527, I525, and I523. Single-PR
lifecycle: the branch `open-points` merges it. All three problems exist at
`19e8f17e`, the tip of main on 2026-12-31.

## Goal

The developer who opens a PR text's question sees at once what of the
advisor's is still open, and hears of every approval that waits for the
advisor.

## I527: a finding nobody could answer

The author gets the advisor's points once, in one batch. The advisor's check of
the fixes runs after that, so what it finds never became a point: `advisor
settle` refused it ("the question went to the developer already"), and it stood
beside each later text with no word of what had changed. K44 was such a check.

- **Any finding of a look that was not sent stands open until the author
  answers it**, with the same `callboard advisor settle`, until the text is
  approved. All of one look's findings are answered together.
- **On a text that another replaced, it says so first**: which question, the
  commit, how many commits came after, and that nobody answered. Reading it no
  longer takes it off the question's page, or "0 open" could be false.
- **A point the author says is fixed, by what has not come, keeps that notice.**
  The advisor's briefing on this change (B487) found that the answer took it away.
- **The author is given open findings** with the request to renew a text, and
  with the developer's comment that sends one back.
- **The page starts with how much is open.** What is open follows, then the
  settled points, folded under a count. Settled points leave the briefing's text
  above, as they would read as open there; `briefing show <task> B<n>` still
  gives it whole. The terminal shows the same order, unfolded.
- **A fix named this late gets no second check.** The approval says which fixes
  the advisor did not check.

A point the author kept counts as settled, though the developer may disagree:
the count tells kept from fixed, and the comment posted on the PR still has it.

The commit a finding was made on is its question's. When only the journal or
the base moved since the look, that is the later commit.

An answered finding gets a row in `advisor_points`, marked `late`. No question
waits for it, and the check of the fixes is not of it. Review round 1 found that
without the mark, one answered after a batch with no points held the next
question for a check of up to 15 minutes, or for a text still to come.

## I525: an approval that waits, unsaid

`advisorStopped` ended every item with "No PR waits for the advisor." An
approval with an edited body does wait. The item now names it, with the command
that sends it without the check: `--anyway`, on the copy Callboard saved, with
the comment and the briefing the approval named (review round 1). A briefing that
may no longer be posted is left out, or the whole approval would be refused.

A second silent wait turned up. While Callboard still tries to start sessions,
for about two and a half hours, the workspace has no item, and the check's own
item was held back in favor of that missing one. It now shows after 30 minutes.

## I523: the simulator's fault

Seed 129 with `--closing` closes the task while Q1 waits for the advisor. No
pass settles the questions of a closed task, and none is asked of the
developer. The advice invariant went on counting the passes after the close.
Callboard is right: a task reopened after the 15 minutes lets the question go in
its first pass.

The simulator now notes only passes over an open task. To see that the
invariant still bites, the limit in `src/points.ts` was set to 25 minutes in a
scratch copy: at least 10 of the seeds 1 to 40 with `--advice` failed it. Seed
129 takes 3 seconds, so it is among the closing seeds of `npm test`, beside a
named scenario that also reopens the task.

## Verification

- Each fix began with a failing test. The commands and failing lines are in the
  submission's note.
- Simulator, no new failure: `--closing` seeds 1 to 25 and `--advice` seeds 1 to
  22 and 26 to 35 with every change, `--advice --closing` seeds 1 to 8 with every
  change, and `--closing` seeds 100 to 129 with the simulator's fix alone.
- `--advice --closing --seed 41` fails the `close` invariant (a worktree left
  after a close) with this change and without it. It is filed as an idea.
- Not verified: the page in a real browser. Its tests use a stand-in for the
  DOM.

## Outcome

It merges from the branch `open-points`. The full check is CI's.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging`: the cause of each fault before its fix.
- `superpowers:test-driven-development`: a failing test before each fix.
- `engineering-journal`: this entry.
