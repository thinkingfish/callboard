---
status: shipped
opened: 2026-12-30
updated: 2026-12-30
prs: [211]
---

# Make the PR decision one function, and check it in every case

Callboard task `callboard.244`, branch `pr-decision`. This is step 3 of
[Make the PR tests cheap](2026-12-29-cheap-pr-tests.md), whose plan converged
there. Behavior does not change.

## What changed

- `nextPublish` (`src/core/publish.ts`) says what comes next for a task's PR.
  It asks for 25 facts one at a time, in the order `publishPass` used.
- `publishPass` (`src/publish.ts`) reads each fact when asked and does what the
  answer says. It asks again only after noting a text GitHub already has, or
  after a push that ended well. Each happens at most once a pass.
- The rule for a lost open is `lostOpen` in `src/core/ghwrites.ts`, with
  `newestBefore` and `openedSince`, which it depends on.
- An open goes to the repository its check looked at: `gh pr create`, the read
  of the branch's head, and the list of PRs all take that one.

## What the tests show

`test/publish-decision.test.ts` gives a fact each of its values the first time
the decision or a rule asks for it.

- The decision has 279 paths, and 8655 cases with what the rules ask besides.
  30 rules over what it does, and 4 over what it read, hold in each.
- Each of its 38 conditions is taken out in turn, and also taken to hold
  always. A rule breaks all 76 times.
- The plan had one rule against a function that only waits, for the open.
  Taking a condition to hold always needs one for each write, so there are six.

`test/publish-sequences.test.ts` follows every sequence of lost answers,
approval, retry, a second round, and someone else's PR until no new state
comes: 2437 states, no second PR, and a PR whose answer was lost is found
whenever GitHub's list is read and it is the only one. Without the child's
guard, or with the latest attempt's number in place of the first's, a sequence
opens a second one. Without `lostOpen`, or its part for a draft from before the
approval, the PR opened is lost.

`test/publish-pass.test.ts` watches the queries of a real `publishPass`. It
changes origin at each query in turn, and checks that an open's three targets
agree. It also checks that a pass reads only the write under way when there is
one, and nothing of the PR for a task that nothing allows. Both failed on the
first version, in review round 1.

**Failing first.** The rules ran against a function that always answers
"nothing", and seven broke, one for each write among them. The extraction itself
has no failing test, since behavior does not change: the conditions taken out
stand in for it, and the existing PR tests pass unedited.

## Choices

- `noted` and `pushed` are remembered for the pass. Asked afresh, a draft that
  another task owns would be noted without end, since noting does not clear
  what the fact reads.
- The setting, delivery, and parking are read only with no approval, so an
  approved task no longer reads the setting each pass.

## Found, not changed here

A second approval is not guarded. The first attempt's number is kept by
approved question. When an open is lost after GitHub took it, GitHub's list
then fails, and the developer approves a new body, the next open has no number
to compare with. The same model with a second approval opens a second PR. The
real GitHub refuses one while the first is open, so it takes the first being
closed meanwhile. Proposed as an idea.

## Outcome

It merges from the branch `pr-decision`, which holds all of the above. The
existing tests of the PR (`cli-draft-pr`, `cli-publish`, `cli-slow-github`,
`e2e-publish`, and the simulator's) pass unedited by this branch: they are what
shows that the facts are read right and the calls do what is meant. The full
check is CI's.

Review round 1 found the two faults that `test/publish-pass.test.ts` now
covers: an open whose create could go to another repository than its check, and
rows read before the decision asked for them. The decision's own tests could
see neither, since both were in how `publishPass` read the facts.

## Deferred or Reopen Items

- The second approval above, proposed as an idea.
- The sequences cover opening a PR only, not a lost edit or a lost ready. Reopen
  if one of those is ever made twice.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: the rules against a stub, and the
  tests of the two findings.
- `superpowers:receiving-code-review`: review round 1.
- `engineering-journal`: this entry.
