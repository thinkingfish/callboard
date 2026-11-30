---
status: shipped
opened: 2026-11-30
updated: 2026-11-30
prs: [36]
---

# Mention journal entries only where the repository keeps a journal

## Goal

An author briefed for a repository without `docs/journal` sees no journal
wording anywhere from launch to an open PR. This is Callboard task
`callboard.37`, found while the developer set up a client whose repository
keeps no journal and does not want one. Lifecycle mode: single-PR.

## Decision Criteria

From the task brief, written before the work:

1. The author's briefing names the journal step only when the task's
   repository keeps a journal.
2. Every other prompt and on-screen text an author reads is checked for
   wording that assumes a journal.
3. Tests show a briefing for a repository with `docs/journal` naming the
   step, and one without it never mentioning a journal.
4. Prompt text stays pure in `src/core/`; `npm run check` passes.

## Scope

In: the briefings, the preferences section sessions receive, the
post-convergence prompts, the PR-body answer prompt, and a docs task's
skill list. Out: text only the developer reads, such as `callboard pref
show`, the `skills.journal` help text, and the `converged` delegation's
description in `src/delegate.ts` ("the journal nudge"); the developer
decides whether a repository keeps a journal, so naming it to them is
accurate.

## Evidence

Where the journal reached an author whose repository keeps none, before
this change:

- `PR_BODY()` in `src/core/prompts.ts`: "Callboard tells you each next step
  through to an open PR: closing the journal entry, …".
- The `pr-body` convergence prompt: "No PR is open yet, and this repository
  keeps no journal." Accurate, but it is the journal wording the author
  should not see.
- `prBodyAnswerPrompt` step 5: "If the repository keeps an engineering
  journal (docs/journal/), add the PR number …".
- `renderPrefs`: a `skills.journal` preference set on any layer printed
  "For engineering journal entries, use the … skill." in every briefing,
  and in every preferences update appended to a handoff.
- A docs task's author skill list: the docs template's journal entry,
  "when the target repository keeps an engineering journal".

The journal convergence step itself already ran only with `docs/journal`
(`journalState` in `src/followup.ts`).

## Design and Implementation

- `keepsJournal(repo, base, branch)` in `src/followup.ts`: `git cat-file
  -e <ref>:docs/journal` at the base or on the task's branch. Committed
  refs, not the working tree, so an uncommitted directory or one on an
  unrelated branch does not count; refs that do not resolve count as no
  journal. At launch the branch is the base, so the briefing follows the
  base. Round 1 of review found that the first revision read the base
  alone: a branch that adopts a journal has its entry closed at
  convergence (`journalState` reads the converged commit), but the
  PR-body answer then left out recording the PR number in it. Reading the
  branch too keeps every prompt after the adoption consistent with
  `journalState`.
- `TaskCtx.journal` (required) carries the fact into `src/core/`;
  `taskCtx` in `src/engine.ts` fills it.
- `renderPrefs(eff, { journal })` drops the `skills.journal` line without
  one. The option is required, so every caller states it. The section is
  compared with what a session last received, so the briefing
  (`src/launch.ts`), the handoff updates (`prefsDue`), and `pref show
  --for` all render it through the same fact; `prefsSection(db, task)` in
  `src/engine.ts` is the shared form.
- `PR_BODY(t)` names "closing the journal entry" only with a journal; the
  `pr-body` prompt says "No PR is open yet." with no reason when there is
  none; the answer prompt's step 5 (the PR number in the entry's `prs:`)
  appears only with a journal, and no longer says "If".
- `docsCtx` in `src/docs.ts` drops template skill entries whose work is
  `journal` without one.

A journal committed to the base or the branch after a session started
changes that session's preferences section, which then rides its next
handoff as a preferences update; the briefing is not re-sent.

## Outcome

Shipped on branch `journal-wording`, which merges it. The review
converged in round 3 at 882536a; round 1's one finding (a branch that
adopts a journal lost the `prs:` step) was fixed in that commit.
All four decision criteria are met. `npm run check` at 882536a passed:
typecheck clean, 280 unit and 112 end-to-end tests.

Verified by `test/journal-wording.test.ts`:

- Every author, reviewer, and worker briefing, the preferences section,
  the `pr-body`, `push`, and `private` convergence prompts, and the
  PR-body answer prompt, rendered for a repository without a journal and
  with a `skills.journal` preference set, never match `/journal/i`; with
  a journal they name the step, the preference, and the `prs:` update.
- `keepsJournal` reads the base and the task's branch, and nothing else.
- In a real home and repository, a pair task whose branch adopts a journal
  gets the `prs:` step in its PR-body answer, agreeing with `journalState`,
  while a docs task on another branch still hears nothing; then `taskCtx`,
  `prefsSection`, and the docs task's skill list follow a commit that adds
  `docs/journal` to `main`.

Two assertions in `test/followup.test.ts` that pinned the old wording were
updated to the new text.

## Deferred or Reopen Items

None.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
