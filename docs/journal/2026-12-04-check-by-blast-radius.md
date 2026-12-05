---
status: shipped
opened: 2026-12-04
updated: 2026-12-04
prs: [101]
---

# Size each check to the change's blast radius

The tests a change runs follow from what it can break: a rule over the
paths it touches against its merge base gives the quick check with no
end-to-end file, the quick check with the end-to-end files that ran the
changed code, or the full check. Callboard task `callboard.109`.
Single-PR lifecycle: shipped in #101, from branch `check-by-blast-radius`.

## Goal

Which tests a change needed was decided by hand, by four participants:
AGENTS.md said a docs-only commit needs only `npm run check:quick`; the
developer ruled on 2026-12-04 that a console-page change needs no
end-to-end file and no full check; an author named "the end-to-end files
that cover the change" from memory; the lead read the diff to decide the
merge check. They disagreed, and a full check costs about 5–25 minutes of
run time plus the test queue. The developer wants the rule systematized.

## Decision Criteria

From the task's brief, written before the implementation started:

1. One pure rule gives the need from the changed paths, with each path's
   class as its reason. Docs and the console page give the quick check
   with no end-to-end file; code whose coverage is known gives the quick
   check with its end-to-end files; anything unrecognized gives the full
   check.
2. A coverage map that is missing or older than the code it covers yields
   the full check, never a smaller set.
3. `check:quick` with no files runs the scope's files and says why;
   naming files adds to them.
4. `callboard check` records the scope it ran; `submit`, the review
   request, and `status`'s `Check` line say what the commit's change
   needs and whether a recorded run covers it. A full run covers any
   scope.
5. Nobody can ask for less than the rule gives; anyone can ask for the
   full check.
6. Validation: #92 and #94 give quick with no files, #95 quick with no
   files, #84 and #97 full, #93 full or its covering files.

## Scope

In scope: the rule, the map and its recording, `check:quick`,
`callboard check --quick`, the lines in `submit`, the review request, and
`status`, AGENTS.md, and the design notes. Out of scope, per the brief:
which tests exist and how fast each runs (flaky tests are I143, I148,
I154, I155; file order is I145), and other repositories' check commands.

## Evidence

From the records under `.git/callboard-checks/` and the test-run log
(`$XDG_RUNTIME_DIR/callboard-test-runs.log`) for 2026-12-04:

- Five docs-only PRs ran full checks on their heads, two of them twice
  after a failure: #86 (25 and 20 minutes), #87 (19 and 28), #88 (23),
  #90 (21 and 25), #92 (12). That is 172 minutes of full-check run time
  for changes no end-to-end file can notice.
- End-to-end runs admitted that day waited 16 minutes in the queue on
  average (133 runs, the longest 92 minutes); runs took 5.4 minutes at
  the median.

## Design and Implementation

### The rule

`src/core/scope.ts` holds it, pure. A repository declares it in
`check-scope.json`: its quick command, which takes end-to-end files as
arguments, and an ordered list of path classes, each a list of globs
(`*`, `**`, `?`, and `!` to leave paths out) with one of four checks:

- `full`: the path always needs the full check (the test runner and its
  helpers; the engine, the tmux adapter, the database schema);
- `quick`: no end-to-end file can notice it (docs; the console page,
  `src/console.html` and `src/board.ts`; unit and CLI tests, which the
  quick check always runs);
- `self`: an end-to-end file, which runs itself;
- `map`: code; the coverage map says which end-to-end files ran it.

A path falls in its first class; a path in no class needs the full check
(`package.json`, `tsconfig.json`, `check-scope.json`, `bin/`, `bridge/`,
fixtures that are not code). The need is the full check when any path
needs it, or when the files the paths give are every end-to-end file;
otherwise the quick check with their union. Each path's reason is its
class and what the class asked, which `reasonLines` groups a line per
class for the summary, `submit`, and the prompts.

The declaration is read at the merge base, not at the change, so a change
cannot shrink its own scope; and `check-scope.json` is in no class, so a
change to it needs the full check.

