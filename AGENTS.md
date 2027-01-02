# Working on Callboard

These conventions apply to every agent working in this repo, Claude Code and
Codex alike. `CLAUDE.md` imports this file, so both harnesses read the same
text. Change it here, not in a harness-specific copy.

Every session loads this file, so it holds what every session needs, in under
15,000 characters (`test/check-rules.test.ts`). Read the others when their
time comes, in either harness:

- `docs/agents/tests.md`: before you write, change, debug, or stop a test or
  a test run, or use the simulator.
- `docs/agents/code-map.md`: before you change a file of `src/`, `bridge/`,
  or `docs/`. Search it for the file's name or the feature: each entry says
  what lives there and the rules a change there keeps.
- `docs/agents/checks.md`: before you merge a PR or change
  `check-scope.json`, and when a check's scope or the `Check` line surprises
  you.

## Stack

- TypeScript run directly by Node ≥ 22.18 through type stripping. There is
  no build step: `bin/callboard` executes `src/cli.ts`, from stripped copies
  it keeps, and an edit always runs (`src/copies.cjs`;
  `CALLBOARD_CODE_COPIES=off` strips on each start).
- Use only erasable TypeScript syntax (no `enum`, no parameter properties,
  no namespaces). `tsconfig.json` enforces this with `erasableSyntaxOnly`.
- Relative imports name the `.ts` file, for example `./db.ts`.
- SQLite through the built-in `node:sqlite`. Do not add a native driver.
- Tests use `node:test`. Keep runtime dependencies at zero; ask before
  adding one.

## Commands

Start a check in the background: it waits its turn in a queue, perhaps longer
than your harness lets a command run.

- `npm run typecheck`: `tsc --noEmit`.
- `npm test [-- test/<name>.test.ts ...]`: every test file, or those named.
- `npm run check`: both, the full check. Who runs it: see Review exchange.
- `npm run check:quick [-- test/<name>.test.ts ...]`: the type check and the
  tests the change's scope gives, with any named besides. Quote its summary
  in your round.
- `npm run test:changed [-- test/<name>.test.ts ...]`: the type check and the
  tests picked for what changed since the last pass; `--list` only names
  them. It never counts as a full check.
- `npm run test:area -- <name> ...`: every test of those areas; with no name,
  lists them.
- `npm run sim -- --seeds N`: the simulator.
- `callboard tests`: the runs in progress and waiting. To stop a run of your
  own, press Ctrl-C once, or send its runner one `kill <pid>` after you
  confirm it is yours (`docs/agents/tests.md`). SIGKILL skips its
  cleanup and can leave tests running.

## Rules for the code

- `src/core/` is pure workflow logic. It does no I/O beyond reading the
  thread, and never imports an adapter.
- Workflow state in SQLite refers to sessions only by adapter ref and tag.
- Every time decision in `src/` reads `nowMs()` or `nowIso()` from
  `src/clock.ts`, never `Date.now()` or `new Date()`.
- Import `execFileSync` and `spawnSync` from `src/spawn.ts`, never from
  `node:child_process`.
- A schema change in `src/db.ts` adds a fixture: run
  `node test/fixtures/schemas/generate.ts` and commit what it writes.
- A catch that falls back to a default lets `GithubPending` through
  (`letPending` in `src/github.ts`).
- What measures a task's change asks `measuredFrom`, not `task.base`.
- A new text column goes in a list of `src/core/rename.ts` or of
  `test/workspace-rename.test.ts`.
- A new source or test file goes in an area of `test/areas.json`, and a test
  that reads a new path is declared in `check-scope.json`. The test that
  fails says what to add.
- Split a file by subject before it passes its line limit
  (`test/size-limits.json`), or raise the limit there, with why.

## Rules for tests

- Name a file by its tier: `test/e2e-*.test.ts` runs sessions in tmux with a
  fake harness, `test/cli-*.test.ts` runs commands and starts no session, and
  any other is a unit file. A test that needs no session is not end-to-end.
- A test may be in any directory under `test/` but one named `fixtures`
  (`test/suite.ts`). Its name gives its tier there too.
- No test starts Claude or Codex.
- By default Git reaches only local repositories, and programs that honor the
  proxy variables are refused. That is no isolation: a program that ignores
  them can still reach the network.
