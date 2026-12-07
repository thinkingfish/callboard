---
status: shipped
opened: 2026-12-07
updated: 2026-12-07
prs: [121]
beta_skills: [pr-guide]
---

# The tests that still fail now and then

## Goal

Every test passes on current main under the machine's usual load, in a
full `callboard check` (which records the coverage map) as well as in
`npm test`, and side by side with other runs. Earlier rounds fixed what
their ideas named (#99, #102, #103, #104, #108). This round starts from
the failures still in the check logs since 2026-12-04, then sweeps for
failures nobody has filed (task callboard.139).

## Decision Criteria

From the task's brief, written before the work:

1. Each failure on record is fixed, or shown not to reproduce in a
   measured run and recorded as such.
2. Each fix is shown by a stress run, or a deterministic test of the
   race, that fails at least once before it and passes after it.
3. The cause is fixed, not the budget: a timeout is raised only where a
   measurement shows the work itself takes that long under usual load.
4. The sweep's findings are fixed or filed as ideas labeled `bug` and
   `testing`.
5. A full `callboard check` passes on the final commit.

## Scope

In: the five failures on record, a sweep of the full suite side by side
on main, and the test infrastructure they lead to. Out: product changes
beyond what a cause needs.

## Evidence

Measured on 2026-12-06 and 2026-12-07 (PST), on main at `edbcd29`.

### Method

As #99 and #104 did: an export of a tree (`git archive`, or the
worktree's tracked files for a fix), and N copies of one file, or of one
test (`--test-name-pattern`), started at once, each with its own
`cb-run-*` root as `CALLBOARD_TEST_TMP`, then the leftovers check and the
run's sweep on each root. "With coverage" loads `test/coverage-preload.ts`
with `CALLBOARD_TEST_COVERAGE` inside the root, as `callboard check` does.
Load is the one-minute load average on 16 cores at a round's start, then
its peak, sampled every 2 s. A "failing revision" is the commit whose
check logged the failure, exported the same way.

### 1. e2e-cleanup: "server exited unexpectedly"

The test kills its tmux server, then at once starts a session on the same
socket. `tmux kill-server` returns before the server has exited (tmux 3.6:
it lived about 7 ms longer here), so the new client can reach the dying
server, which exits under it. The socket file stays behind, so it cannot
mark the end.

| Run | Before (main) | After |
| --- | --- | --- |
| shell loop: `kill-server`, then `new-session` on the socket | 191/300 failed | 0/300 (waits for the old server's pid) |
| the test alone, 16 copies at once, 5 rounds, load 3–8 | 3/72 | 0/80 |
| side by side, 16 + 16 copies, 6 rounds, load 6.5 → 26 | 1/96 | 0/96 |

So 4 of 168 copies failed before (2.4%, close to the 2 in about 140
checks on record) and 0 of 176 after. Only this test starts a server
again on a socket it killed: `killServer` in `test/tmux-server.ts`
removes the socket file, so a later server makes a new one and never
meets the old.

### 2. A test directory left holding only `home/spool/<entry>`

Both on record are `cb-e2e-*/home/spool/<ms>-hook-<id>.json`, nothing
else: a hook's spool write (`writeSpool` makes the spool with its
parents). Both were written 70–90 s into the end-to-end tier.

Node 22.23's `rmSync` stops, with `ENOTEMPTY`, at the first directory it
already emptied that is no longer empty when it removes it. A stand-in (a
test-sized tree, and one write shaped like `writeSpool`'s at a random
moment during the removal) made it throw in 147 of 150 tries, and left
`home home/spool home/spool/001-hook-x.json`, exactly the shape on
record, in 149. The cleanup ran inside `track`, which swallowed every
error. So the cleanup stopped at the throw, and its second pass, written
for "a process the scans missed that wrote the directory back", never
ran. With a writer whose environment names no home, so the scans cannot
see it, which writes once when the removal begins (setup's own cleanup,
16 copies at once, 3 rounds, load 12 → 21):

| Tree | Copies that left the directory | Cleanups that stopped on a throw |
| --- | --- | --- |
| main | 48/48, each `home, home/spool, home/spool/001-hook-late.json` | all (the error was not reported) |
| this branch | 10/48 | 0/48 |

The 10 after the fix are writes that landed once the cleanup had ended:
32 processes at once, half of them spinning writers, held some writers
back. No cleanup can remove what is written after it ends by a process it
cannot see, so that test was replaced by the deterministic one below.

Which process wrote, unseen, is not found. `processesOf` finds a home's
processes by `CALLBOARD_HOME` in `/proc/<pid>/environ`, and the cleanup
waits for three empty scans. A scan takes about 20 ms here (742
processes), so the three span about 120 ms. A process in `execve` reads
as having no environment, but `bin/callboard`'s chain (`env`, `bash`,
`node`) showed none for at most 0.2 ms in 60 starts at load 11. Neither
failing log has a cleanup's "killed processes still running" line, which
two other logs do have, so no scan saw the writer. A diagnostic build (a
hook that logs when its home is missing, every hook delayed 300 ms, each
cleanup logging its scans and removal) ran 4 copies with coverage of each
of the 11 end-to-end files running at that point in the tier (load 13 →
30): 129 cleanups, every copy passed, no hook found its home missing, no
removal threw, and no cleanup needed a second removal. `advisor-pool`,
the one file running at that point in both failing runs, also passed 12
copies with coverage on main (4 at once, load 14 → 64) and left nothing.

