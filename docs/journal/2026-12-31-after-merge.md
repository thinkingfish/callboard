---
status: shipped
opened: 2026-12-31
updated: 2026-12-31
prs: [248]
---

# Strand nothing when a PR merges or GitHub breaks off

Callboard task `callboard.271`, branch `after-merge`. Five faults from the bug
list, each checked on main at `19e8f17e` first. All five were still there.
Single-PR mode: the entry was written with the work.

## What was wrong, and what changed

- **A close before the merge was read stranded the task above (I517, I518).** A
  closed task's PR was never read again, so it stayed OPEN on record. The task
  stacked on it got a false `[stack]` item and was never asked to rebase. `close`
  now reads the PR first. The watcher reads it once more after the close, and
  for as long as an open task builds on its branch.
- **One merged PR stopped CI requests for a whole repository (I521).** GitHub
  answers 422, `No ref found for: X`, once the branch is deleted. That was taken
  for a refusal of the workflow. It now concerns that PR alone, which is read
  again. A repository stopped by such an answer earlier goes on by itself.
  Callboard also asks whether a PR is open just before it sends a request of its own.
- **A 499 or a gateway's error waited for the developer (I528).** 499, 502, 503, and
  504 now count as a broken connection, unless the body holds a message of
  GitHub's own.
- **A PR lost under an earlier approved text was not recognized (I483).** The
  search compared only the newest text. It now compares every text approved for the
  task, records the PR with the one it has, and then sets the newer one.
- **`[publish]` asked about work that no longer applied (I503).** It kept a list of
  conditions beside `nextPublish`, and the two had come apart. The list is gone:
  a refused publish shows only while `nextPublish` would try it again.

## Failing first

Each test failed on the code before its fix, for the fault it names.

| Idea | Test file | Failure before the fix |
| --- | --- | --- |
| I517, I518 | `test/cli-stack-closed.test.ts`, cases 1 to 4 | `'OPEN' !== 'MERGED'`; a `[stack]` item where none is due |
| I521 | `test/cli-ci-retest-merged.test.ts`, 3 cases | the other PR's run is never asked for |
| I528 | `test/ghwrites.test.ts`, `test/cli-outage.test.ts` | one `[publish]` item where none is due |
| I483 | `test/publish-sequences.test.ts`, `test/cli-outage.test.ts` | a sequence whose PR is never found |
| I503 | `test/cli-outage-left.test.ts`, 4 of 5 cases | the `[publish]` item stays |

The first two cases for I521 were wrong at first: a stacked run already under way
stood for the new main, so no second run was due. They were corrected and run
again on the code before the fix. The edit whose reply was lost after GitHub
made it was already read back before this change; what failed was the same edit
when GitHub had not made it. Case 5 for I503 and the last two for I517 hold what
must not change.

## Decisions

- **A close waits at most as long as a pass does for GitHub**, 3 seconds. With no
  answer it closes, and the read is owed.
- **The read owed after a close ends after 7 days** unless a task builds on the
  branch. Without a limit, an upgrade would read every task closed before it.
- **A PR GitHub refuses to show keeps its `[stack]` item.** No later read would
  settle it, so the developer decides, as before.
- **500 stays a refusal.** The idea names 499, 502, 503, and 504, and a 500 comes
  from GitHub itself.
- **`HTTP 502: Bad Gateway` stays a refusal in the tests that use it**, since gh
  prints the status line as `HTTP 502: 502 Bad Gateway (URL)`. The rule follows
  what gh prints.
- **A failure behind another waits its turn.** With a refused push and a refused
  edit, `[publish]` names the push, then the edit.

## What review round 1 found

**A run after a PR that merged was neither sent nor dropped.** If both PRs were
read as open and the first merged before main's tip was read, the second was
wanted after the first, on the main that already held it. The new check before
sending held that request back, and nothing retired it, so it kept one of the
repository's two places. It is now dropped once the first PR is read as merged.
One already sent goes on, since its result may count. A fourth case in
`test/cli-ci-retest-merged.test.ts` failed first: the request had no outcome.

## What CI found

Two cases of `test/cli-ci-retest-slow.test.ts` failed on GitHub's runner. The
fault was in the test. Its setup expected one pass, which waits 300 ms for GitHub
there, to send a request, but asking whether the PRs are open now comes first and
took longer. With each call to the fake `gh` slowed by 400 ms, all eight cases on
that setup failed the same way. The setup now holds those
reads until both requests are made, keeps one back, and waits for the other to be
sent. The product was right: such a request goes in
a later pass, once, which a new case in `test/cli-ci-retest-merged.test.ts` holds.

## Outcome

It merges from the branch `after-merge`. The full check is CI's.

## Appendix: Skills Invoked

The session's context was compacted, so this list may be short.

- `superpowers:systematic-debugging`: the cause of each fault.
- `superpowers:test-driven-development`: a failing test before each fix.
- `engineering-journal`: this entry.
