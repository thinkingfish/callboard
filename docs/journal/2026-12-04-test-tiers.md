---
status: shipped
opened: 2026-12-04
updated: 2026-12-04
prs: [89]
beta_skills: [pr-guide]
---

# Tests in tiers by what they need

## Goal

Put each test where what it needs puts it, so the tests that start no
session run eight files at once and in every `npm run check:quick`, and
shorten the unit phase's long poles. The developer asked for it on
2026-12-04 after reading a test-suite assessment
(`.callboard-worktrees/reports/test-assessment.md`, outside the
repository; §3.3, §4.3, §4.4, §6).

## Decision Criteria

Written after the work started, before the measurements below.

1. Every test the assessment's §4.3 lists, outside the files another task
   is changing (e2e-publish, the advisor tests, prwatch, followup,
   converged), runs in the new tier if it starts no tmux server, and stays
   end-to-end if it does. A test in the new tier that starts one fails.
2. No test changes what it asserts: tests move and files split; none is
   dropped or edited.
3. A quick check with no end-to-end file named, which now runs the CLI
   tests too, takes no longer than main's, on the same machine state:
   refuted if it is more than 10% slower in both pairs of runs.
4. A full run is shorter than main's on the same machine state.

## Scope

In: the runner's tiers and their summary, the moves out of `e2e-*`
files, the splits of `sim-seeds`, `sim-engine`, and `runner.test`, and
the notes in AGENTS.md and `docs/design-m1.md`. Out: dropping or seeding
tests (§4.1, §4.2: other tasks), and the files the seeded-convergence task
changes.

## Evidence

All measured on 2026-12-04 on the shared 16-core machine, from two
checkouts side by side: main at `705c567` (this branch's base) and this
branch at `fea7f20` (the tiers and splits; the reporter fix and docs came
after). The load average is given at each run's start; other agents' runs
shared the machine throughout, so the full runs below vary more with load
than with the change.

**Quick check, no end-to-end file named** (`npm run check:quick`), run in
the order main, branch, branch, main:

| run | load at start | tests | took | unit and CLI phase | CLI tier ended |
| --- | ---: | ---: | ---: | ---: | ---: |
| main 1 | 19.9 | 585 | 92 s | — | — |
| branch 1 | 22.9 | 651 | 82 s | 76 s | 23 s |
| branch 2 | 29.8 | 651 | 76 s | 66 s | 28 s |
| main 2 | 21.9 | 585 | 84 s | — | — |

Measured: the branch's quick check runs 66 more tests (the 64 CLI tests
and two new runner tests) and took 8 to 17% less time. The CLI tier ends
well inside the unit phase, so its tests cost a quick check nothing in
wall time; the saving comes from the splits.

**Full run** (`npm run check`), main then branch, then branch then main.
"Suite" is the run itself, after admission:

| run | load at start → end | suite | unit and CLI phase | end-to-end phase |
| --- | --- | ---: | ---: | ---: |
| main 1 | 23.9 → 17.0 | 419 s | — | — |
| branch 1 | 17.0 → 47.9 | 488 s | 89 s | 399 s |
| branch 2 | 19.9 → 23.5 | 490 s | 71 s | 418 s |
| main 2 | 23.5 → 39.3 | 623 s | — | — |

Measured, and inconclusive: the two branch runs took 488 s and 490 s, main's
419 s and 623 s. Main's runner does not split its time by phase. At the
assessment's estimate, moving the CLI tests out of the end-to-end phase
saves about 65 s of about 820 s; the spread between main's two runs here is
over 200 s.

Failures in these runs, none from the change as far as found:

- The namespace test of a lane's `/tmp` (`e2e-namespace.test.ts`) failed in
  all four full runs, main's too: the checkouts were under
  `/tmp/claude-1000/...`, so the lane saw that directory in its `/tmp`. It
  passes from a checkout outside `/tmp`.
- Branch 1: `a run that ends logs what it added` (runner-admission, moved
  unchanged from `runner.test.ts`) read `projected-disk=1%` against the
  expected `0%`, at load 48. It then passed three runs of the three runner
  files side by side at load 22 to 33.
- Branch 2: nine ticklock tests and six end-to-end tests failed. Two of the
  end-to-end failures were `ENOENT` making a directory in the run's own
  root (`/tmp/cb-run-LRzvL8`), which nothing in this change removes, and
  tests after them made directories there again; the leftovers check
  passed. `ticklock.test.ts` then passed twice alone, at load 33. The
  cause was not found; see Outcome for the reruns.