- A home or temp directory comes from `setup(t)` or `tempDir(t)`
  (`test/helpers.ts`), which remove it. A test of the test tools imports
  `test/base.ts` instead.
- Never touch the developer's tmux server. Kill a session by its exact name
  (`kill-session -t =<name>`).
- Do not wait out a Callboard timer: call `advance(e, ms)`. Wait for what a
  real process did with `waitFor` or `e.tickUntil`. A fake agent that must
  stay busy waits at a gate (`openGate`), never a scripted sleep.
- A unit or CLI test that needs a socket begins with
  `if (noSockets(t)) return;`.

## Review exchange

Every Callboard change is reviewed through the review-exchange bridge
(format 4, installed by `bridge/install.sh`) before it reaches a PR. The
agent that authors a change does not review it.

- Agent names are assigned by Callboard. Use the `--as` name in your
  handoff prompt. Without one, ask; do not guess.
- Reviewers must pass `--verdict converged` (no findings and no open
  questions) or `--verdict findings` (at least one of either) on every
  round. Callboard holds a round that has no verdict and asks the developer.
- When the review request's `git review-note` command includes
  `--commit <commit>`, pass it as given. A format 3 bridge refuses the flag,
  and its requests leave it out. If the branch moved during the review,
  Callboard sends the newer commits as a catch-up: do not ask the developer.
- Reviewers work in their own worktree with a detached HEAD, so they pass
  `--branch <name>` on every bridge command.
- Read threads with `--peek` whenever you are not the participant whose
  position should move.

Which check a round needs: what the change's scope gives. The scope is a
rule over the paths the change touches against its merge base with the
task's base branch, main unless the task names another (`check-scope.json`):

- docs (`docs/`, `*.md` outside `src/` and `test/`, and the license files at
  the top), the console page (`src/console.html` and `src/board.ts`, the
  board only it reads), and unit and CLI tests need the quick check with no
  end-to-end file;
- an end-to-end file runs itself;
- other code runs the end-to-end files that ran the changed functions, by the
  recorded coverage map;
- the test runner and its helpers, the engine, the tmux adapter, the database
  schema, and anything the map or the classes do not know need the full
  check.

`submit`, the review request, and `callboard status`'s `Check` line say what
the scope is, why, and whether a recorded run covers it.

- An author round needs `npm run check:quick` to pass; with no files named
  it runs the files the scope gives. The round quotes the summary.
- Each submission or round states, for its exact commit, the command, the
  test files, and the result, in `--note`, the round, or a recorded check.
- The preference `check.full` says who runs the full check. It is not in
  the repository: your briefing says which holds, and so does
  `callboard pref show --for <task>`.
  - Where `check.full` is `ci`, CI runs it on the draft PR Callboard opens
    once the review converges, and nobody runs it here. Between commits, the
    author runs `npm run test:changed`. For each submission or round they
    make one recorded run, `callboard check --task <task> --quick`, which
    picks its files the same way and records the commit it picked from, so
    the reviewer can follow the runs back to the merge base. Name a test file after it only when the
    pick misses one the change affects, and say why. The advisor, the PR
    body, and the question to the developer wait until CI passes on the
    converged commit, or a full check of it is recorded; CI's failure goes
    to the author.
  - Where it is `local`, the default, and the scope needs the full check,
    the author runs `callboard check --task <task>` before submitting a
    revision it considers ready to converge. There the author and the lead
    may run it at any time.
- The reviewer runs no test suite, no quick check, and none of the author's
  tests again. They judge the author's evidence. Missing evidence, a
  failure, or a risk the tests do not cover is a finding. They may run an
  experiment of their own to show a suspected bug, with only the files it
  needs; they undo it before signing, and the round says what they ran and
  what it showed.
- A run that passed in part, as in an agent's sandbox, covers nothing: the
  commit still needs a run outside the sandbox. An author who cannot make one
  says so in the round and does not count the partial one.
- Before merging, the lead runs what the `Check` line says the PR's change
  needs, measured from the PR's base as last polled, on the PR merged with
  current main, or reuses a recorded run or a CI pass where the line says it
  covers that. Read “Before merging” in `docs/agents/checks.md` first.

