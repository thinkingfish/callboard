---
status: shipped
opened: 2026-12-05
updated: 2026-12-06
prs: [110]
beta_skills: [pr-guide]
---

# Make the unit phase of every check end sooner

Callboard task `callboard.117`. It carries out two ideas from the test-tiers
effort (`docs/journal/2026-12-04-test-tiers.md`, Deferred): I145, start the
unit phase's longest files first, and I144, move the session-free tests that
were left in end-to-end files to CLI files. Single-PR lifecycle.

## Goal

End the unit and CLI phase of every quick check and full check sooner, and
have every quick check run the tests that start no session but sat in
end-to-end files.

## Decision Criteria

Written after the work started, before the measurements below.

1. **Order (I145).** Over three quick checks each, alternated with main on
   the machine's usual load, the median unit phase (the later of the unit
   and CLI tiers' end, from the quick check's summary) is at least 5%
   shorter on the branch than on main. Refuted if the branch's median is
   not shorter than main's; between the two, not decided.
2. **Moved tests (I144).** Each moved test runs in `npm run check:quick`
   with no end-to-end file named, passes the CLI tier's guard (no tmux
   server), keeps its assertions unchanged, and fails when the behavior it
   checks is broken.
3. A full `callboard check` passes on the final commit.

## Scope