### 3. e2e-namespace: "timed out waiting for the briefing written"

Every recorded failure of the laned tests is on a commit that never
reached main: `79100ca` (both its runs, 4 tests each), `2713e468` (7), and
`d6b3f5e7` (1, an agy advisor branch). The `79100ca` failures are the
coverage preload's "failed writes spin" bug, which the coverage-map
entry (`2026-12-06-coverage-map-complete.md`) records and which was fixed
before #112 merged: a lane's `callboard hook` looped forever, so its fake
agent waited on it. The failing logs agree: the author's last marker is
its prompt, and nothing follows for two minutes, at 1.0–2.1× busy.

On main, with coverage, 4 copies at once, 3 rounds (load 8.5 → 15.7,
11.6 → 38.7, 37 → 64): the six laned tests passed in all 12 copies, each
whole test in 5–48 s against 120 s per wait. (Test 2, that a lane hides
the host's `/tmp`, failed in all 12 because the export lived under
`/tmp`, which the lane then binds; it passed in the sweep's full runs,
from a tree under the home directory.) The budget stands.

### 4. Once each

**`e2e-prwatch.test.ts:102`** (the `[merged]` text). The failing revision
(`446fdfb`, the post-merge-close branch) read attention while the author
was still in its turn on the merge prompt, so the item named the session
too. #114 added a wait for that turn's end before merging.

**`coverage.test.ts:205`** ("its marker says it has unwritten work"). The
failing revision (`791414c`, the coverage branch) made the directory
unwritable with `chmod`; before #112 merged, the test came to take the
dump's temp paths instead, and the marker came to be written in place.

| Test | Failing revision | Main |
| --- | --- | --- |
| prwatch, 6 + 6 copies side by side, 3 rounds, load 34 → 64 | 2/18 | 0/18 |
| coverage, 16 copies, 5 rounds, load 24 → 39 | 42/80, the same message | 0/80 |

### Sweep

Six full runs of `npm test` on `edbcd29`, two at a time side by side,
through the test queue, at loads of about 12–40 while other tasks' checks
ran. Runs 1–5 set `CALLBOARD_COVERAGE_MAP`, so each recorded the coverage
map as `callboard check` does; run 6 did not.

| Runs | Unit and CLI files | End-to-end files | Leftovers |
| --- | --- | --- | --- |
| 1–2, from an export | failed only where a test needs `.git` or `node_modules` (`runner`, `sandbox-io`, `cli-check-scope`, `cli-console-health`), which an export lacks | 38/38 passed, twice | none |
| 3–6, from a detached worktree of main | 100/100 passed, four times | 38/38 passed, four times | none |

Runs 5 and 6 ran while the CPU gate held files back for 344 s and 228 s.
Nothing failed that the brief did not name, so nothing new was filed.