**The console-page rule.** The developer's "the board fields only it
reads" is `src/board.ts` as a whole: only the console server and its
worker import it, and it builds the JSON only the page reads. A path rule
cannot see which fields a hunk touches. The cost is that `e2e-console`,
which reads the board over HTTP, does not run for a board change; the
developer's ruling accepted that for console changes.

### Which end-to-end files exercise which source files

Two candidates, from the brief:

- **The import graph** of what each end-to-end file drives. Every
  end-to-end file drives Callboard through `src/cli.ts` (in process, or
  spawned), which imports 77 of the repository's files. The graph would
  say every end-to-end file covers nearly every source file: true, and
  no smaller than the full check.
- **Recorded coverage** from a full run. Chosen. It is the only source
  that tells the end-to-end files apart, and it stays true by
  construction: a map is used only for code identical to the code it was
  recorded on (below).

Measured: in the recorded map, all 36 end-to-end files load every source
file, so file-level coverage would select every end-to-end file for any
change too. The map is per function: a change
runs the end-to-end files that ran a function it changes.

**Recording.** `test/coverage-preload.ts`, loaded by `NODE_OPTIONS` into
every Node process and worker thread of the end-to-end tier, starts V8's
binary function coverage through the inspector and writes the
repository's functions that ran, with the test file it ran for (the test
file's process names itself in the environment, which its children
inherit). `NODE_V8_COVERAGE` was tried first: it covers spawned commands,
but writes about 0.8 MB per process for every script, Node's own
included, and nothing for a process a signal ends. The inspector answers
synchronously in-process, so the preload writes small files: once at
start, with nothing, then after each stretch of work, once the callbacks
and the microtasks they queued are done, whenever something new ran, and
at exit, after every exit listener. `test/coverage.ts` merges them into the
map after the tier. A bubblewrap lane starts its
processes with an empty environment, so `inLane` passes the preload's
variables and binds its directory, only inside a test run's temp
directory, as the test clock is passed (`lanes show` and status leave it
out).

**No signal handlers.** The first version wrote the coverage on SIGTERM,
SIGINT, and SIGHUP, then re-raised the signal. That changed behavior: a
handler runs on the event loop's next turn, not at once, and the fake
agent relies on dying the moment tmux hangs up. In
`e2e-advisor-pool`'s restart test the old session saw the test open its
gate before the deferred SIGHUP ran, and answered the question its
restart was meant to take away; the test failed under coverage every time
and passed without. The preload now installs no handler, so a process
ends exactly as it would without coverage.

**Completeness.** Without a write at death, a process's last dump has to
say whether it holds all the process ran. A marker file does: it exists
from the process's start until its first write, and again from the moment
any callback begins after a write until the next write. It is made in
async_hooks' `before`, which every callback the event loop runs passes
through (timers, I/O, immediates, ticks, and, with hooks on, promise
reactions), so no code runs unrecorded without it. A process a signal ends
while idle left no marker and counts with what it wrote; one it ends
mid-work or in its start-up left the marker, and its test file is
incomplete: the map runs it for every change to mapped code. So is a test
file whose own process wrote no dump, and every file when a dump cannot be
read. The reviewer's first round found the version before this unsound: it
counted a killed process with its write from up to 250 ms before, and took
a hook killed in its start-up to have run what another run of the same
command ran.

One exception is sound and matters: work a process begins after its test's
body has ended cannot change whether the test passed. Where coverage is
recorded, the test's after hook (`setup` in `test/helpers.ts`) writes a
teardown mark for its Callboard home and then waits, at most 10 s, until no
live process of the home still has work it began before the mark; only
then does the cleanup end the sessions. It never does this for a cleanup
the test body calls itself (`e2e-cleanup` asserts what follows one). A
process of the home whose unwritten work began after the mark says so in
its marker, and the merger counts it complete. Work begun before the mark
still counts against the file. The wait is needed because the fake agent
runs its hooks synchronously every 100 ms: at teardown it was usually
blocked in a hook started during the body, and that hook died in its
start-up. Without the wait, 31 of the 36 end-to-end files came out
incomplete; with it, 13 do. Those 13 are the files whose bodies end
sessions mid-work themselves (the advisor pool, close, park, restarts),
which is what incomplete should mean.

