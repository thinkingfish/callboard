---
status: shipped
opened: 2026-11-30
updated: 2026-11-30
prs: [43]
---

# Only your pull requests, and those you review, in the repositories view

## Goal

The console's repositories view listed every open pull request on each
repository's GitHub remote: `gh pr list --state open --limit 50` in
`src/console.ts`. On a busy repository that is fifty other people's pull
requests, which bury the developer's own, and the fetch is spent on rows
nobody reads. The developer asked on 2026-11-30: "in the repo view we
should only show PRs authored by me, or those where I am a reviewer, in two
separate sections. All other PRs should be hidden (not fetched)."

Show two sections, *yours* and *to review*, and ask GitHub for nothing
else. Callboard task `callboard.49`. Lifecycle mode: single-PR.

## Decision Criteria

From the task brief, written before the work:

1. The repositories view shows "yours" and "to review" and no other pull
   requests.
2. Callboard asks GitHub only for those: every `gh pr list` the console
   runs carries `--author @me` or a `review-requested:@me` /
   `reviewed-by:@me` search.
3. A pull request that is yours and that you reviewed shows once, under
   yours; one in both review searches shows once; a cut section says so
   with a link to the search; an error in one section leaves the other
   shown. Tests with `test/fake-gh.ts` cover each.
4. `npm run check` passes.

## Scope

Only the console's view. The PR watcher (`src/prwatch.ts`) still polls task
PRs by URL, as before. The console stays read only toward GitHub and never
takes the tick lock.

## Design and Implementation

- **Searches** (`PR_SEARCHES` in `src/board.ts`). Yours: `--author @me`.
  To review: two searches, `review-requested:@me -author:@me` and
  `reviewed-by:@me -author:@me`, since one GitHub search cannot ask for
  either. `-author:@me` keeps your own out of the review section without
  waiting for the yours section; the console also drops any number the
  yours section holds, in case GitHub ever answers otherwise.
- **Limit and cut.** Each search asks for `PR_LIMIT + 1` (51) rows, so a
  cut is known rather than guessed from a full page. `mergePrSearches`
  keeps each pull request once, newest first (by number), at most 50, and
  links each search that lists what is not shown: one GitHub cut at 51,
  and one that found a pull request left out of the 50. (Round 1 of
  review: linking only the cut search lost an older pull request that only
  the other search found.) The page says "showing 50; more on GitHub"
  and links those searches (`prSearchUrl`: the repository's
  `pulls?q=is:pr is:open …`).
- **Cache** (`src/console.ts`). One entry per repository and section,
  refreshed after the same `PR_TTL_MS` (60 s). A section's searches run in
  parallel; if any fails, the section shows that error and the other
  section is unaffected.
- **Shape.** `RepoView.prs` is now `RepoPrs { yours, review }`, each a
  `PrSection` with an optional `more` list of URLs. Without a GitHub
  remote or `gh`, both sections carry the same reason and the page shows
  it once under "pull requests".
- **Page** (`prRows`/`prSection` in `src/console.html`). Each section has
  a heading with its count (`50+` when cut), its state line (loading,
  error, or an empty-section line such as "no open PRs of yours"), and
  its rows as before: number, title, branch, draft, task, CI.
- **Zoomed-in view.** Zooming into a repository (`Enter`) lists its task
  panes, which never showed pull requests; the sections show wherever the
  repository pane does: the repositories view, the pane alone after `o`,
  and the search results (`/`).
- `docs/design-m1.md` and the `:repos` help line describe the two
  sections.

## Evidence

- `test/e2e-console.test.ts`, "the repositories view shows your pull
  requests and those you review, in two sections, and asks GitHub for no
  others": 51 of yours (#1 also reviewed by you, #51 on `demo.1`'s
  branch), one requested, one reviewed, one both, and one nobody asked
  you about. Yours shows #51 to #2 with the cut link; with the
  `reviewed-by` search failing, to review shows the error while yours
  shows; once it works, to review shows #102, #101, #100 once each; every
  `gh pr list` call carried `--author @me` or one of the two searches; and
  empty sections say so.
- `test/board.test.ts`: `mergePrSearches` (once each, left-out numbers,
  cut by one search, an older pull request only the other search found
  falling out of the limit, over the limit only together).
- `test/console-page.test.ts`: the pane's two sections, counts, cut link,
  error tone, empty and loading lines, and the one line without a GitHub
  remote.
- `test/fake-gh.ts` answers `gh pr list` from `pr-list.json`, with
  `--author`, the search qualifiers, `--limit`, `--json`, and a per-call
  failure (`fail-list`).

- `npm run check` on this branch: typecheck passed; one test failed,
  `test/e2e-close.test.ts` "close confirms Claude Code's prompt to stop
  background work, and leaves any other prompt alone" (timed out waiting
  for /exit to reach the reviewer). It passes alone on this branch, and
  fails the same way on `main` (89b541c) when run with
  `test/e2e-console.test.ts` beside it, so it predates this change.

## Outcome

Shipped on branch `repo-prs-mine`, which merges it. The review converged
at round 3 (codex-reviewer, commit `2c98eb2`), after one finding in round
1: a cut section linked only the search GitHub cut, so an older pull
request found only by the other search was neither shown nor linked
(fixed in `2c98eb2`). Against the criteria:

1. Met. The repositories view, the pane alone after `o`, and the search
   results show "yours" and "to review" and no other pull requests
   (`test/console-page.test.ts`, `test/e2e-console.test.ts`).
2. Met. Every `gh pr list` the console ran in the end-to-end test carried
   `--author @me` or one of the two review searches.
3. Met. The end-to-end and board tests cover each case: once under yours,
   once across both review searches, the cut and its links, and an error
   in one section with the other shown.
4. Not fully met. `npm run typecheck` passed. In the full `npm test` at
   `f8f685d`, one test failed: the `test/e2e-close.test.ts` failure under
   Evidence, which reproduces on `main` and is unrelated to this change.
   The files this change touches passed at `2c98eb2`, but the full suite
   was not rerun there. Fixing the close test is in the developer's
   ideas.

## Deferred or Reopen Items

- The real GitHub search was not run against a live repository from this
  task; `-author:@me` inside `--search` is standard GitHub search syntax,
  and the fake applies it as GitHub documents.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
