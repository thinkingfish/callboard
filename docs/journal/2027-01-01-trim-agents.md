---
status: shipped
opened: 2027-01-01
updated: 2027-01-01
prs: [256]
---

# Trim AGENTS.md, so that every session loads less

Callboard task `callboard.285`, from idea I200. Single-PR lifecycle for the
branch `trim-agents`, which merges this entry.

## Goal

Every session in this repository loads `AGENTS.md`: Codex reads it, and
`CLAUDE.md` imports it. It had grown from 21.8k characters on 2026-12-06 to
60.5k. Most of it served only a session that writes tests, merges a PR, or
changes one part of `src/`.

## Decision Criteria

- `AGENTS.md` has under 15,000 characters, and a test keeps it there.
- No rule is lost: the table below accounts for each section.
- A fresh session, in Claude Code and in Codex, finds what it needs to add a
  unit or CLI test and to make a pair round.

## Design and Implementation

Three files under `docs/agents/` hold what only some sessions need, and the top
of `AGENTS.md` says when to read each:

- `tests.md`: writing, running, and stopping tests, and the simulator.
- `checks.md`: the quick check and the pick in full, the scope rule in full,
  and merging.
- `code-map.md`: the old Layout section, by subject. A session searches it for
  the file it changes.

Choices:

- **Plain files, not a Claude skill.** Codex does not load Claude skills.
- **Under `docs/`, not `test/` or `src/`.** `check-scope.json` already classes
  `docs/**` as `AGENTS.md` is classed: a quick check, and
  `test/check-rules.test.ts` among the tests that read it. The file needs no
  change.
- **The code map was moved, not cut.** Much of it could be learned from the
  code, but rules are mixed into it, and a session that does not search it pays
  nothing for it. The rules that are easiest to break without noticing are also in
  `AGENTS.md`, under Rules for the code.
- **The limit is a constant in `test/check-rules.test.ts`.** The limits that
  #253 adds count lines of `src/` and `test/`. A line count would not hold
  text whose cost is its characters. The same test fails if `CLAUDE.md` holds
  more than the import, and another if `AGENTS.md` and `docs/agents/` name
  different files.

## Where each rule went

"Moved" is word for word, apart from line breaks, section headings, and eight
phrases whose subject or reference was in the text before them. A script cut the
old Commands and Layout sections into pieces and failed if a piece was left over.
One sentence was then added to the `docs/` entry of `code-map.md`, on `docs/agents/`.

| Section or rule in the old `AGENTS.md` | Where it is now |
| --- | --- |
| Opening, Stack | Kept. How a stripped copy is named is in `code-map.md` and `src/copies.cjs` |
| Commands: `typecheck`, `check` | Kept, shorter |
| Commands: `npm test` (tiers, lanes, stopping, budget, `/dev/shm`, homes, time, network, in-process commands, waiting) | Moved to `tests.md`. Kept in short: the tiers, start in the background, how to stop a run, and Rules for tests |
| Commands: `check:quick`, `test:changed` | Moved to `checks.md`. Kept in short |
| Commands: `test:area`, `test/areas.json`, `test/cpu-limits.json` | Moved to `tests.md`. The first two kept in short |
| Commands: `check-scope.json` | Moved to `checks.md`. Kept in short: declare a path a test reads |
| Layout: `test/` and the simulator | Moved to `tests.md` |
| Layout: everything else | Moved to `code-map.md`. Kept in short: the pure core, adapter refs, the clock, `src/spawn.ts`, schema fixtures, `GithubPending`, `measuredFrom`, text columns |
| Review exchange: names, verdicts, `--commit`, `--branch`, `--peek` | Kept, shorter |
| Review exchange: the journal's closing commit | Kept, merged into Engineering journal, which said the same |
| Review exchange: the scope | Kept, as a list. The full text, with a docs commit on top of a full check, moved to `checks.md` |
| Review exchange: an author's round, `check.full`, a reviewer's round | Kept, shorter |
| Review exchange: a run that passed in part | Kept in short. The full text moved to `checks.md` |
| Review exchange: before merging, merging on CI, a head that only closes the journal | Moved to `checks.md`. Kept: the first rule, and that the lead reads the rest before merging |
| Tests first, Engineering journal | Kept, shorter |
| Signals to Callboard | Kept, shorter. See below for what was dropped |
| Commits | Kept |

Dropped, because Callboard or its prompts say it when it matters:

- `submit` and the review request show what is recorded for the commit: they
  print it.
- Where `pr.draft-at-convergence` is on, a draft is open before the approval,
  which then sets its text and normally marks it ready: the author's briefing
  says so, and `docs/design-m1.md` under “A draft at convergence”.
- The quick check's summary says when the scope needs the full check: the
  summary itself does.

Links from `docs/guide/` and `docs/design-m1.md` to the moved parts now name the
new files.

## Evidence

Sizes, measured in characters with `wc -m`:

| File | Before | After |
| --- | --- | --- |
| `AGENTS.md` | 60,459 | 13,875 |
| `docs/agents/tests.md` | | 16,640 |
| `docs/agents/checks.md` | | 7,661 |
| `docs/agents/code-map.md` | | 27,294 |

The two new tests failed on the old file: `AGENTS.md has 60459 characters, over
its limit of 15000`, and `ENOENT … docs/agents`. They pass now.

Reader trial: one fresh `claude -p` session and one fresh `codex exec` session,
read-only, got the same two questions, which did not name the new files: how to
add a test of a timer that needs no session, and what to run and write in a round
that fixes a finding where `check.full` is `ci`. Both opened `tests.md` and
`checks.md` by themselves. Both gave the file name pattern, `setup(t)`,
`advance(e, ms)`, the entry in `test/areas.json`, the command for one file, the
failing test first, `npm run test:changed`, one recorded quick check, and that
nobody runs the full check here. It is one run in each harness, not a measure of
how often a session finds a rule. The code map was not part of the trial.

## Outcome

`AGENTS.md` is 77% smaller, and the limit leaves about 1,100 characters to grow.
A session that writes tests and reads `tests.md` too loads about half of what
it did.

## Deferred or Reopen Items

- None. callboard.274 (#253) merged first. The merge of main put its two
  additions in `tests.md` and `code-map.md`, and a line on the file size limit in
  `AGENTS.md`. The sizes above are from before that merge.

## Appendix: Skills Invoked

- `engineering-journal`: this entry.
- `technical-prose`: the wording of `AGENTS.md` and this entry.
