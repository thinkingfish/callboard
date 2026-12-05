---
status: shipped
opened: 2026-12-04
updated: 2026-12-05
prs: [104]
beta_skills: [pr-guide]
---

# Keep test homes and runs from breaking each other

## Goal

Stop one test's home, tmux server, or run root from being disturbed by
another test or another run. #99 (callboard.110) fixed the largest cause,
a sandboxed runner's startup sweep. This entry takes in the four reports
that remained: I178, I122, I142, and I14.

## Decision Criteria

Written after the work started, from the task's brief:

1. Two homes, in one run or in two runs at once, can never hold the same
   tag at the same time. A test forces the collision and fails before the
   fix.
2. I122, I142, and I14 are each reproduced or explained from evidence, and
   what is still broken is fixed.
3. The collision test and the end-to-end files I122 names pass 8 copies at
   once, three rounds, under the machine's usual load.
4. A full `callboard check` passes on the final commit.

## Scope

In: tag claims for test homes, the run's sweep and leftovers check, and
the test directories that `setup` and test files make. Out: the close
test and the runner-admission tests (other tasks in this batch), and
which files a check runs (#101, callboard.109).

## Evidence

### I178: two homes on one tag

A home's tag is 4 hex digits of a hash of its path. Before this change,
`freeHomeDir` took a tag when no real home had it and no socket file
existed for `cb-test-<tag>` (`tagFree`). A home's socket appears only when
its first tmux command starts its server. Two homes made inside that
window, in one run or in two, could take the same tag.

Reproduced deterministically by `test/e2e-tags.test.ts`: it makes one
home, then a second in a directory found by brute force to hash to the
same tag, and launches a pair in each. On the rule before this change
(this commit's helpers with `freeHomeDir`'s old test put back), it fails
in 4.5 s with the idea's symptom:

```
'L1 author: tmux new-session: duplicate session: cb657f-demo-1-author-L1',
'L2 reviewer: tmux new-session: duplicate session: cb657f-demo-1-reviewer-L2'
```

The first version of the test launched the first home before making the
second. It passed on the old rule, because the first server's socket
already existed. The window is only between making a home and its first
launch, so the test now makes both homes first.

`test/tag-claims.test.ts` starts 8 processes at once, each making a home
in a directory that hashes to one tag. On the old rule all 8 took it
(`homes holding cbb1b1-: …/d0, …/d13897, …` and six more).

Found while reading the sweep: a run's final `sweepRun` killed the server
of every tag its tests had ever used, and the leftovers check counted any
of those servers still running. A test lets go of its tag when it ends,
so by then a home of another run may hold that tag and run its own server
under that name. The sweep would have ended it, and the leftovers check
would have failed the run for it. Not observed; it follows from the code.

### I122 and I142: explained by #99

I122: `e2e-publish.test.ts:128` failed with `callboard: no task demo.1`
and `e2e-receipt.test.ts:96` with `unable to open database file`, in a
full check on the evening of 2026-12-03 (Pacific time). The idea was
filed at 2026-12-04T04:15Z. I142: a unit-only `check:quick` failed with
`ENOENT … mkdtemp '/tmp/cb-run-7atVOV/cb-test-XXXXXX'` at about
2026-12-04T04:00Z, its run's root gone while its runner lived.

Both fit #99's mechanism, and nothing else found removes a live root:

- Same symptoms. #99's journal entry (`2026-12-04-load-proof-tests.md`,
  I146) shows the same pair from the root sweep: a command right after
  `client add` found no client, and `rows()` could not open the
  database. A root removed under a running test gives exactly I142's
  `mkdtemp` ENOENT for the next test directory.
- Same files running together. With end-to-end files four at once,
  alphabetically, `e2e-publish` (26th) and `e2e-receipt` (28th) ran in
  the same window, as #99's failing files did.
- The cause was present. #99 merged at 2026-12-05T00:44Z
  (`ac1c81c`), after both failures. Before it, any runner whose pid
  namespace hid the host's runners swept their live roots. Callboard's
  database shows Codex reviewers of Callboard tasks working in the hour
  before each failure: callboard.90, .98, .99, and .101 between 03:00Z
  and 04:11Z. Codex sessions run checks in `codex sandbox`, and on this
  machine that sandbox gives a pid namespace of its own
  (`NSpid: 3`), `TMPDIR=/tmp`, and a writable `/tmp`. Measured
  2026-12-04 with `codex sandbox -c sandbox_mode=workspace-write`.
