---
status: shipped
opened: 2027-01-01
updated: 2027-01-01
prs: [252]
---

# Four things newcomers trip over

Callboard task `callboard.277`, from ideas I534, I535, I536, and I529. Single-PR
lifecycle for the branch `newcomer-fixes`, which merges this entry.

## Goal

Someone who sets up Callboard with a fresh home and a fresh Claude Code profile
can finish a first task, read what `status` says, trust the cleanup list, and
trust that a lane without warnings overlaps no other workspace. The faults were
found while the setup guides on callboard.cc were tested (callboard.270).

## Decision Criteria

- Each fault is checked on main (`113b91df`) first, and its test fails there.
- Text that cannot be told from a suggestion counts as typed, as before.
- The lane warning blocks nothing.

All four faults were present on main.

## Claude Code's prompt suggestion (I534)

Callboard already drops dim text from the input box. The fault needs one more
condition: Claude Code draws its own cursor. It then shows the suggestion's first
letter in reverse video and not dim, and Callboard read that letter as a draft.

What each screen sends, captured with tmux from Claude Code 2.1.358 (`^[` is ESC):

| Input box | Bytes after the marker |
| --- | --- |
| Suggestion, Claude Code's cursor | `^[[7mo^[[0;2mpen it^[[0m` |
| Suggestion, the terminal's cursor | `^[[2mopen it in the browser^[[0m` |
| Suggestion cut at 48 columns | `^[[7mo^[[0;2mpen hello.html in the browser and check that…` |
| Typed `open it`, cursor at its start | `^[[7mo^[[0mpen it` |
| Typed `x`, cursor on it | `^[[7mx^[[0m` |
| Typed `/model `, cursor at its start | `^[[7m/^[[0mmodel^[[38;5;248m[model]^[[39m` |

- The first and third rows come from a fresh profile that talked to a local
  stand-in for the API, so no account was used. The second comes from an
  existing profile. Which setting chooses the cursor was not found:
  `CLAUDE_CODE_NATIVE_CURSOR=0` and another `tui` setting did not change it there.
- The rule (`SUGGESTION` in `src/adapters/tmux.ts`) takes the whole box: one
  letter in reverse video, then dim text to the end of the box on one line.
  Typed text is never dim after the cursor, and argument hints are gray, not dim.
  Anything else counts as typed, including a suggestion of one letter.
- Delivery types into a box that shows a suggestion. A paste replaced the
  suggestion, and Enter alone on one sent nothing.
- Codex 0.179.0 shows its placeholder all dim, before and after a turn, which
  Callboard already read as empty. agy 1.6.7 shows an empty box in a new session.
  Its box after a turn was **not seen**: the account's quota was spent.

Turning suggestions off at launch was the other choice. It would take a feature
from the developer's own session, and would do nothing for sessions already running.

## "the developer" in place of a name (I535)

`status`, the console, the watcher's output, and a resumed session's prompt share four texts
that named Yao. All four now say "the developer": agents read them too, and "you"
would mean the agent there. The value `waiting-on-yao` stays in the code and in the
`predictions` table, and is never shown.

## The cleanup list (I536)

The sweep listed every large directory in the temp directory, each with a command
that deletes it. It now lists the temp files of ended sessions that Callboard
launched, by the directory each launch recorded. Test directories and leftover
tmux sessions are listed as before. Someone who used the list to find other large
temp directories loses that; `callboard cleanup temp <path>` still removes one they
name. The sweep also no longer measures the directories it does not list.

## Folders inside another workspace's (I529)

`lanes show`, and `plan`, compared repositories with repositories and looked for
one profile bound twice. They now compare a lane's profiles, repositories, tracked
repositories, and worktrees with each other workspace's, by where each really is.
Each of the two workspaces gets a warning, which says which lane can read, or read
and write, what.

- The warning names the closest folder around the other's, and the access is read
  from the lane's binds as bwrap mounts them: the most specific one wins. Two
  versions that judged access by the kind of folder were wrong. The first gave a
  worktree its repository's read access (round 1 of the review). The second gave a
  read-only repository the write access of a profile around it, and missed that
  authors write `pr-bodies/` inside their repository (round 3).
- Main already warned of repositories that overlap, with one wording for both
  workspaces: "this lane sees its worktrees there". That is right for a repository
  both use. For one inside another it told the inner workspace that its lane sees the
  outer's work, when only the outer's lane sees the inner's (the advisor's B493.1).
  The old wording now stays for one shared repository alone.
- A worktree in its own repository gets no line of its own where the repository
  already speaks for it. Otherwise two workspaces that share a repository would get
  one for every worktree.

## A test that raced with the fake `gh`

Not one of the four: added here at the developer's request (Q428), in a commit of
its own. CI failed on PR #252 (run 53129613860) in `cli-draft-pr`, "close leaves the
draft open…", which timed out after 144 s. The fake `gh` logs `pr create` before it
writes the PR's file. The test waited for the log line alone, then set the PR's
fields, and the fake's later write replaced them. It now waits until the fake has
removed its `lose` file, which it does after the write.

The fake was slowed by 1.5 s in two places, in copies of the repository. Between the
log line and the write, the old test failed the same way. Between opening the PR's
file and filling it, a wait for the PR's state, the first version of this fix, failed
with `Unexpected end of JSON input` (round 6 of the review). The new wait passed both.

## Results

Each test failed before its change:

| Test | Failure before |
| --- | --- |
| `harness`, "Claude Code's prompt suggestion is no draft…" | `'o'`, expected `''` |
| `queue`, "a started task missing its reviewer…"; `turn-errors`, "a prompt to go on that may have been typed…" | no match for "waiting on the developer", "needs the developer" |
| `delegate`, "the sweep lists an ended Callboard session's temp files…" | two more items, for another session's and another program's directory |
| `cli-namespace`, "lanes show warns, for both workspaces…" | `[]`, expected the warning; its worktree case failed again before worktrees were added |
| `cli-namespace`, "lanes show names the access a worktree gives…" (after round 1) | "repository … holds …: this lane can read it", expected "worktree … holds …: this lane can read and write it" |
| `cli-namespace`, "lanes show names the access of the mount that wins…" (after round 3) | "can read and write it" for the repository in a written profile, and "can read it" for `pr-bodies/`: each the other's |
| `cli-namespace`, "lanes show says which lane reads the other's files…" (after the advisor's read) | both previews: "also holds workspace …'s work: this lane sees its worktrees there" |

The end-to-end tests that quoted the old wording or the old list were changed with
them: `e2e-docs`, `e2e-exchange`, `e2e-launch`, `e2e-solo`, and `e2e-resources`.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging` — reproducing the suggestion before the fix.
- `superpowers:test-driven-development` — failing tests before each fix.
- `superpowers:verification-before-completion` — checks before submitting.
- `engineering-journal` — this entry.
- `review-exchange`, `superpowers:receiving-code-review` — answering the review.
- `technical-prose` — wording of this entry and the docs.
