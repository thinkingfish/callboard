---
status: shipped
opened: 2026-12-31
updated: 2026-12-31
prs: [243]
---

# Check every commit a push would publish for private names

Callboard task `callboard.268`, for idea I399. Single-PR lifecycle: the branch
`private-push` merges this entry.

## Goal

A push gives a public origin no commit that holds a name marked private,
whoever made the commit and whichever local branch holds it.

## The problem

Still there on main at `fe26427`: `test/sim-close.test.ts` reproduces it. The
check read the commits since `forkPoint`, the newer of the merge bases with
`origin/<base>` and the local base. A commit that only the local base held was
left out, and the push published it. On a stack, the commits below the task's
own were left out the same way.

## Decisions

**Only origin's base counts as published.** The range starts at the merge base
with `origin/<base>`. That is never later than where the old one started, so
nothing passes that was held before. `forkPoint` is unchanged: its other
callers measure a task's own change. Origin's other branches could be left out
too, but a branch there may be deleted or rewritten. Such commits are read
again, which is too much and never too little.

**GitHub is asked before a push.** `origin/<base>` can be wrong in one harmful
way: it holds commits GitHub no longer has, as after main was rewritten to
remove a name. `nextPublish` has a new condition, `scanHolds`, before a push
and a forced one. It reads the base's head on GitHub, fetches it when it
differs, and checks again if GitHub lacks what the check left out. The read is
made only where names are marked private and origin may be public. What GitHub
said is kept until `origin/<base>` moves. The first version kept it only in the
check's record: the author's prompt and `private-check` still went by the old
copy, so the check came out clean for the very commit that was held (review
round 1). While the
head is not here and cannot be fetched, the push waits, and the log says why.

**A check records where it read from.** `private_checks.read_from`. A check
counts while it read at least the range needed now. Older rows have none and
are made again. A dismissal is kept unless the new check finds more.

**The author is told a reset that works.** The prompt named the local fork
point, and resetting there leaves the name in. It now names where the branch
left origin's base. With no `origin/<base>` it says to fetch first, and to
ask the developer if that fails. On a stack,
or where GitHub has no such base, it names where the task's own commits start,
and says to ask the developer about a name below them.

**A read that fails is not a clean one.** The check took a failed `rev-list`,
diff, or log for empty output, and the push went out unread. It now throws
(`Unscanned`), so that no caller can take it for a result: nothing is
recorded, the push waits, the log and attention say why, and `private-check`
exits 2. The lead asked for this here, not as a later idea. The same holds
where git cannot give origin's address, which had read as "no origin". The
check just before a push may read more than the pass's first one, as when git
fails between them, so what it finds counts first (review round 4). A merge
base that git cannot give already made the check read every commit.

**All push paths.** First pushes, later ones, and forced ones after a rebase go
through `publishPass`, so they share the check. `callboard ci run` pushes
nothing: it asks GitHub to test commits it has.

## Results

- `test/cli-private-range.test.ts`: seventeen cases. All but two failed before
  the fix they are for. The one where `merge-base` fails holds what was so
  already, and the one for the last confirmation before a push was tried with
  that line taken out.
- The simulator's scenario runs as a plain test, and I399 is gone from
  `test/sim/known.ts`. Seed 142 with `--closing` passes.
- Three changes to the simulator: its origin now has `main`, and its author
  resets to the commit the prompt names. It used to reset to the local main,
  and never got the name out. And where GitHub's merge of a PR conflicts with
  an old draft only the local main holds, the PR's side stands.
- Simulator sweeps, 90 seeds. 101 to 150 with `--closing`: 42 closed, 4 hit the
  known I400, 2 stalled, 2 failed. Seed 148 failed in the simulator's own
  merge, which the third change fixes: it closes now. Seed 129 breaks a rule
  about advice, on main without this change too, and is proposed as an idea.
  1 to 40 with `--drafts`: 38 closed, 2 stalled, none failed. All four
  stalls happen the same way on main.

## Known limits

- A name in a task's commits holds the tasks stacked on it too. Each needs its
  own dismissal, and its author is told to ask the developer, also while the
  author below is removing the name.
- A name in a commit's author or committer is not looked for. That was so
  before, and is proposed as an idea.
- Git's answer to one question is read up to 64 MB. Where the text of one
  commit's changes, or of all the messages together, is longer, the push waits
  until the developer steps in.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging`, `superpowers:test-driven-development`:
  the tests were run and failed before the fix.