- No other remover. `sweepRun` runs only on a runner's own root and on
  roots `sweepOrphans` judges orphaned. `test/runner.test.ts` and
  `test/admission.test.ts`, the only tests that start a runner or call
  the sweep, give it a base of their own (`CALLBOARD_TEST_TMP: dir`).
  I142's brief already ruled out the watcher, `callboard cleanup tests`,
  and lanes.

Neither failed run was recorded: `callboard check` records only full
checks, the earliest at 2026-12-04T01:20Z, and none names I142's root.
Sandboxed quick checks write no admission line either. So the sandboxed runner that swept them was not
identified by pid. The conclusion rests on the matching symptoms and
timing, and on #99's reproduction of the mechanism. No new fix: #99's
root lock already prevents it. A runner from before #99 can still sweep
an older runner's root until those branches take #99 in.

### I14: directories a test leaves

At 2026-12-04 22:43 PST, `/tmp` held 53 Callboard test directories that
no running test owned, besides the roots of 3 runs in progress. Two causes
were found and reproduced.

**`setup` failed before its cleanup was in place.** 38 `cb-e2e-*`
directories hold only `repo` and `tmp`: one commit, bridge installed, no
`home`, no `proc-meminfo`. Each directory's mtime equals its `tmp`'s, so
nothing was written or removed in it after `tmp` was made. Each `setup`
stopped right after the bridge install. They came in sequences 60–70 ms
apart (for example six at 15:51:05.422–.774 and six at 15:51:08.639–.952
on 2026-12-04): consecutive tests in one process, each failing in
`setup`.

Reproduced: called inside `codex sandbox`, `setup` threw
`spawnSync bash EPERM` and left a directory of exactly that shape. In
that sandbox every `execFileSync` whose standard input is a pipe reports
EPERM, although the child ran and exited 0; with standard input
`'ignore'`, all succeed. `setup`'s git calls ignore standard input, and
the bridge install was the one that piped it. The cleanup was registered
only after these steps, so the directory stayed.

**A file failed while it loaded.** `board.test.ts`, `queue.test.ts`, and
`worktree-verdict.test.ts` make a `cb-test-*` directory at the top of the
file and remove it in a file-level `after`. Run in the sandbox,
`board.test.ts` and `queue.test.ts` failed while loading and each left a
`cb-test-*` holding `repo`, the shape of 11 strays from 2026-12-01
and 2026-12-02. One more of that shape, `cb-test-AM96Zo`, appeared at
23:08 PST on 2026-12-04, while this work was under way. When a test file throws while it loads, node:test ends the
process with exit code 7, and neither `after` hooks nor the `exit` event
run. Only an `uncaughtExceptionMonitor` listener is called. Checked with
a file that registers all three and throws.

The one empty `cb-test-9aHU57` (2026-11-30 01:06 PST) may be I14's own
leftover, but nothing in it shows which test made it. A run's leftover
check, which I14 came from, already prints what is inside each
directory it reports, so another occurrence will show its source.

### Validation rounds

Method as in #99's entry: an export of `4d1ea06` (`git archive`), and 8
copies of one file started at once, each with `node --test` and a
`cb-run-*` root of its own as `CALLBOARD_TEST_TMP`. After each round, each
copy's root got `test/leftovers.check.ts` and then `sweepRun`. Load is the
one-minute load average on 16 cores at the round's start, then the
highest sample, taken every 2 s, during the round. Measured 2026-12-04,
from about 23:10 PST, while other sessions' checks ran.

| File | Round 1 | Round 2 | Round 3 | Load (start → peak) |
| --- | --- | --- | --- | --- |
| e2e-tags | 0/8 | 0/8 | 0/8 | 72 → 99, 103 → 117, 117 → 125 |
| tag-claims | 0/8 | 0/8 | 0/8 | 123 → 123, 114 → 117, 119 → 121 |
| e2e-receipt | 0/8 | 0/8 | 0/8 | 113 → 113, 89 → 119, 117 → 135 |
| e2e-publish | 0/8 | 0/8 | 0/8 | 128 → 125, 118 → 122, 66 → 66 |

Every copy passed. A round's peak can read below its start because the
first sample comes 2 s in, and the load was falling.

One `e2e-publish` copy in round 1 left a tmux server, `cb-test-cbfa0f`,
running or as a socket file, for one of its own homes' tags: the
leftovers check reported it. No other copy can have held that tag then:
every copy had ended before the checks ran, and a second holder would
have been reported as well. So a process of that test started its
server again after its cleanup killed it. The check counted it before
this change too (it then counted every tag in `tags.txt`), so it is not
new. The copy's test log, which would name any process its cleanup had to
kill, was discarded because the copy passed. Not reproduced afterwards:
4 more rounds of 8 copies at loads 19–35, and 2 rounds of 16 at loads
26–51, all passed and left nothing (64 copies). See Deferred.

