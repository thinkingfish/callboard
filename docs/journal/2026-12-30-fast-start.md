---
status: shipped
opened: 2026-12-30
updated: 2026-12-30
prs: [219]
---

# Start every callboard command from sources stripped once

Callboard task `callboard.247`, branch `fast-start`. The plan converged in
review round 3 and is kept below as it was. Results come first. The plan's
figures come from a prototype outside the repository.

## Results

- `bin/callboard` loads `src/copies-preload.cjs`, whose load hook
  (`src/copies.cjs`) runs a stripped copy of each source, named by the SHA-256
  of the source. `src/copies.ts` gives each lane its own directory of copies
  and removes old ones.
- The change is as planned, with these differences:
  - Node ends what it strips with a `sourceURL` line. The hook adds the same
    line. Without it, a module's whole-file span in the coverage map was about
    108 characters shorter.
  - Test files under `test/` get copies too, as their processes load the same
    helpers. Files under `test/fixtures/` do not.
  - A lane whose copies cannot be brought up to date starts with none, and the
    fill skips links. The reviewer asked for both in round 3.
  - The runner writes the copies of `src/` before its first test, unless a test
    started it. Such a run shares the outer run's directory. Reading all of
    `src/` there made the runner's own tests read what `check-scope.json` does
    not declare.

Times on the same machine, side by side, load average about 20, 15 runs each,
median wall and mean CPU:

| | Before (`bde7fcd`) | After | CPU |
|---|---|---|---|
| `callboard help` | 646 ms, CPU 860 ms | 298 ms, CPU 298 ms | 65% less |
| `callboard hook` | 622 ms, CPU 870 ms | 302 ms, CPU 299 ms | 66% less |
| `callboard status` | 656 ms, CPU 883 ms | 302 ms, CPU 310 ms | 65% less |
| First start, no copies (12 runs of `help`) | 517 ms, CPU 778 ms | 541 ms, CPU 831 ms | 7% more |

Wall time is 51% to 54% less.

**Tests.** The same nine test files (four of them end-to-end), on one commit
with copies off and on by turns, all CPU time in each run's cgroup:

| | Off | On |
|---|---|---|
| First pair | 104 s | 70 s |
| Second pair | 95 s | 86 s |

That is 22% less on average, but the pairs differ widely (33% and 10%), and
nine files are not the suite.

**Against the criteria below:**

- The three commands meet theirs, and so does the first start.
- The whole test run's is not verified on the implementation. The decision to
  go on rested on the prototype, which saved 27% of a whole run. That one
  reached every Node process through `NODE_OPTIONS`. The implementation reaches
  the test files' processes, `bin/callboard`, and the children given
  `copiesArgs()`. The whole suite is left to CI, which does not measure this.

An earlier version of this entry gave 14% less for "203 unit and CLI files".
That was wrong: it compared the runner's records, which every worktree of the
repository shares, so they held end-to-end files and other tasks' runs.

The tests that an edited, switched, or deleted source never runs old code pass
without copies too. Against a loader that names a copy by its path, all three
fail: after the edit it prints `'one 1'`, not `'two 1'`; after the switch back,
`'two 1'`, not `'one 1'`; and the deleted module still runs.

## Goal

`callboard` strips the types from about 100 files on every start. It should
strip each version of a file once, with no build step: after a pull or an
edit, the next command runs the new code.

## The proposal in short

- `bin/callboard` loads a small CommonJS file first, `src/copies.cjs`
  (`node --require`, as `src/stdio.cjs` can be). It registers a `load` hook
  (`module.registerHooks`, in Node since 22.15).
- For each `.ts` file of this checkout, the hook reads the source, takes its
  SHA-256, and looks for a copy with that name. If there is one, Node runs it.
  If not, the hook strips the source (`module.stripTypeScriptTypes`), and
  writes the copy.
- Modules keep the URL of their source. Only the text Node compiles comes from
  the copy.
- Copies live in `<Callboard home>/code/own/`, which no lane sees. A lane
  sees, read-only, a separate directory that holds copies of the installed
  checkout's current sources and nothing else.
- Node's compile cache stays off (section 2).

## 1. What it saves

Medians of wall time and means of CPU time, interleaved on the same 16-core
machine, Node 22.23.2, an empty Callboard home. "Copies" is the prototype
without the compile cache.

15 runs each:

| | Today | Copies | Copies and compile cache |
|---|---|---|---|
| `callboard help` | 443 ms, CPU 712 ms | 195, CPU 243 | 156, CPU 200 |
| `callboard hook` | 463 ms, CPU 746 ms | 185, CPU 227 | 160, CPU 205 |
| `callboard status` | 494 ms, CPU 753 ms | 219, CPU 248 | 164, CPU 210 |