**Seeds.** One run each of seeds 0 to 4, 7, 9, 11 to 51, 53, and 54 (50
seeds), recording each run's event kinds: no other seed had all 40 of seed
30's kinds; the nearest (seed 22) lacked `session-left` and ran 115 events
to seed 30's 83. Seed 33 lacks 12 kinds, among them `typed`, `pr`, and
`publish`. Single runs took 2.2 to 12.9 s, under load from two or three
scans at once.

**Unit and CLI files' own times** (the reporter, one run at load 28):
runner.test 48 s, runner-queue 45 s, runner-admission 39 s, cli-console
38 s, board-speed 31 s, migration 26 s, sim-engine 25 s, speakers 23 s,
cli-restart 23 s, sim-scenarios 22 s; their sum over 8 slots was 80 s, and
the phase took 90 s. Before the splits, the assessment measured
sim-engine at 64 s, sim-seeds at 62 s, and runner.test at 58 s
(verify-98).

## Design and Implementation

- **Three tiers, by file name.** `test/run.ts` tells a file's tier by its
  name (`tierOf`): `e2e-*` end-to-end, `cli-*` CLI, the rest unit. CLI
  files run Callboard commands against a home of their own with git and a
  fake `gh`, and start no session. Unit and CLI files run in one
  `node --test` process, eight at once, so the CLI files fill the slots
  beside the unit files' long poles; then the end-to-end files run as
  before. A quick check runs every unit and CLI file. The leftovers check
  runs after all three.
- **The guard.** `setup` in `test/helpers.ts` knows when its process runs
  a `cli-*` file (node runs each file in a process of its own) and fails
  a test there that started its tmux server, saying it belongs in an
  end-to-end file. It runs as an `after` hook added before the cleanup,
  and the cleanup looks first too, so a test that calls `e.cleanup()`
  itself cannot hide the server it started (review round 1).
  `test/e2e-tier-guard.test.ts` runs a fixture CLI file under it.
- **How each tier went.** A reporter of its own, `test/tier-times.ts`,
  runs beside node's (spec on a terminal, TAP otherwise, as before) and
  records for each file when it ended, how long it took, and whether it
  failed, from the events that name the file run: a test written in a
  helper (`test/sim/seeds.ts`) names the helper in its own events. The
  summary gives each tier's result and the time from the phase's start to
  its last file's end; a full run prints the same.
  Each process's exit status counts toward the run whatever its tiers
  say: before review round 1, a glob that took in a failing file passed
  the run. `npm test` expands a glob itself (`fs.globSync`), so each file
  it takes in runs in its own tier, an end-to-end one under the
  end-to-end limit (review round 3). It passes every argument that names
  no file to every `node --test` process it starts, in its place, so an
  option keeps the value that follows it (review round 5); an argument
  after an option that reads one is that value, even when it names a
  file; which options read one, `npm test` takes from `node --help` (those
  shown as `--name=...`), as a list of its own missed the coverage
  thresholds (review round 9). A path to no file or a glob that takes in nothing stops the run
  before admission, naming it, rather than leaving node --test, or the
  whole suite in its place, to run (review round 7); options alone still
  run the whole suite under them. A run that names its own reporter
  (`npm test -- --test-reporter=...`) keeps node's reporters as it named
  them, and each tier then gets its process's status and time; one that
  names a report
  file is refused when it has both end-to-end files and others, as the
  second process would write over the first's report.
- **Which tests moved.** Each candidate file ran once as a `cli-` copy
  under the guard. 64 of 89 tests passed it and moved: all of queued,
  delegated-tab, and ideas (renamed); six of task-create, five of
  delegation, nine of restart, seven of submit, eight of lanes, six of
  namespace, ten of console, and three of ack-close-all (split, each half
  with the helpers it uses). Stayed end-to-end because they start a
  session: task-create's brief and discard tests, delegation's two that
  start a task, restart's three restart cases, submit's worktree HEAD,
  lanes' prompts test, ack-close-all's `close --all`, and console's live,
  PR-body, tmux-server, and repositories-view tests. Unlike the
  assessment's reading, namespace's no-bubblewrap test (`a launch is
  blocked`) and console's repositories-view test start one, so they
  stayed; console's `watch --console` test starts none, so it moved.
  Namespace's tests that run bwrap without a session stay end-to-end, as
  the brief asked. `e2e-cleanup` starts tmux servers (a scratch default
  server), so it stayed. A script checked that every original test body
  is in one of the two halves, unchanged. Main's console worker (#82),
  merged into this branch, added two console tests that start no session
  (a held board build, and `GET /api/board` alone); they went to
  `cli-console` with the helpers they use.