**Staleness.** A map is keyed by a fingerprint: a SHA-256 over the path
and blob of every file at the commit that the declaration does not class
`quick`. It is used only for a merge base with the same fingerprint, so
the function offsets and the code that called them are byte for byte what
the run saw, and a docs, console-page, or unit-test merge to main keeps
the map valid. Any other merge base has no map, and its mapped paths need
the full check. A per-file blob check was rejected: it would miss a call
added elsewhere that newly reaches an unchanged function.

**Offsets.** Node's type stripping keeps every character offset of a
`.ts` file (checked with non-ASCII text inside a type annotation) and
appends a `sourceURL` comment, so the top level's span runs past the
file's end. A hunk of `git diff -U0` becomes a span of whole lines of the
base text; a function a span changes is the innermost one holding it, and
a span in no function but the top level changes the top level, which runs
every file that loaded the module. A new file needs the full check; a
deleted one runs every file that loaded it.

**Where it is kept.** A full `callboard check` sets
`CALLBOARD_COVERAGE_MAP` to a new file in a directory of the run's own
(made with `mkdtemp`, mode 0700) when the commit's code has no map yet,
never a path in the shared record store; `test/run.ts` records coverage
only for a run of the whole suite with that variable, hides it from the
tests, and writes the map as a new file there. A passing run on a clean
tree keeps the map, written through the record store's held directory as
the records are, as
`<common>/callboard-checks/coverage/<fingerprint>.json`, pruned after 14
days with the records. The map is what a session's run wrote, trusted as
the records are.

### Where the rule is used

- Every measure is against the task's base, as the engine has it. A
  session gets it as `CALLBOARD_CHECK_BASE` at launch, which `submit`,
  `callboard check`, and `check:quick` read (else origin's HEAD, else
  `main`), and the review request's command names it
  (`callboard check --task T --quick --base B`), so a task based on a
  release branch is not measured against main.
- `npm run check:quick` with no files reads the working tree's changes,
  untracked files included, against the merge base with the base branch,
  in a project at the top of its repository whose merge base declares a
  scope (so a change that removes or renames `check-scope.json` is told it
  needs the full check), runs the
  scope's end-to-end files, and adds a `scope:` part to its summary with
  the need and why. When the change needs the full check, the summary
  says so and names `callboard check --task <task>`. A repository with no
  declaration at the merge base gets the summary it had.
- `callboard check --quick` runs the quick command with the scope's files,
  and passes the base it planned against to the command as
  `CALLBOARD_CHECK_BASE`, so the runner measures the same scope whatever the
  session's variable says; it records `scope: {kind: 'quick', e2e}` and the
  merge base; it refuses
  when the change needs the full check. `callboard check` alone is the
  full check, recorded with `scope: {kind: 'full'}`; records from before
  scopes read as full.
- `submit`, the review request, and `status`'s `Check` line compute the
  commit's need and count only the latest clean run whose scope covers it
  (`standingFor`). With no declaration, every line reads as before, and
  only a full run counts.
- `status`'s `Check` line measures a PR's need from its base as polled,
  not the local base branch, which may be ahead of it (the reviewer's
  first round showed a docs-only reading of a PR whose polled base lacked
  an engine change on local main). Without that commit locally it is the
  full check. A quick need may reuse a run only while `baseRefOid` is the
  polled one; a full run, while the head contains the base, as before.
  The command it gives for a quick need names the polled commit
  (`--base <oid>`), not the branch: a branch that moved since the poll
  could measure fewer files than the line asks for (review round 3).
- A test the change deletes is dropped from the selection, though the map
  names it; a renamed one runs by its new path, as an added end-to-end
  file.

### A second repository

