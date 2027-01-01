---
status: open
opened: 2027-01-01
updated: 2027-01-01
prs: []
---

# Split the source files that are too big, as one planned stack

Callboard task `callboard.274`, branch `split-files`, idea I422. Single-PR
lifecycle for the plan and the stack's first layer. This is the plan. No code is
written before the developer has approved it.

## What to decide

| | Decision | Recommendation |
| --- | --- | --- |
| 1 | Split at all, though it will not make a change run fewer tests? | Yes, for the merge conflicts and for what an agent has to read |
| 2 | Put the new files in their areas, or keep them "shared"? | In their areas: about 5% more test time for a commit, and a command's own tests run when it changes |
| 3 | Keep files from growing back with a size limit? | Yes: 1,000 lines, and a higher limit by name for the files already over it |
| 4 | How do open tasks get past a layer? | Move the code by script, run again just before each merge, so no task has to wait |
| 5 | What is left alone? | `db.ts`, `startConsole`, `writer.ts`, `publish.ts`, `agents.ts`, and the other files under 1,600 lines |

**The tests are the surprise.** The idea expected a small change to run fewer
tests after the split. Replayed on real commits, it runs slightly more. See
[Tests](#what-the-split-does-to-tests).

## Goal

The files that change most are small enough to read whole. Two tasks that change
different things in them do not conflict. No behavior changes, and `git blame`
still finds who wrote a line.

## Decision criteria

Each layer is judged by these, written before it is built.

1. No behavior changes: every moved declaration has the same tokens before and
   after, and CI's full check passes with no test changed but for its imports.
2. `git blame -w -C --minimal` credits at most 15% of a layer's lines to the
   layer itself.
3. `callboard help` starts no more than 20 ms slower, at the median of 20
   alternating runs.
4. A commit that touches a split file costs at most 10% more test time on
   average, by the replay below.
5. No file a layer makes is over 1,000 lines, but for those this plan names.

## Evidence

Measured at `113b91df`. The survey in the task's brief holds and is not repeated.

### Conflicts

I redid the 72 merges of main that the branches of the PRs since 2026-12-24
made. 50 had a conflict, 19 of them in `src/`.

| File | Merges with a conflict there | Where |
| --- | --- | --- |
| `engine.ts` | 10 | 4 in the imports, the rest over 8 functions |
| `view.ts` | 8 | all 8 in the imports, 4 also in `attention` |
| `advisor.ts` | 3 | 2 in the imports |
| `board.ts` | 3 | 1 in the imports |
| `cli.ts` | 3 | none in the imports |

- A long import list that every task adds to is the most common place. Smaller
  files have lists of their own.
- `cli.ts` changes most and conflicts little, and `console.html` had no conflict
  at all. Their split is for reading: `cli.ts` is 356 kB, `console.html` 442 kB, and `advisor.ts` 249 kB.
- `AGENTS.md` conflicts in 10 merges, as often as `engine.ts`. Each layer adds
  one line to it for a directory, not one for each file.

### What the split does to tests

I ran the repository's own rule (`test/pick.ts`) on past changes, with the
recorded blocks and CPU times. "After" gives each changed block the file it would
move to. Changes to import lines are left out on both sides. The commits are one
in three of the 286 in those PRs that touch `src/`, without merges of main.

| Mean core-minutes | Changes | Before | After, in areas | After, shared |
| --- | --- | --- | --- | --- |
| One commit that touches `cli`, `engine`, `view`, or `board` | 47 | 1.97 | 2.06 | 1.97 |
| The same, with at most 2 files of `src/` | 15 | 1.02 | 1.10 | 1.02 |
| A whole PR that touches one of them | 54 | 4.21 | 4.32 | 4.21 |

- **Why it does not fall.** For a shared file the rule already picks only the
  cheapest test of each changed block. In an area, the area's light tests are added.
- **What remains is mostly fixed.** The core alone costs 0.62 of the 1.02.
- **What the areas buy.** A change to a command also runs the light tests of its
  area. The earlier measurement found that the cheapest test alone missed
  failures ([test areas](2026-12-30-test-areas.md)). I have not measured how many
  of those the areas would have caught.
- **CPU time, not waiting time.** I did not time whole runs.

To make small commits cheaper, shrink the core. That is not part of this stack.

### A trial of the first layer

I split `cli.ts` by script in a scratch clone, which is not kept on this branch.

| Question | Result |
| --- | --- |
| Does it type-check? | Yes. Four imports in tests changed |
| Do tests pass? | The 12 files I ran did (10 CLI, 2 unit). The whole suite was not run |
| Does `git blame` follow the code? | With `-w -C --minimal`, 797 of 6,102 lines (13%) are credited to the split: imports and function heads. Without `--minimal` it loses whole files |
| Does it start slower? | No: median 514 ms after, 519 ms before, on a busy machine |
| Does the script work on another main? | On `19e8f17e` (2026-12-31), unchanged. On `a2dc9b75` (2026-12-30), 4 type errors, from code that differed there |

`git log --follow` cannot follow one file into many. `git log -S` and the blame
above can.

## How each layer moves code

- **A script does the move**, from a map of declaration to file. Layer 1 adds the
  script and its map as `test/split.ts` and `test/split.json`. The last layer
  removes both.
- **It moves text as it is**, with its comments. It adds `export`, writes the
  imports, and takes off indentation where a `case` becomes a function.
- **It checks itself.** `--check <commit>` compares the tokens of every
  declaration there with those in the tree, and lists what differs. The reviewer
  reads the map, that list, and the code written by hand, not thousands of moved
  lines. I show that the check fails when one token is changed.
- **Importers name the new file.** The old file does not re-export, since a
  re-export list would be one more list every task adds to.
- **No test is written first**, since nothing behaves differently. The existing
  tests and the token check stand in.

## The stack

Bottom to top. Each layer builds and passes alone, and merges before the next one
starts its final run of the script.

| Layer | Moves | Lines moved | Import statements that change | Task |
| --- | --- | --- | --- | --- |
| 1 | `cli.ts` | 5,400 | 4 | this one |
| 2 | `engine.ts` | 2,600 | up to 67 | new |
| 3 | `view.ts` | 1,300 | up to 41 | new |
| 4 | `console.html` and `board.ts` | 7,300 and 1,200 | up to 12 | new |
| 5 | `test/console-page.test.ts` | 7,000 | none | new |
| 6 | `advisor.ts` | 3,400 | up to 23 | new |

`cli.ts` is first because only four files import from it, so the script proves
itself where little can break. `engine.ts` and `view.ts` follow because they
conflict most. Board goes with the page, not with the engine: it is what the page
draws, and `check-scope.json` already treats the two as one class. The page's
test is a layer of its own so that layer 4 passes with that test unchanged.

Sizes below are of the code moved, without the new imports.

### Layer 1: `src/cli/`

`cli.ts` keeps `main`, the entry, and `dispatch` with one line for each command
(about 250 lines). `test/cli-lanes.test.ts` reads the command names there, and still does.

| File | Lines | Holds | Area |
| --- | --- | --- | --- |
| `help.ts` | 628 | the help text | shared |
| `common.ts` | 388 | arguments, standard input, the context, the tick lock, who is calling | shared |
| `access.ts` | 581 | the lane table, its scopes, and the gates for agents and delegates | shared |
| `launching.ts` | 203 | `plan`, `start`, `retry`, `template`, `lanes`, `launch`, `assign`, `probe` | launching |
| `talking.ts` | 244 | `hook`, `message`, `say`, `typing`, `release`, `signal` | talking |
| `questions.ts` | 348 | `ask`, `answer`, `answered`, `ack` | talking |
| `closing.ts` | 117 | `close`, `park`, `resume`, `reopen` | closing |
| `using.ts` | 134 | `usage`, `agents`, `price`, `gc`, `statusline` | usage |
| `reviews.ts` | 336 | `submit`, `done`, `derive`, `handoff`, `verdict`, `cap`, `relay`, `report` | reviews |
| `checks.ts` | 91 | `check`, `ci` | checks |
| `publishing.ts` | 87 | `pr`, `private-check`, `private-name` | publishing |
| `preferences.ts` | 364 | `workspace`, `pref`, `config` | preferences |
| `tasks.ts` | 430 | `initiative`, `delivery`, `task`, `journal` | tasks |
| `ideas.ts` | 212 | `idea` | tasks |
| `standing.ts` | 304 | `delegate`, `instruction`, `worknote`, `note` | tasks |
| `advisor.ts` | 356 | `advisor`, `briefing`, `stack` | advisor |
| `writer.ts` | 199 | `writer`, `docs` | writer |
| `schedules.ts` | 137 | `schedule`, `digest` | digest |
| `views.ts` | 72 | `status`, `attention`, `delegated`, `log`, `console` | console |
| `machine.ts` | 203 | `resources`, `cleanup`, `tests`, `tick`, `watch` | machine |

Written by hand: three small functions that set the state a command starts with
(whose input it reads, who acts for the developer). Other files can read an
imported variable but cannot assign it.

### Layer 2: `src/engine/`

`engine.ts` keeps the pass: `tick`, `pass`, `processTask`, `wouldSend`, and the
`Ctx` type (about 210 lines).

| File | Lines | Holds | Area |
| --- | --- | --- | --- |
| `ingest.ts` | 213 | reading the spool, and what it refuses | talking |
| `hooks.ts` | 311 | hook events, typed prompts and their holds | talking |
| `sessions.ts` | 176 | each session's state | talking |
| `delivery.ts` | 290 | typing prompts, and their receipts | talking |
| `launches.ts` | 205 | confirming launches | launching |
| `signals.ts` | 357 | `submit`, `done`, `derive`, `pr`, `idea`, notes | reviews |
| `questions.ts` | 303 | questions, and PR texts to renew | reviews |
| `snapshot.ts` | 267 | a task as the prediction reads it | reviews |
| `handoffs.ts` | 282 | composing and keeping handoffs | reviews |
| `followups.ts` | 201 | what comes after convergence | reviews |

### Layer 3: `src/view/`

`view.ts` keeps `status` (about 260 lines). `attention` stays one function of 292
lines: splitting it would be new code, not a move.

| File | Lines | Holds | Area |
| --- | --- | --- | --- |
| `words.ts` | 68 | ages, clocks, names | shared |
| `items.ts` | 245 | the item type, acknowledgments, how a task ended | talking |
| `taskitems.ts` | 514 | the items about one task | talking |
| `attention.ts` | 391 | `attention` and its text | talking |
| `quiet.ts` | 114 | idle and waiting turns | talking |

### Layer 4: `src/console/` and `src/board/`

**How the page is served.** As one page, as today. `pageSource` in `console.ts`
already builds it by putting code into `console.html` at marks. It puts the parts
in at marks too, in today's order. The browser gets the same bytes, so there is
no build step, no new request, and no change to the content security policy. A
run on both commits shows that the page's hash is the same. V8 records nothing of
the parts, as of the page today, so `unseen` in `test/areas.json` names the
page's test for each.

`console.html` keeps the document (about 140 lines). The parts share one scope,
as now: a part is a stretch of the script, not a module.

| Part of `src/console/` | Lines | Part | Lines |
| --- | --- | --- | --- |
| `base.js` | 483 | `render.js` | 557 |
| `place.js` | 438 | `answer.js` | 1,058 |
| `panes.js` | 646 | `newtask.js` | 551 |
| `ideas.js` | 274 | `advisor.js` | 537 |
| `writer.js` | 422 | `commands.js` | 670 |
| `agents.js` | 655 | `live.js` | 377 |
| `health.js` | 261 | `page.css` | 388 |

`answer.js`, the answer dialog, is the one new file over 1,000 lines. Of the 16
PRs that changed the page since 2026-12-24, the median touched 3 parts, and three
touched 11 or more.

`board.ts` keeps `build` (about 110 lines). `src/board/` gets `types.ts` (491),
`tasks.ts` (297), `repos.ts` (293), and `attention.ts` (154). All are in the
console area.

`startConsole` stays. Its 880 lines are one closure over some 70 constants and variables, so
taking it apart means passing that state around. That is a redesign.

### Layer 5: the page's test

`test/page.ts` gets the stand-in for the browser and the shared boards. The 247
tests go to files named for the parts they test, `test/console-page-<part>.test.ts`,
of at most 1,000 lines each. This is the one layer that can make a pick cheaper:
`unseen` in `test/areas.json` can name the tests of each part, where a change to
the page now runs all of them (10.5 s of CPU). The grouping of the tests is settled
when the layer starts.

### Layer 6: `src/advisor/`

`advisor.ts` keeps the seats and settings (about 380 lines). To `src/advisor/`:
`briefings`, `pool`, `standby`, `cases`, `signals` (with handoffs), `memory`,
`views`, `close`, and `consult`. All stay in the advisor area.

These groups call one another both ways, above all the pool and the cases. That
works as long as no file uses another's constant while it loads, the rule
`AGENTS.md` already gives for the advisor's files. It is last because the groups
need the most judgment, and its tests and conflicts gain least.

### What becomes of the declarations

- **`test/areas.json`**: each new file goes in the area named above. The old files
  stay shared, and so do the four marked shared. `test/areas.test.ts` fails for
  one left out.
- **`check-scope.json`**: `src/engine/**` joins `src/engine.ts`, in the class that
  needs the full check and in what the advisor reads. `src/board/**` and
  `src/console/**` join the console page's class and what the advisor skips.
  `src/cli/**` and `src/view/**` are code, as their files are now. So no check
  gets weaker.

## Left alone

- **`db.ts`**: 28 of the 30 PRs that changed it since 2026-12-24 changed a table's
  definition, often with an upgrade step in `setUp`. They touch it because the schema
  grows, and it conflicted in 2 of the 72 merges. Any file that held
  the schema would change as often.
- **`writer.ts`, `publish.ts`, `agents.ts`, `core/prompts.ts`, `gate.ts`,
  `launch.ts`, `close.ts`**: 1,061 to 1,523 lines of mostly small functions, each
  in one area. `core/prompts.ts` changed in 36% of the commits and is next if
  they go on growing.

## Keeping files small

**The check**: a test in the core fails when a file of `src/` or `test/` is over
1,000 lines. A file over that now gets its own limit in `test/size-limits.json`,
its size plus 100, rounded up to the next hundred. A PR can raise a limit there,
with the reason for the reviewer to weigh, as with `test/cpu-limits.json`.

**What it costs contributors**: replayed on the 85 PRs since 2026-12-24, without
the files split here, 9 would have met it. Each would have had to split a file or
raise a limit. Files of `src/` over 1,000 lines went from 10 to 15 in that week.

**Without it**, the split wears off: `advisor.ts` grew by 34% in three days.
It comes with layer 1. The files of later layers hold a limit of their own until then.

## How long a layer blocks others

- **While a layer is written and reviewed, nothing waits.** Others go on changing
  the old file.
- **Before the merge**, the layer takes in main and the script runs again. The
  catch-up review and CI follow. CI takes about 6 minutes. Another PR that changes the same
  file in that time makes the layer run again, so the lead merges none then. I
  expect under an hour for each layer, which the first one will show.
- **A branch still open when a layer merges** takes in the main from before it,
  runs the script on its own files, commits, and then merges the layer with
  `-X ours`. Its changes are then already in the new files. I have not tried this.
  Layer 1 tries it on a copy of an open branch before it merges, and the lead gets
  the exact commands.
- `callboard.275` to `.278` are open or planned now. Layer 1 need not wait for them.

## Risks

- **The script moves something wrongly.** The type check, the token check, and
  CI's full run each look for that.
- **Order of loading.** A constant that moved could be read before it is set.
  Only code that runs while a file loads can do that, and the script lists it.
- **The recorded blocks are for the old files.** Until each test has passed again, a
  change in a new file shows as one no test is known to run, and only its area's
  light tests are picked. One local run of the whole suite after each merge fills
  the records. It costs about 54 core-minutes and is not a check, so the lead says
  whether and when to make it.
- **Six layers in review at once would go stale together.** A layer's task starts
  when the one below has converged.

## Outcome

Open: the plan waits for review, then for the developer's decisions.

## Appendix: Skills Invoked

- `engineering-journal`: this entry.
- `technical-prose`: its wording.
