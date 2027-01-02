---
status: shipped
opened: 2027-01-01
updated: 2027-01-01
prs: [258]
---

# Keep private names out of every part of a push, and change the list safely

Callboard task `callboard.282`, for ideas I519, I552, and I555. Single-PR
lifecycle: the branch `private-names` merges this entry.

## Goal

A name in `privacy.names` is found wherever a push or a PR shows it, and the
developer can change the list without losing a name by accident.

## What main did

All three were still there on main at `109d66b0`.

- **I519.** `scanBranch` read each commit's changes and message, and the
  branch name. A commit made with a private name in its author or committer
  was pushed.
- **I552.** `pref set privacy.names` replaced the list and did not say what it
  dropped. `pref show` with no scope gave the global list alone, though the
  count shown elsewhere said that was the place to read a workspace's list.
- **I555.** Published text was not checked again. Callboard checks a title and
  body before it opens a PR, sets the text, or restores it, and a briefing
  before it posts it. A PR's polls read the title and body back, only to
  compare them with the approved ones. Nothing read them, or a posted
  comment, against a list that had changed since.

## Decisions

**An identity is the developer's to change (I519).** A place reads "the author
of commit abc1234" or "the committer of commit abc1234". The match may be the
developer's own name or address, so the author is told to ask and not to pick
another identity. The `[private-name]` item gives both ways on: dismiss it, or
set another `user.name` and `user.email` and have the commits made again. A
later commit with the same identity is held again, as every new commit is.

**Git's answers are read as NUL-parted records.** The messages were parted by
the byte 0x01, which a message or an identity may hold, so the rest of that
record was skipped unread (review round 1 found it for identities; messages had
it on main too). An answer that is not one whole record for each commit is now
`Unscanned`, which holds the push.

**The developer's git settings do not decide what is found.** The advisor
found that `i18n.logOutputEncoding` could garble an accented name in a message
or an identity. Two more settings did harm. By default git escapes accented
letters in a path, so such a name there was missed, on main too. And with
`log.showSignature` a signed commit's lines made the new reader refuse git's
answer, which would have held every such push. Each git read of the check now
sets all three.

**Paths come from git's list of them.** They were read from the diff's `+++`
and `rename to` lines, which an empty or a binary file has not, so a name in
such a file's path was missed, on main too (review round 4). The list leaves
out deleted files, as before. The diff is then read for its added lines alone,
and only what stands before a file's first hunk is its header. An added line
`++ x` shows as `+++ x`, and was taken for one: on main its name was reported
as a path, and after the change above it was missed (review round 6).

**Earlier checks are made again, once.** A commit found clean before this
change may hold a name in its author. The key a check is kept by now says that
authors were read. A check with the older key is made again, and a dismissal
stands unless the new check finds more. This needs no change to the schema.

**Names still show only in the developer's unscoped view (I552).** The idea
suggested that `pref show --workspace W` show them. That is a scoped view, so
it still gives a count. `pref show` with no scope now lists each workspace's
own names below the global ones. `pref add` and `pref remove` change some
names and keep the rest. Removing a name that is not on the list changes
nothing and fails: a misspelled name would otherwise seem removed. Output and
the log give counts, never names.

**The poll checks what the PR shows (I555).** It already reads the title, the
body, and the comments, so the check needs no new read, except of the
repository's visibility when a name is found. It runs on a poll that brings
nothing new too, since only the list may have changed. Comments count only
when they start with Callboard's briefing marker. Callboard raises an item and
writes nothing to GitHub. `private-name dismiss --pr` dismisses what the PR
shows and leaves a held push held. The first version dismissed both at once,
so a name that may stay in the text could have let another be pushed (review
round 1). A dismissal holds for a name in that text on any
line, so an edit elsewhere in the body does not ask again.

## Results

Each new test was run before its fix and failed. The one for a PR's text and a
held commit together stopped at an earlier assertion, on a name in the scoped
view, so its part on separate dismissals was not seen to fail.

- `test/cli-private-range.test.ts`: for an author's address and a committer's
  name, for a check from before, and for git failing to read who made the
  commits. Before the fix the branch was pushed in the first and the last, and
  the second found nothing.
- The same file: a commit whose author and one whose message hold the byte 0x01
  were pushed.
- The same file: a branch with an accented name in an author, a message, and a
  path was pushed, and a clean signed commit was held.
- The same file: of an empty, a binary, and a renamed file with a name in the
  path, only the renamed one was found.
- The same file: a file with the lines `++ /dev/null`, `++ Umbrella`, and
  `for Umbrella` had the name in the second missed, and in the third reported
  at the wrong place.
- `test/cli-pref.test.ts`: `pref add` was refused as unknown.
- `test/cli-publish-briefing.test.ts`: no item appeared for a name added after
  the PR was open.

## Known limits

- A merged PR is no longer polled, and attention lists no closed task, even
  where a later poll of its PR finds a name. So a name added then is not
  reported. The guide says to look on GitHub. Proposed as an idea.
- The content of a file git treats as binary, or one whose attributes say
  `-diff`, is not read for names. It was not on main. Proposed as an idea.
- `[pr-body-edited]` quotes the PR's text in scoped views, also where that
  holds a name marked private since. It did before this change. Proposed as an
  idea.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: each test failed before its fix.
- `engineering-journal`: this entry.
