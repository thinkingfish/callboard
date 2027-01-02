# Where things are in the code

Search this file for the name of the source file or the feature you are about
to change, and read its entry: it says what the file holds, what it relies on,
and the rules a change there keeps. There is no need to read it whole.
`docs/design-m1.md` has the reasons; `docs/agents/tests.md` covers `test/`.

## Engine, storage, and time

- `src/core/` holds pure workflow logic: thread parsing, turn prediction, and
  prompt text. It does no I/O beyond reading the thread, and it never imports
  an adapter.
- `src/adapters/` holds the runtime adapter (tmux) and the harness definitions
  (Claude, Codex, the fake harness used by tests, and agy, the Antigravity
  CLI, which serves only as a workspace's advisor, always in a lane of its
  own, with its permission checks off). Workflow state in SQLite refers to
  sessions only by adapter ref and tag, so replacing the adapter does not
  invalidate it.
- `src/engine.ts` is one reconciliation pass (`callboard tick`).
  `src/launch.ts` holds plans, Start, and retry. `src/view.ts` holds status
  and attention; `src/core/attention.ts` the sections attention lists its
  items under, an action read as its steps, and a question set apart from its
  context, in the console and the CLI.
- `src/cli.ts` is where a command starts: `dispatch` names each one's function
  in a line. `src/cli/` holds them, a file for each subject, over
  `src/cli/common.ts` (what they share) and `src/cli/access.ts` (who may run
  which: a new command needs a lane in `LANES` there). Its text for
  `callboard help` is in `src/cli/help.ts`.
- `src/db.ts` holds the schema. A change to it that is more than comments adds
  a fixture: run `node test/fixtures/schemas/generate.ts` and commit the file
  it writes. `test/migration.test.ts` fails while the current schema has none,
  and upgrades every fixture to it, which finds a column that only new
  databases get (`test/schemas.ts`). The fixtures are few: the current schema,
  and the older ones that between them take every upgrade step. The same test
  fails when a step has no fixture that takes it, and names each older fixture
  the others make unnecessary: delete it in the same change, after adding the
  new one.
- `src/clock.ts` is the one clock: every time decision in `src/` reads
  `nowMs()` or `nowIso()`, never `Date.now()` or `new Date()`, so tests can
  advance it, or freeze it (`CALLBOARD_TEST_CLOCK`).
- `src/ticklock.ts` holds the tick lock, which the watcher takes only while a
  pass runs, so `say`, `park`, `close`, and `tick` take it between passes, and
  the watcher lock, which keeps one watcher at a time. Its holder reports each
  step it starts (`progress`), which tells a slow holder from a stuck one.
  `callboard start` takes neither lock: its launch records its process
  (`processMark`), and a pass leaves a requested launch alone while that
  process runs (`launcherRuns` in `src/launch.ts`).
- `src/core/again.ts` is the one rule for when Callboard tries something again
  by itself: a call that did not reach GitHub, for as long as it does not;
  anything else three times more, then whoever sees to it is asked.
  `src/startagain.ts` starts a session that failed to start again by it: a
  waiting launch with a time before which it does not start.
- `src/spawn.ts` holds the synchronous spawns (`execFileSync`, `spawnSync`)
  every other file imports instead of `node:child_process`'s, so no child's
  standard input is a pipe, which Codex's sandbox cannot close
  (`test/sandbox-io.test.ts` checks the imports). `src/stdio.cjs` gives a Node
  process inside that sandbox the standard output and error Node cannot give
  it on a pipe; the CLI loads it first (`src/stdio.ts`), and where a Node
  child would drop its output, a test run and `callboard check` add it to
  `NODE_OPTIONS` for every process they start.