- **The determinism test keeps seed 30.** The brief asked for a cheap seed
  that covers the same paths. Of 50 seeds from 0 to 54, run once each,
  no other had every kind of event seed 30's run has, and the nearest ran
  more events; seed 33, which the
  assessment proposed, lacks 12 of its 40 kinds, among them typed
  prompts, the PR flow, and publish. So the test keeps seed 30 and has a
  file of its own (`test/sim-engine.test.ts`); the named scenario and the
  regressions moved to `test/sim-scenarios.test.ts`.
- **Splits.** `sim-seeds` became three files of two or three seeds each
  (`test/sim/seeds.ts` holds the groups and the test); `runner.test`
  became `runner.test` (a signal, and the quick check), `runner-admission`,
  and `runner-queue`, with their helpers in `test/runner-helpers.ts`.
- **sim-predict's import.** Left alone: it checks every sequence at import
  (about 13 s in the assessment), less than the poles above.
- **Tried and dropped: longest first.** Starting the files that took
  longest last time first would end the phase sooner when it is bound by
  long files started late. `node --test` sorts the files it is given by
  path, whatever their order (checked with three files at concurrency 1),
  so the order cannot be set from the command line; a driver around
  `run()` would lose the pass-through of `npm test`'s options.

- **A queue reading that missed a held lock (review round 11).** The
  reviewer's full checks, and two of my quick checks, failed a test of
  Callboard's view of the test queue (`test/waiting.test.ts`, from #81):
  Callboard counted one fewer run than the runner. On a mismatch, an
  instrumented copy showed the missed lock present in the next reading of
  `/proc/locks`. The kernel serves that file a page (about 4 KiB) at a
  time, as `strace` showed, and starts each page at the index of the next
  lock: a lock released earlier in the list between two pages makes the
  next page start one lock late. `procLocks` (`src/testqueue.ts`) now reads
  until two readings in a row agree (at most ten) and counts a holder in
  any reading. In 16 copies of the test at once, under load 37 to 51:
  unfixed, 2 of 128 and 7 of 192 copies failed; reading three times
  regardless, 1 of 128; until two agree, 0 of 192 twice. Running the CLI
  files beside the unit files, as this branch does, adds locks taken and
  released while the queue test reads them, which may be why it showed
  here first.

## Outcome

Shipped on branch `test-tiers`, which merges it, in PR #89, at commit
`2f03269` (review converged at round 15). The full `npm run check` passed
on that commit, recorded through `callboard check`: 60 unit, 11 CLI, and 37
end-to-end files, and the leftovers check. Against the criteria:

1. Met: 66 tests run in the CLI tier, 64 of the 89 candidates and two that
   main's console worker (#82) added, and the guard fails any CLI test that
   starts a tmux server.
2. Met: no existing test's assertions changed, as a script comparing every
   moved test body with main's showed. The new tests are the runner's, the
   guard's, and the one for `procLocks`.
3. Met: the quick check took 8 to 17% less time with 66 more tests
   (measured at `fea7f20`, before the review's changes).
4. Not decided: the full runs' spread under the machine's load is larger
   than the change's estimated saving.

The PR also carries a fix to main's queue view, `procLocks` in
`src/testqueue.ts` (review round 11, above), as a commit of its own
(`3348d9e`).

## Deferred or Reopen Items

- The tests that §4.3 lists in the seeded-convergence task's files
  (converged's notify tests, prwatch:125, followup:185) can move to CLI
  files now that it has landed (#85); proposed to the developer as an idea.
- Ideas proposed to the developer from this task, both bugs seen in the
  review's checks and not caused by this change: `callboard close` sometimes
  reports a dead pane without its exit status (`e2e-close.test.ts:68`, once
  in 16 recorded runs); and `test/waiting.test.ts`'s monitor and idle-after
  tests fail under load, on main too (5 of 8 copies at once at worst).
- Starting the longest files first needs a driver around `node:test`'s
  `run()` that keeps `npm test`'s pass-through of options and globs.

## Skill Feedback

### pr-guide (beta)

- **Friction**: asked to draft the PR body. The skill sets no word count,
  but the developer asks for bodies under about 400 words. The first draft
  ran to 489 words; I cut it to 440 by shortening the contributor notes, the
  `/proc/locks` explanation, and the list of other changes, keeping the
  decision, the numbers, and the cited lines.
- **Confirmation**: checking the validation section against the review
  record changed "the reviewer's full check passed at 3348d9e" to the
  commit the reviewer actually recorded it on, `2f03269`; checking the
  cited lines moved the `procLocks` citation from its constant to the
  function.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
- `pr-guide` (beta) — the body of PR #89.