`node -e 0` took 37 ms, CPU 34 ms. The compile cache alone, on today's
sources, gave nothing (`help`: 422 ms, CPU 714 ms).

A fake agent's turn starts two hooks, so it saves about 1 s of CPU. The
agent's own start goes from 294 to 67 ms of CPU (12 runs).

Whole test runs, all CPU time in the run's cgroup, tmux servers included:

| | Today | Copies | |
|---|---|---|---|
| All of `npm test`, one run each | 2201 s | 1609 s | 27% less |
| Six files (three of them end-to-end), one run each | 76 s | 65 s | 15% less |

Every test passed in all four runs. The suite took 484 s, then 404 s, but other
tasks' runs shared the machine, so take only the CPU time from these. The
prototype reached every Node process that inherits `NODE_OPTIONS`, the test
files' own among them. It did not reach processes in lanes. The compile cache
was off.

A first start, with no copies yet, costs what a start costs today (`help`,
10 runs each: 556 ms and CPU 833 ms, against 564 and 826).

So hooks and tests both gain, and the task goes on.

## Loading only what a hook needs

12 runs each, in a later session under more load, so compare within the table:

| `callboard hook` | Wall | CPU |
|---|---|---|
| Today | 501 ms | 785 ms |
| Only the modules a hook uses (I138) | 157 ms | 325 ms |
| Copies | 233 ms | 258 ms |
| Both | 67 ms | 70 ms |

The light rows import `spool.ts`, `adapters/harness.ts`, and `core/docs.ts`,
and write nothing, so they are a lower bound. I138's 64 ms counted
`spool.ts` alone, but a hook also judges its prompts.

For a hook, loading less saves more wall time, and copies save more CPU, which
is what the machine runs short of. Copies also serve every other command, the
watcher's children, and the tests. Both are worth having: on top of copies,
loading less saves up to another 166 ms and 188 ms of CPU a hook. This task
does the copies. The other stays in I138, whose figures I will update by a
proposed idea, since it touches the lane gate in `src/cli.ts` (I422 splits that
file).

## 2. Never old code

| Way | Cost each start | What can go wrong |
|---|---|---|
| **SHA-256 of each file as it is loaded** (proposed) | 2 ms to hash all 106 files; Node reads them anyway | Nothing short of a SHA-256 collision: the name is the content |
| A digest of names, sizes, and times | 1 ms for 106 `stat`s | Trusts times: an edit within one clock tick of the strip can go unseen. Any edit discards the whole copy |
| The commit, with TypeScript for a tree that is not clean | 9 ms, for two `git` processes | An author's worktree is rarely clean, so it gains nothing there. A lane does not see the checkout's `.git` |

With the proposed way, these need no code of their own:

- **Pull, edit, branch switch:** a changed file has another name. The others
  keep their copies, so one edit costs one strip (plus loading the stripper,
  about 0.1 s).
- **Switching back:** the old copies are still right, and are used again.
- **A deleted file:** Node resolves imports against the real tree, so a deleted
  file is not found, as today.
- **Worktrees:** same content, same copy.
- **Another Node:** copies are under a directory named by Node's version.

**The compile cache is left out.** It would save a further 20 to 45 ms of CPU a
start. But Node uses an entry when the size and CRC-32 of the text match, not
the text itself, so the last step would no longer be exact. Copies alone meet
the criteria below. It would also put a second kind of file, one per path, in
what lanes see.

## 3. Who may write it, and who may read it

A copy keeps its source's comments and strings, so it tells a reader what the
source does. One store for all checkouts would show a lane the text of another
workspace's worktree. (The first version of this plan had that fault.) So there
are two places:

| | Holds | Written by | A lane |
|---|---|---|---|
| `<home>/code/own/` | Copies from every checkout that uses this home | Any start outside a lane | Does not see it |
| `<home>/code/lanes/<checkout>/` | Copies of that checkout's sources under `src/` as they are now, and nothing else | Callboard, before a lane starts and in the watcher's pass | Sees it, read-only, at `<home>/code/own/` |

- `<checkout>` is a hash of the checkout's real path. A lane gets the directory
  of the checkout it runs `callboard` from, whose `src/` it already sees
  (`callboardBinds`). So it can read nothing there it could not read before.
- **Old versions go.** Filling the lane's directory writes what is missing and
  removes every copy that matches no current source. It runs before each lane
  starts, and in a watcher pass when a source's time or size changed (106
  `stat`s, about 1 ms). Between an edit and that pass, a few seconds, lanes can
  still read the text they could read just before the edit. If the watcher is
  not running, that lasts until the next lane starts. Times only decide when to
  fill, never what runs.
- The loader needs no case for lanes: it looks in one path, and the lane binds
  its own directory there, as it does for the spool.
- `code/` has mode 0700.

No lane can write either place:

- Lanes see no other part of the home but their own spool, status, and cache.
  `lanes.paths` and `lanes.shared` already refuse any path in the home.
- Beside the sources would not do: a lane writes its own worktree, so it could
  leave there a copy that differs from a source the reviewer read, and the
  lead's check outside the lane would run it.
- `XDG_CACHE_HOME` would not do: `lanes.paths` could name it read-write.
- In a lane, a missing copy means the file is stripped in memory, as today, and
  the failed write is ignored.
- Codex's own sandbox, without a lane, is given only the spool of the home.
- A session outside any lane runs as the developer and can already read and
  change the sources. Copies change nothing there.

Any error in `src/copies.cjs` falls through to Node's own loading. It writes
only when the home already exists, so `callboard help` still creates no home.

## 4. Starts at the same time

Each copy is written to a file of its own and renamed into place. Two first
starts write the same bytes, and the last rename wins. The copy ends with a
line naming its source's hash. A copy without it (cut short by a full disk or a
power loss) is not used, and is written again.

## 5. What depends on a source file's path

| | Effect |
|---|---|
| `import.meta.dirname`, `import.meta.url`, `console.html`, the version shown | None: URLs stay those of the sources (tried) |
| Lines and columns in errors | The same: stripping leaves spaces, and the text has the same length (tried) |
| The "run as the CLI" test in `src/cli.ts` | None: it stays the entry file |
| `consoleworker.ts` | A worker inherits `--require` (tried) |
| `ghwrite.ts`, `notify-run`, `transpile.ts`, the fake agent | Started with the same option, through one helper that leaves it out when the file is missing, as after a switch to an older branch |
| Coverage | Same URLs and offsets, so the same map. I will compare the maps of one end-to-end file with and without copies |
| `test/reads-preload.ts` | Records modules as they resolve, which does not change |
| Check scope | `src/copies.cjs` is in no class, so a change to it needs the full check. It joins `covers` for the test tools' tests, whose runner uses it |

## 6. Old copies

A process holds its code in memory once loaded, and a missing copy only means
stripping again, so removing one can never break a watcher or console.

- In `code/own/`, the watcher removes, once a day, copies written over 30 days
  ago. One still in use is written again by the next start.
- In `code/lanes/<checkout>/`, each fill removes what is not current. The daily
  step removes the directory of a checkout that is gone.

## 7. Tests

- `npm test` and the quick check give the run one code directory in its own
  root, filled once before the first file, and start each test file's process
  and the fake agent with the same option. So tests run what a user runs, and
  the developer's copies are never read or written.
- `CALLBOARD_CODE_DIR` names that directory. It is ignored unless it is inside
  a test run's root, as `CALLBOARD_TEST_CLOCK` is. It stands for `<home>/code/`,
  both places in it, so a test's lane is given its own directory as a user's is.
- `CALLBOARD_CODE_COPIES=off` runs the TypeScript as today, for comparing.
- CI starts with no copy, and its fill makes them.

Written first, and shown failing, in `test/cli-copies.test.ts`, each on a small
checkout of its own with `bin/callboard` and `src/copies.cjs`:

1. A second start strips nothing. This fails today.
2. After an edit of the same size with its old times put back, the new code
   runs. The same after a branch switch and back, and in a second worktree.
3. After a file is deleted, its import fails.
4. In a real bwrap lane, from the binds `laneFor` gives, with a second checkout
   that uses the same home and is not bound, and has a marker string in its
   source:
   - the lane's `callboard` strips nothing: it finds the installed checkout's
     copies;
   - the marker is in no file the lane can read under the home;
   - a marker edited into the installed checkout, then out again, is in no such
     file after the next fill;
   - the lane cannot write, replace, or remove a copy, and with none there the
     command still works.

   Skipped where bwrap cannot run. A CLI test of the binds alone runs
   everywhere.
5. A copy cut short is not used. Many first starts at once all succeed.
6. A copies directory that cannot be read or written changes no result.
7. Pruning removes only old files, and a process started before it goes on.

Tests 2 and 3 pass today, as there are no copies. To show they can fail, I will
run them against a deliberately wrong loader that names copies by path, size,
and time, and quote that failure.

## Decision criteria

Set before the implementation, against the same commit without it, side by side:

- `callboard hook`, `status`, and `help`: at least 60% less CPU, and at least
  50% less wall time.
- A whole test run: at least 10% less CPU. If it saves less, the tests' part
  (section 7's preload in test processes) is left out.
- A first start with no copies: at most 15% slower than today.

## Out of scope

Splitting `src/cli.ts` (I422), and a light path for `callboard hook` (I138).

## Appendix: Skills Invoked

- `engineering-journal`: this entry.
- `review-exchange`: the plan's review.
- `superpowers:receiving-code-review`: round 1 of the plan.
- `superpowers:test-driven-development`: the implementation.