- `src/copies.cjs` is the load hook that starts Callboard from stripped copies
  of its sources, and the store it keeps them in, under `<home>/code/`;
  `src/copies-preload.cjs` registers it. A Node child that runs a file of
  `src/` is given `copiesArgs()`. `src/copies.ts` gives each lane a directory
  of its own, with copies of the installed checkout's current sources alone,
  before it starts and in each pass after a source changed, and removes old
  copies. No lane may see the store (`own/`), which holds the text of every
  checkout that uses the home. `npm test` gives a run one directory in its
  root (`CALLBOARD_CODE_DIR`), which its test files' processes use too.

## The console and what the views share

- `src/console.ts` is the web console; `src/consoleworker.ts` its worker
  threads, which build the board and read the usage pane's pivot, so no
  request waits on either; `src/consolelog.ts` its record of itself (each
  action and what it waited on, its requests, and the times its event loop was
  held up), which the console health view shows. `src/core/boardage.ts` says
  when the board shown is old enough for the page's notice, and how long the
  console pauses between two builds.
- `src/colors.ts` holds each workspace's color in the console: one is picked
  when the workspace is set up and kept with it, and the `workspace.color`
  preference goes before it; `src/core/colors.ts` holds the palette's names
  and the pick, which never reads a workspace's name. The page's style sheet
  gives each color its value (`--ws-<color>`), and `test/console-page.test.ts`
  checks its contrast in every theme.