After review round 1 put releases and the sweep under the claims lock,
which every `setup` cleanup now takes, the same rounds ran again on an
export of `a9e6669`, keeping every copy's log, early on 2026-12-05 PST:

| File | Round 1 | Round 2 | Round 3 | Load (start → peak) |
| --- | --- | --- | --- | --- |
| e2e-tags | 0/8 | 0/8 | 0/8 | 12 → 15, 14 → 17, 16 → 20 |
| tag-claims | 0/8 | 0/8 | 0/8 | 20 → 24, 24 → 24, 26 → 26 |
| e2e-receipt | 0/8 | 0/8 | 0/8 | 26 → 31, 30 → 34, 30 → 33 |
| e2e-publish | 0/8 | 0/8 | 0/8 | 34 → 34, 26 → 31, 27 → 29 |

Every copy passed and left nothing. No cleanup had to kill a process.
Afterwards the claims directory held only `claims.lock`, which stays,
like a run root's `runner.lock`. The machine was far less loaded than in
the first rounds.

## Design and Implementation

- **Tag claims** (`test/tmux-server.ts`). `claimTag(tag, dir)` creates
  `<TMUX_TMPDIR or /tmp>/callboard-test-tags-<uid>/cb-test-<tag>` with the
  exclusive flag (`wx`), holding the directory's path. Of any number of
  homes that try one tag at once, in any processes, the kernel lets
  exactly one create it. The directory sits beside tmux's socket
  directory, so homes that would share servers (same `TMUX_TMPDIR`)
  share claims. `e2e-cleanup.test.ts`, which runs with a scratch tmux
  directory, claims inside its scratch.
- `freeHomeDir` takes a tag only if it is no real home's and the claim
  succeeds. If claiming throws (a claims directory it may not write, say),
  it removes the directory it just made and rethrows. Review round 3
  found that it left the directory, empty, because `setup` had no cleanup
  registered yet. `claimTag` likewise removes a claim file it created but
  could not write whole. Review round 5 found that `writeSync` could write
  part of the record and report success, leaving a claim naming part of a
  path, which nothing would ever let go of. It now uses `writeFileSync` on
  the open descriptor, which writes the whole record or throws. It still refuses a tag whose server socket exists, which
  covers homes made by a runner from before this change, and a server
  that outlived its home's cleanup.
- `releaseTag(tag, within)` removes a claim only if the directory it names
  is `within` or inside it, and reads and removes it under the claims
  lock: SQLite's exclusive lock on `claims.lock` in the claims directory,
  the kernel lock #99's run roots use. Making a claim needs no lock.
  Review round 1 found that without the lock, two runners sweeping one
  orphaned root could both read its home's claim. The second then removed
  the claim a new home had made after the first let go, so a third home
  could take the same tag. The first version argued that only one remover
  ever touches a claim, which two sweeps of one root disprove.
- **Stale claims.** A claim outlives its home only when its process dies
  without cleanup (SIGKILL). Then the run's sweep at its end, or the
  next runner's orphan sweep, lets go of it. Outside a run, it stays,
  and its one tag of 65,536 is never taken again. A claim is never taken
  over from a home judged gone: two homes judging at once could both take
  it.
- **The run's sweep** kills a tag's server, and the leftovers check looks
  for it, only while the run holds the tag (`holdingTag`). It holds the
  tag through a claim one of its homes still holds, or, when no home
  claims it, through a claim made for the run then and let go of right
  after. Either way it holds the claims lock throughout, so no home can
  claim the tag, and no other sweep let go of it, between the look and
  the kill. A tag a home outside the run claims, or a claim being
  written, is skipped. The leftovers check also fails on a claim still
  held by one of its run's homes. Review round 1 found that the first
  version checked the claim and then killed by name: a home of another
  run could claim the tag and start its server in between, and the sweep
  ended it.
- **`setup`** claims and records its tag first, then registers a guard
  (tracked for exit and signals, and in `t.after`) that removes the
  directory and lets go of the tag until the full cleanup is in place.
  The full cleanup lets go of the tag last, after the server is gone. The
  bridge install's standard input is now `'ignore'`. `setup(t, { tries })`
  takes directories to try first, for the collision test.
- **`fileTempDir()`** (`test/helpers.ts`) is for a directory a test file
  makes as it loads. It is removed after the file's tests, at exit, and,
  through an `uncaughtExceptionMonitor`, when the file fails while
  loading. node:test survives an uncaught error inside a test, so the
  monitor acts only before the first test starts: a root `beforeEach`
  clears the flag. A root `before` would not do, because node:test runs it
  as soon as it is registered. The three files above use it, and
  `e2e-cleanup.test.ts` does the same for its scratch directory.
