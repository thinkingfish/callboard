---
status: open
opened: 2026-12-30
updated: 2026-12-30
prs: []
---

# Start every callboard command from sources stripped once

Callboard task `callboard.247`, branch `fast-start`. This is the plan,
submitted before the code; nothing below is implemented yet. The figures come
from a prototype outside the repository.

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
- The same file turns on Node's compile cache, in a directory beside the
  copies.
- Copies live in `<Callboard home>/code/`, which lanes see read-only.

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

A fake agent's turn starts two hooks, so it saves about 1.1 s of CPU. The
agent's own start goes from 240 to 55 ms of CPU (12 runs).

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

12 runs each, in a second session with less load, so compare within the table:

| `callboard hook` | Wall | CPU |
|---|---|---|
| Today | 361 ms | 643 ms |
| Only the modules a hook uses (I138) | 138 ms | 293 ms |
| Copies and compile cache | 139 ms | 183 ms |
| Both | 52 ms | 59 ms |

The light rows import `spool.ts`, `adapters/harness.ts`, and `core/docs.ts`,
and write nothing, so they are a lower bound. I138's 64 ms counted
`spool.ts` alone, but a hook also judges its prompts.

For a hook the two save the same wall time, and copies save more CPU. Copies
also serve every other command, the watcher's children, and the tests. Both are
worth having: on top of copies, loading less saves up to another 87 ms and
124 ms of CPU a hook. This task does the copies. The other stays in I138, whose
figures I will update by a proposed idea, since it touches the lane gate in
`src/cli.ts` (I422 splits that file).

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

The compile cache is Node's own. It keeps one entry per file path and uses it
only when the size and CRC-32 of the text match. An edit that keeps both has a
chance of about 1 in 4 billion. I propose to accept that for a further 20 to
40 ms of CPU a start. The reviewer may prefer to leave it out: nothing else
depends on it.

## 3. Who may write it

- `<home>/code/` is made before a lane starts and bound read-only in it. Lanes
  see no other part of the home but their own spool, status, and cache.
  `lanes.paths` and `lanes.shared` already refuse any path in the home.
- Beside the sources would not do: a lane writes its own worktree, so it could
  leave there a copy that differs from a source the reviewer read, and the
  lead's check outside the lane would run it.
- `XDG_CACHE_HOME` would not do: `lanes.paths` could name it read-write.
- In a lane, a missing copy means the file is stripped in memory, as today, and
  the failed write is ignored. The compile cache does start on a read-only
  directory (tested in bwrap).
- Codex's own sandbox, without a lane, is given only the spool of the home.
- A session outside any lane runs as the developer and can already change the
  sources. Copies change nothing there.
- After a pull, lanes would strip the changed files until something outside ran
  them. So the watcher looks at its sources' times each pass (106 `stat`s,
  about 1 ms), and when they changed, runs `callboard help` once in the
  background, which writes both kinds of copy. Times only decide when to fill,
  never what runs.
- Any error in `src/copies.cjs` falls through to Node's own loading. It writes
  only when the home already exists, so `callboard help` still creates no home.

## 4. Starts at the same time

Each copy is written to a file of its own and renamed into place. Two first
starts write the same bytes, and the last rename wins. The copy ends with a
line naming its source's hash. A copy without it (cut short by a full disk or a
power loss) is not used, and is written again. Node writes its compile cache
the same way, by rename.

## 5. What depends on a source file's path

| | Effect |
|---|---|
| `import.meta.dirname`, `import.meta.url`, `console.html`, the version shown | None: URLs stay those of the sources (tried) |
| Lines and columns in errors | The same: stripping leaves spaces, and the text has the same length (tried) |
| The "run as the CLI" test in `src/cli.ts` | None: it stays the entry file |
| `consoleworker.ts` | A worker inherits `--require` (tried) |
| `ghwrite.ts`, `notify-run`, `transpile.ts`, the fake agent | Started with the same option, through one helper that leaves it out when the file is missing, as after a switch to an older branch |
| Coverage | Same URLs and offsets, so the same map. The compile cache is off under coverage, as Node advises. I will compare the maps of one end-to-end file with and without copies |
| `test/reads-preload.ts` | Records modules as they resolve, which does not change |
| Check scope | `src/copies.cjs` is in no class, so a change to it needs the full check. It joins `covers` for the test tools' tests, whose runner uses it |

## 6. Old copies

A process holds its code in memory once loaded, and a missing copy only means
stripping again, so removing one can never break a watcher or console. The
watcher, once a day, removes copies and compile-cache files written over 30
days ago, then runs the fill above.

## 7. Tests

- `npm test` and the quick check give the run one code directory in its own
  root, filled once before the first file, and start each test file's process
  and the fake agent with the same option. So tests run what a user runs, and
  the developer's copies are never read or written.
- `CALLBOARD_CODE_DIR` names that directory. It is ignored unless it is inside
  a test run's root, as `CALLBOARD_TEST_CLOCK` is, and a test's lane binds it
  read-only.
- `CALLBOARD_CODE_COPIES=off` runs the TypeScript as today, for comparing.
- CI starts with no copy, and its fill makes them.

Written first, and shown failing, in `test/cli-copies.test.ts`, each on a small
checkout of its own with `bin/callboard` and `src/copies.cjs`:

1. A second start strips nothing. This fails today.
2. After an edit of the same size with its old times put back, the new code
   runs. The same after a branch switch and back, and in a second worktree.
3. After a file is deleted, its import fails.
4. A process in a real bwrap lane, from the binds `laneFor` gives, can read the
   copies, and cannot write, replace, or remove one. Without copies the command
   still works there. Skipped where bwrap cannot run.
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