- `src/tasks.ts` holds what `task add` defaults to (repository, branch, ID)
  and the changes to a task before it starts (brief, title, hold, discard),
  and to an initiative's name and goal; `src/reposearch.ts` is the console's
  repository search; `src/core/views.ts` is the console's view order, which
  text names through `viewKey`; `src/core/markdown.ts` reads the Markdown
  subset for both the console page (which takes `parseMarkdown`'s source) and
  the terminal (`report show`).

## Sessions: launches, prompts, use, and tests in progress

- `src/resources.ts` reads memory from `/proc`; `src/gate.ts` holds the launch
  gate, the cleanup sweep, the watcher's health, and since when tmux has not
  answered (`[tmux]`). Each reason a launch waits is a shortage (memory,
  pressure) or a policy the developer set (the session limit), and
  `heldLaunches` there gives every waiting launch as it stands, with its place
  in line. `src/launchwaits.ts` decides which of them ask something of anyone,
  and of whom (the `[waiting: ...]` items).
- `src/speakers.ts` holds who talks to a session: who gave its last prompt
  (Callboard, a delegate, or the developer), `callboard say`, and whether a
  session stopped on its turn without a signal (attention's `[stopped]` item).
- `src/message.ts` holds a message between tasks' sessions
  (`callboard message`): an agent's request, the `[message]` item, the deliver
  and decline by the developer or a delegate (`messages`, whose rule is
  `messageRefusal` in `src/delegate.ts`), and the handoffs that carry the
  message to its target and tell the sender the outcome.
- `src/rejected.ts` holds the signals ingest refused: whose each is, the
  `signal-rejected` handoff that tells the session that sent it, what its
  workspace may read of the reason, and which ones the developer sees
  (attention's `[signal-rejected]` item). It also says how long a signal whose
  handling needs an answer from GitHub may wait in the spool (`signalWaits`),
  with its session's later ones behind it. A kind that reads from GitHub reads
  all it needs in one `githubStep` before it writes anything, as `writer-task`
  does, since it is handled again from its top.
- `src/turnerrors.ts` has a session go on by itself after a turn that ended on
  an error (`src/agents.ts` reads it from the session's log into a
  `turn-failed` event), and at a usage limit once it resets;
  `src/core/turnerrors.ts` tells the kinds apart and reads the reset time.
- `src/agents.ts` holds the agents view's data: what the watcher reads from
  sessions' transcripts (subagents' too) and rollouts, including each
  response's tokens by class (`usage_calls`) and the skills a Codex session
  invoked (its rollout's MCP calls), the status line's quota figures, and each
  profile's windows; `src/denials.ts` reads from a Codex rollout the command
  its approval review rejected in the last turn, which `[stopped]` and
  `[writer-waiting]` name; `src/background.ts` finds the background work an idle
  session waits on in its process tree, and whether it makes progress (the
  watcher samples its CPU time), `src/testqueue.ts` the test-queue place of a
  command that waits for a test run, and `src/inharness.ts` the work it waits
  on inside its harness (background subagents and tasks), which the watcher
  reads from its transcript or rollout. A session idle on its turn while that
  work makes progress is waiting, not an idle turn (`quietTurns` in
  `src/view.ts`).
- `src/usage.ts` is `callboard usage` and the agents view's usage pane: a
  pivot of use, estimated cost, and skill coverage over any of task, role,
  model, phase, turn, skill, token class, and the rest, and its export, and
  the `[price]` attention items, one per model sessions used that has no
  price; `src/core/usage.ts` holds its pure rules (token classes, the price
  table, a task's phases, turns, the pivot).
- `src/testqueue.ts` is `callboard tests`: the test runs as they announce
  themselves, by lane, and moving one to the head of its lane. It also reads
  the runner's files for the runner (tickets, run locks, requests) and finds
  the queue place of a session's command that waits for a test run;
  `src/core/testqueue.ts` holds the order, the lanes' rules, and what a run is
  expected to cost, which `test/admission.ts` reads too, and the estimates.
  `src/testqueuefiles.ts` holds the runner's files themselves, which the
  runner reads through it without loading the database. `src/testrunsapart.ts`
  finds, in `/proc`, the runs of another queue directory, which are only named.

## Publishing, GitHub, CI, and checks

- `src/publishing/` holds what only publishing does, and `test/publishing/` its
  tests. The decision is pure, so it is in `src/core/publish.ts`. What other
  workflows use too stays in `src/`, with its tests in `test/`: `github.ts`,
  `outage.ts`, `privacy.ts`, `prwatch.ts`, `conflicts.ts`, and `documents.ts`.
  Put a new file by asking whether another workflow would need it if Callboard
  published nothing. `src/publishing/codediff.ts` reads the change a PR body
  describes, for the approval dialog.
- `src/core/publish.ts` holds what Callboard does next with a task's PR as one
  pure function (`nextPublish`), which asks for each fact only when nothing
  before it decides. `test/publishing/publish-decision.test.ts` checks it in
  every case against rules, and takes out each of its conditions: write one
  condition to an `if`, and add a rule with a new one.
  `test/publishing/publish-sequences.test.ts` follows every sequence of lost
  answers to an open, and `test/publishing/publish-pass.test.ts` checks when a
  pass reads each thing, and that an open goes where its check looked.
- `src/publishing/publish.ts` reads those facts and does what it says: what
  Callboard publishes once the developer approves a PR body: each converged
  commit pushed (forced only for a stacked task, after a rebase Callboard
  asked for, over the commit it is known to have pushed or one the developer
  named), the PR opened, a newly approved body set on it, the PR marked ready,
  failures and an edited body raised to the developer; and, where
  `pr.draft-at-convergence` is on, a draft with placeholder text opened at
  convergence, before any approval (`draft_prs` keeps which PRs carry no
  approved text yet). `src/prwatch.ts` polls task PRs with `gh`, and what CI's
  jobs on the head say they checked, which `src/core/ci.ts` reads for the
  `Check` line; `.github/workflows/check.yml` is that CI, and
  `.github/setup-runner.sh` what its runner needs. `src/privacy.ts` checks
  what a push would publish for private names: every commit origin's base does
  not hold (`checkCommit`), and again by GitHub's base just before the push
  (`checkedThere`); and, on each poll, what a task's PR shows on GitHub
  (`checkShown`). `src/pastprs.ts` reads once, when names are added, the PRs
  no poll reads any more, and says which it could not. `forkPoint` there measures a task's own change;
  `src/followup.ts` reads the git state the engine's post-convergence prompts
  depend on, and whether a repository keeps an engineering journal, which
  decides whether any prompt names one. `test/fake-gh.ts` stands in for `gh`
  in tests, as a program or a function (`test/cli-gh-here.test.ts` holds both
  to the same answers).
- `src/carry.ts` is the check that keeps a review's convergence on one more
  commit in place of a reviewer: the journal's close; on a docs task, the
  editor's notes from the converged round, word for word; or, in a stack, a
  clean rebase that leaves the task's own changes the same. It reads git, and
  `src/core/carry.ts` judges the text. The submission's row records it
  (`carry`), and `settleCarries` in `src/core/predict.ts` says whether it
  still counts. What it cannot read, it refuses, and the commit is reviewed.
- `src/github.ts` makes the calls to GitHub under the tick lock: each is a
  child of its own, which the holder waits for only while its budget lasts (3
  s in all; `CALLBOARD_GITHUB_WAIT_MS` in a test home) and whose answer a
  later pass reads from `<home>/github/<id>/` and the `github_calls` table. A
  read not answered yet throws `GithubPending`, which a catch that falls back
  to a default must let through (`letPending`). A task has one write in flight
  at a time, settled by what its row says it was for.
  `src/publishing/ghwrite.ts` is the child that opens a PR, edits one's text,
  or marks one ready: it reads, checks, and writes in one process
  (`src/publishing/guardedwrite.ts`, which a test can also run in its own).
  `src/core/ghwrites.ts` holds the rules for a write whose answer was lost.
- `src/outage.ts` holds what waits because GitHub could not be reached: a
  failed publish tried again by itself, and the watcher's reads that an
  answered call brings forward (attention's one `[github]` item, `outageItem`
  in `src/view.ts`). `unreachable` in `src/core/ghwrites.ts` tells such an
  error from GitHub's refusal, which waits for the developer.
- `src/check.ts` is `callboard check`: it runs the repository's check command,
  or its quick command with `--quick`, and records each run by commit, with
  the scope it ran, under the common git directory, for `submit` and the
  review request, beside the coverage maps full runs keep; `src/core/check.ts`
  holds which command a repository declares, which run counts for a need, and
  how a run reads. `src/scope.ts` reads a change's scope from git (its paths
  against its merge base, the declaration there, and the map recorded for that
  code), and `src/core/scope.ts` holds the rule.
- `src/conflicts.ts` reads which files a merge would conflict on, with
  `git merge-tree`: a branch against its base, for the findings and conflict
  prompts, and a PR against the workspace's other open PRs, for the `Check`
  line. It never fetches; `onFreshBase` in `src/engine.ts` does, before a
  prompt is made. `src/core/conflicts.ts` holds how the files are named.
- `src/cigate.ts` holds what waits on CI where it runs the full check
  (`check.full`): the advisor, the PR body, and a merge Callboard makes
  itself; the failures its author is told of; attention's `[ci]` item; and the
  list of such tasks (`ci-tasks.json` beside the recorded checks) that
  `callboard check` and `submit` read in a sandbox. `ciVerdict` in
  `src/core/ci.ts` is the one reading of what CI says of a commit.
- `src/cirun.ts` is `callboard ci run`: a run of CI asked for on a PR's
  branch, merged in the runner with its base as it is now, or after another PR
  (`.github/merge-checked.sh`), with no push. It keeps each request in
  `ci_runs`, sends it, finds its run by the request's ID when the answer was
  lost, and reads what each job says it checked; `askedFor` says when such a
  run speaks for CI in place of the PR's own. `src/core/cirun.ts` holds the
  rules and the `Check` line's words.
- `src/retest.ts` asks for such runs by itself, where CI runs the full check
  (`check.full`): when a base branch moves, for each PR that is ready to
  merge, and for the second in the merge line after the first (a
  stacked run). `nextRetests` in `src/core/retest.ts` decides which, once for
  each head, base, and commit merged first; `stackedOn` there says when a
  stacked result counts on the base's new tip. `base_commits` keeps what each
  such tip is.

## The advisor, the writer, and the digest

- `src/advisor.ts` is the advisor: a pool of up to `advisor.max-sessions`
  sessions per workspace, each slot a participant in a task of its own in the
  workspace's advisor initiative (lifecycle `advisor`), `advisor.standby` of
  them kept started and idle with no case, all reading the workspace's one
  memory (none on standby in a lane, which is fixed when its session starts,
  nor on agy, which always runs in one). It reads the converged changes that
  `src/route.ts` picks, while the author drafts the PR body. Its briefing
  (`src/core/advisor.ts`) says only where it disagrees and the bigger picture,
  or that it has nothing to add; then it looks at the PR's text
  (`advisor_checks`, purpose `look`). What it holds against either goes to the
  author before the developer is asked (`src/points.ts`). A PR gets one
  briefing by itself; `briefing ask` asks for another. It also answers the
  developer's questions about what they read in the console
  (`advisor consult`, items named `kind:id`), and checks a PR body the
  developer edited before the approval goes. What the developer had not read
  when they approved is an `[advisor]` item (`unreadAdvice`).
  `src/core/sections.ts` reads a text's `##` sections, `src/core/prtext.ts`
  holds the rule on how a PR body opens (`## TL;DR`), and `src/core/prose.ts`
  counts sentences and words. The PR-body prompt quotes none of the briefing.
  The author drafts the body. At close, the docs note becomes a proposed idea
  labeled `docs`. `advisor briefings` shows how often each briefing was read
  and questioned. `advisorHold` names the advisor that has taken in a task,
  for the attention dialogs. It holds the briefings, the questions and checks
  and the session serving each, the advisor's questions to authors, standby
  (its refill, and its shedding when memory runs short), and the case each
  session reads. The memory is written only by the workspace's memory-maker, a
  session beside the pool in the same initiative, which settles the advisors'
  proposals in order; the proposals, the memory, and its log, each change with
  the proposals behind it, are here too. `src/core/advisor.ts` holds its
  prompt text (the memory-maker's too), the briefing's sections, the items and
  the check's findings, and how memory and proposals read.
- `src/advisordown.ts` holds why none of a workspace's advisor sessions can
  work now (they do not start, or their account is at a usage limit) and until
  when, for its briefings, questions, checks, standby, and memory-maker alike.
  No session starts meanwhile, no PR waits for the advisor, and
  `advisorStopped` in `src/advisor.ts` is the workspace's one item at a limit,
  or once Callboard no longer tries by itself.
- `src/route.ts` gathers what decides whether the advisor reads a converged
  change: its files, against the `advisor` part of `check-scope.json` at the
  merge base, the tasks beside it, and its review. `src/core/routing.ts` holds
  the rules, one after another, and which skipped changes are read as a
  sample.
- `src/points.ts` holds what a PR body's question waits for once neither a
  review nor CI holds it (`questions.advice`): the advisor's read, the
  author's answers to its points (`callboard advisor settle`,
  `advisor_points`), and one check of the fixes; when a point counts as fixed
  (`isFixed`); the comment an approval may post, kept with the question; and
  what a look found too late to be sent (`openFindings`), which stands open,
  also beside a later text, until the author answers it with the same command.
  `src/core/points.ts` holds its pure rules. `test/advice.ts` sets such a
  question up for the tests.
- `src/publishing/briefingpost.ts` decides which briefing may post on a PR
  Callboard opened and handles the private-name check, posting and retries.
  Only the briefing the approval named goes there (`answer --approve
  --briefing B<n>`; the console names the one its form shows), and none that
  has nothing to add. `keptHere` says why another stays here, and holds the
  rule for approvals made before they named one. For briefings in the first
  section structure, `postedText` in `src/core/advisor.ts` omits “What
  collaborators need to know”. `briefing show` reports posting status.
- `src/overview.ts` holds a stack's overview, the advisor's page about the
  whole stack (`callboard stack`): its members, kept after they close; when an
  update is due; the stack's files in a session's case, and the reading that
  says what that session was given, which its answer names (`--from V7`); the
  versions; and the line that gives a task's place, which Callboard writes
  from the present state. It is the pool's last kind of work
  (`src/advisor.ts`), and gives way to a briefing, a question, or a check.
  `src/core/overview.ts` holds its pure rules: membership, the form, what an
  SVG may hold, the order, the line, the changes, and the index's limit in
  bytes. The console shows an SVG only in an `img`, never in the page. A point
  that starts with `[stack]` stays off the PR, as does everything of the
  overview (`publicText` in `src/publishing/briefingpost.ts`). This file and
  `src/advisor.ts`, `src/points.ts`, and `src/publishing/briefingpost.ts`
  import each other: use none of the others' constants while a module loads.
  `test/overviews.ts` sets one up for the tests.
- `src/writer.ts` is the writer: one standing docs session per workspace
  (lifecycle `writer`, off until the `writer` preference is on), its queue of
  inputs (ideas labeled `docs`, drift in the repositories where its
  workspace's tasks merged, and the developer's requests), the drift check,
  the docs tasks it starts and follows to their PRs, its memory, and
  `callboard writer`; `src/core/writer.ts` holds its prompt text, the memory's
  kinds, and what counts as a doc and as a citation of a file.
- `src/digest.ts` is the daily digest (`callboard digest`): at each
  workspace's `digest.at`, once the writer has worked through the inputs it
  had by then (at most six hours), one digest of what merged or closed since
  the last cut, each task's change in brief, what the briefings say to the
  developer, the docs proposals, and the writer's drift; its reads, skips, and
  docs answers, and the `[digest]` attention item. Nothing waits on a digest.
  `src/core/digest.ts` holds its pure rules (the time, a change in brief, what
  a briefing says, the render).

## Queues and stacks

- `src/queue.ts` holds what a task waits for, the order of an initiative's
  tasks that have not started, and moving one; `src/core/stacks.ts` its pure
  rules: which linked tasks make a stack, the order the views show, and where
  a move or a wait turned into a place puts a task. `src/merged.ts` reads
  whether a task's branch is in its base; whether a task is done for those
  that wait for it, by its PR too, is `doneText` in `src/stackwork.ts`.
- `src/mergeline.ts` is the merge line (`callboard merge`): the order the
  approved PRs of a repository's base branch are to merge in, how each stands,
  and `callboard merge first`. `src/core/mergeline.ts` holds the pure rules.
  Every view, CI's retests, an auto-merge run, and the delegate's gate take the
  order from it: never sort PRs to merge elsewhere. It spans workspaces, so
  what it says for one names no other's PR. `ordered` there alone decides who is
  in a line: a PR out of it for now keeps a place and orders nothing. What somebody must act on holds a
  PR up, and what only takes time does not (`readyFacts`). `src/cli/merging.ts`
  is the command, and `test/cli-merge-*.test.ts` its tests.
- `src/stackwork.ts` holds what a stacked task builds on: the branch below,
  the commit of it to stand on, each move from one to another (`stack_moves`),
  the commit its own changes start from (its cut), the rebase it owes, and why
  its PR waits. Anything that measures a task's change asks `measuredFrom`,
  not `task.base`. `src/core/stackwork.ts` holds the pure rules, and
  `src/cut.ts` the cut for a check or `submit` in a sandbox, from the list a
  pass keeps beside the recorded checks (`stacks.json`). `src/stacktrouble.ts`
  tells those above, the developer, and delegates of a task below that is
  parked, abandoned, or rethought (`[stack]`). `test/stack.ts` and
  `test/stack-three.ts` set a stack up for the tests
  (`test/cli-stack-*.test.ts`).

## Workspaces, lanes, preferences, and standing records

- `src/lanes.ts` gathers what a workspace's bubblewrap lane binds
  (`lanes.enabled`, `callboard lanes show`) and wraps a launch in it, and the
  narrower lane an advisor on agy always starts in (`agyLaneFor`): agy's
  profile alone, the workspace read-only, the hooks file the lane provides,
  and the keyring reached through `xdg-dbus-proxy` (`keyringStatus`);
  `src/core/lanes.ts` builds the bwrap command, and the shell that starts the
  keyring proxy beside it, and checks the `lanes.*` preferences.
- `src/prefs.ts` stores the developer's preferences and gives those in effect;
  `src/core/prefs.ts` holds the keys, their checks, and which need a reason
  (`NEEDS_REASON`). `src/repository.ts` says which repository a folder is, by
  its origin's address (`src/core/repository.ts` reads the URL), and holds
  early publishing in a folder whose origin changed. `src/policy.ts` holds
  what Callboard knows of a repository beside its preferences, and attention's
  `[policy]` items; `src/core/policy.ts` their dates and what counts as a
  clear change.
- `src/rename.ts` is `callboard workspace rename`: what refuses it, and the
  one transaction that changes every row. `src/core/rename.ts` lists the
  columns that hold a workspace's name, an ID made from it, or a path under
  its folders. A new text column goes there or in the list of columns that
  hold none in `test/workspace-rename.test.ts`, which fails until it does. So
  does an attention item's key made from a task's or participant's ID: its
  kind goes in `KEY_FIELDS`. A command that writes a row naming a workspace no
  foreign key checks does it in `inWorkspace` (`src/renamemoves.ts`), since a
  rename may have come between. `src/renamemoves.ts` moves the folders after
  the commit (a pass or the next command finishes what a crash left), holds
  the workspace until they have moved (attention's `[rename]` item), and
  resolves former names (`former_workspaces`), which `--workspace` still
  takes.
- `src/standing.ts` holds a delegate's own record, per workspace: the standing
  instructions the developer gave it (`callboard instruction`), each use of
  one, and every change with who made it and why; its working notes
  (`callboard worknote`); the handoff a fresh session of any harness resumes
  from (`callboard delegate handoff`); and its questions to the developer that
  name no task (`callboard ask --as A`); `src/core/standing.ts` holds the
  kinds, limits, the in-force rule, and the handoff's render.
- `src/ideas.ts` keeps the developer's ideas (`callboard idea`): work
  discussed but not yet scheduled, the tasks queued from each, the developer's
  answers to those that need them, and an agent's proposals;
  `src/core/ideas.ts` holds the pure rules for showing them (shown status,
  progress, blocker text, the list's order).
- `src/schedule.ts` is `callboard schedule`: a workspace's recurring tasks,
  which the watcher queues from a saved brief at each due time (skipping while
  the last run's task is open), each run's window (`{{since}}`, `{{until}}`,
  `{{previous}}`, and the whole last report in a file), editing one in place,
  and the merge of an auto-merge run's PR; `src/core/schedule.ts` holds the
  cadences and due times, what a change of time does to the next one, the
  brief's placeholders, and the briefing's section.
- `src/journal.ts` lists the engineering journal for `callboard journal`.

## Outside `src/`

- `bridge/install.sh` installs review-exchange bridge format 4: format 3 plus
  a reviewer's `--commit`, which stamps a round with the commit it reviewed.
- `docs/` holds the kickoff letter, the requirements, the design notes, and
  the reports. `docs/agent-harnesses.md` records what Callboard relies on in
  each harness (Claude Code, Codex, agy), with the versions checked; recheck
  it when a harness updates. `docs/journal/` holds the engineering journal.
  `docs/agents/` holds what agents read when a task needs it, and `AGENTS.md`
  names each file there.