- Tests: `test/e2e-tags.test.ts` (forced collision, then launches in both
  homes; one home's cleanup leaves the other's sessions alone; it passes
  with `CALLBOARD_TEST_SHARED_TMUX=1` too, since review round 1),
  `test/tag-claims.test.ts` (claim rules; 8 processes, one tag; a claim
  arriving mid-sweep; two sweeps of one orphan in two processes, in the
  order review round 1 forced), and a new case in
  `test/e2e-cleanup.test.ts` (the sweep spares a server whose tag another
  run claimed since, and lets go of its own homes' claims). The two
  ordering tests fail without the claims lock and without the sweep's own
  claim, respectively. The two-sweeps test kills and reaps its releaser
  processes when it ends, and each releaser gives up after 120 s on its
  own. Review round 3 found that a failure before a gate opened left a
  releaser waiting forever, so the run never exited. With a failure forced
  there, the run now reports it and exits in 3 s. A failed claim is
  tested with a regular file where the claims directory belongs, which no
  user can write into (round 5: root writes a read-only directory). A
  short write is tested under `prlimit --fsize=8`; it fails with
  `writeSync` and passes now.

## Outcome

Shipped on branch `test-home-isolation`, PR #104. The review converged
at round 7 on `e3f9379`. Rounds 1, 3, and 5 brought findings, each fixed
and verified as Design and Implementation describes. Some have a test
that fails without the fix; others were checked by forcing the failure
in review:

- The sweep and leftovers check acted on a tag after checking its claim,
  not while holding it.
- Two sweeps of one orphaned root could both release its home's claim.
- The collision test expected distinct servers in shared tmux mode.
- A failure before a gate opened left a releaser process waiting.
- A failed claim left the directory `freeHomeDir` had just made.
- A short write left a claim naming part of a path.
- The failed-claim test expected a mode-0500 directory to refuse writes,
  which root, overriding permissions, can still write.

Against the decision criteria:

1. Met. Each home claims its tag before taking it. `e2e-tags.test.ts`
   and `tag-claims.test.ts` fail on the rule before this change and pass
   on it.
2. Met. I178 is fixed. I122 and I142 are consistent with #99's sweep,
   which #99 already fixed; nothing new was needed. I14: the two ways a
   test still left a directory are reproduced and fixed. The one empty
   directory is not attributed.
3. Met: 96 of 96 copies passed on `4d1ea06`, at loads up to 135, and 96
   of 96 on `a9e6669` after review round 1, at loads up to 34. The
   claim-write fixes of rounds 3 and 5 were not stress-tested. One copy
   on `4d1ea06` left a tmux server, not reproduced in 160 more copies
   (Deferred).
4. Met. The reviewer's `callboard check` passed on `e3f9379` on a clean
   tree: exit 0 in 4m 43s, with the leftovers check.

Ideas this resolves, for the lead to mark done when the PR merges: I178,
I122, I142, and I14.

## Deferred or Reopen Items

- Other test files still pipe standard input to synchronous spawns, which
  Codex's sandbox refuses. `board.test.ts` and `queue.test.ts` fail there
  while loading; they now leave nothing behind, but they still fail. Not
  changed here: whether Codex sessions should run tests inside that
  sandbox at all is a separate decision, proposed as an idea from
  callboard.112.
- Strays from before this change remain in `/tmp` (38 `cb-e2e-*`, the
  `cb-test-*` ones, and a `cb-run-review104-*`). `callboard cleanup tests`
  removes them; this effort did not.
- Reopen I14 if a run's leftover check reports a directory again. Its
  message already names what is inside.
- A tmux server that outlived its test's cleanup, once in 96 copies at a
  load of about 125 (see Validation rounds). A server started after
  cleanup is also why `freeHomeDir` still refuses a tag whose socket
  exists, though the tag's claim is gone. Reopen with a run whose log
  shows the cleanup's `killed processes still running` line, or with the
  leftover's tag found in a kept log.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — "Include the revision or environment when it limits
  which changes the result supports" kept the stress counts tied to
  `4d1ea06` and `a9e6669`, and made the body say that the later
  claim-write fixes were not stress-tested, instead of letting 96/96
  stand for the final commit.
- **Confirmation** — "A material limitation belongs in the opening" put
  the mixed-version limit (runners without this change make no claims)
  right after the mechanism, ahead of the validation, in a body cut from
  475 to about 424 words for the repository's length preference.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
- `pr-guide` (beta) — the body of PR #104.
