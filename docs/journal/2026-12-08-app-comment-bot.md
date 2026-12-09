---
status: shipped
opened: 2026-12-08
updated: 2026-12-09
prs: [127]
---

# Treat a GitHub App's PR comment as a bot's

The PR watch now decides whether a comment's or review's author is a bot
from the author's type, which it reads with a GraphQL query, and no
longer from the spelling of its login. A GitHub App's comment, such as a
deploy preview's, no longer raises a `[pr-review]` item. Callboard task
`callboard.147`, the developer's idea I239. Single-PR lifecycle on the
branch `app-comment-bot`.

## Goal

On 2026-12-07, the only comment on callboard.cc PR #7 (task
callboard.141) was Cloudflare's deploy App. Attention still raised
"PR #7: a person reviewed or commented". `isBot` in `src/prwatch.ts`
counted a login as a bot only when it ended in `[bot]` or was
`github-actions` or `dependabot`. `gh pr view --json comments` gives an
App's login without the suffix.

Goal: an App's comment or review is no review activity. A person's
comment still is.

## Decision Criteria

Written after the cause was known, before the fix:

1. A poll whose only comment is an App's, with its login as gh gives it,
   sets no `review_at` and raises no `[pr-review]` item.
2. A person's comment on the same PR still raises one, dated by that
   comment.
3. A poll with no author that may be a person makes no extra gh call.

## Scope

- `src/prwatch.ts`: which authors to look up, the GraphQL query, and
  `readPoll`'s skip.
- `test/fake-gh.ts` and `test/helpers.ts`: authors with a type, and the
  GraphQL answer.
- Out of scope: the PR's own author, and `gh pr list`'s author
  searches, which never decide review activity.

## Evidence

What gh 2.98.0 gives for callboard.cc PR #7 (measured 2026-12-08):

- `gh pr view 7 --json comments,latestReviews,reviews` gives the
  comment's author as `{"login": "cloudflare-workers-and-pages"}`, with
  no type and no `[bot]`. `authorAssociation` is `NONE`, which a person
  outside the repository also has, so it does not decide.
- `gh api graphql` with `comments { nodes { author { __typename login } } }`
  gives `{"__typename": "Bot", "login": "cloudflare-workers-and-pages"}`.

So the type exists only through GraphQL (or REST's `user.type`). A
person's login cannot contain `[` or `]`, so a `[bot]` suffix still
settles it without a lookup.

## Design and Implementation

- `unsureAuthors(json, viewer)` lists the logins of a poll's reviews
  and comments that may be people: neither the developer's own nor
  ending in `[bot]`.
- When it lists any, `pollOne` runs `gh api graphql --paginate --slurp`
  for the PR's comments' and latest reviews' authors, with each one's
  `__typename` and time. The query reads what gh pr view reads in gh
  2.98: every comment, a hundred a page (`preloadPrComments`), and
  `latestReviews(first: 100)`. `readHumanAt` takes the poll's latest
  human activity from those typed items directly. It skips an item whose
  own author is a `Bot`, the developer's own, and a deleted account's.
  It never matches the lookup's items back to gh pr view's.
- The name list (`github-actions`, `dependabot`) is gone: gh gives both
  without `[bot]` too, and the type now settles them.
- A failed lookup fails the poll, which backs off and reports once, as a
  failed `gh pr view` does. The log line first said `gh failed`, not
  `gh pr view failed`, since either call can fail. Refuted by the merge
  of main's #124, which names each step of a poll in that line: the
  lookup's line now says `gh api graphql's read of its authors' types
  failed`, and its error no longer carries a prefix of its own. A CLI
  test (`gh.failGraphql`) checks the line, and that a failed lookup
  counts no author as a person; without the step's name it read
  `gh pr view failed`. The alternative,
  counting unknown authors as people, would raise an item that stays
  until the developer marks it seen.
- Alternatives not taken. Moving the whole poll to one GraphQL query
  would rewrite `readPoll`'s input for the checks rollup too. Querying
  the types on every poll would double the calls for PRs with no
  comments, which are most of them.
- Review rounds 1 and 3 (codex-reviewer) found three faults in the
  first two revisions. All are fixed:
  - Its query read the last 100 comments. An App's comment followed by
    100 more stayed outside the lookup and read as a person's.
  - It marked a login, not an item, as a bot's. An App's slug can equal
    a user's login, so one App comment hid that person's later comments.
  - 4b8edad marked items by login and time instead. A Bot and a User
    with the same login, commenting in the same second, still read as
    one bot's item. Reading the time from the typed items, as above,
    leaves nothing to match.
  Each has a CLI test that failed on the revision before its fix. The
  fake gh answers the query in the window it names, a page at a time.
- The fake gh keeps an author's `__typename` in `pr-<n>.json`, strips
  it from `gh pr view`'s answer as gh does, and answers the GraphQL
  query with it (`User` when the file gives none), in the query's window
  and pages.

## Outcome

Shipped in PR #127, from the branch `app-comment-bot`, which merges
it; the fix is a72daeb, 4b8edad, and 35f268e. All three criteria hold.
codex-reviewer converged in round 5 on 35f268e, and the full check
(`callboard check`, `npm run check`) passed on a clean tree of that
commit. main moved under the open PR (#124, which reads a PR's base
branch's tip), so the branch merges `origin/main` in one merge commit,
whose conflict in `src/prwatch.ts` keeps both changes. Criteria 1 and 2: `test/cli-prwatch.test.ts` ("a GitHub App's
comment ..."), which failed before the fix with `review_at` set to the
App's comment time. The same file's tests of an App comment 101st from
the end, and of an App and a person sharing a login (an hour apart and
in the same second), cover the review's findings. Criterion 3: the closed-PR test in the same file,
whose comments are only the developer's own and a `[bot]` login, asserts
no `api graphql` call.

## Appendix: Skills Invoked

- `superpowers:test-driven-development` — the failing CLI test first.
- `engineering-journal` — this entry.