It would add a `check-scope.json` naming its quick command (one that
takes end-to-end test paths as arguments) and its classes. Without a
`map` class it needs no coverage: code then needs the full check, and
docs and tests still get the quick check. With one, its full check writes
the map to `CALLBOARD_COVERAGE_MAP` in the format `CoverageMap` in
`src/core/scope.ts` documents (its tests, its incomplete files, and per
file each function's span with the tests that ran it).

## Outcome

Shipped in #101 from `check-by-blast-radius`. It lands the rule
(`src/core/scope.ts`, `check-scope.json`), the coverage map
(`test/coverage-preload.ts`, `test/coverage.ts`), and the rule's use in
`check:quick`, `callboard check`, `submit`, the review request, and
`status`'s `Check` line, with AGENTS.md and `docs/design-m1.md` to match.
The reviewer's rounds 1 and 3 had findings, all fixed (described above);
round 5 converged on bf9f3aa, and round 6 on a3fc22d, the branch merged
with main at 618336d. All six of the brief's criteria are met: the
validation PRs are in `test/scope.test.ts`, and the tests under Validation
cover the other five.

### What the rule would have chosen on 2026-12-04

No map existed that day, so every code change needs the full check. All
of the code PRs but #82 also touched a path that always needs it (the
runner or its helpers, the engine, the schema, or the tmux adapter); what
a map would have given #82 is not computed here, since a map is valid only
for its own base.

| PR | Paths | The rule | Recorded on its head | Saved |
|---|---|---|---|---|
| #80 | engine, schema, check code | full | full, 14 min | none |
| #82 | console server, clock | full (no map) | — | none |
| #85 | test helpers | full | — | none |
| #86 | docs | quick, no files | full twice, 45 min | ~45 min run, 2 queue waits |
| #87 | docs | quick, no files | full twice, 46 min | ~46 min run, 2 queue waits |
| #88 | docs | quick, no files | full, 23 min | ~23 min run, 1 queue wait |
| #89 | runner, tiers | full | — | none |
| #90 | docs | quick, no files | full twice, 46 min | ~46 min run, 2 queue waits |
| #91 | test helpers, e2e files | full | — | none |
| #92 | docs | quick, no files | full, 12 min | ~12 min run, 1 queue wait |
| #93 | tmux adapter, console | full | — | none |
| #84 | runner, schema | full | full, 5 min | none |
| #94 | docs | quick, no files | — | — |
| #97 | runner, CPU gate | full | — | none |
| #95 | console page, board field | quick, no files | — (merged 14:25) | — |

The recorded full runs of the five docs PRs took 172 minutes; the quick
checks in their place take one to two minutes each, outside the queue. At
the day's mean wait, their eight queue waits were about 130 minutes more.
Merge checks the lead ran without recording them are not counted.

### The first map

Recorded by the full `callboard check` of 178f60a, which passed on a clean
tree in 8m 09s (the suite 373 s, the end-to-end tier 262 s, while the CPU
gate held files back for 77 s). The map covers 118 files. Thirteen
end-to-end files are incomplete and run for every mapped change. In 19
more, a signal ended a process while it was idle, or once its test was
tearing down, and they count as complete. (The map of 93d315f that the
first round's revision reported came from the merger the reviewer found
unsound, and is not read: its version is 1.)

How selective it is, per source file: the median number of end-to-end
files a one-function change runs, counting the 13 incomplete ones, among
the file's functions that any file ran.

| End-to-end files a one-function change runs (median) | Source files |
|---|---|
| none ran (`codediff.ts`, `core/layout.ts`, `core/views.ts`) | 3 |
| 13–15 (`cli.ts`, `advisor.ts`, `board.ts`, `check.ts`, `close.ts`, `console.ts`, …) | 43 |
| 16–20 (`view.ts`, `publish.ts`, `prwatch.ts`, `scope.ts`, …) | 7 |
| 21–30 (`engine.ts`, `core/predict.ts`, `core/attention.ts`, …) | 5 |
| 31–35 (`adapters/harness.ts`, `db.ts`, `clock.ts`, `core/thread.ts`, …) | 14 |

