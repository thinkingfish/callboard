---
status: shipped
opened: 2026-12-29
updated: 2026-12-29
prs: [195]
beta_skills: [pr-guide]
---

# Keep a briefing's TL;DR to two sentences, and make a docs briefing a plain summary

Callboard task `callboard.218`. Single-PR lifecycle: the branch `short-tldr`
merges it.

## Goal

The developer reads the point of a change in one breath. They asked for the
TL;DR to stay "under 3 sentences" (2026-12-29), and for a docs briefing
without "why it exists" or "the key insights", as "a plain summary"
(2026-12-26). The prompt asked for "a few lines", and the briefings on PRs
#185 to #188 opened with long paragraphs of file names and source labels.

## The result

The TL;DR of PR #187 has a paragraph, three numbered items, and a second
paragraph. Under the new rule it could read (42 words):

> Tests no longer reach the network, can be checked for midnight failures on
> demand, and no longer stall when a finished test file leaves a process
> running. Action Items asks whether such a leftover process should fail the
> run, not only warn.

What it leaves out is in the sections below it already.

## Decisions

- **Two limits: two sentences and 50 words.** The word limit stops one very
  long sentence. A sentence ends at `.`, `!`, `?`, or `…` before a space, and
  at a blank line. Versions, file names, code spans, and abbreviations end
  none. Where a mark is ambiguous ("the U.S. Then"), it counts as no end: a
  wrong refusal costs the advisor a turn, and the word limit bounds what
  slips by.
- **Lists, source labels, and file paths are refused too**, not only asked
  for: "a few lines" shows what asking alone does. A bare file name such as
  `AGENTS.md` and a URL pass, and so does `bin/callboard`, which reads like
  "and/or"; `./bin/callboard` and `check.yml#L12` do not.
- **Each section comes once**, "If you …" aside. Whatever reads a section
  takes the first, so a second TL;DR would have gone on the PR unchecked
  (review round 1).
- **`briefing submit` refuses, and ingest checks again**, as for the
  headings. The refusal gives the count, the limit, and what to cut.
- **A docs briefing is Summary and Action Items.** A Summary over 150 words is
  refused, as is any third section.
- **No validation addendum for docs.** What passed is kept in `callboard docs
  show` and the review thread, and changes nothing the developer does. What
  the checks left open does, so Action Items' "Double-check risks" asks for
  it: a check that failed or never ran, one accepted though it failed, a
  reader who did not reach the goal, a claim nobody checked. The cost: the PR
  comment no longer says what passed.
- **The digest quotes a docs task's Summary whole**, so its cut there is 1500
  characters; 150 words pass the TL;DR's 800.
- **Stored briefings are untouched.** The limits hold only at submission. A
  docs briefing stored with the six sections still shows, posts, and gives
  its TL;DR to the digest.

## Limits

- In a lane, `briefing submit` cannot read the task's kind, so it relies on
  `--kind`, which the prompt passes. Without it, the refusal says to pass it.
- An advisor already briefing a docs task when this lands has the old prompt.
  Its submission is refused with the new sections named.

## Outcome

Shipped by the branch `short-tldr`, PR #195: the limits in
`src/core/advisor.ts` (`openingProblems`) and `src/core/prose.ts`, the two
docs sections (`DOCS_SECTIONS`), and the digest's use of Summary.

- `npm run check` passed at `77d962e`: 1464 unit and CLI tests and 175
  end-to-end tests.
- The review converged at round 5 on that commit. Round 1 found that a second
  `## TL;DR` went unchecked, and that the path check missed `#L12`; round 3,
  that it still missed a line on a name with no extension.
- The tests of the limits and of the docs sections failed before the code.
  Two tests came after it and were not seen failing: `advisor ask` by kind,
  and a stored six-section docs briefing still showing.
- Not measured: no live advisor has written a briefing under the new prompt,
  so how often one is refused is unknown.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: its rule to name the gaps that affect a change's claims
  put "no live advisor has written a briefing under the new prompt yet" beside
  the test counts. The developer approved the body as written.

## Appendix: Skills Invoked

- `test-driven-development`: the limits, the docs sections, and the review fixes.
- `receiving-code-review` and `review-exchange`: the review rounds.
- `pr-guide` (beta): the description of PR #195.
- `engineering-journal`: closing this entry.