## Tests first

A bug fix or a change in behavior starts with a test that fails.

- A bug fix's test fails on the code before the fix, for the reason the bug
  names, not for a missing import or a typo. A behavior change starts with a
  test of the new behavior. Where the harness offers the
  `superpowers:test-driven-development` skill, use it.
- The author shows the failure from before the change (the command and its
  failing line) and the same test passing after it: for a first submission in
  `callboard submit --note` or a file named with `--input`, later in the
  author's round.
- Where a failing test first is impractical, as for a flake that only a
  stress run shows, a change to the test runner itself, or docs, the author
  says why, in the same place, and what stands in for the test.
- The reviewer treats a missing failing-first test as a finding, unless
  the author gives that reason.

## Engineering journal

`docs/journal/` keeps one entry per non-trivial effort, written with the
`engineering-journal` skill and named `YYYY-MM-DD-<slug>.md`. Its frontmatter
is the only record of its status. `callboard journal` lists the entries;
`docs/journal/README.md` describes the convention.

- This repository keeps no index table. That overrides the skill's index
  steps: do not create or update an index.
- Each non-trivial change opens or updates its entry in the same PR.
  Self-evident one-line changes need none.
- Finish the entry's text before the revision you expect to converge: its
  results, its decisions, and the branch that merges it. Leave `status: open`
  and `prs:` as they are. The reviewer treats unfinished text as a finding.
- Close the entry when Callboard asks, once the open PR carries the approved
  title and body: one commit on top of the converged one, submitted with no
  `--note`, that changes only `status` (`shipped` or `no-go`), `updated`, and
  `prs` (the PR's number added, on one line) in entries the branch already
  changed. The author runs the quick check on it. Callboard checks it itself,
  and the convergence carries over. Anything more, such as a result the
  record needs, is reviewed.
- The entry's skill roster and skill feedback cover the effort up to
  convergence, which overrides the skill's steps. Friction with a skill first
  used after it, such as `pr-guide`, goes to `callboard idea propose`.

## Signals to Callboard

- `callboard check --task <task>`: runs the full check in your checkout and
  records the result for the commit. With `--quick [test/e2e-<name>.test.ts ...]`
  it runs and records the quick check instead. The author runs it.
- `callboard submit --task <task> --revision <rev> [--input <path>]... [--note <text>]`:
  the author submits a revision for review, with the named inputs and a note
  the reviewer reads with them. Add `--plan` when the revision is a plan and
  holds no implementation: put the plan in a file on the branch (here, its
  journal entry), never in your harness's own plan view, and do not wait for
  the developer to approve it. When the reviewer converges on it, Callboard
  sends the author on to implement it; submit that without `--plan`.
  The PR body, the `[converged]` item, and the advisor's briefing wait for
  the implementation to converge.
- `callboard ask --task <task> --kind pr-body --title "<title>" --file <body> "<question>"`:
  the author asks the developer to approve a PR's title and body. Callboard
  pushes the branch, opens the PR or sets its text, and pushes each later
  converged revision. Authors never push a pair task's branch or open its
  PR. Add commits, and do not rewrite pushed ones.
- `callboard derive --task <task> --repo <path> --branch <name> --note-file <file> [--input <path>]...`:
  hands work that has to continue in another repo or branch to a new task.
  Do not move your session there. The note and the named files are all the
  new task's author receives.
- `callboard done --task <task> --note-file <report>`: a solo task's worker
  reports that its chore is done. Solo tasks have no review.
- `callboard message send --task <task> --to <task>.<role> "<text>"` (or
  `--file <path>`): news another task's session in your workspace needs, such as
  a branch you rewrote under its work, not a question for the developer. The
  developer, or an agent they let do it, approves it first, and you are told
  the outcome; keep working meanwhile.
- `callboard ask --task <task> "<question>" [--context "<text>" | --context-file <path>]`:
  raises a question that needs the developer's judgment. Quote only the
  question; what you found, and what follows from each answer, is the
  context. Callboard never infers a question from prose. A reviewer's open
  questions for the author belong in the review round, not here.

## Commits

- Write commit messages in the imperative mood, with a subject under 72
  characters.
- Do not commit the review thread. It lives under `.git/review-feedback/`.