So a change to one function of most source files runs about 14 of the 36
end-to-end files, most of them the incomplete 13.

The map recorded by the full check of a3fc22d (the merge with main, which
added `test/e2e-schedule.test.ts`) covers 121 files and 37 end-to-end
files. Thirteen are incomplete, and a one-function change to most source
files still runs about 14 at the median. Making those files
complete means ending their sessions without killing work in flight,
which changes the tests (Deferred).

What recording costs: the end-to-end tier took 262 s with coverage,
against 190 s for the full check of 561904e without it, the run before.
The two ran under different load, so only the order of magnitude holds:
about 70 s once per fingerprint of main's code, most of it the teardown
waits. The first round's figure (213 s with coverage) was for the
preload that wrote every 250 ms and waited for nothing.

### Validation

- `test/scope.test.ts` runs the rule over the real file lists of #92 and
  #94 (quick, no files), #95 (quick, no files), #84 and #97 (full), and
  #93 (full: the tmux adapter, with a map or without), and over a map's
  function spans: the innermost function, top-level code, insertions,
  deleted and new files, incomplete files, and every file as the full
  check.
- `test/coverage.test.ts` runs real processes under the preload: what
  ran when a process exits, when a signal ends it while idle (complete),
  and when one ends it mid-work (incomplete); the teardown wait, which
  waits for work begun in the body and not for a dead process, with work
  begun after the mark counted complete; and the merger's rules, from
  hand-written dumps: a start-only process, a test file whose own process
  wrote nothing, no dumps at all, and an unreadable dump.
- `test/scope.test.ts` also covers a change that deletes or renames its
  covering test, and the merge line's need for the polled base before a
  quick run is reused.
- `test/cli-check-scope.test.ts` also covers a task based on a release
  branch (`--base`, and the session's `CALLBOARD_CHECK_BASE`); a PR whose
  polled base is behind local main, measured from the polled base; and a
  quick record, which never counts where only a full run does.
- `test/cli-check-scope.test.ts`: `check:quick` with no files on a
  docs-only commit runs no end-to-end file and says why; on a commit
  touching `src/engine.ts` it says the change needs the full check; a full
  `callboard check` keeps the map its run writes, `--quick` runs and
  records the one end-to-end file a later change needs, `submit` says it
  covers the change, and `--quick` refuses the engine change.
- `test/e2e-check.test.ts`: with a declared scope, the review request says
  what the change needs and that a recorded quick run covers it.
- Under coverage the whole suite passed (above), after the signal-handler
  failure described in Design.
- The full check (`callboard check --task callboard.109`) passed on a
  clean tree at bf9f3aa in 6m 42s, and at a3fc22d, the merge with main, in
  5m 23s, with the end-to-end tier's 37 files taking 199 s.

## Deferred or Reopen Items

- Thirteen end-to-end files are incomplete and run for every mapped
  change, because their bodies end sessions while a fake agent or a hook
  is mid-work. A fake agent that ran its hooks without blocking, or a
  session end that let in-flight hooks finish, would make most of them
  complete. Both change the tests, which was out of scope (proposed as an
  idea).
- A map exists only for code a full check has passed on, and only in the
  checkout whose common git directory keeps it. This checkout already has
  one: the full check of a3fc22d recorded it. If main's code after the
  merge has a3fc22d's fingerprint (no change to a file outside the `quick`
  class lands on main first), a change based on main uses that map; review
  round 7 measured a change in `checksDirFor`, based on this branch's head,
  at the quick check with 35 end-to-end files. A checkout without the map,
  or a merge base with another fingerprint and no map of its own, needs the
  full check wherever the change touches mapped code, until a full
  `callboard check` of that code records one.

## Appendix: Skills Invoked

The record is incomplete: the effort ran across a compacted context, and
only the skills invoked after it are listed.

- `pr-guide`: the PR body for #101.
- `engineering-journal`: closing this entry.