The check logs since 2026-12-04 hold other failures. Each is on a branch
of its own and was fixed before main: the tick-lock cluster, "unable to
open database file", a close test, and the queue's counts on 2026-12-04
(before #99, #103, and #104); two tick-lock tests across midnight on the
branch that became #117. "A run that ends logs what it added" failed
three times on 2026-12-04, from the fake machine's files rewritten on a
timer (I181), which #102 replaced. It passed 24 of 24 copies on main and
24 of 24 on `d6dde101`, one of the failing revisions (8 + 8 at once, 3
rounds, load 12 → 16), so that run does not reproduce it either way.

## Design and Implementation

- `test/e2e-cleanup.test.ts`: the restart test reads the server's pid
  before `kill-server` and starts the new server once that process has
  exited (`waitGone`, 10 s stretched on a busy machine). An exited server
  that nothing has reaped yet (state Z in `/proc/<pid>/stat`) counts as
  gone: review round 1 found the test timing out under a child subreaper
  that reaps only the test's process, as some container inits do.
  Reproduced so, and passing so after; the revised test passed 80 of 80
  copies again (16 at once, load 26 → 29).
- `test/helpers.ts`: `removeHomeDir` removes a test's directory, ending
  the home's processes before each try, and tries again while `rmSync`
  threw or the directory came back, until 5 s (stretched) have passed. It
  replaces one removal and one second pass that ran only when the first
  removal returned. `track` now says on stderr when a cleanup stops, and
  why, instead of swallowing the error.
- `test/home-cleanup.test.ts`: `removeHomeDir` with a stand-in for
  `rmSync` that writes a spool entry partway and throws `ENOTEMPTY`, one
  that writes the directory back once it has gone, and one whose writes
  never stop, which fails at the deadline.
- `test/leftovers.ts` (`leftIn`), which `test/leftovers.check.ts` uses:
  a left directory's first 40 paths, with the text of each spool entry
  (a `.json` file in a `spool` directory), at most 2 KiB of it, so a
  stray entry names its event, launch, and harness. It follows no link:
  a link is listed by its name, and an entry is opened with `O_NOFOLLOW`.
  Review round 1 found that the first version read a small file through
  a link, so a link in a left directory showed a file outside the run;
  the recursive `readdirSync` the check had used before also listed what
  a linked directory held. Review round 3 found the same for a left
  entry that is itself a link to a directory: the walk listed its
  target. `leftIn` now looks at the entry with `lstat` first and
  reports a link as `(a link, not followed)`. `test/leftovers.test.ts`
  covers all three.

## Outcome

Shipped on branch `flaky-tests-3`, PR #121. The review converged at
round 5 on `0011d01`. Rounds 1 and 3 brought findings, each fixed with a
test as Design and Implementation describes: a symlink the leftovers
report read or walked (round 1, and in round 3 the case where the left
entry is itself a link), and a server counted as running while it was a
zombie (round 1). `callboard check` on `0011d01`, clean tree: passed
(5m 12s; 79 unit, 23 CLI, and 38 end-to-end files; nothing left behind),
recorded for the commit with its coverage map.

Against the decision criteria:

1. Met. The restart race (1) and the cleanup that stopped on a throw (2)
   are fixed. The laned budgets (3) and the two failures seen once (4)
   do not reproduce on main: each was a branch's own code, fixed before
   it merged, and the failing revisions reproduce theirs in the same runs
   (except 3's, which the coverage-map entry already records).
2. Met. 1: 4/168 before, 0/176 after, and a shell loop 191/300 against
   0/300. 2: 48/48 before; after, 0/48 stopped on a throw, and the
   deterministic tests in `test/home-cleanup.test.ts`.
3. Met. No budget changed; the laned tests took at most 48 s against
   120 s per wait under coverage at load 64.
4. Met. The sweep found nothing new.
5. Met. The full `callboard check` of `0011d01`, above.

## Deferred or Reopen Items

- Which process wrote into a test's home after its cleanup's scans found
  none (2) is not known. The cleanup now removes what such a process
  writes while the directory goes; a write after the cleanup has ended
  would still be left. The leftovers check now shows the entry, which
  names its event, launch, and harness, and a cleanup that stops says
  why: reopen with that if it recurs.
- A leftover tmux server, `cb-test-cbd690`, from one check of `4cab012`
  (a branch commit before #104), is not attributed. A second check of the
  same commit left nothing, and it did not recur in this effort's runs.
  #104's journal defers a similar one (`cb-test-cbfa0f`). Reopen if a
  run on main leaves a test's tmux server.

## Skill Feedback

### pr-guide (beta)

- **Friction**: the developer asked for PR bodies of about 400 words at
  most, with decisions first. The guide says "Do not impose a fixed word
  count". The target won: I cut wording rather than numbers or limits,
  and the body for #121 came to about 440 words, its links included.
- **Confirmation**: keeping observed checks apart from the review's
  status held. The body gives the `callboard check` run and its commit
  separately from "review converged at round 5", and states the gaps it
  leaves (the unseen writer, the unattributed server) instead of a clean
  conclusion.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging` — cause before change, for each
  failure.
- `engineering-journal` — this entry.
- `review-exchange` — the author's rounds.
- `pr-guide` (beta) — the body of PR #121.

The session's context was summarized partway through, so this list may
be incomplete.
