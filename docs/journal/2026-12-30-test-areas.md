---
status: shipped
opened: 2026-12-30
updated: 2026-12-30
prs: [217]
---

# Group the tests by the area of the code they cover

Callboard task `callboard.234`. Single-PR lifecycle for the branch `test-areas`,
which merges this entry. The plan was reviewed before any code; what was built and measured
is under [Results](#results).

## Goal

A change runs the tests that bear on it, and a commit runs only those that bear
on what changed since the last one that passed. The areas are declared in one
place. CI runs everything, so a wrong guess costs a later CI failure, not a
missed bug. When in doubt, the local check stays fast.

## Decision Criteria

Written before the implementation. "Cost" is the CPU time of a run's test files,
each as it last passed, in core-minutes.

1. Replayed on the last 40 merged PRs with the recorder as built, a check of a
   whole `src/` PR costs at most 4 at the median. Today's quick check costs about
   24 for most of them. Refuted by more than 4.
2. Replayed on those PRs' `src/` commits, one commit's check costs at most 2.5 at
   the median. Refuted by more.
3. The core takes at most 15 seconds of test time on an idle machine.
4. A source or test file no area claims fails a test that says what to add.
5. No pick ever counts as the full check. Where `check.full` is `local`, what a
   change needs and what a run covers stay as they are. Refuted by any change
   there to the scope, the `Check` line, or what lets a PR merge.
6. Recording adds at most 15% to a run's CPU time, and changes no test's result.
7. Broad runs per task, about four in the five tasks the brief counted, fall to
   at most one. Counted after tasks have used it.

## Evidence

Measured on 2026-12-30 at `bde7fcd`.

### The history

The brief's shares hold. Its counts are older: main's first-parent history now
has 141 merged PRs with a number, 30 of docs only, 22 of tests without `src/`, and
88 of `src/`. 50 of the 88 touch `engine.ts`, `adapters/tmux.ts`, or `db.ts`.

| `cli.ts` | `view.ts` | `engine.ts` | `db.ts` | `console.html` | `board.ts` |
| --- | --- | --- | --- | --- | --- |
| 49% | 42% | 41% | 38% | 33% | 30% |

Outside the six, `launch.ts`, `lanes.ts`, and `adapters/harness.ts` change
together, as the brief says. `prwatch.ts` goes with `privacy.ts` and
`schedule.ts` as well as `store.ts`, and `advisor.ts` with `close.ts`.

### Where the time goes

| Tier | Files | Core-minutes |
| --- | --- | --- |
| Unit | 115 | 12.1 |
| CLI | 48 | 12.2 |
| End-to-end | 42 | 8.3 |

Today's scope rule narrows only the end-to-end tier, a quarter of the cost. Its
coverage map records only that tier too.

### Which tests run which code

I recorded V8's block coverage of `src/` for all 205 test files.

- **A map alone picks nothing.** The tests that ran any changed line of a `src/`
  PR are 169 to 195 of the 205. Imports, the schema, and a pass's main
  path run everywhere.
- **What a test runs beyond the usual does tell the areas apart.** The median test
  that loads `briefingpost.ts` runs 38% of its lines, and
  `cli-publish-briefing.test.ts` 98%. The areas below come from that measure for
  each source file, then from the history.
- **Functions are too coarse for `cli.ts`.** Its `dispatch` is 2,276 of its 5,060
  lines, and nearly every test of a command runs it. Blocks tell the commands
  apart.
- **Recording is cheap**: 8% more CPU for the CLI tier, 12% for the unit tier.
  Two tests failed under my scratch recorder and pass without it: a time limit in
  `console-page.test.ts`, and a lane in `e2e-namespace.test.ts` that does not
  bind the scratch directory.

### The map will go stale

Only a full local check records today's map. Where CI runs the full check, nobody
makes one, so a rule that needs a fresh map would soon have none.

## Plan

### 1. The areas

`test/areas.json` declares each area: its name, a line saying what it is, the
source it covers, its tests, and the test helpers that belong to it. Each file is in
one area. The six shared files are listed apart.

| Area | Source, in short | Tests | Core-minutes |
| --- | --- | --- | --- |
| launching | `launch`, `lanes`, `adapters/`, switches | 25 | 2.8 |
| talking | `speakers`, `message`, `ticklock`, `notify`, spool | 19 | 1.7 |
| closing | `close`, `park` | 14 | 2.2 |
| usage | `agents`, `background`, `usage`, session logs | 8 | 0.2 |
| reviews | thread, prediction, prompts, `carry`, `followup`, `derive` | 19 | 2.0 |
| checks | `check`, `scope`, `cigate`, `core/ci` | 10 | 3.4 |
| publishing | `publish`, `github`, `prwatch`, `privacy`, `briefingpost` | 13 | 5.5 |
| preferences | `prefs`, `policy`, `repository` | 5 | 0.4 |
| tasks | `tasks`, `queue`, `ideas`, `standing`, `delegate` | 15 | 0.9 |
| advisor | `advisor`, `core/prose` | 8 | 1.6 |
| writer | `writer`, `docs` | 4 | 0.5 |
| digest and schedules | `digest`, `schedule` | 5 | 1.0 |
| console | `console*`, layout, Markdown, colors | 14 | 2.4 |
| machine | `gate`, `resources`, `testqueue*`, `clock` | 6 | 0.3 |
| store | `store`, migrations | 2 | 0.1 |
| test tools | `test/*.ts` that are no test | 24 | 6.8 |
| simulator | `test/sim/` | 14 | 3.5 |

`test/areas.test.ts` fails when a source or test file is in no area or in two, or
when a declared file is gone. It names the file and the line to add. It is in the
core, so the check that follows a new file finds it.

**No test file is renamed or moved.** A name's prefix is its tier, which the
runner, `check-scope.json`, CI's parts, and the recorded times all read.

### 2. What a change picks

1. **The test files it changes**, and those that failed since the last pass.
2. **The core.**
3. **The light files of each area it touches**: those that cost at most 2 CPU
   seconds. The six shared files touch no area by themselves.
4. **For each changed block, the cheapest test that ran it**, unless one picked
   already did. For a file of one area, only that area's tests count. For the six
   shared files, any test does. This is the rule for them, and what
   brings in a heavy or end-to-end file.

A change to docs alone runs the three tests that read docs, as today. A change to
`console.html`, which V8 does not see, adds `console-page.test.ts`.

**The core** is `areas`, `predict`, `thread`, `prefs`, `migration`, `schema-fixtures`,
`check-rules`, `sandbox-io`, `board`, `sim-seeds-1`, `cli-submit`, `cli-launch`,
and `cli-queued`. They hold the pure rules, the schema, the rules a change
anywhere can break (imports, the texts of `AGENTS.md`), and one simulated run of
the whole engine. Without `areas`, which does not exist yet, they took 7 seconds of
test time and cost 0.6.

**Alternatives measured**, on the 28 PRs of the last 40 that touch `src/`:

| Rule | Median | 90th percentile |
| --- | --- | --- |
| Every unit and CLI file, close to today's | 24.3 | 24.3 |
| Whole areas | 9.6 to 10.9 | 21.8 to 24.6 |
| **Light files, 1 test for each block** | **3.1** | **7.8** |
| Light files, 2 for each block | 3.3 | 8.7 |
| Light files, 3 for each block | 3.8 | 9.3 |

Whole areas fail because PRs here are broad: 21 of the 28 pick from at least three areas.
A cap
on how many tests may run a block, for the shared files, changed one PR's picks in the ten I
compared, so there is none.

### 3. From the last pass, not the whole branch

The change is measured from the **nearest commit of the branch with a recorded
pass**, uncommitted and untracked files included. With none, it starts from the merge base.

- A pass counts only if it was recorded on a clean tree, left nothing out for lack of
  sockets, and its commit contains the current merge base. After a merge of main,
  the pick starts from the merge base again.
- A pick that passed is such a pass: it covered what changed since the one before
  it. Its record names that commit, so the reviewer can follow the chain to the
  merge base.
- Files that failed since are kept for the checkout, and run again until they pass
  whole. A pass of some of a file's tests leaves the failure pending (section 4).

**The commands:**

| Command | Runs |
| --- | --- |
| `npm run test:changed` | The type check and the pick, on the tree as it is |
| `npm run test:changed -- --list` | Nothing: prints the pick, why each file, and its cost |
| `npm run test:area -- <name> ...` | Those areas whole. With no name, lists the areas |
| `callboard check --task <task> --quick [files]` | Where CI runs the full check, the same pick, recorded for the commit. Named files are added |

- The summary names the commit measured from, each picked file with its reason, the
  areas that ran, in part or whole, those that did not, and the blocks no test is known to run.
- `check:quick` run by hand follows the same rule as `callboard check --quick`.
- **Where `check.full` is `local`, both stay as they are**: the scope rule, its map,
  and what covers a merge. `test:changed` is there too, but covers nothing.
- `check.full` is off here today, so until the developer turns it on, only
  `test:changed` and `test:area` are new.

### 4. A map that stays fresh by itself

The runner records which blocks each file ran, and replaces that file's record
when the file passes whole. Nobody has to run everything to refresh it.

- Records are in the common git directory beside the recorded checks, one for each test file.
  Each source file in it is named by its blob, and only files that match the
  commit are recorded.
- **What counts as whole.** A run given `node --test` options of its own, on the command
  line or in `NODE_OPTIONS`, replaces no record and clears no failure. A name
  pattern that matches nothing passes too, and would otherwise erase what every
  worktree shares. The runner already leaves such runs out of its times. A file that left a test out for
  lack of sockets does neither as well. One that skipped a test for another
  reason, such as a missing program, only adds to its record, and its failure stays pending.
- **Which text the lines are of.** Changed lines are those of the old side of the diff being
  picked for: the last pass's commit, or the merge base when there is none. A
  record made on that same blob is read directly. For a record of another blob, `git diff`
  between the two carries the lines over, so it still answers for code that has
  only moved.
- **A pure insertion** has no old line. Its block is the innermost recorded one that holds the
  point where it goes. At the top level of a file, that is code every test that loads the file
  ran, which says nothing, so the summary lists it as a block no test is known to run. The
  area's light tests and the changed test files still run.
- A test with no record is picked only by rules 1 to 3. The summary says how many
  have none. One run of the whole suite fills it: I make that run once, when the
  recorder is ready. That run fills the records and is not a check.
- A session can write these records. They decide only what a local pick runs, never what
  covers a merge.
- Today's end-to-end map stays for `local`. One recorder for both is a later step.

### What the rule would have picked

The last 40 merged PRs, each whole, with coverage at `bde7fcd`. "E2e" is how many of the files are
end-to-end. The areas include those that a shared block's test belongs to.

| PR | `src/` files | Tests | E2e | Core-minutes | Areas besides the core |
| --- | --- | --- | --- | --- | --- |
| #215 | 15 | 50 | 4 | 6.0 | 7 areas |
| #213 | 7 | 52 | 2 | 6.9 | console, machine, preferences, talking, tasks, tools |
| #212 | 1 | 16 | 0 | 0.7 | machine |
| #211 | 4 | 18 | 1 | 3.0 | publishing |
| #210 | 0 | 3 | 0 | 0.3 | launching, tasks |
| #209 | 25 | 61 | 3 | 7.8 | 10 areas |
| #208 | 15 | 31 | 1 | 2.5 | checks, machine, preferences, publishing, talking, tasks |
| #207 | 4 | 18 | 1 | 3.3 | checks, launching, publishing, reviews |
| #206 | 1 | 30 | 2 | 3.1 | checks, tools |
| #205 | 8 | 35 | 2 | 3.1 | closing, console, publishing, talking, tasks |
| #204 | 0 | 17 | 0 | 1.4 | simulator |
| #203 | 7 | 30 | 0 | 1.9 | checks, launching, reviews, simulator, usage |
| #202 | 7 | 46 | 2 | 7.7 | checks, launching, machine, publishing, talking, tools |
| #201 | 7 | 23 | 1 | 1.1 | digest, tasks, writer |
| #200 | 3 | 37 | 4 | 2.9 | closing, machine, simulator, tools |
| #199 | 11 | 39 | 3 | 4.8 | 8 areas |
| #197 | 1 | 26 | 3 | 3.6 | closing, launching, publishing, simulator |
| #196 | 7 | 38 | 4 | 2.4 | 7 areas |
| #195 | 5 | 28 | 5 | 3.8 | advisor, closing, digest, launching, simulator |
| #194 | 0 | 27 | 2 | 3.7 | closing, publishing, tools |
| #193 | 0 | 24 | 2 | 0.8 | tools |
| #192 | 0 | 3 | 0 | 0.3 | launching, tasks |
| #191 | 3 | 32 | 2 | 2.0 | checks, machine, tools |
| #190 | 4 | 47 | 2 | 8.0 | 7 areas |
| #189 | 0 | 3 | 0 | 0.3 | launching, tasks |
| #188 | 24 | 61 | 6 | 9.3 | 10 areas |
| #187 | 0 | 31 | 3 | 1.4 | launching, machine, tools |
| #186 | 0 | 3 | 0 | 0.3 | launching, tasks |
| #185 | 0 | 3 | 0 | 0.3 | launching, tasks |
| #184 | 0 | 3 | 0 | 0.3 | launching, tasks |
| #183 | 17 | 70 | 10 | 3.4 | 10 areas |
| #182 | 0 | 3 | 0 | 0.3 | launching, tasks |
| #181 | 20 | 66 | 5 | 6.3 | 9 areas |
| #180 | 4 | 14 | 0 | 0.9 | closing, talking |
| #179 | 0 | 25 | 2 | 1.2 | tools |
| #178 | 4 | 17 | 1 | 0.8 | talking |
| #177 | 3 | 23 | 2 | 1.6 | advisor, launching |
| #176 | 7 | 34 | 3 | 2.8 | closing, publishing, reviews, talking, tasks |
| #175 | 1 | 19 | 1 | 1.4 | closing, machine, talking |
| #174 | 1 | 17 | 0 | 0.7 | launching |

- **One commit at a time**, for the 86 `src/` commits of those PRs that are still
  here: median 1.9, 90th percentile 3.8, largest 8.0. 47 cost at most 2, the
  line above which quick runs wait for one another in the test queue.
- **These figures flatter the rule in two ways.** The coverage is today's, so it
  knows tests a PR added. And my recorder saw only `src/`, so a change to the test
  tools gets their light files but no heavy one by rule 4. I replay it again
  with the real recorder, which also covers `test/`.
- Times are CPU, not waiting. I have timed only the core.

### Failures before a merge

From the recorded checks since 2026-12-16 and CI's failed runs: 23 failures
that name a test. I left out stopped runs and runs in a sandbox that refuses sockets.

| What | Failures |
| --- | --- |
| The same commit also passed a full check, so not the change's fault | 5 |
| The commit had changed only docs, so not its fault either | 2 |
| The pick held the failing test | 6 |
| The pick did not hold it | 10 |

The ten, by what I can tell from the diff and the log:

- **Clearly the change's**: `88ba327` refused an unknown workspace in a new branch
  of `cli.ts`, which broke five files. The cheapest test of that code was not one
  of them. This is the rule's real weakness: a new refusal in a shared path.
- **Likely the change's**: `6ca74ac` (`e2e-console`), `424b919` (`e2e-followup`),
  and `b1cc9da` (`e2e-park`). Three tests for each block would have held
  `424b919`, for 0.7 more on each commit's median.
- **Nothing in the change seems to reach the test**: `575528a` (`testqueue`) and
  `db867e1` (`runner-place`).
- **Cannot tell**: `853621a` (`cli-db-lock`), `01a85e5` (`e2e-agy`), `1a4353f`
  (`e2e-cleanup`), and `0da0ed1` (`e2e-park`).

So CI will find some failures that the full local check found before. The number
of tests for each block is a value in `test/areas.json`, so it can go up if CI's
failures say so.

### 5. The first shared file to split

**`cli.ts`**, in a task of its own. It is in the most PRs (49%), and `dispatch`
is one function whose commands hardly depend on one another. Each command can move to a
file of its area with no change in behavior, and its area's light tests then run for it.
`view.ts` and `engine.ts` have parts that call one another, so they come later.
Filed as an idea.

## Tests first

Each fails before its change.

- `test/areas.test.ts`: an unclaimed file, one in two areas, and a missing one, on
  a fixture and on this repository.
- `test/pick.test.ts`, for the pure rule: each reason to pick; a shared file's
  block; a block no test ran; a test with no record; a record of an older blob whose
  lines moved; an insertion within a block and one at the top level; docs alone.
- `test/runner-changed.test.ts` (planned as `cli-pick`), on a small repository: from the last pass and not the
  merge base; a failed file runs again; uncommitted and untracked files count; a dirty,
  partial, or stopped run is no start; a merge of main starts over; the chain in the
  record; `--list` runs nothing; the area command.
- There too, two commits: A adds a block and a heavy test of it, and passes. B
  changes only that block. B's pick holds the heavy test, which a diff from the merge base
  could not find.
- In a runner test, a record and a failure exist, then a run with a name pattern that matches no
  test passes. Both are still there. The same for a file that left a test out for lack of sockets.
- `test/cli-check-ci.test.ts`: with CI deciding, `--quick` records the pick, and it
  covers no full scope. `test/cli-check-scope.test.ts` stays unchanged, which
  shows criterion 5.

The rule was to go in `src/core/pick.ts` and `src/pick.ts`; it went in `test/` instead (see
[Decisions](#decisions-while-building)). `AGENTS.md` and
`docs/guide/checks.md` change with it. The change to `test/run.ts` needs the full
check, which CI runs on the draft PR.

## Risks

- **A wrong area hides a test.** `areas.test.ts` checks that a file is claimed, not
  that the claim is right. The replay's script is not kept.
- **A chain of picks can miss what a whole check would find.** CI is the backstop.
- **Records from many worktrees overwrite one another.** The last pass wins.
  The blob's name keeps a record from being read against the wrong text.

## Results

Built on 2026-12-30, and measured with the recorder as built.

| Criterion | Limit | Measured |
| --- | --- | --- |
| 1. A whole `src/` PR, median | 4 | 3.3 (90th percentile 8.0, largest 9.4) |
| 2. One `src/` commit, median | 2.5 | 2.2 (90th percentile 4.0, largest 8.3) |
| 3. The core's test time | 15 s | 8 s with the CPU gate off on a quiet machine; 18 s on a busy one, held back by the gate |
| 4. An unclaimed file | fails a test | `test/areas.test.ts` names the file and the line to add |
| 5. No pick counts as a full check | none | `test/cli-check-scope.test.ts` passes unchanged, and `test/cli-check-ci.test.ts` holds the new record |
| 6. Recording's CPU | 15% | 3.1%: unit 1.0%, CLI 4.9%, end-to-end 2.7%, on 29 files run twice each way. For its effect on results, see below |
| 7. Broad runs per task | 1 | counted later |

The replay covers the same 40 PRs and 86 `src/` commits, with the records one whole run left. The
costs in core-minutes are higher than the plan's by about 0.2, since the real recorder also
covers `test/`. 37 of the commits cost at most 2.

"Unknown" is how many changed blocks no test of theirs is known to run: mostly code added at the
top level of a file, and new files.

| PR | `src/` files | Tests | E2e | Core-minutes | Unknown |
| --- | --- | --- | --- | --- | --- |
| #215 | 15 | 52 | 2 | 6.7 | 29 |
| #213 | 7 | 60 | 1 | 6.5 | 48 |
| #212 | 1 | 19 | 0 | 1.2 | 0 |
| #211 | 4 | 21 | 1 | 3.4 | 9 |
| #210 | 0 | 3 | 0 | 0.3 | 0 |
| #209 | 25 | 64 | 3 | 7.8 | 30 |
| #208 | 15 | 36 | 1 | 3.0 | 19 |
| #207 | 4 | 32 | 1 | 3.9 | 11 |
| #206 | 1 | 31 | 0 | 3.3 | 6 |
| #205 | 8 | 42 | 2 | 3.6 | 22 |
| #204 | 0 | 19 | 0 | 1.5 | 1 |
| #203 | 7 | 35 | 0 | 2.5 | 11 |
| #202 | 7 | 56 | 1 | 8.0 | 34 |
| #201 | 7 | 25 | 1 | 1.6 | 6 |
| #200 | 3 | 45 | 2 | 2.8 | 23 |
| #199 | 11 | 41 | 3 | 4.5 | 13 |
| #197 | 1 | 36 | 3 | 4.4 | 17 |
| #196 | 7 | 49 | 5 | 3.1 | 8 |
| #195 | 5 | 40 | 5 | 4.1 | 9 |
| #194 | 0 | 33 | 0 | 3.9 | 7 |
| #193 | 0 | 15 | 0 | 1.1 | 7 |
| #192 | 0 | 3 | 0 | 0.3 | 0 |
| #191 | 3 | 36 | 0 | 2.4 | 24 |
| #190 | 4 | 69 | 0 | 8.3 | 15 |
| #189 | 0 | 3 | 0 | 0.3 | 0 |
| #188 | 24 | 63 | 6 | 9.4 | 41 |
| #187 | 0 | 42 | 2 | 2.0 | 17 |
| #186 | 0 | 3 | 0 | 0.3 | 0 |
| #185 | 0 | 3 | 0 | 0.3 | 0 |
| #184 | 0 | 3 | 0 | 0.3 | 0 |
| #183 | 17 | 73 | 6 | 4.8 | 27 |
| #182 | 0 | 3 | 0 | 0.3 | 0 |
| #181 | 20 | 57 | 3 | 6.3 | 44 |
| #180 | 4 | 25 | 1 | 1.5 | 1 |
| #179 | 0 | 31 | 0 | 1.7 | 10 |
| #178 | 4 | 20 | 1 | 1.3 | 5 |
| #177 | 3 | 28 | 2 | 2.5 | 8 |
| #176 | 7 | 38 | 3 | 3.3 | 8 |
| #175 | 1 | 29 | 2 | 2.0 | 0 |
| #174 | 1 | 21 | 0 | 1.2 | 0 |

### Decisions while building

- **The pick is in `test/`, not `src/`**: `test/pick.ts` (the rule), `test/changed.ts` (git and
  the records), `test/blocks.ts` and `test/blocks-preload.ts` (the recorder). Areas and
  V8's records are this repository's, and Callboard checks many others. So
  `callboard check` asks the quick command for what it picked, as it asks what a run left out.
- **`check-scope.json` says so with `"picks": true`.** It is read at the merge base like the
  rest of the declaration, so this branch's own `--quick` still follows the old rule.
- **A pick that ran all a change needs covers it.** The record lists the unit and CLI files left
  out, so the existing rule judges it: a journal's close still gets its docs check. Any other pick
  leaves the rest to CI.
- **A check of a commit that already passed picks what it did the first time**, and not nothing.
- **`console-page.test.ts` is never recorded.** One of its tests limits the time a draw takes, and
  V8's block coverage makes that draw 2.4 s. A change to `console.html` runs it, and a block that
  only it runs shows as unknown.
- **A lane's processes are not recorded.** Their environment is their own. What a test of a lane
  runs outside it is.
- **The end-to-end tier is not recorded in a run that writes the end-to-end map.** Two recorders
  in one process would each reset what the other reads.

### What the first whole run found

It filled the records. It failed for three reasons:

- **A runner that a test starts on this repository looked at git for its own records**, which the
  check on what tests read caught. Such a runner now records nothing.
- **The recorder ran in `tsc` too**, which took `cli-check-scope.test.ts` and
  `runner-lanes.test.ts` past their CPU limits. It now skips programs from `node_modules`, and
  both are back within them.
- **`e2e-park.test.ts` failed once**, since a tmux server "could not be reached". The file passed
  when run again with the recorder on.

**That tmux failure is not settled.** It came back in `e2e-launch.test.ts`, in one of the two recorded
runs of the overhead sample, and in neither unrecorded one. Two other tasks had seen it
the same day without the recorder (ideas I432 and I458). The test that failed then passed 120 times out
of 120 with the recorder and 120 out of 120 without, six loops at once. So I take it for the known flake,
but the recorder making it likelier under load is not ruled out.

### What the review of the build found

- **A skipped test cleared its file's failure.** A file that failed, then passed with that test
  skipped, was no longer pending. Now only a file that passed whole clears one. On a machine that
  always skips a test of a file, a failure of that file stays pending there, and the file runs in every pick.
- **The developer's Git settings changed the pick.** With `diff.noprefix`, no changed block was read,
  and nothing said so. The diffs now set their own prefixes and context, and a file whose diff
  cannot be read is listed among the unknown blocks.
- **A record with a malformed `from` stopped whoever read it.** It now reads as naming no commit.
- **A new test failed where sockets are refused**, since its first run left a test out for real.

## Outcome

Open. The runs a task makes are counted again, the brief's way, once some tasks
have used this. The brief's count for `callboard.216`, `.218`, `.219`, `.220`, and
`.223` was 17 quick checks, 4 full checks, and 28 runs of named files up to the
first convergence.

## Appendix: Skills Invoked

- `engineering-journal`: this entry.
- `review-exchange`: the rounds of the plan's review.
- `superpowers:test-driven-development`: the build. The pure rule's tests and code were written
  together: I wrote each module and its test in one step, and never ran the test without the code.
  In its place I took out each of 13 conditions in turn. One survived, and its test now
  catches it. For where a pick starts, I did the same with 3 conditions, and all were caught.