In: the order of the unit and CLI files (`test/run.ts`, `test/ordered.ts`,
`test/file-times.ts`), the CPU gate's report of how long it held each file,
and the moves of converged's notify tests, prwatch's closed-PR test, and
followup's read-only private-check test. Out: which tests a change runs
(#101), the coverage map, and the end-to-end phase's order.

## Evidence

All measured on 2026-12-05 on the shared 16-core machine, from two
checkouts side by side: main at `e9e235b` (this branch's base) in a scratch
worktree, and this branch at `6753e28` (the code first submitted; the
journal came after, and review round 1's fixes, which change only how
options, path spellings, and the times file are handled, after that). Each run was `npm run check:quick` with no file named, in the
order main, branch, branch, main, main, branch, after one branch run that
recorded the times; the CPU gate on, as usual. The unit phase is the later
of the unit and CLI tiers' times in the summary, each measured from the
phase's start. Load is the one-minute load average at each run's start and
end.

| run | load | unit tier | CLI tier | phase | gap | gate held |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| main 1 | 33.1 → 21.5 | 313 s | 154 s | 313 s | 159 s | 88 files, 283 s |
| branch 1 | 21.5 → 25.5 | 210 s | 201 s | 210 s | 9 s | 92 files, 184 s |
| branch 2 | 25.5 → 21.1 | 171 s | 164 s | 171 s | 7 s | 87 files, 124 s |
| main 2 | 21.1 → 22.3 | 164 s | 59 s | 164 s | 105 s | 80 files, 126 s |
| main 3 | 22.3 → 18.9 | 205 s | 79 s | 205 s | 126 s | 80 files, 172 s |
| branch 3 | 18.9 → 17.5 | 102 s | 100 s | 102 s | 2 s | 65 files, 29 s |

"Gap" is how long the phase ran on after its first tier ended. The branch
runs 73 unit and 21 CLI files to main's 72 and 18: `test/file-times.test.ts`
and the three CLI files of the moved tests.

Measured: the median phase was 171 s on the branch and 205 s on main, 17%
shorter. The load moved the runs more than the change did: the gate held
files back for 29 to 283 s per run, and in the one adjacent pair at the
same load (branch 2, main 2) the branch was 4% slower. What the order
changes shows in the gap: on main the CLI tier ended 105 to 159 s before
the phase did, as the long unit files (the runner's and the simulator's),
started late by their paths, ran on in fewer and fewer slots; on the branch
both tiers ended within 9 s of each other.

**The times recorded after branch 3** (each file's own, without the gate's
holds): 94 files summing to 733 s, so 92 s at eight at once; the phase took
102 s. The longest: runner-queue 84 s, runner 78 s, sim-scenarios 53 s,
cli-console 45 s, runner-admission 40 s, typed-hold 26 s.

**The warm-up run** had times for only four files, from earlier runs of
those files alone, so it ran nearly in path order, the other 90 files first.
It took 381 s at load 16.8 to 33.1, with the gate holding files 281 s, and
is not in the comparison.

**The moved tests** all passed in each branch run above (no end-to-end file
named), and in a run of the three CLI files alone, under the tier's guard.
Each was then run against a deliberate break in `src/`, reverted after:

| break | tests that failed |
| --- | --- |
| `src/notify.ts`: push every pass (dropped `if (!fresh) continue`) | notify's pushes once, and the delegated `[ready]` |
| `src/notify.ts`: the timeout no longer kills the process group | the notify timeout |
| `src/prwatch.ts`: a closed PR's status says "closed" only | the PR closed without merging |
| `src/db.ts`: `openDbReadOnly` never falls back to an immutable open | private-check in a read-only home |

## Design and Implementation

- **A driver around `run()`.** `node --test` sorts the files it is given by
  path, so the order cannot be set on its command line (test-tiers entry,
  "Tried and dropped"). `node:test`'s `run({ files })` starts files in the
  order given (checked with three files at concurrency 1, in node
  v22.23.2). `test/ordered.ts` calls it with the files in order, node's
  reporter (spec on a terminal, TAP otherwise) to stdout and
  `test/tier-times.ts` to the times file, as `test/run.ts` passed them to
  `node --test`, and exits 1 when a test failed. Each file's process takes
  the driver's node options, as under `node --test` (`getRunArgs` copies
  `process.execArgv`), so the CPU gate's `--import` of its preload still
  reaches each file.
- **Options keep `node --test`.** The driver reads none of `node --test`'s
  options. Node reads some of them (`--test-concurrency`, `--test-timeout`,
  `--test-shard`) only with `--test` itself (`parseCommandLine` in node's
  `internal/test_runner/utils`). And a test name filter in the driver's own
  options is applied by `run()` to the files themselves, skipping each file
  whose path it does not match: a prototype driver, run with
  `--test-name-pattern=a` on `test/c.test.ts` and `test/a.test.ts` ran only
  the second. The first version of this change kept `node --test` for
  options on the command line only, and missed that a filter in
  `NODE_OPTIONS` reaches the driver too: there it skipped a failing file
  and passed the run (review round 1). So a run that passes any option of its own
  (`npm test -- --test-...`, `--require`, a reporter), or whose
  `NODE_OPTIONS` may carry a test option, runs its unit phase under
  `node --test` in path order, as before, and records no times.
  `inheritsTestOptions` (`test/file-times.ts`) says a run may use the
  driver only when it can read every option for sure: words parted by
  whitespace, each `--name`, `--name=value`, or `--name="value"` with no
  quote or backslash inside, which node reads as `--name=value`; and no name,
  with `_` read as `-` as node reads it, a test or watch option, a config
  file, or an env file (which can carry test options or `NODE_OPTIONS` of
  their own). Anything else keeps `node --test`. It took three rounds to
  get there: round 2's fix matched the hyphenated spelling at a word's
  start, and round 3 showed `"--test-name-pattern=a b"` and
  `--test_name_pattern` still passing a failing file; round 4's fix looked
  for the names anywhere, and round 5 showed `--"test-name-pattern=a b"`,
  whose quotes node drops from inside the word. Each spelling is now in the
  runner's regression test.
- **Inside an agent's sandbox (merged with #106).** Main's #106 has
  `callboard check` and each test run add `--require="<path>/src/stdio.cjs"`
  to `NODE_OPTIONS` wherever a Node child would drop its output to a pipe,
  as in Codex's sandbox. Its quotes would have sent every run there,
  `callboard check`'s included, back to path order. The merge first took
  out that option as this checkout writes it; review round 8 showed the
  installed `callboard`, in another checkout, passing its own path, which
  still sent the run to path order. So a quoted value with no quote or
  backslash inside is now a plain word, read by its option's name, from
  any checkout. The runner's ordering test runs with this checkout's
  preload and with a copy at another path, with a space in it. A quick check takes no options, and
  `callboard check` passes none, so every check is ordered unless the
  environment carries such an option. Globs are expanded by `test/run.ts`
  already, so a run that names files or globs is ordered too.
- **Each file once, by its path in the project.** `npm test` names each
  file it is given by its path relative to the project, however it was
  spelled (`./test/x.test.ts`, an absolute path), as a quick check already
  did. `node --test` ran a file named twice once, while the driver ran it
  twice, and an absolute path missed its recorded time (review round 1).
- **The order.** `longestFirst` in `test/file-times.ts`: files with no
  recorded time first, as their cost is unknown, in the order given (unit
  files, then CLI files, each by path); then the rest by time, longest
  first.
- **The times.** After the unit phase, each file that passed records its
  time: the tier reporter's duration for the file, less the time the CPU
  gate held it. A failed file keeps its earlier time, as it may have
  stopped early. The times are kept in `$XDG_RUNTIME_DIR/callboard-test-times.json`,
  beside the admission log, by project: the repository's common git
  directory and the project's path in it, so every worktree shares them
  and the runner's fixture project (inside this repository) keeps its own.
  Where `XDG_RUNTIME_DIR` is unset, they go in a directory of the user's
  own under the system temp directory, mode 0700, which is used only while
  it is a directory the user owns and no one else can open; otherwise the
  run keeps `node --test` and records nothing. A run writes the file whole
  to a temp file of a random name that it alone creates (`wx`, mode 0600),
  then renames it over the old one, and removes the temp file if that fails
  (review round 1: the first version's temp name took only the pid, and
  its write would follow a link left at that name). Two runs that end
  together may each write the file; the last one wins, and the other's
  files keep their earlier times until their next run. A reboot empties
  it: the next run starts in path order and records.
- **The gate's holds.** The reporter's duration for a file includes the time
  the gate held its process before the file's code ran. Under load the gate
  holds the files that start last, which the order makes the shortest;
  recording their holds would make them look long and start them first
  next time, so the order would swing from run to run with the load. The
  preload now names its file to the gate (`process.argv[1]`), and the gate
  reports how long it held each one (`Gate.held()`), which is subtracted.
  `test/runner.test.ts` checks it: on a busy fake CPU, a file held while
  the other ran for 1.5 s records a time within 1.5 s of the other's.
  Without the subtraction, the test read 3152 ms against 1617 ms.
- **Moved tests.** Unchanged, each with the helpers it uses:
  `test/cli-notify.test.ts` (converged's three notify tests: pushes once
  across restarts, a delegated `[ready]`, and the timeout's kill of leftover
  processes), `test/cli-prwatch.test.ts` (a PR closed without merging, and
  a failing `gh`), and `test/cli-followup.test.ts` (private-check in a
  read-only home). None of them needs a converged task, so seeded
  convergence was not needed. The `[converged]` test stays end-to-end: it
  starts the author's session to take the prompts after convergence. The
  assessment also suggested replacing the notify tests' 1.5 s sleeps with
  waits on the `notified` rows; not done, as a row is written before the
  push, and a push repeated without a row would no longer fail the test.

## Outcome

Shipped on branch `faster-unit-phase`, which merges it, in PR #110. The
review converged at round 7 on `a3225c7`, whose full check passed on a
clean tree (recorded by `callboard check`). The branch then merged main
(`f5563c4`, with the sandbox fix above), for a catch-up review. That
commit's full check failed two tick-lock tests: the run reached local
midnight while they advanced the clock, an existing calendar edge (see
Deferred), not this change. The full check of the revision that closes
this entry is recorded by `callboard check` for it. I144 and I145 are
done once the PR merges. Against the criteria:

1. Met, narrowly as measured: the branch's median phase was 17% shorter
   (171 s to 205 s), but the load moved single runs by more than that, and
   one adjacent pair went the other way by 4%. The gap between the two
   tiers' ends, 2 to 9 s on the branch against 105 to 159 s on main, shows
   the change doing what it was for.
2. Met: five tests moved unchanged, each runs in every quick check, passes
   the CLI tier's guard, and fails when its behavior is broken (Evidence).
3. Met at `a3225c7`; recorded for each later revision.

## Deferred or Reopen Items

- The end-to-end phase keeps `node --test`'s path order (out of scope). The
  driver would order it too, by the same times.
- Two tests in `test/e2e-tick-lock.test.ts` fail when a run starts within
  about four minutes of local midnight, as their message's time gains a date
  their patterns do not expect. Proposed to the developer as an idea.

## Skill Feedback

### pr-guide (beta)

- **Friction**: asked to draft the body of PR #110. The skill sets no word
  count, but the developer asks for bodies under about 400 words; the first
  draft ran to 474. I cut it to 421 by tightening the decisions and the
  validation, and kept the load caveat and the adjacent pair in which main
  finished sooner, which the skill's "validation at its actual strength"
  asks for.
- **Confirmation**: reading every cited line at the stated commit
  (`a3225c7`) before asking for approval confirmed all four citations.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
- `pr-guide` (beta) — the body of PR #110.
