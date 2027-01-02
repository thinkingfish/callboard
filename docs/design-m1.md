# M1 design choices

These are the choices I made while building M1 that you should know
about. Choices that touch account boundaries, reviewer independence, or
when Callboard acts are marked **for you**.

For step-by-step operating instructions, see the [user guide](guide/README.md). These notes record how the design evolved.

## Conflicts with the letter

- The letter names `docs/requirements-v1.md`. The repo has
  `docs/requirements-m1.md`, titled "Callboard v1 requirements". I used
  that file.
- The letter says Paseo is AGPL-3.0. Paseo 0.18.1 is Apache-2.0; it was
  AGPL from February to August 2026. See
  [adapter evaluation](adapter-evaluation.md).

## Review-exchange protocol: bridge format 3 (**for you**, approved)

The format 2 header has no field that says whether a reviewer round is
empty. You approved adding one. `bridge/install.sh` installs format 3,
which is format 2 plus an optional reviewer flag:

```sh
git review-note --as <name> --role reviewer --verdict converged|findings ...
```

The flag writes `verdict:` into the round header. `converged` means no
findings and no open questions. The bridge rejects `--verdict` on author
rounds. Rounds without the flag keep the format 2 header. Callboard holds
such a round and asks you, offering `callboard verdict <task> <round>
converged|findings`; it never reads the prose.

Where it stands:

- **Upstream.** Merged as iopsystems/skills-mcp#96 (26e7806): the
  skill's installer writes format 3, and the skill tells reviewers to pass
  `--verdict` on every round and treats a bridge below format 3 as
  outdated. `bridge/install.sh` matches that installer byte for byte.
  skills-mcp compiles skills into its binary, so agents learn `--verdict`
  from the skill only after the installed `skills-mcp` is rebuilt from
  main. Callboard's prompts and `AGENTS.md` tell agents to pass it either
  way.
- **Customer.** Upgraded to format 3 at your request. Until `skills-mcp` is
  rebuilt, the prompts you relay there need to ask reviewers for
  `--verdict`, or each reviewer round predicts "waiting on the
  developer: no verdict".

**Convergence on a moved branch.** With `--branch`, the bridge records
the branch tip when a round is signed, not the commit the reviewer checked
out. If the author commits or submits during a review, a `converged` round
can name a commit nobody reviewed. Callboard takes the earliest commit
that could have been handed to the reviewer since its own previous round:
that round's tip if it asked for a catch-up, each author round after it
(unless it was an accepted convergence), and each submission. The reviewer
saw at least that commit. If the recorded commit differs, the round does not count
as convergence, and the reviewer is asked to review the diff from that
commit to the tip. These catch-up rounds count toward the round cap, and
only an accepted convergence resets it.

**Format 4: the round names its commit.** `bridge/install.sh` now installs
format 4, which adds a second optional reviewer flag, `--commit <rev>`. The
round is stamped with that commit, and a `tip:` line records the branch tip
beside it; when the tip has moved past it, the bridge says so on standard
error. Callboard takes a round that names its commit at its word: it counts
as convergence only if the tip had not moved, and otherwise the catch-up
covers the diff from the named commit to the tip. Each review request names
the commit to pass when the repository's bridge is format 4, and every
request says that a branch moved during the review needs no question to the
developer: in callboard.114 the reviewer asked one, and the catch-up
Callboard had already queued waited on the answer. A round signed without
`--commit` (or by an older bridge) is read as before. Format 4 is not
upstream yet.

## Signals from agents

Signals are CLI commands an agent runs from its shell:

- `callboard check --task T` runs the repository's check command in the
  current checkout and records the result by commit (see Recorded checks).
- `callboard submit --task T --revision REV --input PATH…` names the
  revision and the inputs. The revision is resolved to a full commit when
  the command runs, in the directory it runs in, so `HEAD` is the author's
  worktree HEAD; the spool records both the text given and the commit. An
  input inside the repo is pinned to the submitted commit, and the prompt
  says `git show <commit>:<path>`. Callboard forwards exactly the named
  inputs and nothing else from the author's session.
- `callboard ask --task T "question" [--context TEXT | --context-file F]`
  raises a question for you, scoped to the named task. The context is kept
  apart from the question (`questions.context`), so each place that shows
  both sets the question off as a paragraph of its own. A question from a participant of another task is
  rejected, and an answer is only ever delivered to a participant of the
  question's task.
- `callboard ask --task T --withdraw [Q<n>] --note "<why>"` takes a
  session's own open question back once events settled it (callboard.261).
  The task goes on, the item leaves Attention with no news of its own, and
  the reason is in the task's log and in the refusal of a late answer. An
  answered question, another session's, and a PR body (which a new ask
  replaces) are refused, and the session is told.
- `callboard done --task T [--outcome done|no-go] --note-file F` is a
  solo task's worker reporting that its chore is done, or that it could
  not do it (see Solo tasks).

No signal opens the database. Each writes a JSON file into
`$CALLBOARD_HOME/spool`, so a sandboxed Codex can send it with
`--add-dir` on that one directory. The next `tick` validates the signal:
the task must exist, the inputs must exist, a submission must come from
the task's author, from a checkout of the task's repository, and name a
commit that holds the branch's changes (not the base or a commit already
on it, unless the branch has no commits of its own), and a `done` must come
from the task's worker with a report of 1 byte to 64 KiB and an outcome
of `done` or `no-go` (`done` when the signal names none). A solo task
takes no `submit`. A signal that fails validation appears in
`callboard attention`. A submission of a commit that is not on the task's
branch is accepted, since an author may name another commit on purpose,
and is listed in attention as `[submission-warning]` until the next
submission.

From a session Callboard launched, every signal must name that session's
own task. The CLI checks this when the command runs, and ingest checks
it again (see Agent lanes).

### Recorded checks (callboard.99, requested by Yao on 2026-12-03)

AGENTS.md asks the author to pass the repository's check before it signs a
round, and reviewers ran the same full suite again on the same commit, so a
round cost two full runs. `callboard check --task T` runs the check once
and records it: the evidence the reviewer of that commit judges, who runs
no tests (callboard.233).

- **The command comes from the repository.** A `check` script in
  `package.json` runs as `npm run check`; otherwise a `check` target in
  the Makefile runs as `make check`. A repository that declares neither has
  no recorded checks: `callboard check` says what to add, and review
  requests say nothing about checks, as before.
- **What is recorded.** The commit checked out when the run starts, whether
  the tree was clean (no uncommitted changes, untracked files included and
  ignored files aside, before or after the run, and HEAD unmoved), the
  result and exit status, the duration, and the log. Each run is a JSON
  record beside its log in `.git/callboard-checks/<commit>/` of the
  repository's common git directory, where every worktree reads it: the
  author's `submit`, the reviewer, and the engine. A lane binds that
  directory read-write. Outside a lane, the launch makes it and names it
  to the harness's own sandbox: Codex gets `--add-dir` for it, as for the
  spool, and Claude Code an `Edit` rule, so a session in Codex's
  workspace-write sandbox can record a check without asking. Runs older
  than 14 days are removed when a new one is recorded. The command needs no
  database, so it works in a lane, and, like every task signal, a session
  runs it only for its own task.
- **Sessions write the directory, so nothing in it is trusted.** Callboard
  opens only real directories and regular files with the names it gives
  them (a commit's full object name; `<ms>-<pid>.json` and `.log`), never
  follows a link, and reads at most 64 KiB without blocking, so a FIFO
  cannot stall the engine's pass. Each directory is opened once with
  `O_NOFOLLOW` and then used through `/proc/self/fd/<fd>`, so a link put
  in its place after it was opened leads nowhere: reads, a run's writes,
  and pruning's removals all go through the opened directory. Pruning
  removes only run files, then a commit directory with `rmdir`, only
  while it is empty. A run opens the records directory the same way,
  makes and opens the commit's directory through it, and creates its files
  exclusively, so a link in place of either refuses the run before it
  starts.
- **The command is read at the commit.** A review request and `submit`
  read the check command at the commit they are about, which may not be
  the branch tip. A makefile is the first of `GNUmakefile`, `makefile`,
  and `Makefile`, as GNU make reads them, and `check` counts anywhere in a
  rule's list of targets. A run uses the command its checkout declares, and
  counts for the commit only if the commit declares the same command in
  the same file: an ignored `GNUmakefile` beside a committed `Makefile`
  decides what `make check` runs while `git status` stays clean, so such a
  run is recorded as not clean.
- **Which run counts.** For the same commit and required scope, take
  the latest by start time among clean runs covering that scope, excluding
  partial passes. A later qualifying failure wins even with omissions.
  Dirty runs never count. See [Checks](guide/checks.md#steps).
- **A run that left tests out (callboard.213).** A check command that
  cannot run some tests where it is, such as those that need a socket in
  Codex's sandbox, writes what it left out to the file
  `CALLBOARD_CHECK_PARTIAL` names, as JSON: `why`, `tests`, and `files`.
  The record keeps it (`partial`), with `partial` for a pass's `result`, so
  a Callboard from before this, which reads only `pass` and `fail`, passes
  over the record. A report Callboard cannot read still
  marks the run partial. A partial pass covers no need, keeps no coverage
  map, and displaces neither a pass nor a failure. Only when no counted
  run covers the need do `submit`, the review request and status warn of
  the partial pass. Read the runner's list in the log. The standing can
  give counts and the record can truncate names (`src/core/check.ts`).
- **What each side is told.** `submit` prints the submitted commit's
  standing, and the submission's event records it. Each run says who ran
  it. A review request (first review, re-review, or catch-up) shows the
  commit's standing and asks for no run, whatever it is: where nothing
  counted covers the commit, it says the evidence is then in the
  submission's note or the author's round. `submit` asks the author for
  that evidence: the command, the test files, and the result.
- **The reviewer runs no tests.** The developer decided this on 2026-12-30
  for every repository, whatever its agent instructions say. In three days
  reviewers had made 56 recorded runs, 12.4 hours, and none was shown to
  find a fault in the change under review. They judge the evidence, and may
  run an experiment of their own to show a suspected bug.
- **Trust.** A record is what a session wrote, like a submission: it shows
  the reviewer what ran and where the log is. The request is written when
  the handoff is created, so a check that finishes after the submission is
  not in it.
- **A stopped run** (a signal, or exit 130 or 143) is recorded as stopped,
  neither a pass nor a failure: an earlier result of the commit stands.
- **The merge may reuse a run on the PR's exact head.** On 2026-12-03 the
  developer decided that rounds before convergence do not run the full
  suite. The lead's check before merging may reuse anyone's recorded run when it passed on a clean tree, it is for the PR's head,
  and that head contains the PR's base, both as `gh` last reported them
  (`headRefOid`, and the base branch's tip on GitHub, which the PR watch
  stores; not `baseRefOid`, which GitHub does not move with the branch), so the merge
  adds nothing the run did not test. A poll can be stale, so `callboard
  status`'s `Check` line gives the lead the two commands that confirm both
  at merge time. Local refs are never taken for the PR's base. Before the
  PR is polled, or with no PR, or when the base commit is not in the
  repository, nothing is reusable, and the check before merging runs as
  before.

**Merging before CI ends** (callboard.240). A journal close is one more
commit, and CI runs on it, but the merge need not wait for that run. The
`Check` line says so when an earlier run of CI passed in full on an ancestor
of the PR's head merged with the base as polled, the two commits differ only
under `docs/journal/`, and the latest check recorded for the head passed in
full on a clean tree (`ciSentence` in `src/core/ci.ts`; the facts are read in
`src/scope.ts`). Each poll keeps the last full pass (`prs.ci_passed_json`),
since a push replaces the head's jobs. When only the base or the head's own
check is wrong, the line says which. Once CI fails or is cancelled on the
head, its own result is all the line gives. A merge Callboard makes itself
(`auto-merge`) waits for CI on the head as before, since nobody is there to
confirm the base.

### CI runs the full check (callboard.233, requested by Yao on 2026-12-29)

`check.full` is `local` or `ci`, for one repository only, with a reason. It
takes effect only where `pr.draft-at-convergence` is on, since CI has nothing to
run on before the draft, and, for a task with no open PR, where delivery is on; `ciChoice` in `src/prefs.ts` answers it for every
caller. Unset, only what reviewers are told differs from before. The journal
entry `2026-12-30-ci-first.md` has the measurements and the decisions.

- **One verdict.** `ciVerdict` (`src/core/ci.ts`) says of a commit that CI
  has no run on it, is running, passed, failed, or is unclear, and why. The
  gate, the author's prompt, the `[ci]` item, and automatic merges read it.
- **The gate** (`ciHold`, `src/cigate.ts`). The advisor, the PR-body prompt,
  and the question wait until CI passes on the converged commit, merged with
  whichever base, or a full check of it is recorded here. A pass of a run
  someone asked for (`callboard ci run`) counts too until a later run of
  the PR's own there ends otherwise (`laterPass`). Neither a base that moved on
  nor a failure asked for later takes it back: before the approval nobody is
  told of such a failure, and no run is asked for by itself. Then the order of
  steps is as before. An approval ends the gate for later revisions.
- **A failure** goes to the author once its run is over, with the failed jobs
  and what their error annotations say, as quoted data. A run tried again
  that fails again is told again.
- **Nothing waits silently.** `[ci]` shows when no run started 10 minutes
  after the push, a run takes three times CI's usual time and at least 30
  minutes, a run ended with neither a pass nor a named failure, or GitHub
  could not be read for 10 minutes. A PR that conflicts gets no run, and its
  author is told of the conflict instead.
  With delivery off no prompt goes out and no commit is pushed before a body
  is approved, so `[ci]` shows a failure, a conflict, or the unpushed commit
  at once.
- **The author's record.** `callboard check --quick` runs for a change that
  needs the full check too, with the end-to-end files named, and its record
  says the rest is left to CI. It covers no full scope, opens no gate, and
  lets nothing merge.
- **What sessions can read.** `callboard check` and `submit` run where the
  database cannot be opened, so each pass lists the tasks CI decides for,
  with CI's last full pass, in `callboard-checks/ci-tasks.json` in the common
  git directory. A session could write it, so the gate, the merge, and
  `status` never read it.
- **Merges Callboard makes itself** need CI's pass on the head and the
  current base, or a recorded full check of a head that contains that base.
  Until then `[ci]` watches such a PR, also after a journal's close whose
  quick check would spare a lead the wait.
  The base is read again just before the merge. A solo run, which has no
  review, merges as before.

### CI tests PRs again when their base moves (callboard.252, requested by Yao on 2026-12-29)

Where `check.full` is `ci`, Callboard asks for the runs of `callboard ci run`
by itself (`src/retest.ts`). Elsewhere nothing changes. The journal entry
`2026-12-30-ci-retest.md` has the measurements and the decisions.

- **Which PRs.** One is ready when its task is open, not parked, and
  delivered, its review stands converged on the PR's head, the PR carries
  its approved text, is no draft, merges into the task's own base without a
  conflict, its own run has ended, its journal entry, if any, is closed, and
  no newer read of it is under way. A request
  that waits to be sent waits for such a read too, and is dropped when a PR it
  names is no longer read, or, if stacked, when the base moves or the first PR has merged. A PR into another PR's branch is not
  ready, nor is one of a stack that moved to the base and is still to be
  rebased (`stackHold`).
- **Which runs.** For each base branch, with the ready PRs in the order of
  approval: the first on the base; the second after the first; then the
  others on the base, the second included. At most two are in progress in a
  repository. One is asked for once for each PR's head, base, and commit
  merged first, whatever its outcome. Since callboard.294 the order is the
  [merge line](#the-merge-line-callboard294-agreed-with-yao-on-2027-01-01)'s:
  by approval until somebody moves a PR, and never ahead of one it is stacked
  on.
- **A stacked result** counts on a new tip only when the tip has the tested
  base as its one parent and exactly the tree every job named. GitHub is
  asked what a tip is once, or three times while it does not say
  (`base_commits`). With no match, an ordinary run starts.
  A run asked for within a stack (`callboard ci run --after` a task the
  branch builds on, `after_head`) merged nothing first. It takes one of the
  two places, but never matches a tip, holds up no other run, and is only
  reported.
- **What comes of each.** A pass counts for the merge, as the PR's own run
  does. A failure goes to the author once for each run, with the base named, and is
  withdrawn if the base moves first. A run that was cancelled, lost,
  unreadable, or that goes on too long is a `[ci]` item with the command to
  try again.
- **A refusal** stops automatic requests in the repository, those not sent
  yet too, until one on demand starts, with one `[ci]` item for each workspace there, on its
  ready PRs. `No ref found for: <branch>` stops nothing: it is about that PR,
  whose branch went when it merged, so the PR is read again and the others are
  tested (`noBranch`). Before a request of Callboard's own is sent, GitHub is
  asked whether the PRs it names are open (`stillOpen`). Any other PR whose request was refused has an item of its own,
  as each has after the stop.
- **Automatic merges** wait for the retest. They ask the developer only when
  none is coming: delivery is off, the task is parked, or GitHub refused.

### Check scope (callboard.109, requested by Yao on 2026-12-04)

Which check a change needs follows from what it can break, by one rule
over the paths it touches against its merge base with the task's base
branch, which sessions get as `CALLBOARD_CHECK_BASE` (a PR's, against its
base as polled; `src/core/scope.ts`; git is read in `src/scope.ts`). The journal entry
`2026-12-04-check-by-blast-radius.md` has the measurements and the
decisions.

For a recorded quick check with picks, `test/changed.ts` starts at the nearest
branch commit containing the merge base whose latest counting check passed,
or the merge base itself. Rechecking HEAD skips its own record. The picker
adds evidence from failures and changed blocks to the area and core tests.
That baseline says where to compare. The reported files decide coverage.
An older reporting CLI can fall back to all unit and CLI files. Older readers
can disregard narrower passes. See [Checks](guide/checks.md#steps) and
[Waiting](guide/waiting.md#only-for-tasks-on-callboard-itself).

- **The declaration.** `check-scope.json` names the quick command, which
  takes end-to-end files as arguments, and ordered path classes, each a
  list of globs with a check: `full` (the test runner and its helpers, the
  engine, the tmux adapter, the schema), `quick` (docs, the console page,
  unit and CLI tests: no end-to-end file), `self` (an end-to-end file,
  which runs itself), or `map` (code: the coverage map decides). A path
  falls in its first class; a path in none needs the full check. It is
  read at the merge base, so no change declares itself a smaller scope.
  A repository without one keeps its check as before.
- **The need.** The full check if any path needs it, or if the paths run
  every end-to-end file; otherwise the quick check with the union of
  their end-to-end files. Each path's class and what it asked is the
  reason shown.
- **The unit and CLI files it leaves out** (callboard.226). The quick check
  runs every unit and CLI file but those the declaration says the change
  cannot break. A `quick` class may name the only tests that read its paths
  (`tests`, on docs); a change to such paths alone runs those. A set of
  tests may stand `apart` with all it `covers` (the test tools' own); it
  runs when the change touches a covered path or one of its tests. A path
  in no class, or no change at all, leaves nothing out. Every run records
  the files each test opens, lists, or loads, in its own process and those
  it starts, and fails when a test reads what the declaration does not say
  it reads, so neither list goes stale silently. An end-to-end test may not
  read a class that names its `tests`, even named there, since the quick
  check runs none for such a path. A need and a record name
  the files left out (`left`), and a run covers a need only when the need
  leaves out all the run did. The record holds what the runner says it left
  out (`CALLBOARD_CHECK_LEFT`), and an older Callboard passes over it.
- **Docs added after a full check** (callboard.226, asked for by the
  developer on 2026-12-29). `scopeFor` walks back from the tip to the merge
  base for the nearest commit whose full check has a result on a clean
  tree. Where it passed, contains the merge base, and every path changed
  since is of a class that names its readers (docs), the scope is that of
  what changed since (`scopeSince`), and the lines name the run (`on`). A
  path must be docs, and a test left out, both by the merge base's
  declaration and by that commit's: a branch can neither widen the class
  for its own later change nor leave out a test it taught to read docs.
  `mergeCheck` takes the whole change's scope for a PR head that does not
  contain its polled base.
- **The coverage map.** A full `callboard check` of a commit whose code has
  no map records one: `test/coverage-preload.ts` in every process of the
  end-to-end tier writes the functions that ran (V8's binary function
  coverage, through the inspector, after each stretch of work and at exit;
  it installs no signal handler, which would change how a session dies),
  and `test/coverage.ts` merges them. Each process keeps a marker whose
  state says whether it has run code since its last write: idle, or work
  begun in the test's body, or work begun once its teardown began. The
  merger reads the state a process left when a signal ended it. Body work
  makes its test file incomplete, run for every mapped change. Idle and
  teardown work leave the file complete, and so does a marker removed at
  exit. A test file whose own process wrote nothing is incomplete too. So that a session the test or Callboard
  ends does not do that, the fake agent sends its hooks and runs its
  commands without blocking, detached so they finish, and on its
  terminal's hangup exits without acting again. A test stops a watcher in
  its cleanup, not at the end of its body. A test the change deletes is
  not run.
  The map is kept under `.git/callboard-checks/coverage/` by a
  fingerprint of every file the declaration does not class `quick`, and
  used only for a merge base with the same fingerprint. A change runs the
  end-to-end files that ran a function it changes; top-level code, every
  file that loaded the module; a new file needs the full check.
- **Where it shows.** `npm run check:quick` with no files runs the scope's
  files and says why in its summary. `callboard check --quick` runs and
  records the scope, and refuses when the change needs the full check,
  unless CI runs that;
  `callboard check` alone is the full check. Each record holds the scope
  it ran; a full run covers any scope. `submit`, the review request, and
  `status`'s `Check` line say what the change needs, why, and which
  recorded run covers it, counting only runs that do.

## When Callboard types into a session

Callboard delivers only when every check in `deliverable()`
(`src/engine.ts`) passes:

1. Callboard launched the session, and startup was confirmed from the
   harness's own records: session ID, and a transcript or rollout under
   the bound profile.
2. The tmux session still carries that launch's stamp and creation time.
3. Nobody has typed into the session since you last released it (see
   below).
4. Hook or notify events say the session is idle.
5. The screen shows no busy marker, no dialog, and an empty input box,
   and it stays unchanged for 0.8 s.

The empty input box stops Callboard from pasting while you are typing. It
does not stop it from pasting into a conversation you are having with the
agent: you ask something, the agent answers and goes idle, and every other
check passes. Check 3 covers that. Every prompt Callboard sends carries a
nonce, `[callboard launch L<n>]` or `[callboard handoff H<n>]`, and a
prompt you relay from `callboard relay show` carries
`[callboard shadow relay]`. When a session Callboard launched reports a
prompt with none of them, someone typed into it. For Claude the prompt is
`UserPromptSubmit`'s `prompt`. For Codex it is each of
`agent-turn-complete`'s `input-messages` that the turn added, judged one by
one, because one turn can carry a Callboard prompt and a typed one
together; a turn with no new input messages holds nothing. Codex reports
every user message of the thread so far at each turn's end (Codex 0.172),
so Callboard keeps, per launch and thread, how many messages it has judged
and a hash chained over them, and takes only the messages past that point
as the turn's. When the reported thread is shorter, or no longer begins
with the messages judged (a resumed or compacted thread), Callboard judges
all of it once more and says so in the event log (`prompts-rejudged`):
holding a session again is better than missing a typed message.

A harness also submits prompts of its own, and they fire the same hook.
Claude Code 2.1.332 feeds the model a `<task-notification>` block when a
background command or agent finishes, and an `<agent-message from="…">`
block when a background subagent hands back its report. A prompt made only
of such blocks, with nothing but whitespace around them, is
harness-internal and never holds; any other text in it still does. The list
of these forms lives in `src/adapters/harness.ts`, each with the harness
version where it was seen. Nonces inside an internal prompt are ignored,
since a notification can quote a command line that contains one.

A message another Claude session sends (`SendMessage`) fires the hook too,
as one `<cross-session-message …>` block. The block alone proves nothing,
since anyone can paste it, so the hook sends its hash and still reports it
as typed. Ingest looks for Claude Code's own record in the session's
transcript, inside its profile: the same text with `origin.kind: "peer"`,
where a typed or pasted prompt has `human` (`peerRecords`). The record must
be of that very prompt: written within 10 s of the hook, or, for a message
that waited in the queue, taken from it then. Each vouches for one prompt,
by its `msg_id`, and a person's record of the same text at that time leaves
the hold. A Callboard marker quoted in such a block is text: it makes the
prompt neither Callboard's nor a receipt. With a record, nothing is held,
and the log says who sent the message (`peer-message`). A session that
takes a message in mid-turn writes its record just after the hook, so
the prompt holds as typing does until a pass within five minutes finds the
record; the hold is then rebuilt from what else was typed since the last
release. Such a message is no speaker: it changes neither who spoke last
nor what the session owes, and `[stopped]` counts from the stop after it.

The hook passes on only the nonces, whether some prompt was typed, and
whether some prompt was harness-internal; for Codex, also those three for
each input message, with its chained hash. The stored hook event keeps only
its listed fields, with those flags as `typed` (on a prompt event) and
`internal`. Callboard records a
hold on that participant: the time and the hook event it came from, never
the prompt text. While the hold stands:

- Handoffs to that participant stay pending. They are neither cancelled
  nor resent, and their note names the time and the release command.
- `callboard attention` shows a `[typed]` item with the session's
  `tmux attach` command and `callboard release <participant>`, for
  initiatives with delivery on. In shadow mode nothing is held back, so
  only `callboard status` shows the hold, on the participant's line.

`callboard release <participant>` clears the hold, and the next pass may
deliver, subject to the other checks. A prompt the session reported before
the release never holds, even if no pass had read its hook event yet. Nor
does one typed before the developer's release and reported after it, where
the harness's log says when: Claude Code's queue records when it was typed,
Codex's rollout when the session took it. A message Codex takes after the
release holds, though it was typed before. One exception: when the release
also ends a delegate's announcement whose prompt Callboard had not seen, the
first prompt within 30 seconds is taken for the announced one and does not
hold (`claimOf`).
A hold belongs to the session that was typed into, so a relaunch of the role
starts without one, and Codex events from another thread (such as its title
generation) never hold.

Wait until the Codex turn ends before releasing the session. Codex reports
the prompt only when the turn ends and the session becomes idle.
Each pass ingests hook events before it delivers, so
the hold is in place in the same pass that would otherwise have pasted.

A prompt is pasted with bracketed paste, so newlines cannot submit early,
and it never contains keystrokes that could answer a dialog. Callboard
never sends to sessions recorded with `callboard assign`; those exist for
shadow mode only.

An initiative's delivery is set when it is added, and changes only with
`callboard delivery on|off <initiative>`. While off (shadow), Callboard
only records predictions, and you paste its prompts (`relay show`).

### Delivery for a new initiative (callboard.86, requested by Yao on 2026-12-03)

Until 2026-12-03 every initiative started in shadow, and the developer
turned delivery on for each. Two new initiatives sat in shadow that day
until the developer noticed, and a docs task's writer and editor could not
exchange rounds until delivery was turned on. New initiatives are now
delivered by default.

- **The preference.** `delivery.default` is `on` (the default) or
  `shadow`, set globally or per workspace (`callboard pref set [--workspace W]
  delivery.default shadow`). It is read once, when `initiative add` runs,
  so it has no initiative or repository layer. No briefing carries it.
- **The flag.** `initiative add --delivery on|off` decides for that
  initiative over either layer. The console's new-task form passes none,
  so an initiative added there follows the preference.
- **What `initiative add` says.** It names the delivery it chose, why
  (the default, `delivery.default` on which layer, or `--delivery`), and
  the command that changes it: "delivery on (the default; callboard
  delivery off <initiative> keeps prompts for you to paste)". The event
  log records the same, as a `delivery` event beside later `delivery
  on|off` changes.
- **Nothing migrates.** Initiatives that existed before keep their
  delivery, and changing `delivery.default` later never changes an
  initiative already added.
- **Callboard's own initiatives.** The advisor's (`advisor-<workspace>`) and
  the writer's (`writer-<workspace>`) are created by Callboard with delivery
  on, as they always were, whatever `delivery.default` says: their
  sessions take Callboard's prompts and have no one to relay for them.
- **Tests.** The end-to-end helper `basicInitiative`, and the two-workspace
  setups of the lane tests, add their initiatives with `--delivery off`,
  so tests that turn delivery on at a chosen step keep doing so.

### Who is talking to a session (callboard.41)

The rule: only the developer types without a tag. Callboard's prompts
start with `[callboard …]`; a delegate's message starts with its name in
brackets (`[claude-lead]`); an untagged message is the developer's. Every
briefing (author, reviewer, worker, and the docs template's roles, which
use the same briefings) says so from the agent's side, in a "Who is
talking to you" section (`speakersSection` in `src/core/prompts.ts`):
nobody reads a chat reply to Callboard, so results and questions go
through the role's signals; a delegate reads the reply but cannot give the
developer's judgment or permission; an untagged message is the developer,
answered in the chat. Whoever is talking, anything that needs the
developer's permission on record (a push, a publish, a message that leaves
the machine, and for the author a PR body), or a question about scope or next steps beyond
the brief, goes through `callboard ask`. A worker names the next steps it
would take on its chore in its report, not in a question in the chat;
work for later goes to the developer's ideas (`callboard idea propose`). A briefing too long
for the command line, which goes to `<home>/briefings/L<launch>.md`, is the
same text, so the file carries the section, and the first prompt naming
the file starts with the launch nonce, so it too reads as Callboard's
(`test/e2e-long-briefs.test.ts`).

**`callboard say <participant> --as <agent> "<text>"`** (or `--file F`)
is how a delegate types into a session. It needs the `own-holds`
delegation, and it types under the tick lock, so no pass types into the
session meanwhile. The watcher holds that lock only while a pass runs, so
`say` takes it between passes; one that asks during a pass waits for that
pass, and the watcher lets it in before starting the next (see "The tick
lock is held per pass"). It refuses a session that is not idle at an empty input
box, one the developer typed into and has not released, and text that
starts with `[callboard`, holds a Callboard marker anywhere, or starts
with another agent's tag. It types
`[<agent>] <text>`, then a blank line and the marker
`[callboard say M<n>]`, which the prompt hook reads as the delegate's, not
as typing (`extractNonces`). It claims the hold as `callboard typing`
does and records it at once, from a `said` record stamped when typing
began (as a handoff's `delivered` record is), so the hold is the
delegate's: its `[typed]` item moves to Delegated, and
`release --as <agent>` ends it. It then waits (up to the receipt timeout,
at most 30 s) for the session's prompt hook to report the marker; without
that, it says whether the text was left in the input box. Each message is
kept (`says`) and logged, so status's `Last` line shows who said what to
whom. `callboard typing` stays, for a delegate that types by hand.

**Stopped without a signal.** Callboard checks a confirmed, running
session for a signal it still owes (a submission, round, question, report,
PR or derivation) only on its own turn or when no session holds the turn.
The participant Callboard predicts will act next in the review exchange
holds the turn. A resumed author can wait idle during the reviewer’s turn
without triggering `[stopped]`. If the developer typed last or has a
typing hold on the session, Callboard leaves it to the developer.
A delegate’s typing hold alone doesn’t suppress `[stopped]`.

The same test decides whether a task’s session whose turn ended on an
error is asked to go on (`leftUndone` in `src/speakers.ts`), with one
addition: a delegate’s message whose turn broke off is work too, whoever
has the turn. `[stopped]` lists that session once Callboard no longer
tries. A turn that ends well settles the message, with no signal.

A Codex launch whose first turn breaks off leaves no prompt event. Its
confirmation, which its marker in the rollout gives, stands for the
briefing.

To find the obligation, look back past a delegate’s prompts, messages
between tasks and their outcomes. None asks for a signal or cancels an
earlier obligation. Use the latest remaining Callboard prompt.

- The author’s and worker’s launch briefings request a signal. The
  reviewer’s asks only for “ready” in chat. A relay requests a signal.
- Handoffs normally request a signal. `pr-merged` and the old `push`
  prompt from before Callboard pushed tell the author to stop.
- An ordinary answer requires no further signal if that participant
  already sent a round, submission or report after asking. A later
  question alone doesn’t count. Use the round’s written timestamp
  when available. A stamp in the same second as the question is too early.
- Nor does an ordinary answer once nothing is left for the author
  (`atRest` in `src/speakers.ts`): the review converged on the branch's
  current commit, the PR is open with its approved text, the journal
  names it and is closed, and the PR has no conflict or failed check. A
  turn that ended with a provider error is listed all the same.
- A PR-body question that waits for its author to renew its text does not
  excuse that author: it waits on them, not on the developer.
- Comments on a PR body require another ask even after intervening
  revisions. Approval tells the author to stop. Callboard publishes.

A message typed with `callboard say` ends with where that role sends work
and questions, and a relayed message says that nobody is told of a draft or
a question left in the session. When a stopped Claude Code session wrote a
file in its plan folder (`<profile>/plans/`, or the default profile's)
since the prompt, the item names it: the `PostToolUse` hook passes on the
path alone. Codex 0.179.0 keeps no such folder.

If the session goes idle after its last prompt without signalling since
the applicable Callboard prompt, Attention lists `[stopped]` after
`stopped-after` minutes (default 2, `callboard config set stopped-after <minutes>`).
Count from the later of the first idle event after the last prompt and
the watcher’s last observation of live background work (`background_live_at`),
which can differ from the process exit time, or, on the session’s own
turn, from when that turn began. While nobody holds the turn, a question
of the session’s own that waits on the developer, or whose answer has not
reached it yet, suppresses the item, whenever it was asked. A progressing command,
subagent or harness task suppresses the item even past `waiting-after`
(default 120 minutes), when a long wait moves to the idle list. Other
idle turns use `idle-after` (default 30 minutes). Work with no progress
for longer than `idle-after` counts as stale and loses that protection.

When a provider aborts a Codex turn without a notify, the watcher reads
the main rollout’s `task_complete` error and records `turn-failed` as idle
at the event timestamp. Detection can lag by roughly the 30-second read
interval plus a watcher pass. The same eligibility and grace rules apply.

A Codex turn can also end with no notify because Linux refused to start it:
its one argument holds every message of the thread, and 128 KiB is the
limit. An interrupted turn has none either. The watcher takes both from the
main rollout's `task_complete` and `turn_aborted`, and stores the turn end a
minute later if no notify came (`readUnnotifiedCodex` in `src/engine.ts`).
Until then, the last check before typing finds that turn end in the rollout,
and Callboard types nothing there unless the developer releases the session
(`unjudgedTurnEnd`).

A turn that ended on an API or connection error is asked to go on by
Callboard itself (`src/turnerrors.ts`), by the shared rule for trying again:
after 5 minutes, 30 minutes, and 2 hours, then **[stopped]** says that it
ended on this error. Claude Code's transcript gives the error's class.
Codex's is told by its words; one Callboard does not know is not tried again.
A usage limit waits for the reset its message names. The prompt, handoff kind
`go-on`, owes no signal of its own: what the session owed before, it still
owes. A turn that ends well, or any other prompt, starts the count again.

The item goes to a delegate whose `own-holds` covers the task, since `say`
lets it answer, and to the developer when there is none or it goes quiet
(`stoppedCover` in `src/delegate.ts`). While a delegate's hold is on the
session, only that delegate can type there: the item is that one's, or the
developer's if its delegation is gone. With no hold, the delegate whose
message was the session's last goes before the one delegated first. The
delegate reads the reply, then answers with `say`, or posts what the
session waits for with `note … --until`, which keeps the item delegated
until then. It asks the developer only what it cannot decide.

The developer's item gives commands to read the screen without attaching
(`tmux capture-pane`) and to attach and answer.
A signal, new prompt or developer typing clears the item. Any new prompt
restarts the grace period. A delegate’s `say` or a delivered message
between tasks leaves the earlier obligation in place, but the clock waits
for the first idle event after that prompt.

(`src/speakers.ts`, `src/background.ts`, `src/agents.ts`, `src/engine.ts`)

## Restarts and uncertainty

- **Launch.** Callboard writes the intent first, then asks tmux to launch,
  then records the result. After a crash, Callboard looks for the planned
  tmux session. If the session exists but its `@callboard_launch` stamp is
  missing or doesn’t match, Callboard marks the launch ambiguous. It holds
  the role without relaunching it. If the session is absent, the launch
  fails. For a task session that took no prompt, Callboard waits 5 minutes,
  30 minutes and 2 hours before successive retries (`src/startagain.ts`).
  `callboard retry` refuses while a launch is live or unresolved.
- **Delivery.** Callboard marks a handoff `sending` before it pastes. A
  `sending` handoff found by a later pass means delivery was interrupted.
  Callboard checks the evidence (below). If none settles it, the handoff
  becomes `uncertain` and attention lists it, because resending could
  deliver it twice. Evidence that turns up in a later pass still settles
  it: the handoff is sent, and the attention item goes. Otherwise
  `callboard handoff resolve H<n> --delivered|--resend` settles it.
- **Receipt (callboard.31).** Whether a handoff arrived is decided by
  events, whatever order they come in, never by how long ago it was typed.
  After the paste and Enter, the handoff is `sent`. Each pass then looks
  for evidence that the recipient received it, and records the first it
  finds as the receipt (`received_at`, and `receipt` in words):
  1. the recipient signed a round after the handoff was created;
  2. its read position passed the handoff's round;
  3. it sent a submission, question, report, or PR after Callboard began
     typing (each compared by the time its sender wrote it, not when a
     pass read it). The recipient was idle when the prompt was typed, so
     anything it sends after that answers a prompt;
  4. a hook of the session it was typed into reported a prompt carrying
     the handoff's nonce;
  5. the nonce is in the session's transcript or rollout.

  Under load an agent can answer before its prompt hook is read, so a
  reply alone is the receipt, and a hook that arrives later changes
  nothing. A sent handoff with no evidence after the receipt timeout (60 s
  by default, `callboard config set receipt-timeout`) is listed in
  attention as `[handoff-unconfirmed]`, and status says so on the
  recipient's line. The handoff stays sent. Evidence that comes later
  still counts and clears the item, however late it is. Otherwise the
  developer looks at the session: if the prompt sits in the input box,
  pressing Enter there sends it and its hook clears the item.
  `callboard handoff resolve H<n> --delivered` records that it arrived;
  `--resend` makes it pending again and stops the recipient looking busy
  from that send. Before callboard.31, Callboard read the screen 1.2 s
  after Enter and marked the handoff `uncertain` if the prompt still
  showed in the input box. A busy session can still show a submitted
  prompt there (the fake agent shows its last prompt above its status
  line), so under load handoffs that had arrived were held for the
  developer, and never released when the agent answered.
- **Ordering the send.** The `delivered` event that makes the recipient
  look busy is stamped when Callboard began typing, before the paste. Every
  hook the session sends about that prompt, its `Stop` included, comes
  after that, however long Callboard took to record the send.
- **Startup window.** 60 s by default, changeable with
  `callboard config set launch-timeout`. After that, the launch shows as
  unconfirmed. Callboard keeps reconciling it from the harness's records
  and confirms it if they turn up. Advisor and memory-maker launches have
  a cutoff. Once a launch is unconfirmed and more than ten minutes old
  (from `started_at`, or `requested_at` if that is empty), a pass that
  finds no matching record fails the launch and ends the session. A record
  found on that pass still confirms it. Separately, agy’s
  `failed to construct executor` warning without a matching transcript
  can trigger immediate failure. See [advisor startup](guide/advisor.md#advisor-startup).
  An advisor session that fails to start holds the whole workspace's
  advisor back, since its sessions share an account (`src/advisordown.ts`):
  none starts before the pause of the shared rule is over
  (`src/core/again.ts`: 5 minutes, 30 minutes, 2 hours), its work goes back
  to the queue, and after the fourth failure in a row one
  `[advisor-waiting]` item asks the developer. An account at a usage limit
  holds it back the same way until the reset (`endAtLimit` in
  `src/advisor.ts`): the sessions that hit it end, and the one item names the
  limit, in place of `[advisor-full]` too. `advisor free` and
  `advisor restart` take the tick lock, so no pass fills the slot they free.
- **Reproducing interruptions.** `CALLBOARD_CRASH_AT=after-launch|before-send|after-send`,
  optionally with `CALLBOARD_CRASH_ROLE`, makes Callboard exit with status
  70 at that point.

## Workspaces (callboard.71, requested by Yao on 2026-12-03)

A workspace is the boundary Callboard keeps between bodies of work: its
profiles, its repositories and initiatives, its advisor pool,
memory-maker, and writer and their memories, its lane, its spool
directory, and its layer of preferences. It was called a client until
callboard.71. Yao chose the new word because "client" assumes you work for
someone; a solo developer keeps personal, work, and open-source work apart
the same way. Every command, view, prompt, and message says workspace;
a lane is still the namespace a workspace's sessions run in.

- **The old forms still work.** `--client` and `--client=NAME` are read as
  `--workspace`, and `callboard client set|list` as `callboard workspace
  set|list`; the command prints the new form once, on standard error.
  The flag is read where a command parses its flags (`readingClient` in
  `src/cli/common.ts`), so `--client` in the words of an answer or a note, or
  after `--`, is text. The console's `initiative add` takes
  `--client=`, its memory API takes `client=`, and `usage` takes `client`
  as a dimension, each as the new name. These aliases go in a later change,
  once nothing calls them.
- **What keeps the old name.** The database: the `clients` table, each
  `client` column, and the `client` layer stored in `prefs` and
  `delegations`. A watcher or console of the earlier version keeps running
  through an upgrade, until it is restarted, and reads and writes the same
  database; renamed tables would break it, and its `CREATE TABLE IF NOT
  EXISTS clients` would add an empty table beside the renamed one. Keeping
  the names keeps every saved value, preferences included, in effect with
  no migration. Text shows the layer as a workspace's (`layerName` in
  `src/core/prefs.ts`). In the code, `client` stays the name of that column
  and of the values read from it; functions, types, and the CLI's option
  values say workspace.
- **What does not change.** Workspace names, session tags, adapter refs,
  and the directories named after a workspace (`spool/<name>`,
  `status/<name>`, `lanes/<name>`). An initiative or task Callboard created
  earlier keeps the title it was given ("Advisor for client acme").
- **Not here.** The public site, callboard.cc, is the developer's
  repository and still says client.

## Profiles

- **Workspace bindings.** `callboard workspace set` stores one binding per
  harness. Launch plans resolve the binding from the initiative's workspace.
  A missing directory blocks that role and shows a `[profile]` attention
  item. No other profile is tried.
- **Claude's default profile.** It is selected by leaving
  `CLAUDE_CONFIG_DIR` unset. Setting the variable to `~/.claude` makes
  Claude Code read a different `.claude.json` and start as a fresh install.
- **Scrubbed environment.** Every launch removes inherited
  `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, and Claude Code session variables
  before it sets the bound profile.
- **Codex trust (for you).** Codex launches carry a per-launch trust
  override for the repo root, shown in the preview. Without it, every new
  worktree stops at a trust dialog. The override is not saved to
  `config.toml`. Claude has no equivalent flag, so a never-trusted repo
  stops at Claude's dialog for you to answer.

## Roles, worktrees, and names

- **Agent names.** `<harness>-<role>`, for example `claude-author` or
  `codex-reviewer`. Threads are per branch, so names only need to be
  unique within a task.
- **Author worktree.** The author uses the worktree that already has the
  branch checked out, or a new one at `<repo>/.callboard-worktrees/<branch>-author`.
- **Where a new branch starts.** Callboard fetches the base from origin
  first, and starts a new branch from origin's tip of it when the local
  base is behind it, the same, or missing; otherwise (the local base has
  commits origin lacks, or origin has no such branch) from the local base.
  A failed fetch is said, and origin's base as last fetched stands in. The
  local base branch is never moved, and the branch is made from the commit,
  so it tracks nothing. The fetch passes `--refmap=`, so origin's fetch
  mapping cannot write a local branch. `callboard plan` says where the branch would start,
  as origin was last fetched, and the start line where it started. Scope
  and the docs behavior-change check measure a change from the newer of
  its merge bases with the base and with origin's base, so what origin merged since is not the branch's change. The
  review request, the bridge's rounds (`--base`), and submit's base-commit
  refusal use the ref the revision forked from latest, of the base and
  origin's base (`baseRefFor`). For what a push publishes, see **Private names** below.
- **Reviewer worktree.** The reviewer gets a detached worktree at
  `<repo>/.callboard-worktrees/<branch>-reviewer`. Prompts tell it to
  check out the revision under review and to pass `--branch`.
- **Ignored directory.** `.callboard-worktrees/` is added to
  `.git/info/exclude`.
- **One role alone.** `callboard plan <task> --role reviewer` plans only
  that role, and `callboard start <task> --role reviewer` launches only
  it. A role recorded with `callboard assign` is an external session:
  `plan` shows it as external, and `start` and `retry` refuse to launch
  it. A task that has started with no author predicts "waiting on
  the developer (missing-role)", and status shows the empty slot. A task that has not
  started is queued or planned instead (below).
- **Sessions are not shared (decided with Yao).** A session Callboard
  launches serves exactly one task and role. Sessions are reused by
  people for other work, so one session must not carry prompts for two
  tasks or two workspaces. Several tasks may name the same external session
  in shadow mode; Callboard treats them as separate participants and never
  delivers to them.
- **Templates.** A template declares its roles, and a task's shape
  follows from the template it is planned with. `pair` (built in) is a
  Claude author and a Codex reviewer; `callboard plan --swap` reverses
  them. `solo` (built in) is one Claude worker. `callboard template set
  <name> --author H --reviewer H` saves a pair template, and
  `--worker H` a solo one; a template never mixes the two, and the
  built-in names keep their shape. `callboard template list` shows every
  template with its roles and harnesses.
- **Tasks.** A task is one branch and, when it is reviewed, its thread.
  Task IDs are `<initiative>.<n>`.

## Launch commands and long briefings (callboard.39, found on 2026-11-30)

Starting callboard.21 failed for its author with `tmux respawn-pane:
command too long`: its brief had grown to about 10 KB, and the briefing
was the harness's last command-line argument. The reviewer started,
because a reviewer's briefing does not carry the brief.

- **The limit.** The tmux client sends a command to the server in one
  message of at most 16,384 bytes. The header and the argument count take
  20 of them, and every argument takes its length and a NUL. Measured on
  tmux 3.6: `respawn-pane` with one argument of 16,332 bytes is sent, and
  with 16,333 it fails (`TMUX_COMMAND_MAX` in `src/adapters/tmux.ts`,
  16,364 bytes; a test checks the boundary against the real tmux).
- **Briefings in a file.** A briefing over 8 KB (`INLINE_BRIEFING_MAX` in
  `src/core/prompts.ts`) goes to `<home>/briefings/L<launch>.md`, and the
  first prompt says only that the briefing is too long for the command
  line, names the file, and asks the agent to read all of it before
  anything else. The prompt starts with the launch nonce, as an inline
  briefing does, so startup confirmation is unchanged. Claude and Codex
  get the same prompt, and the file holds the briefing exactly as it
  would have been passed inline. A shorter briefing stays inline. The
  rest of a Claude command (hook settings, `PATH`, flags) measured 2,151
  bytes, so with 8 KB of briefing a command stays near 10 KB, about 6 KB
  under the limit. A docs task's briefing is over 4 KB with a one-line
  brief, so a 4 KB bound would send every docs task to a file.
- **Reading the file.** Claude Code asks before it reads outside its
  worktree, so a Claude launch with a briefing file carries, in its
  `--settings`, a permission to read that one file
  (`Read(//<path>)`) and nothing else. Codex's sandboxes read anywhere.
- **Its lifetime.** The file is removed with the launch's temp files,
  when `callboard close` ends the session. A launch tmux refused never
  started a session, so its file is removed at once.
- **A command still too long.** Before it records a launch, Callboard
  measures the whole `respawn-pane` command. One over the limit (a very
  long `PATH` or worktree path, say) is refused with nothing recorded:
  `blocked: the launch command is N bytes, and tmux takes at most 16364;
  its longest parts: …`, then what to shorten and the command to run
  again. tmux's own error never reaches the developer.
- **Who started a launch.** Each launch records who asked for it
  (`launches.requested_by`, and `requested_agent` for a delegate): the
  developer, a delegate under its `ready` delegation, or Callboard, for a
  derived task it starts by itself. A launch that waited for memory
  keeps its requester until the watcher starts it. The `launch-requested`
  event names the requester, and `status` shows it after the launch, as
  `L12 failed (…), started by claude-lead under delegation (ready)`.
  Launches from before this was recorded show none.
- **Abandoning only the current launch.** `callboard launch abandon`
  takes only the role's latest launch, for the developer and a delegate
  alike. An earlier one was already replaced by a retry, and abandoning it
  marked the role failed while its current session ran, which stopped
  delivery to it (found in review of callboard.39). It is refused, naming
  the launch that replaced it.

## Queued and planned tasks (reported by Yao on 2026-11-29)

A task can wait its turn, for example behind another task that changes the
same files. Before this change, a task added with `task add` and never
planned showed "waiting on Yao (missing-role)" and an attention item asking
for a decision nobody needed to make, and a planned task that never started
showed "the author is working" with no session running.

- **Queued.** A task with no roles and nothing on it (no round, no
  submission, no open question). `predict()` returns `queued`: no turn, no
  hold, and no attention item. `status` shows `Stage queued`, `Next nobody
  yet: the task is queued, with no roles planned`, and a `Start` line with
  the command: `callboard plan <task>, then callboard start <task>`. Tasks
  added before this change with no participants read as queued; nothing
  is migrated.
- **Planned.** A task whose roles are planned and none has started: no
  participant is past `planned`, none ever had a launch (a reopened
  task's roles are planned again, but it has started), and none has a
  launch waiting for memory (the developer started it; the gate holds
  it). `predict()`
  returns `planned`; status shows "planned, not started" with
  `callboard start <task>`, and each session says "planned, not
  started". `predict()` stays pure: the caller passes `started`.
- **Missing role.** Stays for a task that has started and lacks a role it
  needs: a submission with no reviewer, an author round with no reviewer,
  or a started reviewer with no author. A round or submission on the
  thread counts as started, whatever the participants say.
- **No turn to predict.** Queued and planned tasks get no recorded
  prediction.
- **Waiting for another task.** A link means that a task needs the other's
  work; "later" alone is a place in the queue (next section).
  `callboard task add … --after <task>`
  (repeatable) and `callboard task after <task> <other>` make a task wait;
  `callboard task after <task> --clear [<other>]` stops it waiting for one
  task or all. A loop (each waiting for the other) is refused. Status
  shows "queued after callboard.16" or "planned after callboard.16, not
  started", with each done task's state in parentheses.
- **`[ready]`.** A queued or planned task that is not held and has
  nothing left to wait for is `[ready]`: it waits for no task, or every
  task it waits for is done. Attention raises `[ready]`: the task can
  start now, with `callboard start <task>`, or `callboard plan` first
  when it has no plan, by the developer or by a delegate with the
  `ready` kind. Status and the console's stage say `ready`, as in
  "queued, ready". Callboard never starts a task by itself; automatic
  dispatch under a session cap is a separate idea. notify-command
  pushes a `[ready]` that came from a wait ending, and not one for a
  task that waits for nothing, since the developer's own `task add` or
  `task unhold` raised it; that one is pushed only if a delegate holding
  it goes stale and it comes back to the developer.

  Until 2026-11-30 a task that waited for nothing raised no `[ready]`:
  starting new work was the developer's decision, and only `--after` let
  a delegate start a task. Since the ideas table (callboard.44), that
  decision is made when an idea becomes a task, so a task is
  shovel-ready work, and one with no waits waits for nothing
  (callboard.51, decided by Yao on 2026-11-30).
- **Held.** `callboard task add … --hold` adds a task held back, and
  `callboard task hold <task>` and `task unhold <task>` set and clear
  the hold before any session of it starts (`tasks.held_at`). A held
  task is not `[ready]`; status and the console show it as held
  ("queued, held"), with `callboard task unhold <task>` on its `Start`
  line. A delegate's `plan` and `start` of a held task are refused,
  naming the hold. Holding is the developer's alone: `task` is no
  delegation's action. The developer may still start a held task, and
  that start ends the hold.
- **Done.** A task waited for is done when it is closed (any outcome), or
  when its work is merged into its base. Either its PR merged there, as last
  polled, or the repository's refs show it (a PR merged into any other branch
  does not count):
  the branch tip (or, with the branch gone, the commit of its newest
  round or submission, whichever came later) is an ancestor of the local base branch or of
  `origin/<base>`. So a merge counts once it is pulled or fetched;
  Callboard does not fetch. Only a task with work recorded (a submission,
  a round, or a report) can have merged, since an empty branch is in its
  base from the start. A squash merge leaves no ancestry; its PR shows it.
  Readiness, where a task starts, and whether its PR may merge all ask the
  same function (`doneText` in `src/stackwork.ts`).
- **`start`** does not refuse a task whose dependencies are open; it notes
  which ones are.

## An initiative's queue, and its stacks (callboard.237, agreed with Yao on 2026-12-29)

An initiative is a named, standing queue. `src/core/stacks.ts` holds the
rules, `src/queue.ts` reads the rows for them, and status and the console
draw what those give, so both show the same order and the same next task.

- **The order.** A task is in the queue while it is queued or planned.
  Tasks sort by `tasks.queue_place`, those with none after the rest, then
  by when they were added. A move writes every place in the initiative's
  queue, so a task added later, by whatever adds it, goes to the end. A
  held or waiting task keeps its place.
- **Moving.** `callboard task move <task> first|last` or `before|behind
  <other>`, or `:move` in the console. It is refused for a started or
  closed task, another initiative's task, and a task of the same stack.
  Moving is the developer's alone, as holding is.
- **The next task** is the first that is not held and waits for nothing.
  `[ready]` items of an initiative are listed in this order. Neither the
  developer nor a delegate has to follow it: `callboard start` on another
  task works, and names the next one. A task that must not start yet is
  held.
- **The session limit.** Starting a task takes it out of the queue. If no
  session may run yet, its launches join another line, `launch_waits`,
  which the watcher serves oldest first; moving tasks does not reach it.
  `callboard start` without `--force` also joins that line if it would
  take a place an older eligible launch of its workspace could use.
  Callboard starts no task by itself.
- **Waits that meant "later".** The upgrade keeps every wait and guesses
  nothing. `callboard task later` lists the open ones, each with its
  command. `callboard task later <task>... [--for <other>]` removes those
  waits, and puts each task behind the ones it waited for. The tasks named
  are settled together, so their order in the command does not matter. A
  wait for another initiative's task has no place to become, since each
  initiative has a queue of its own. The list gives the command that clears
  it instead, which leaves no order between the two, as the list says, and
  `task later` refuses it, changing nothing for any task named.
- **A stack** is a chain of open tasks of one initiative, each depending on
  the one below. It is worked out from the links and not stored. Links are
  taken oldest first; one joins two tasks when the upper has none below it
  yet and the lower has none above it. So of two tasks that depend on one,
  the one linked first stands on it, and a later link never changes a
  stack. A link not drawn is said in words ("needs callboard.237, in
  another stack"). A closed task leaves its stack.
- **What is shown.** Work under way first, oldest first, then the queue. A
  stack takes one place and moves as one. It is drawn top task first, with
  a line down its left; the bottom one merges first. Each row in the
  console leads with its state as a word, so color is never the only sign.
- **The initiative's name and goal** change with `callboard initiative edit
  <id> [--name N] [--goal G]`, or `:initiative` in the console. An empty
  goal clears it, and then none is shown. The ID stays, and the event log
  keeps the old text.

## Building on a branch that has not merged (callboard.238, agreed with Yao on 2026-12-29)

A task that depends on another starts at the other's draft and builds on its
branch. `docs/journal/2026-12-30-stacked-work.md` has the reasons and what was
tried; this is what holds.

- **What a task builds on** follows its links, not the drawing: the task it
  depends on in the same repository, with the same base, that has a review. Of
  several, the one whose branch holds the others. Anything else it waits for
  to close or merge, and so does a solo task, planned or not, whose worker
  nobody asks to rebase. Only an event about the link changes it: a start, a link
  made or cleared, a merge below. It moves to its base only after a fetch of
  it succeeded, since this repository's copy may be old, or from a repository
  that origin named before. The same goes for a PR that was merged into
  another branch: `[stack]`, the task's close, and all that wait for it hold until
  its work is in the base after such a fetch (`noteInBase`).
- **A move** (`stack_moves`) says which commit to stand on: the latest one that
  converged below, or, after the merge, the base with the merge in it. It is
  settled only when GitHub shows the task's converged commit, on the right
  base. Until then the PR is neither marked ready nor to be merged. A new base
  that could not reach GitHub is set again by itself, as any publish is. A task
  with no move is not stacked, and nothing about it changed.
- **The cut** is where the task's own commits start: of the commits known of the
  tasks it ever stood on, and the fork from the base, the last one the commit
  holds. It is read from git each time, for an older commit too, as the one an
  approved text was for. Diffs and check scope start there
  (`measuredFrom`). The private-name scan uses origin’s base independently
  of the cut. It includes every commit that base lacks, even those of
  tasks below (see **Private names**). After a merge of the base into an
  upper branch, two candidates for the cut may hold neither the other. Then the cut is unknown and a check is a full one.
- **A rebase is owed** when the branch does not stand on the move's commit, or
  still holds a commit known from below that is not on the branch it stands on
  now, nor on the base. The
  author of a converged task gets a prompt of its own (`restack:`), one that
  answers findings gets it with them, and `submit` refuses a commit that owes
  one. A journal's close below asks for none.
- **A clean rebase keeps the review** (`carry` = `rebase`): the tree is the one
  `git merge-tree` gives, and the task's own changed lines, modes, and commit
  messages are the same. Any other is reviewed, and any review request whose
  commit does not descend from the last one reviewed says so.
- **The forced push** is the only one Callboard makes: for a pending move, on
  the task's own branch, with `--force-with-lease` naming the commit to be
  replaced. That commit is one git confirmed Callboard pushed there
  (`publishes.confirmed`), or one the developer named (`pr retry --over`). That
  leave is for the repository, the branch, and the new commit of the push that
  failed, and for no other. Nothing is forced on the task's base or on the
  repository's default branch, which is read just before; if GitHub does not
  name one, nothing is forced. Nor is anything while origin also pushes to a
  path on this machine, since only GitHub's branch was checked.
- **Nothing is pushed before what it builds on**: the cut must be on GitHub, in
  the branch below or the base, both read from the repository the push goes to.
  The upper push therefore won’t put the lower commits on GitHub for
  the first time. The private-name scan doesn’t rely on this.
  A task that stands on its base again is asked the same. If GitHub cannot be read, the push or open
  counts as a failed one that sent nothing (`recordUnread`): tried again by
  itself in an outage, and the developer's in a refusal. Whether GitHub shows
  a move is not asked meanwhile, and with nothing to publish it is asked with
  the same growing pauses (`pausedRead`). The rest of the task
  goes on.
- **An upper PR is a draft.** It opens as one even if it was approved as ready,
  and that request waits until `stackHold` says nothing. A PR that someone
  marked ready is not moved into the branch below.
- **Merges go from the bottom up.** The `Check` line, `[converged]`, `ack`, a
  delegate's close, and a scheduled merge all ask `stackHold`. A PR merged into
  the branch below does not count as merged.
- **Trouble below** stops nothing above. The author above gets one note, and
  `[stack]` tells the developer and delegates.
- **A lower task closed around its merge.** For an open PR or one of
  unknown state, `close` tries a read within the pass’s GitHub budget.
  Close can succeed without an answer. Beyond the ordinary follow-up read
  described under **The PR watcher**, polling continues while an active
  initiative’s open, unmerged upper task still builds on that branch
  (`closedRead` in `src/prwatch.ts`). A known merge ends polling.
  Until a read since the close is answered, or GitHub
  refuses it, there is no `[stack]` (`unreadSinceClose`); `[github]` names it
  in an outage.

## Adding tasks, from the CLI and the console (callboard.21, requested by Yao on 2026-11-29 and 2026-11-30)

Starting work took three commands (`task add`, `plan`, `start`), each with
flags, and a brief file written first; a queued task's brief could be
changed only with SQL, and so could a title.

- **The repository.** `task add` without `--repo` uses the initiative's
  repository, the one `initiative add --repo` recorded or the one its
  tasks use. It refuses, saying why, when the initiative has none, and
  when it has several, naming them: guessing between two would put the
  task in the wrong one.
- **The branch.** Without `--branch`, the task gets a new branch named
  from the first three words of its title (`Mentions journal entries
  only to…` → `mentions-journal-entries`), or from its ID (`hub-3`) when
  it has none. A name that exists here or on origin, or that another
  task has (a queued task holds its branch before git has it, and a
  closed task keeps its), gets `-2`, `-3`, and so on: an omitted
  `--branch` always means new work. Origin is asked
  with `git ls-remote`, prompts disabled; when it cannot be asked, its
  fetched branches stand in. A named `--branch` is used as given, and an
  existing branch is continued, as before, unless another task has it,
  which is refused naming that task. `task add` prints the branch
  it chose, and `plan` prints whether the branch is new (made from the
  base when the session starts), exists here (continued), or exists on
  origin only, in which case the session would start a new branch from
  the base, and `plan` says how to fetch origin's first.
- **Task IDs** are one more than any the initiative has used, including
  in the event log, so a discarded task's ID is never given again. They
  were `COUNT(*) + 1`, which a removed task would have made collide.
- **Missing IDs.** A command that names an initiative there is none of
  says `no initiative hub.0` and lists the active initiatives the caller
  may see (a session sees its own workspace's), or suggests `initiative
  add` when there are none. A missing task is named the same way
  (`no task nope.9`) by `start`, `cap`, `assign`, `verdict`, `pr seen`,
  `private-name dismiss`, and `relay show|done`, which had folded
  it into their usage line. `initiative list [--workspace W]` prints each
  active initiative's id, name, workspace, delivery, and open tasks; it is
  a read, scoped like `status`.
- **The brief and the title.** `task brief <task> --brief-file F` (`-`
  reads stdin) replaces the brief while no session of the task has
  started, recorded with `assign`, submitted, or reported; after that
  the brief belongs to the running exchange, and the refusal says to
  tell the author instead. `task title <task> "<text>"` works at any
  time, since a title is only shown; the developer wants it to be a
  one-sentence tagline of what the task does. Each change is a `brief`
  or `title` event that keeps the previous text (`callboard log`).
- **The name.** A task's name is two to four words, at most 32
  characters (`lanes`, `advisor console`), set with `task add --name` or
  `task name <task> "<words>"` (`--clear` drops it) at any time, by the
  developer or by a delegate whose delegation covers the task. It is
  shown beside the ID wherever a task is named: `status` (with the title
  on a `Title` line below it), the headers of `attention`, `delegated`,
  `log`, `report show`, and `briefing show`, each push's summary, and,
  in the console, every pane header, list row, and dialog heading that
  names a task. A task without a name shows its title's first four words
  (cut at 32 characters, with `…` when words were left out), and a task
  without a title its branch, so nothing is ever shown beside an ID
  alone. `taskName` in `src/core/names.ts` is the one rule. A new task's
  branch is named from its name when it has one; an existing branch
  keeps its name. In a pane header the ID never shrinks: the name, in
  dim, is cut first, then the tag. Each change is a `name` event.
- **Discard.** `task discard <task>` removes a task no session has
  started, with its plan and any launch waiting for memory. It is
  refused while another task waits for it, or for a derived task or one
  a task was derived from (close those, which keeps the handoff's
  record). The event log keeps its history.
- **Profiles in summaries.** `status` and the console's session panes no
  longer show a participant's profile: `author claude-author · claude ·
  running/idle`. `plan` shows the profile a launch binds to, and a
  profile problem is still its own warning.

**The new-task form.** In the repositories view, `n` (or `:new`) on a
repository opens a dialog:

- *Initiative*: the initiatives that use the repository, or every active
  one in view for a repository none uses. One is chosen for you only
  when exactly one uses it. When the choices span workspaces, none is
  chosen, and each choice shows its workspace and the profiles that workspace
  binds; under `--workspace` the board holds only that workspace's. "A new
  initiative…" asks for an id, name, goal, and workspace, and runs
  `initiative add --repo`. The line under the choice names the workspace
  and its profiles; nothing in the form names a profile.
- *Title*, *branch* (named from the title as you type, until you edit
  it, and checked free here and on origin through `GET /api/branch`, which
  asks origin without blocking the console), *base* (the repository's
  default branch: origin's HEAD, else `main` or `master`), *template*
  (each with its roles, as `template list` prints them, and `--swap` for
  a pair template), *waits for* (`--after`), and for a docs template its
  *readers* and *tracked repositories*.
- *Brief*: the console's editor (`Editor`), which keeps its own draft in
  localStorage when given a key, so a redraw or a reload keeps it. The
  form keeps its other fields the same way, per repository, until the
  task is added. The other dialogs' one-line boxes keep only what you
  changed (`keptFields`), and the message box under a session keeps its
  text by participant. The view, the selected item, and the open dialog
  are the tab's own, in sessionStorage (`callboard.place`), and come back
  with the first board after a reload. The change-brief task's PR-body editor reuses `Editor`.

The form refuses a missing initiative, workspace, brief, or reader (docs),
and a branch that exists, before anything runs. "Add and plan" runs
`task add --hold` (the brief on stdin) and `plan`, and shows the plan as
`plan` prints it. The task is added held so that no delegate with `ready`
plans or starts it while the developer reads the plan. Then *Start now*
runs `start`, so a launch waits while memory is short or the session
limit is reached, and the start ends the hold; *Queue* runs `task unhold`, leaving
the task planned, with its `--after`, and `[ready]` once it has nothing
left to wait for; *Hold* runs nothing more, so it stays held until the
developer releases it (`:unhold`); *Discard* runs `task discard`. Esc at
that step is Queue: the dialog closes at once, and a task the release
fails for stays held, which the message line says. `:hold` and `:unhold` hold back or release any task
that has not started.

**Quiet repositories and search.** A repository with no open task and
no running session folds into one `N quiet repositories` pane at the
end, with the workstreams' fold keys (`zo`, `zc`, `za`, `zR`, `zM`,
`:fold`, `:unfold`); it unfolds by itself when it gets a task or a
session. `/` opens a search bar matching repository names and paths as
you type (`GET /api/repos`): every repository Callboard knows (the
`repos` table and every task's repository) and the git repositories at
most two levels under the `repos.roots` preference (global or per
workspace), scanned again on `:rescan`, when the roots change, and at most
every ten minutes otherwise. Each result shows its path, its
initiatives with their workspaces, and its open pull requests (for the
first ten). Enter shows a result's repository pane; `space` marks
results; `n` starts a task in the focused or marked ones: a docs
template writes to the first and tracks the rest, and another template
adds one task in each, from each one's default branch. Under `--workspace`
the search keeps that workspace's repositories and the ones no initiative
uses; a repository another workspace's initiatives use is left out, and
every action naming one (`--repo`, `--track`, and the branch check), or
`task add` with no `--repo` in an initiative whose one repository is such
a repository, is refused as if it did not exist. The check uses the repository the CLI
records, its root (`repoRoot`), so a subdirectory or a linked worktree of
another workspace's repository is refused too.

## Derived tasks (decided with Yao)

Work sometimes has to continue in another repo, for example an upstream
crate, or a skills-mcp change that came out of Callboard work. A session
does not move there: its worktree and its harness permissions were fixed
at launch. The author hands the work off instead:

```sh
callboard derive --task <task> --repo <path> --branch <name> --note-file <file> [--input <path>]...
```

- **What carries over.** Only the note and the named files, copied when
  the author runs `derive`, at most 64 KiB. They become the new task's
  brief. Nothing else from the old session reaches the new one.
- **Who may hand off.** Only the source task's author. One branch is one
  task. A second handoff to the same branch is rejected. Callboard also
  refuses a different branch in the same repository
  if it would share another task's worktree directories. For example,
  `feat/x` and `feat-x` both give `feat-x-<role>`, because each `/`
  becomes `-`. Run `derive` again with a branch name that gives
  different directories, such as `feat-x-upstream`.
- **Scope.** Each initiative has a list of remote owners and repos:
  `callboard initiative scope <id> add github.com/<owner>[/<repo>]`.
  `initiative add` seeds it with the owner of each initiative repo, and
  every repo already used by one of the initiative's tasks is in scope too.
  The derived task joins the source task's initiative, so it keeps the
  same workspace and profiles.
- **When Callboard starts it.** In scope, with delivery on, and fewer than
  `derive-limit` (default 2) derived tasks already started from that source
  task: Callboard creates the task, plans it from `derive-template`
  (default `pair`), and starts both roles.
- **Otherwise it asks.** The proposal waits in `attention`.
  `callboard derive accept D<n>` starts it, and `--add-scope owner|repo`
  also adds the target's owner or repo to the scope so the next one starts
  by itself. `callboard derive reject D<n>` declines it.
  If another task claimed the branch or its worktree directories after
  proposal, acceptance fails before widening scope. The proposal stays
  pending. As developer, ask the source task's author in its session
  to run `derive` again with a different branch, the same note and the
  same input files. Keep the old proposal pending if the author, note or
  files are unavailable. Rejection doesn't notify the author, and
  `callboard derive list` doesn't show the note.

  Run `callboard derive list` to find the new ID for the same source
  task and repository with the new branch. Once the replacement is
  listed as `proposed` or `started`, reject only the old ID with
  `callboard derive reject D<n>`.

Branch checks · [callboard@871fd4d:src/tasks.ts:170](https://github.com/thinkingfish/callboard/blob/871fd4db9063d18118abc1d145404aaaa81fc295/src/tasks.ts#L170) · [callboard@871fd4d:src/derive.ts:124](https://github.com/thinkingfish/callboard/blob/871fd4db9063d18118abc1d145404aaaa81fc295/src/derive.ts#L124) · [callboard@871fd4d:src/derive.ts:175](https://github.com/thinkingfish/callboard/blob/871fd4db9063d18118abc1d145404aaaa81fc295/src/derive.ts#L175) · [callboard@871fd4d:src/derive.ts:197](https://github.com/thinkingfish/callboard/blob/871fd4db9063d18118abc1d145404aaaa81fc295/src/derive.ts#L197) · [callboard@871fd4d:test/derive.test.ts:114](https://github.com/thinkingfish/callboard/blob/871fd4db9063d18118abc1d145404aaaa81fc295/test/derive.test.ts#L114) · [callboard@871fd4d:src/derive.ts:208](https://github.com/thinkingfish/callboard/blob/871fd4db9063d18118abc1d145404aaaa81fc295/src/derive.ts#L208) · [callboard@871fd4d:src/cli/reviews.ts:302](https://github.com/thinkingfish/callboard/blob/871fd4db9063d18118abc1d145404aaaa81fc295/src/cli/reviews.ts#L302)

## Solo tasks (decided with Yao)

Some work has nothing to review: it either worked or did not, and you
want a short report. Refreshing skills-mcp is the example: build the
server from `origin/main` and install it, so agents get the current
skills. A solo task runs such a chore in one session, with no reviewer,
no bridge, and no thread.

- **Planning.** `callboard plan <task> --template solo` plans one role,
  `worker` (agent name `<harness>-worker`), with `--worker-model`,
  `--worker-permission`, `--worker-harness`, and `--worker-context` as for
  the other roles. A worker always gets a worktree of its own at
  `<repo>/.callboard-worktrees/<branch>-worker`, on the task branch; it
  never reuses a checkout that already has the branch, so launching is
  blocked if one does. Something already at that path is used only if an
  earlier launch of this worker created it (Callboard records that on the
  participant) and it is still a worktree of the task's repo with the task
  branch checked out. Anything else, such as another task's worktree
  (`chore/x` and `chore-x` map to the same path), a checkout on another
  branch, a checkout you made there even on the task branch, or a plain
  directory, blocks the launch and says what is there. No task column or flag
  sets the shape: a planned worker is what makes a task solo. The task
  records the name of the template it was last planned from, for
  `status`, which shows it on the task line, for example `(callboard,
  branch solo-template, template pair, bridge v3)`, and leaves out the
  bridge for a template without a reviewer. A task planned before the
  name was stored gets it from its latest `plan` event. Re-planning with a template of the other
  shape replaces the planned roles while no session has started, and is
  refused once any has (an external session counts). Derived tasks are
  planned from `derive-template`, which may be `solo`.
- **Unchanged.** Profiles, launch confirmation, the delivery checks, the
  typed-prompt hold, idle turns, and `close` work as for any task. A solo
  task needs no bridge in its repo; `task add` says the bridge is needed
  only for a template with a reviewer, and `plan` warns when a plan with
  a reviewer meets a repo without one.
- **Turns.** The worker is working until it signals. `callboard ask`
  pauses the task as for any task, and the answer is delivered the same
  way. `callboard done --task T --note-file <report>` finishes it.
  `--outcome no-go` reports that the worker could not do the chore, for
  example because the build fails and fixing it is outside the chore;
  `--outcome done` is the default. Before outcomes existed, a worker whose
  build failed could only `ask`, and nothing recorded the result.
  Callboard validates the signal like the others: the task exists and is
  open, the sender is that task's worker, the outcome is `done` or
  `no-go`, and the report is not empty and at most 64 KiB. It does not
  check the report's content. The prediction is `worker` (working),
  `waiting-on-yao` while a question is open (even after `done`), or
  `finished` after `done`, whatever the outcome. A task with no worker
  would be the `missing-role` hold.
- **The report's contract** (decided with Yao on 2026-11-29, borrowing
  from the `engineering-journal` skill; solo chores get no journal
  entry). The briefing asks for a first line that states the result,
  then: what the worker did, with commits, paths, and hashes; the
  evidence, each item labeled "run" (the worker ran it and observed the
  result) or "reported" (a reviewer's result, a tool's claim, a log);
  what it did not do, and why; for a no-go, the mechanism and what would
  reopen the chore; and the skills it invoked, only those actually used,
  with each beta skill marked and given concrete friction or a
  confirmation. Nobody reviews a solo task, so the briefing is the only
  place this contract lives.
- **Showing it.** `attention` lists a `[finished]` item for a `done`
  report and a `[no-go]` item for a `no-go` report, each with the
  report's first line; `callboard report show <task>` prints all of it
  with its outcome. `ack` acknowledges the report, and `close` ends the
  task with outcome `finished` or `no-go` and acknowledges the report
  too; a no-go needs no `--abandon`. `reopen` supersedes the report, so
  the worker works again until its next `done`. Reports recorded before
  outcomes existed are `done`.
- **Reading it (requested by Yao on 2026-12-01).** In the console, `a`
  on the `[finished]` or `[no-go]` item, a click on the report's row in
  the task's timeline, or `a` on the timeline (its latest report) opens
  a dialog: the task, the worker, the outcome, when it came, and whether
  it is acknowledged; the report rendered as Markdown; and Acknowledge
  (`callboard ack`), Close the task (`callboard close`), and Cancel. A
  superseded report offers neither button, since both act on the task's
  latest report; an acknowledged one offers Close only. The buttons run
  `ack <task> --report R<n>` and `close <task> --report R<n>`, which
  refuse unless R<n> is still the task's latest report and the task has
  not reopened since, so a report that came while the dialog was open is
  never acknowledged unread; a board refresh also disables the buttons
  and says why. The board
  carries at most 64 KiB of a report and says when it cut one. In a
  terminal, `report show` renders the report with `terminalLines`
  (`src/core/markdown.ts`): headings bold, bullets and numbers, block
  quotes behind a bar, code and rules dim, links as their text and then
  the URL, and paragraphs wrapped to the terminal's width, each source
  line break kept as the console keeps it, and code spans with their
  spaces as written. Output taller than the
  terminal goes through `$PAGER`, else `less -R` (`LESS=R` when `LESS`
  is unset). Piped, or with `--raw`, it prints the Markdown as written
  between two rules, as before, so scripts and agents keep the source.
  `NO_COLOR` turns the styles off.
- **Guardrails.** The briefing tells the worker never to open a pull
  request or push to a branch someone else is using; to `ask` before
  anything that leaves the machine (a push, a publish, a message; a push
  needs no `ask` when `push.policy` is `allowed`); to work
  only in its own worktree and leave your other checkouts and their
  uncommitted changes alone; and not to stop or kill processes the task
  did not start, such as running skills-mcp servers: it installs the new
  binary and reports that sessions pick it up when they restart.
  Callboard enforces what it controls: the worker's own worktree, no
  `submit` or review prompts for a solo task, and `done` only from the
  worker. It does not block `git push` in the session, because a push you
  approve through `ask` is allowed and Callboard cannot tell which push an
  answer approved.

## Developer preferences (decided with Yao)

Conventions such as "write PR bodies with `pr-guide`" or "end commits with
this attribution line" used to be typed into each brief. A brief that left
one out got a task that ignored it, and changing a convention meant editing
every queued brief. You now set them once with `callboard pref`, and every
briefing carries the values in effect for its task.

- **Layers.** A preference is set on one layer: global (no flag),
  `--workspace W`, `--initiative I`, or `--repo PATH`. For a task, the most
  specific layer wins: global, then the task's workspace, then its
  initiative, then its repository. `pref unset` removes the value from
  that layer only, so the next less specific layer applies again.
- **A repository's preferences** belong to one workspace, and follow the
  repository's origin address, so a moved folder and a second clone have
  them. With no origin, the folder is the repository. `--workspace W` says
  whose they are where several workspaces use the repository. When a
  folder's origin is no longer the one Callboard recorded for it, the old
  repository's preferences stop applying there. Nothing is pushed or opened
  early from it, on any layer's word, until you run
  `callboard pref confirm --repo PATH` or set a preference there.
  At migration, old folder settings copy to every workspace using the
  path for a task or initiative, or all existing workspaces if unused.
  Only a `github.com/` address from the folder’s latest private check
  joins clones then. Otherwise lookup starts by path and follows the
  [first-origin rules](guide/workspace.md#check-a-repository-before-publishing).
  When rows meet on workspace, address and key, draft off and `push.policy`
  ask win for their keys. Otherwise the newest value wins.
- **Reasons and dates.** `--because "<why>"` keeps why you chose a value. A
  session reads only that there is a reason. Keys in `NEEDS_REASON`
  (`check.full`) require one and cannot be set globally. Three months after you set
  one, or at `--revisit`, attention shows a `[policy]` item with what has
  changed since; `pref keep` keeps the value, and `--revisit none` stops the
  asking. A clear change, such as a repository turned private, brings it
  sooner. `pref show --repo` also lists what Callboard knows of the
  repository: whether it is public, and how long its CI and its full check
  on this machine usually take.
- **Keys.** The keys are listed once, in `PREF_KEYS` in
  `src/core/prefs.ts`. Unknown keys are refused, so adding one is a
  reviewed change. `skills.<work>` names the skill for one kind of work:
  `pr-body`, `prose`, `journal`, `review`, `diagram`, `comments`, or
  `page`. `commit.trailer`
  holds the lines to end every commit message with. `pr.footer` holds one
  line to end every PR body with. `pr.draft-at-convergence` is `off` (the
  default) or `on`, and is set only on a workspace or a repository, since
  it makes work public before the developer approves its text
  ([a draft at convergence](#a-draft-at-convergence)). `push.policy` is `ask` (the default) or
  `allowed`. `notes` is free text of at most 1000 characters, for short
  conventions; task-specific instructions still go in the brief. Values
  may not contain control characters or tabs, because briefings are typed
  into a terminal. The `resources.*` keys are the memory thresholds
  described under [Memory and cleanup](#memory-and-cleanup-decided-with-yao);
  no briefing carries them. `repos.roots` (global or per workspace) names
  the directories the console's repository search looks under, and
  `review.max-rounds` is the [round cap](#pauses-caps-and-signatures)
  (default 10); no briefing carries either. `delivery.default` (global or
  per workspace) is the delivery a new initiative starts with (see [Delivery
  for a new initiative](#delivery-for-a-new-initiative-callboard86-requested-by-yao-on-2026-12-03)).
- **Briefings.** The author, reviewer, and worker briefings each carry a
  "Developer preferences" section with the values in effect for the task.
  The section always states the push policy, so it is never empty. With
  `push.policy allowed`, the worker's guardrail stops listing a push among
  the things that need `callboard ask`. A pair task's sessions read first
  that Callboard pushes the task's branch and that they never do; the
  policy then covers any other push. With private names set, they run
  `private-check --file` on a PR body before asking for its approval;
  Callboard checks the branch itself before each push.
- **Changes after launch.** A session gets preferences in its briefing and
  never again unless they change. Callboard records the section each
  launch's briefing carried (`launches.prefs`). When it sends a handoff,
  it compares the current section with the last one the session received,
  from its briefing or from a later handoff. If they differ, it appends
  the current section to the prompt and records it on the handoff
  (`handoffs.prefs`), with the launch it was sent to (`handoffs.launch_id`).
  Only handoffs sent to the latest launch count. Timestamps cannot decide
  this: a send confirmed after a crash is stamped at recovery, which can
  be after a relaunch. So a preference set after a session started reaches
  it only through its next handoff prompt, once. A session launched before
  preferences existed counts as having received none. `pref show --for
  <task>` says which of the task's sessions already have the current
  values. `handoff show` prints the prompt with the appended section, as
  sent. `relay show` appends it the same way for a manual relay.
- **Push policy is advice.** Callboard enforces `push.policy` only through
  the briefing. It does not block `git push` in a session, as for solo
  workers.
- **Who sets them.** Only the developer. `pref set`, `pref unset`, `pref add`, and `pref remove` are
  developer actions, refused in a session Callboard launched (see Agent
  lanes). From a session, `pref show` shows only its own workspace's
  values. The refusal does not cover a session Callboard did not launch,
  because nothing marks one.
- **Workspace isolation.** A task's briefings and handoffs get only its own
  workspace's and initiative's layers. `pref show --workspace W` shows global and
  W's values. `pref show` with no flag shows global values, and in the
  developer's own shell the names each workspace marked private.
  `privacy.names` is the exception. A view with a scope shows only how
  many names there are, so no view prints a workspace's own list. Each
  change is logged as a `pref-set` or `pref-unset` event with no task, so no
  task's `log` shows it.
- **Console.** The web console (`callboard.12`) is not merged yet. Its
  preferences pane is left for it; `prefsFor` in `src/prefs.ts` returns
  the effective values and their layers for any scope.

## Agent lanes (decided with Yao)

Decided on 2026-11-29: the developer's views may show every workspace, and
the agents doing the work stay in their lanes. A session Callboard
launched carries `CALLBOARD_PARTICIPANT`, `CALLBOARD_TASK`, and
`CALLBOARD_LAUNCH`. Before any command runs, `laneGate` in `src/cli/access.ts`
checks them:

- **Who runs the command.** `resolveCaller` returns the developer when
  `CALLBOARD_PARTICIPANT` is unset. Otherwise it returns the participant
  and its task, and, from the database, its initiative and workspace. A
  participant Callboard does not know, or one whose task is closed, may
  still send signals, which ingest judges as before. It may do nothing
  else.
- **Every command has a lane.** `LANES` in `src/cli/access.ts` puts each command
  in one of three lanes: a read, a signal, or the developer's action. A
  subcommand gets its own entry when its lane differs from the command's.
  A command without an entry never runs from a session, and
  `test/cli-lanes.test.ts` fails until the command has one.
- **Reads** include `status`, `agents`, `attention`,
  `derive list`, `pref show`, `template list`, `resources`, `tests`, `docs show`,
  and `help`.
  From a session, a read runs as if `--workspace <its workspace>` were given. A
  `--workspace` that names any other workspace is refused with the same
  message whether that workspace exists or not. Scoping is the default: a
  read added later, such as `agents`, runs scoped unless its entry opts
  out, so it must take `--workspace`. Only a command that prints no workspace's
  data opts out (`scope: 'none'`, as `help` and `template list` do).
  `resources` keeps its own scoping (`viewOf` in `src/gate.ts`): a
  session sees its own workspace in detail and the rest as one figure, and
  another workspace's `--workspace` is refused. `pref show` scopes itself: `--for` and
  `--initiative` must name a task or an initiative of the session's own
  workspace, and `--repo` is refused, because a repository layer applies to
  every workspace with a task there. `docs show <task>` scopes itself too:
  another workspace's task is refused with the same message as one that does
  not exist, so its tracked repositories and pins never show. `docs
  readers` and `docs helped` are the developer's. `private-check` reads
  too, for the session's own task only, which it checks itself: it opens
  the database read-only, and the scoped reads above open it to write,
  which a sandbox may refuse. Some commands only read but are not
  on this list: `log`, `probe`, `report show`, `plan show`, `handoff`,
  `workspace list`, and `config show`. They count as the developer's.

  Outside a namespaced lane, a launched agent needs no grant for
  `callboard tests`. It sees details for its workspace, and for runs
  started by hand in a worktree of its repositories, and counts for the rest. Naming another workspace is refused.
  With `CALLBOARD_LANE` set even its own listing is unavailable.
  `tests first`, including `--undo`, is a developer action (see the
  `tests` grant row for covered tasks).
- **Links to another workspace's work.** A task can wait for a task of
  another workspace (`task after`). A view scoped to one workspace, whether
  from a session or with `--workspace`, calls that task "a task of another
  workspace" and says only whether it is done. Its ID and how it ended
  appear only in the developer's full view. Derived tasks cannot cross
  workspaces, because a derived task joins its source's initiative.
- **Signals.** `submit`, `ask`, `done`, `derive`, and `pr --task` must name the
  session's own task (`CALLBOARD_TASK`). The CLI checks this when the
  command runs, and ingest checks it again against the participant the
  spool records. A signal whose environment names the wrong task passes
  the first check, and ingest rejects it. `hook` must name the session's
  own launch. A hook that names another launch is dropped, though it
  still exits 0 so the harness never fails, and ingest refuses one that
  gets through.
- **Developer actions** are every other command, including `console`,
  `watch`, `tick`, `cleanup`, `start --force`, `pref set` (so only the
  developer sets `privacy.names`), `pr seen`, and `private-name dismiss`. Each is refused with
  `<command>: this is the developer's action; raise it with callboard ask --task <task> "<what you need and why>" instead`,
  unless the developer delegated it to the session's agent name (see
  Delegations).
- **Refusals are recorded.** Each refusal writes a `refused` entry to the
  spool, which a sandboxed agent can write. The next pass logs it as a
  `lane-refused` event with the participant. A refused read of the session's
  own workspace, or a general one, is logged as `read-refused` instead and
  counts toward nothing: a developer command that only reads (`reads` in
  `LANES`), or a command alone that prints its usage. One that names another
  workspace, or an initiative, task, or session of one, is a try at a
  boundary the developer set, is logged as `read-outside`, and counts
  (`namesOutside` in `src/engine.ts`; the CLI sends what each argument
  names, by the lane table's `names`). Whether such a name exists is not
  the session's to learn, so views a session runs show an item of their own,
  made as if those reads had never been. After two refusals from one
  session, attention shows a `[signal-rejected]` item under that
  session's initiative and task, so `--workspace` for that workspace shows it
  too. `callboard signal dismiss` clears the item, and two more refusals
  raise it again. A refusal from a participant Callboard does not know
  raises the item at once. The spool records the command and its
  subcommand, and never the text passed with them, but for a refused read:
  then also the values of `--workspace`, `--initiative`, `--for`, and
  `--task`, its first argument where the lane table says it names a
  workspace, a task, a session, or an initiative, and every argument its
  scope check judged, as each task given to `status`. The item's row keeps the
  last such signal, and no view prints these values.
- **Briefings and prompts.** A briefing or a handoff carries only its own
  workspace's data. `test/e2e-lanes.test.ts` runs an exchange next to
  another workspace's question, preferences, and derived task, and checks
  every prompt the sessions received.

**The limit.** This is a check on Callboard's own commands, keyed on the
environment Callboard sets. Every session runs as the same Unix user. An
agent can get past the check by unsetting the variables, by opening
`~/.local/share/callboard/callboard.db` directly, or by reading another
workspace's worktrees or profiles, because Claude Code's auto mode and
Codex's workspace-write sandbox both allow reading across the home
directory. The check catches mistakes and keeps well-behaved agents in
their lanes. Real separation needs the operating system: a workspace with
`lanes.enabled` on gets it from a namespaced lane, described in the next
section.

A command you type in a session's own shell (for example with `!` in
Claude Code) carries that session's environment, so it is refused as
well. Run developer commands from your own shell.

## Namespaced lanes (callboard.48)

Yao, 2026-11-29: "we can give agents the equivalent of namespaces";
2026-11-30, on idea I4: "as for I4, we can use bubblewrap". With
`lanes.enabled` on for a workspace, each of its sessions runs in a Linux
mount namespace made by bubblewrap (`bwrap`, found on `PATH` at run time;
0.11.1 at `/usr/bin/bwrap` on the developer's machine). The preference is
per workspace and off by default: a workspace whose lane is off runs exactly as
before. Ubuntu's `bwrap-userns-restrict` AppArmor profile lets bwrap
create the namespace. `src/lanes.ts` gathers what a lane binds;
`src/core/lanes.ts` builds the bwrap command.

### What a lane sees

Callboard starts each session of workspace C as
`sh -c 'f=$1; shift; exec env -i TERM=… "$0" --args 3 -- "$@" 3<"$f"' bwrap <args file> <harness>`
in its tmux pane. bwrap reads C's lane, every option up to `--chdir`,
NUL-separated from the arguments file, `bwrap.args` in the session's
scratch (below), mode 0600. On the command line the options grew by about
700 bytes per worktree of C, and tmux takes at most 16364 bytes, so a
workspace with about 16 worktrees could not launch at all (review round 6).
The file also keeps `lanes.env` values off the command line. The shell keeps the pane's terminal type and starts bwrap
with no other variable: bwrap's own `--clearenv` is not enough, because a
process's starting environment stays readable in `/proc/<pid>/environ`,
and with `--unshare-pid` the lane's process 1 is a copy of bwrap, so the
pane's environment (the tmux server's, from whichever shell started it)
would show inside. The nothing-leaks test found this. The tmux server,
the watcher, the database, and the console stay outside. The lane denies
by default: `$HOME` starts empty, and only the paths below are bound
into it, each at the location it has outside, so transcript paths,
worktree paths, and git metadata mean the same thing on both sides.

| Path | Inside the lane | Why |
| --- | --- | --- |
| `/usr`, `/etc`, `/opt`, `/run/systemd/resolve`; `/bin`, `/sbin`, `/lib*` as the symlinks they are | read-only | the system, its tools, and DNS (`/etc/resolv.conf` points into `/run`) |
| `/dev`, `/proc` | new (`--dev`, `--proc` with `--unshare-pid`) | `/proc/<pid>/environ`, `cwd`, and `root` of outside processes would reveal other sessions' environments and paths |
| `/tmp` and `$HOME` | the session's scratch on disk (below), each empty at start | hides the host's `/tmp` (other sessions' files, the tmux socket in `/tmp/tmux-<uid>/`) and the developer's home |
| C's repositories (its active initiatives' repos and its open tasks' repos), with their `.git` | read-only | sessions write in their worktrees; anything git or Callboard runs from `.git` stays as the developer left it (below) |
| in each repository's common `.git`: `objects`, `refs`, `logs`, `reftable`, `rr-cache`, `lfs`, `review-feedback` (its `bin/` read-only) | read-write | what git writes when a worktree commits or fetches, and the review thread |
| in each repository's common `.git`: `callboard-checks`, made if missing | read-write | `callboard check`'s records and logs (see Recorded checks) |
| C's session worktrees, and each one's git directory under `.git/worktrees/` | read-write | where sessions work and commit |
| each worktree's `.git` file, its git directory's `commondir` and `config.worktree` | read-only | the pointers git follows from a worktree |
| `pr-bodies/` beside the worktrees | read-write | where an author writes its PR body |
| for C's advisor: its directory (`$CALLBOARD_HOME/advisors/<C>`) or the checkout a briefing made, bound like a worktree, and the briefing's case (`$CALLBOARD_HOME/cases/<task>`) | read-write | the advisor launches like any session of C, so it runs in C's lane; its signals go through C's spool |
| repositories C's docs tasks track | read-only | the tracked worktrees inside them |
| C's profiles (`claude_profile`, `codex_profile`, `fake_profile`; for the default Claude profile, `~/.claude` and `~/.claude.json`) | read-write | logins, transcripts, and rollouts; Callboard reads the transcripts from outside. A profile the developer's own sessions also use (below) gives the lane more than C's |
| tools: `~/.local/bin`, `~/.cargo/bin`, `~/.gitconfig`, `~/.config/git`, and the directory each harness, node, and git really live in when outside the system (Claude Code's `~/.local/bin/claude` links into `~/.local/share/claude/versions`) | read-only | the harnesses, node, git |
| the Callboard checkout's `bin/`, `src/`, and `package.json` (and `test/fake-agent.ts` for a fake profile) | read-only | `callboard` and its hooks; never the whole checkout, whose `.callboard-worktrees/` hold other tasks |
| copies of that `src/`'s files with their types stripped, `$CALLBOARD_HOME/code/lanes/<checkout>/own`, bound at `$CALLBOARD_HOME/code/own` | read-only | a start strips nothing (see Stripped copies of the sources) |
| `lanes.shared` and C's `lanes.paths` | read-only (a `lanes.paths` entry ending in `:rw`, read-write) | see below |
| `$CALLBOARD_HOME/spool/<C>`, bound at `$CALLBOARD_HOME/spool` | read-write | signals and hook events |
| `$CALLBOARD_HOME/status/<C>`, bound at `$CALLBOARD_HOME/status` | read-write | the status line's figures (`callboard statusline`) |
| `$CALLBOARD_HOME/lanes/<C>/cache` | read-write | toolchain caches |
| the launch's briefing file, when it has one | read-only | the first prompt names it |
| the rest of `$CALLBOARD_HOME`, other workspaces' repositories, worktrees, and profiles | absent | |

`<C>` is the workspace's name when it is letters, digits, `.`, `_`, and `-`,
not starting with `_` or `.`; any other name is `_` and its bytes in hex.
Binds mount parents first, so a read-only bind inside a read-write one
(a worktree's `.git` file) stays read-only. A path that no longer exists
is skipped (bwrap's `-try` forms), except the lane's own directories and
`pr-bodies/`, which Callboard makes first. A `lanes.shared` or
`lanes.paths` entry is bound where it really is, links resolved, and when
the entry itself is a link that the lane would not otherwise see (under
its empty home), the lane gets the same link.

- **Environment.** Only `HOME`, `PATH`, `TERM`, `TMPDIR=/tmp`, `LANG`,
  `LC_ALL`, `LC_CTYPE`, `USER`, `LOGNAME`, `SHELL`, and `COLORTERM` from
  the developer's environment, `CALLBOARD_HOME`, `CALLBOARD_LANE=<C>`, the
  launch's identity (`CALLBOARD_PARTICIPANT`, `CALLBOARD_TASK`,
  `CALLBOARD_LAUNCH`) and profile variable, the cache variables
  (`CARGO_HOME`, `npm_config_cache`, `XDG_CACHE_HOME`, under the lane's
  cache), and C's `lanes.env`. A variable in the developer's shell, such
  as `IOP_VAULT_PATH` or a token, never reaches another workspace's lane.
  The tmux server's name is not passed: its socket is not there.
- **Network** stays shared, because the harnesses call their APIs. The
  lane is not a network boundary. IPC is unshared (`--unshare-ipc`).
- **Credentials.** `~/.ssh`, `~/.config/gh`, and git's credential helper
  hold the developer's credentials for every organization, so the lane
  does not bind them, and a session in it cannot push or open a PR.
  `plan`, `lanes show`, and the session's briefing say so. A workspace whose
  sessions must push gets a credential of its own in its `lanes.paths`,
  set by the developer. Until then, pushes happen from the developer's
  shell, where `push.policy ask` already sends them.
- **Temp files.** A laned session's temp files are in its scratch, which
  its launch records as its `temp_dir`.

### Scratch on disk

A lane's `/tmp` and `$HOME` were tmpfs mounts at first, with no size, so
each could grow to half of RAM, and Callboard could neither see nor
attribute that memory: the gate reads the watcher's own mounts, and a
session's memory is its process tree's resident memory, which excludes
tmpfs pages. The developer asked to keep them on disk instead.

- **Where.** Each laned session gets a directory of its own,
  `<root>/lanes/<C>/<session>`, where `<session>` is its tmux session's
  name (`cb<home tag>-<task>-<role>-L<launch>`), holding `tmp/` and
  `home/`, bound with `--bind` at `/tmp` and `$HOME`. The root is
  `/var/tmp/callboard-<uid>` unless `lanes.scratch` (global only) names
  another; `/var/tmp`, because `/tmp` is itself a tmpfs on some
  distributions. Mount points bwrap makes for binds under `$HOME` or
  `/tmp` land in the scratch too.
- **Private.** The root, `lanes/`, `lanes/<C>/`, and the session's
  directories are mode 0700, and each must be a directory the developer
  owns, not a link: `/var/tmp` is writable by every user, who could
  otherwise make the root first. A root the developer named keeps its own
  mode; `lanes/` under it is still 0700. A problem blocks the launch with
  what to do. No lane binds the root, so no lane sees another session's
  scratch. `pref set lanes.scratch` refuses a directory inside one that
  lanes see (a system or tool directory, a shared path, a workspace's
  repository, worktree, profile, or `lanes.paths`, Callboard's home) or one
  holding the home directory, and the launch checks again.
- **Removed.** Callboard makes the directory just before tmux starts the
  session and removes it if the start fails. Each pass removes the
  scratch of this home's sessions that are no longer alive, unless the
  launch is still being started. The sweep does the same under every root
  that launches recorded, for a crash or a moved `lanes.scratch`.
  `close` removes any that remain, like other temp directories. Another
  home's scratch, told by its tag, is left to that home.
- **The arguments file** lies in the scratch directory, which no lane
  binds, and goes with it.
- **`lanes run`** gets scratch named `cb<home tag>-run-<pid>`, removed
  when the command exits, or by a later pass once that process is gone.

### What runs outside the lane

A lane is a boundary only if nothing it writes runs outside it. Review
round 1 found that it did: with the repositories read-write, a session
could write `.git/hooks/post-checkout`, and Callboard's own
`git worktree add` for the workspace's next task ran it as the developer,
with no namespace. `.git/config` (`core.fsmonitor`, which a plain
`git status` runs, filter drivers, `core.sshCommand`, aliases) works the
same way, and so does a `commondir` file, which git honours even in a main
repository's `.git` and which points git at a config of the lane's
choosing. The developer's shell is exposed as much as Callboard: a prompt
that shows git status runs `core.fsmonitor`.

So a repository is read-only in its workspace's lane, `.git` included, and
only what git writes is bound read-write (the table above). A worktree's
`.git` file and its git directory's `commondir` are read-only, so a
worktree cannot be pointed elsewhere either. A worktree Callboard makes
after a session started is not in that session's lane at all: it lies
in the read-only repository, so the running session cannot change it
before Callboard runs git there. The Callboard checkout itself is one
workspace's repository; its `src/` and `bin/`, which the developer's
`callboard` and the watcher run, are read-only in that workspace's lane
like the rest of the checkout. A session cannot run `git worktree add`
or `git config`, nor commit in a main checkout, inside a lane; `git push
-u` cannot record its upstream; `git gc` cannot pack refs. Callboard
makes the worktrees, and pushes happen from the developer's shell.

What remains:

- **The code a session writes.** A session's worktree is read-write, and
  whoever runs its tests or scripts runs what the lane wrote. That is
  the review the exchange exists for. A session can also make a
  repository of its own inside its worktree (`sub/.git` with a hostile
  config); git run in that directory, by anyone, uses it. Callboard runs
  git only at a worktree's top.
- **Submodules.** A worktree's submodules keep their git directories
  under its git directory, which is read-write, so their config is the
  lane's. None of this build's workspaces' repositories has submodules.
- **Profiles the developer also uses.** A profile is read-write so the
  harness can log in and write its transcripts. When it is the default
  (`~/.claude` with `~/.claude.json`, or `~/.codex`, which the
  developer's own sessions and the lead use outside any lane), the lane
  can read the transcripts and memory of every project in it, other
  workspaces' included, and write settings, hooks, MCP servers, or Codex's
  `notify` command, which the developer's next session outside a lane
  runs. The same holds for a profile another workspace shares whose lane is
  off. Who binds which profile is the developer's choice; `lanes show`
  and `plan` warn about both, and a workspace in a lane should have
  profiles of its own.
- **Derived tasks.** `derive` may name any repository, and a started
  derived task adds its repository to the initiative, which binds it into
  the lane. A derive from a lane's spool directory into a repository that
  is not already the workspace's waits for the developer, whatever the
  scope and delivery say, and its reason names the other workspace when the
  repository is, holds, or lies inside one of that workspace's.
- **Status figures.** A session can write any name in its lane's status
  directory, so Callboard reads a launch's figures only from that
  launch's own workspace's directory.

### A shared layer

Yao, 2026-11-29: "tools like skills-mcp are open sourced and perfectly
safe to share, can we make those globally visible?" Yes:

- **`lanes.shared`**, a preference on the global layer only, lists paths
  that every lane sees read-only, one per line or comma-separated.
  Examples are open-source tools, the skills-mcp binaries, and toolchains
  (`~/.rustup`, `~/.cargo/bin`). It is refused on any other layer, and an
  entry ending in `:rw` is refused. Agents cannot change it: `pref set`
  is the developer's action, and no lane can reach the database. `pref
  set` refuses a shared path that is `$HOME` or holds it, that is or holds
  or lies under `$CALLBOARD_HOME`, or that is or holds or lies under any
  workspace's repository or profile, and says which one. It judges a path
  where it really is, links resolved, since bwrap follows links: a link
  to Callboard's home is refused as Callboard's home. A lane checks again
  when it is built, since a workspace may add a repository under a shared
  path later; `lanes show` lists a path skipped that way and why.
- **`lanes.paths`** and **`lanes.env`**, on a workspace's layer only, add the
  paths and the variables only that workspace's lane gets. `lanes.paths`
  refuses `$HOME`, `$CALLBOARD_HOME`, and other workspaces' repositories and
  profiles. `lanes.env` is `NAME=value` lines; a leading `~/` in a value
  is expanded, and the lane's own variables (`HOME`, `TMPDIR`, `TERM`,
  `CALLBOARD_*`, the profile variables) are refused. Its values may be
  tokens, so the event log and every view but the developer's own `pref
  show --workspace W` show its names only.
- **Toolchains need somewhere to write.** Shared read-only, cargo and npm
  still write caches; each lane's go under its own cache directory.

**Worked example: a shared tool whose data is not shared.** skills-mcp
is open source, and its binaries are safe to share: `~/.local/bin/skills-mcp`
(for Claude) and `~/.cargo/bin/skills-mcp` (for Codex), both already
bound as tools. Its vault tools read the knowledge-iop vault, which is
iop's company knowledge and not open source. They find the vault through
`IOP_VAULT_PATH`, or by walking up from the working directory to a
directory that holds `SCHEMA.md` or a `scopes`, `briefs`, or `arcs`
directory (`locate_vault`, `src/vault/index.rs:298` in skills-mcp). So:

- iop's workspace layer sets `lanes.paths` to `~/workspace/knowledge-iop`
  (read-only, unless iop's agents write vault notes) and `lanes.env` to
  `IOP_VAULT_PATH=~/workspace/knowledge-iop`.
- In Customer's lane the vault directory is absent and `IOP_VAULT_PATH`
  is unset, so the vault tools report "no vault found". Walking up finds
  nothing of iop's either, because no iop path is bound there.
- The walk accepts any ancestor with a `briefs` directory, and
  `~/workspace/callboard/.callboard-worktrees/briefs` exists today. A
  walk from a Callboard worktree stops there, not at the vault. iop's
  lane sets `IOP_VAULT_PATH`, which takes precedence over the walk.

**Showing it.** `callboard lanes show [<workspace>]` lists every path a
lane binds, with its mode and source (system, tool, Callboard,
repository, worktree, tracked repository, profile, shared, workspace path,
spool, status line, toolchain cache), marks a missing one, and names
(never the values of) the variables it sets. It says whether the lane is
on, what the lane cannot do, which shared or workspace paths it skipped, and
warns when a repository or profile is also another workspace's (that workspace's
worktrees in the repository, or its transcripts in the profile, are then
visible), when a profile, a repository, a tracked repository, or a worktree
holds one of another workspace's or lies inside one (each of the two lanes
says so, with the access the lane's mounts give there: of the binds over a
folder the most specific wins, so a repository stays read-only inside a
profile the lane writes, and a worktree or `pr-bodies/` is written inside a
repository it only reads),
and when a profile is one the developer's own sessions use outside lanes. `status` shows one `Lane` line per workspace, under its first
initiative, for example
`Lane      namespaced: 9 paths, 2 shared (callboard lanes show customer)`,
or `off: sessions run as you and can read all your files`. `lanes show`
gives `/tmp` and the home directory as the session's own, from
`<root>/lanes/<C>/<session>`. The `plan`
preview prints the bwrap command as if its options were on the command
line, with `<session>` in the scratch path, with the harness flags the launch
sets in a lane and `lanes.env` values as `<from lanes.env>`, and what the
lane cannot do.
`callboard lanes run <workspace> [--cwd DIR] -- <command>` runs a command in
the workspace's lane in the developer's terminal, to see what its sessions
would see; the nothing-leaks test uses it. All three are the developer's
actions.

**Without bubblewrap.** A launch of a workspace whose lane is on, on a
machine where bwrap is missing or cannot make a namespace, is blocked:
`blocked: workspace C's sessions start in a lane (lanes.enabled on), but
bubblewrap is not installed (no bwrap on PATH); install it (on Ubuntu:
sudo apt install bubblewrap). Fix that, or turn the lane off: callboard
pref unset --workspace W lanes.enabled`. Callboard never falls back to
starting it outside the lane. `plan`, `lanes show`, and `status` say the
same. `CALLBOARD_BWRAP` names another bwrap (the tests use it).

### Reads without the database

The database is absent inside a lane, so a read cannot open it. This
build ships without a read socket: `CALLBOARD_LANE` marks a process in a
lane. Examples of signals that `laneGate` admits include `submit`, `ask`,
`done`, `derive`, `pr --task`, `idea propose`, `hook`, `statusline`,
`handoff-note`, `check` and `message send`. Caller and task restrictions
still apply. A park note goes through the spool. Subcommands can have
different rules. Commands needing no database such as `help` and `journal`
also work. A read that needs the database says:
`status: Callboard's views are not available in this session: it runs in
workspace C's lane, which cannot reach Callboard's database. Your prompts
carry what you need; callboard submit, ask, done, and derive work as
usual`. `private-check` says to ask the developer to run it before a
push. A developer action is refused as from any session, and a session in
a lane cannot act under a delegation, which needs the database. The
briefing of a session in a lane has a "Your lane" section saying all of
this. Unsetting `CALLBOARD_LANE` gains nothing: the database is still
not there.

Two of the advisor's steps need the database, and in a lane Callboard
carries what they would read instead:

- **The item of a question or check.** Follow the path or command in the
  prompt. Callboard chooses between them from the workspace's `lanes.enabled`
  setting at assignment. The advisor session keeps the lane it started in
  until it is relaunched.

  | Lane at launch | Lane at assignment | Prompt gives | What the advisor can read |
  |---|---|---|---|
  | Off | Off | Item command | Current item when the command runs |
  | Off | On | File path | Copy from assignment |
  | On | On | File path | Copy from assignment |
  | On | Off | Item command | Database read blocked by the lane |

  Suppose the advisor started outside the lane and is still serving
  `demo.4` when the developer turns the lane on. Callboard assigns C4
  about `briefing:demo.4` and writes `item-C4.md` beside `answer-C4.md`.
  The developer asks another question about that briefing while C4 waits
  for delivery. The advisor opens `item-C4.md` at the path in C4's prompt.
  It contains the briefing and the questions recorded at C4's assignment,
  before the later question.

  In reverse, the advisor started in the lane and the developer turned it
  off before C4's assignment. The prompt gives
  `callboard advisor item briefing:demo.4`. This session cannot run the
  database read, and C4's assignment created no item file. The advisor can
  report the blocked read in `answer-C4.md` and send it with the prompt's
  `callboard advisor reply C4 --file <answer-path>` command. The lane
  allows this reply because it is a signal. To have a fresh
  session answer, the developer can run `callboard advisor restart --workspace <workspace>`.
  Callboard reassigns waiting questions. If C4 already has a
  reply, the developer can ask again.

  For a PR-body check, the file is `item-K<n>.md` beside the findings
  file `check-K<n>.md`. It includes the developer's edited body, the
  author's draft, the briefing the approval named (`--briefing B<n>`, kept
  with the check), and the questions about the item so far. A look at the
  author's own text (purpose `look`) gets the same file without an edit.

  To trace C4, run `callboard handoff list` outside the lane. Find the
  `advisor-consult` row with `trigger=consult:C4`. A reassignment such as
  `trigger=consult:C4#2` has its own H number. An `advisor-case` row is
  separate. Run `callboard handoff show H1` with the chosen row’s H number
  for the exact prompt, `created` and `sent` times and any receipt.
  Callboard creates the handoff when
  it assigns the question, so `created` is the assignment time. A file
  path points to the copy Callboard wrote then. If the prompt gives a
  command, a successful read returns the item as it stands when the
  advisor runs the command after delivery. Callboard records no time for
  that read, so the developer knows only that it happened after `sent`.
- **What a briefing holds.** At most two sections, `## Where I disagree`
  and `## The bigger picture`, each only when there is something to put in
  it, and at most 250 words in all; or nothing (`briefing submit
  --nothing`). `briefing submit` checks this before it spools, and ingest
  checks it again (`briefingProblems` in `src/core/advisor.ts`). If it
  refuses the briefing, nothing was queued: correct the file and repeat
  the command. If the watcher refuses it, the session that sent it is told
  why once its turn ends (see "Refused signals").

  What a PR changes is in the PR's own text, which opens with a TL;DR of
  at most three sentences and 75 words, then what the developer must
  decide or check, if anything. The author writes both. `ask --kind
  pr-body` checks that the TL;DR is there and within its limit
  (`src/core/prtext.ts`), and does not check a body the developer edited.

  The check misses ambiguous bare paths like
  `bin/callboard` (compare `client/server`) but catches `./bin/callboard`
  and `bin/callboard#L12` without extensions. Code spans protect internal
  punctuation. “etc. and” can continue the sentence
  while “etc. Then” counts a boundary (`src/core/prose.ts`).
- **The note for the docs** follows the briefing in a signal of its own
  (`briefing docs`), so the briefing does not wait for it.
- **Side by side.** The PR-body prompt and the briefing start in the same
  pass, at convergence, or once CI passed where it runs the full check.
  Once the author asked for approval and the briefing is
  written, the session that read the change looks at the text
  (`advisor_checks`, purpose `look`). If that session is gone, a fresh one
  does, from the same case.
- **Which changes it reads** (callboard.258). `routeOf` in
  `src/core/routing.ts` decides at each convergence until the first read. A
  skipped change has a briefing row too, with status `skipped` and its
  reason. The journal entry `2026-12-30-advisor-routing.md` has the rules'
  replay over 77 changes and the developer's choices.
- **The points go to the author first** (callboard.258, `src/points.ts`).
  The PR body's question stays `waiting`, and its `advice` says for what:
  `advisor` (the first read, 15 minutes from when neither a review nor CI
  holds it), `author` (the answers), or `check` (the second read, 15
  minutes of its own). Then it opens, and `advice` says how the wait ended:

  | `advice` | How it ended |
  | --- | --- |
  | `none` | nobody read the change |
  | `read` | the read ended with no point |
  | `late` | the 15 minutes ended with no point |
  | `answered` | the author kept every point |
  | `checked`, `unchecked` | the author fixed some, and the second read ended or did not |
  | `gone` | the author could not be reached |
  | `skipped` | the developer ran `briefing skip` |

  Only the first batch holds the question for answers and a check of
  fixes. A fix counts beside a question carrying the named commit, changed
  text or both. Later findings can accompany a request to renew or revise
  the text without starting another wait or check of fixes. For example,
  answering either of two previously unsent findings from K7 requires
  both K7.1 and K7.2 in the same file (`settleRead`). A commit must be on
  the task branch and absent from the history of the commit the advisor
  read. Before approval the author can revise a kept explanation. An
  answer that counts as fixed stands.
- **One briefing for a PR.** After it, or after an approval, a convergence
  starts none; the developer asks for one (`briefing ask`, `asked_by`).
- **Which one goes on the PR.** Only the briefing the approval named
  (`answer --approve --briefing B<n>`, `questions.briefing_id`). The
  console sends the ID of the one its form shows, so posting never rests on
  comparing times. Approvals from before `approvals_name_briefings_since`
  keep the rule they were made under (`keptHere` in `src/publishing/briefingpost.ts`).
  The comment leaves out the points that count as fixed. Its text is kept
  with the question when it is first offered (`questions.offer_text`), so
  what is posted is what the developer saw.
- **What came too late.** A disagreement, or a look's findings, that the
  developer had not read when they approved is an `[advisor]` item until
  they read it, by its own number (`briefing show <task> B<n>`, or `K<n>`).
  After the first approval a later briefing never takes its place
  (`unreadDisagreements` in `src/advisor.ts`). The automatic close waits at most 30 minutes for a
  briefing on its way (`adviceToCome`). A close keeps an unread
  disagreement's text until a day after it is read.
- **Briefings stored in the old structure.** A briefing written before
  these structures (its sections were what changed, judgment calls,
  correctness assurance, risks, open questions, and what collaborators
  need to know; a docs task's had its own) is never refused once stored:
  it still shows, its questions under old section keys still count by
  section, and it still posts without "What collaborators need to know".
  The digest quotes its behavior (or "says") section and its open
  questions. One of six sections (TL;DR to a validation addendum), or a
  docs task's Summary and Action Items, shows and posts whole, and the
  digest quotes its TL;DR or Summary and its Action Items. One stored at
  `short` depth still shows without its addendum here, and
  `briefing show <task> --full` shows it.
- **The PR body is the author's.** The PR-body request quotes nothing
  from the briefing: what collaborators need to know is the body's job,
  and the author writes it from its own work.

The memory needs nothing more. Advisors propose changes with `advisor
propose`, a signal, and the workspace's memory-maker, which runs in the
workspace's lane like every advisor session, applies or declines them. Its
prompt carries the memory as it stands and the proposals, and when
ingest refuses one of its changes, the next batch says so, so a lane
loses nothing there. Its start prompt also names `callboard advisor
memory`, which a lane refuses; the batch carries what it would read.

A later build may add the socket: the watcher serves
`$CALLBOARD_HOME/lanes/<C>.sock`, bound into C's lane, runs only commands
in the read lane, scoped to the socket's workspace (taken from the socket,
never from the request), and returns the text.

**Reading the advisor pool after enabling a lane.** Suppose your workspace
has two standby sessions, you have typed into one, and you enable the lane.
Follow the sessions in `callboard advisor status --workspace <workspace>`.

1. **Find your conversation.** On the next `callboard tick`, Callboard treats
   `advisor.standby` as 0 and ends the untouched session before assigning work.
   The pool line can still read `0 serving, 1 on standby`. That one is the
   session you typed into. While you hold it, Callboard neither ends it nor
   gives it work, and it takes up one of the slots counted in step 2.
   Its session line contains `you typed into it` and ends with the command
   that attaches to it. You can detach and attach again. It started before
   the lane, so it runs outside the lane, as you, until it ends. Ignore the
   two standby hints on this line, `the next briefing or question takes it`
   and `release it to put it back on standby`. If you run the
   `callboard release` command that the line prints, the next `callboard tick`
   ends the session and your conversation with it.
2. **Expect a launch for the first briefing.** When a task's review
   converges and no advisor serves the task (step 3), its briefing starts
   a fresh session with the task's checkout mounted read-write.
   A lane's mounts are fixed at launch, so a standby
   session started in a lane could not write a later task's checkout, and
   could not see it at all if the repository became the workspace's later.
   The workspace runs at most `advisor.max-sessions`
   advisor sessions, one per slot. While fewer are live, the briefing's
   session starts in an empty slot. At the limit, it replaces the idle
   session that took its work longest ago. A session that is writing,
   answering, checking, or held by you is busy and is never replaced. If
   every session is busy, the briefing waits, and its line under
   `briefings on open tasks` says what it waits for.
3. **Follow your task question.** The header reads `none kept on standby
   in its lane, so each briefing or question starts a session`. The
   question half has an exception. An advisor started for the task's briefing
   shows `serving the briefing on <task>`. An advisor started for a question
   about one of the task's items also serves the task. Its line can read
   `serving <item>`. A later question about the same task goes to the
   serving advisor and is typed into its session when it is idle.
   No additional session starts. While the
   question is pending, the name after `with` in `your question C<n> on
   <item>: with <agent>` matches the start of that advisor's line. If that
   session has exited, been freed with `callboard advisor free`, or been
   replaced, and no live advisor serves the task, the question starts a fresh
   session under step 2's rules.
4. **Expect a launch in the serving advisor's slot.** When a briefing is
   due on a task that an advisor already serves, that advisor's slot takes
   precedence over the empty or idle slots in step 2. This covers a new
   review round, and a first briefing after a question started an advisor
   for the task. The briefing waits for that advisor to finish any pending
   question and become idle. Its line under `briefings on open tasks` names
   the advisor it waits for. Callboard then replaces the old session with a
   fresh one in the same slot. The fresh session does not continue the old
   one's conversation.

[Lane at launch](https://github.com/thinkingfish/callboard/blob/bacb8c3/src/launch.ts#L561)
· [Standby retirement](https://github.com/thinkingfish/callboard/blob/bacb8c3/src/advisor.ts#L849-L860)
· [Task routing](https://github.com/thinkingfish/callboard/blob/bacb8c3/src/advisor.ts#L961-L974)
· [Free slot](https://github.com/thinkingfish/callboard/blob/bacb8c3/src/advisor.ts#L677-L710)
· [Status output](https://github.com/thinkingfish/callboard/blob/bacb8c3/src/advisor.ts#L2066-L2103)

### Inside the lane: tmux, hooks, and the harnesses' own sandboxes

- **tmux.** The server stays outside, and the pane can run bwrap or a shell managing the keyring proxy. Callboard follows the wrappers to the harness and checks its children for background work. Neither wrappers nor proxy count.
  `send-keys`, `paste-buffer`, and `capture-pane` act on the pane's
  terminal, so the lane does not change them, and the adapter reads only
  `pane_dead` and `pane_dead_status`. Inside, the tmux socket is hidden
  (a private `/tmp`, and `TMUX` unset), so an agent cannot drive another
  pane. `/exit` ends the harness and then bwrap. `--die-with-parent`
  also ends the lane when the pane is killed. bwrap does not call
  `setsid` (`--new-session`), because the harness's TUI needs the pane's
  terminal.
- **Hooks and signals.** The harness runs `callboard hook ...` inside the
  lane; it needs node, the Callboard files above, and C's spool, and it
  opens no database. Ingest reads the spool and each lane's directory
  under it (`readSpool` in `src/spool.ts`), and takes the workspace from the
  directory: a signal in C's directory that names another workspace's task,
  participant, or launch is rejected (`ownWorkspaceOnly` in
  `src/engine.ts`), whatever it says, and so is one in a directory that
  belongs to no workspace.
- **The harnesses' own sandboxes.** Measured on 2026-11-29 on this
  machine (kernel 7.0.0-44, bwrap 0.11.1,
  `kernel.apparmor_restrict_unprivileged_userns = 1`), and again on
  2026-11-30 with `callboard lanes run`: a bwrap inside a bwrap fails with
  "No permissions to create a new namespace". The profile moves bwrap's
  children into `unpriv_bwrap`, which denies new user namespaces. Codex
  0.172's Linux sandbox is bubblewrap too, and fails the same way inside
  a lane; with `features.use_legacy_landlock=true` it refuses:
  "filesystem-restricted execution requires bubblewrap to isolate
  app-server sockets". Claude Code's sandbox also uses bubblewrap on
  Linux. So, inside a lane, the harness sandboxes are off and their
  approval prompts stay: Codex runs with `-s danger-full-access` and the
  plan's approval policy (or the profile's, when the plan names none);
  Claude Code gets `{"sandbox":{"enabled":false}}` in its flag settings,
  which win over the profile's. The lane is then the only filesystem
  boundary. Its binds keep writes inside C's worktrees, the parts of
  `.git` git writes, its profiles, spool, caches, and `/tmp`; a write
  anywhere else lands in the session's scratch and is removed when it ends.
  Unlike workspace-write, it also keeps `.git`'s hooks and config
  read-only (see "What runs outside the lane"). Two other ways were left
  for later: a local AppArmor
  profile that lets bwrap's children make user namespaces (keeps the
  harness sandboxes, loosens a system-wide protection, needs root), and
  one Unix user per workspace.

### Tests

`test/e2e-namespace.test.ts` runs wherever bwrap works and skips, saying
why, where it does not; the checks below that need neither bwrap nor a
session (5 to 8, the refusals of `lanes.scratch`, and `plan`'s harness
flags) are in `test/cli-namespace.test.ts`:

1. **Nothing leaks.** From inside a Customer lane, a scripted shell fails
   to read the database and the rest of `$CALLBOARD_HOME`, iop's
   repository, worktree, and profile, `~/.ssh`, `~/.config/gh`,
   `/proc/<pid>/environ` of an outside process (and any process's
   environment), and the tmux socket; `TMUX`, a marker variable from the
   launching shell, and `IOP_VAULT_PATH` are unset, while iop's lane gets
   its `lanes.env`. A write to the lane's home stays there; a write to
   iop's repository, or to Customer's own outside its worktrees, fails;
   `ask` reaches Customer's spool directory and ingest takes it; `status`
   prints the message above.
2. **git and the bridge work.** In a worktree Callboard made, a commit
   with the repository's identity, `git review-note` writing
   `.git/review-feedback`, and a PR body in `pr-bodies/`.
3. **Nothing planted runs outside.** From the lane, writing a
   `post-checkout` hook, `core.fsmonitor`, a `commondir` file, the bridge
   script, a new worktree, a worktree's `.git` file or `commondir`, or
   `.git/config` fails; Callboard's `git worktree add` afterwards runs no
   hook of the lane's. This is the reviewer's probe, which read a file in
   Callboard's home before the fix.
4. **The exchange still works.** The fake harness, author and reviewer
   both in Customer's lane, runs to convergence; the panes run bwrap
   with `--args 3`, its options in a 0600 `bwrap.args` that holds
   `lanes.env` while the command line does not;
   every hook event came through Customer's spool directory; nothing is
   rejected; the briefing carries the lane section.
5. **The workspace comes from the directory.** A signal in Customer's spool
   directory naming iop's task or participant is rejected, and so is one
   in a directory of no workspace. This and the next four need no bwrap.
6. **A derive from the lane** into iop's repository, or into one of no
   workspace, waits for the developer, with the lane's reason.
7. **Status figures** a lane wrote for another workspace's launch are not
   read.
8. **The shared layer's refusals**, a link to Callboard's home or to
   iop's profile refused where it leads, the default-profile warning, and
   `lanes.env` kept out of the log.
9. **No bubblewrap.** The launch is blocked with the message above, and
   a workspace whose lane is off still starts.
10. **Scratch on disk.** A `lanes run` writes `/tmp` and `$HOME`; both
    land in its directory under the root, every level mode 0700; iop's
    lane and another Customer lane see neither it nor the root, and each
    has its own `/tmp`; the lane's `/tmp` holds nothing of the host's; the
    directory is gone when the run ends. In the exchange (4), each launch
    records its scratch, the fake agent's temp files are there, a session
    killed is followed by its scratch's removal on the next pass while
    the other's stays, and after `lanes.scratch` moves, the sweep removes
    the old root's ended and crashed scratch but not another home's.
11. **`lanes.scratch` refusals**: a system directory, a repository,
    Callboard's home, a shared path, `/home`, and a workspace layer.

`test/namespace.test.ts` checks the pure parts: mount order, the
preferences, the refusals, and that inside a lane the harness sandboxes
are off and the approval prompts stay. Real Claude Code and Codex in a
lane are checked by hand; see the journal entry
`docs/journal/2026-11-30-namespaced-lanes.md`.

## Delegations (decided with Yao)

Requested on 2026-11-29: "looks like the attention entry in 18 was
handled by you because I authorized you to. Can we distinguish that kind
of delegation from what genuinely awaits my (user) opinion? E.g. we can
label it as 'delegated to <agent name>'". When callboard.18 converged,
attention counted its `[converged]` item among the developer's, though
the developer had handed everything after convergence to the lead agent.
The one thing that needed the developer, approving the PR body, had no
item. This is task callboard.24.

**A delegation** lets one agent, by name, take one kind of developer
action for the work of one workspace. Only the developer's shell sets it:

```
callboard delegate add claude-lead --what converged,ready,own-holds,cleanup --initiative callboard
callboard delegate rm claude-lead [--what <kind>[,...]] [--workspace W | --initiative I | --repo PATH]
callboard delegate list [--workspace W]
```

A delegation names a workspace, an initiative, or a repository. A
repository can hold more than one workspace's tasks; then `--workspace` must
say whose. A delegation with no scope is refused, so no delegation
covers every workspace at once. Each change is logged as a `delegation`
event. `delegate list --workspace W` shows only that workspace's delegations.
All three are developer actions: a session Callboard launched can
neither set nor list delegations, even one that holds a delegation.

**The kinds** are a fixed list (`DELEGATION_KINDS` in `src/delegate.ts`).
Each kind names the items it covers and the actions it allows:

| Kind | Covers | The delegate may run |
| --- | --- | --- |
| `converged` | `[converged]`, and `[merged]` once the task's PR merges | `ack <task>` and `close <task>` for a converged pair task, and `merge first <task>` past PRs it covers too that the developer did not move (see [The merge line](#the-merge-line-callboard294-agreed-with-yao-on-2027-01-01)). The author drafts the PR body. The developer approves it and chooses readiness, Callboard publishes (see [A draft at convergence](#a-draft-at-convergence)), and the delegate follows the developer’s merge policy. |
| `ready` | `[ready]`, and `[launch-failed]`, `[launch-unconfirmed]`, and `[launch-ambiguous]` for a launch the delegate started | `plan <task>` and `start <task>` for a task that is `[ready]` (not held, and waiting for no task or only for tasks that have closed or merged), subject to the memory gate: never `--force`. `retry <participant>` when the role's latest launch is one the delegate started and the role has failed, and `launch abandon L<id>` for a launch it started (callboard.39) |
| `own-holds` | `[typed]` for a hold the delegate caused, and `[stopped]` | `say <participant> "<text>"` to type a tagged message, or `typing <participant>` before it types by hand, and `release <participant>` after |
| `cleanup` | `[cleanup]` for an ended task's idle sessions, and for a Callboard session's temp files whose workspace is known | `close <task>` for a converged or finished task while its `[cleanup]` item lists its sessions as idle, and `cleanup temp <path>` with a `--workspace` delegation |
| `park` | `[parked]` and `[session-ended]` | `park <task>` and `resume <task>` without `--force` |
| `tests` | no attention item | `tests first <task>\|<pid> [--undo]` for a test run of a task the delegation covers: a waiting run of the task, by pid (started from one of its sessions, or testing a worktree it owns), or the task's next run. A run of no task stays the developer's to move (see "Test queue view") |
| `messages` | `[message]` | `message deliver X<n> [--file F]` and `message decline X<n>` when one delegation covers both the sender's task and the target's, and the delegate did not send it (see "Messages between tasks' sessions") |

A launch the developer started, or one from before Callboard recorded
who started it, stays the developer's to retry and to abandon: `retry:
demo.3.reviewer's L7 was started by the developer, so it stays the
developer's to retry`. Retrying is how a delegate finishes the start it
began; without it, a launch that failed for a passing reason (callboard.21's
brief, before briefings went to a file) waited for the developer.

The brief also listed `[ready]` under `converged`, "for tasks waiting
on it". A task that waits for a converged task becomes `[ready]` only
once that task closes or merges, and starting it is a `ready` action, so
`[ready]` is covered by `ready` alone: under `converged` alone, the
delegate could not act on it. Tmux sessions and test directories the
sweep finds belong to no workspace, so they stay the developer's.

**Never delegated**, whatever a delegation names (`NEVER_DELEGATED`):
`delivery on|off`; `workspace`; `pref set|unset|add|remove`; `answer` and `answered`
(a task's question, `[decision]`); `verdict`, including a docs task's
`behavior-change accept|reject` and `skills accept|return`; `docs helped` and `docs readers`;
`private-name dismiss`; `pr seen`; `delegate add|rm`; and another
workspace's work, since every delegation
names one workspace. Each is
refused with `<command>: <what> stays the developer's; no delegation
covers it, whatever kinds it names`.

**Acting under a delegation.** A developer action with `--as <agent>`
runs only when a delegation of that agent's covers it (`checkDelegated`).
It is refused otherwise, naming why and listing what the kinds allow.
`ack --all` and `close --all`, `--abandon`, and `--force` stay the
developer's. The action records who took it: a `delegated` event, such
as `close of callboard.18 by claude-lead under delegation (converged)`,
and the action's own event names the delegate instead of the developer.
`status` prints the latest one under the task (`Last`), the console shows
it in the task's thread, and `callboard log` lists it.

**Agent lanes.** A session Callboard launched may take a developer
action only when its own agent name holds a delegation that covers it,
within its own workspace. `--as`, if it passes one, must be its agent
name. A session whose name holds no delegation in its workspace gets the
plain lane refusal. External agents, such as the lead agent, name
themselves with `--as`.

**This records accountability; it is not authentication.** Every session
runs as the same Unix user, so any process can pass any `--as` name or
set `CALLBOARD_PARTICIPANT`, and can open the database. A delegation
keeps well-behaved agents to what the developer allowed and records who
did what. Namespaced lanes (above) are the real boundary, for a workspace
whose lane is on.

**Attention.** `markDelegated` marks each item a delegation covers with
the delegate, the kind, and the delegate's latest status line. A
`[decision]` is never marked: a question is the developer's own decision,
including an author's `--kind pr-body` question about a task whose
converged follow-up is delegated. A converged docs task’s `[converged]`
item goes to the delegate with a covering grant. The delegate may `ack`
it and `close` it after merge without waiting for the developer’s read.
Only the developer can record whether it helped (`callboard docs helped`).
(`callboard@df89c64:src/delegate.ts:421`, `callboard@df89c64:test/delegate.test.ts:149`)

`callboard attention` lists only the developer's items, then one line
for the items delegates hold (callboard.36, requested on 2026-11-29: "I
think Delegated should be a separate tab"):

```
4 delegated to claude-lead: see callboard delegated
```

With more than one delegate the line names each ("3 delegated to
claude-lead, 1 to codex-lead"), and it adds "(1 comes back to you
within 3 min)" when an item is near going stale.
`callboard delegated`, or `callboard attention --delegated`, lists the
items in full, grouped by delegate:

```
Delegated to claude-lead (1 item):
- [converged] Callboard M1 · callboard.18 · 12m ago
   claude-lead: "drafting the PR body" (3m ago)
   comes back to you in 27 min unless claude-lead posts a status
   Task callboard.18 "…" converged: …
   claude-lead would run: callboard ack callboard.18 --as claude-lead, once the follow-up is done; …
   → to take it back: callboard delegated take callboard.18
```

Both are reads, scoped to the agent's own workspace from a launched
session, like `attention`.

The delegate posts that status with
`callboard note <task> "<text>" --as <agent>`, at most 300 characters.
An item with no update for `delegate-stale` minutes (default 30;
`callboard config set delegate-stale <minutes>`), counted from the
latest note, the item, or the delegation, whichever is newest, is the
developer's again. An item's time is the event that raised it, as
Callboard first saw it: a `[converged]` item read before the watcher's
pass has recorded its round is timed now, never from an older
delegation. A `[cleanup]` finding's time is when the sweep first
found it: each sweep keeps that time for a finding it finds again, so a
sweep never counts as a delegate's update.
A stale item is listed among the developer's items as
`delegated to claude-lead, no update for 45 min`, and leaves the
delegated list. Within `min(5, delegate-stale / 3)` minutes of going
stale (at least 1), an item is *near*: the summary line says so, and the
console's delegated tab shows ⚠. notify-command pushes a delegated item
only once it is the developer's again. The console counts only the
developer's items in "N need you", and shows "N delegated" beside it.

**Items that wait.** An item whose next step is no delegate's never
goes stale; the listing says what it waits on instead of when it comes
back (`waits on a resume (callboard resume callboard.18), so it stays
with claude-lead without a status`). Two kinds wait: a task parked on
purpose waits on a resume (while it is being parked, on its handoff
notes or the watcher ending its sessions), and a converged task waits
on the developer while it has an open question for them (most often the
author's PR body to approve: `your approval of the PR body (Q12)`), or
while its PR is open at the converged commit, with no failing check, no
conflict, and no review since the developer last looked (`your merge of
PR #7`). Once the developer answers, the follow-up is the delegate's
again, and `delegate-stale` counts from the answer, as from a note.
What needs the delegate raises an item that does not wait, timed by
that event, so `delegate-stale` counts again: a PR review on a
parked task, its sessions lost, an advisor's question to its author; a
failing check, a conflict, a review, or a push still to come on a
converged task's PR. A failing check on a converged task's PR has no
time of its own, so its quiet time counts from the delegate's latest
note, and it may come back at once.

**A status's horizon.** For a wait Callboard cannot see, the delegate
gives its status one: `callboard note <task> "<text>" --until <time>
--as <agent>`, where the time is how long from now (`90m`, `4h`, `2d`)
or a date and time ahead. The items the note was posted on are held
until then, and `delegate-stale` counts from that time; the listing
shows `good until 14:30` beside the status. The horizon does not hold
an item raised after the note: that is news the note did not answer.
Quiet time (`no update for … min`) is still counted from the note.

**Taking an item back.** `callboard delegated take <task>|<item>` makes
a delegated item the developer's (the console's `:take`). A task names
every item delegates hold on it; an item key names one, which is what
the listing shows when a task has more than one. The item is listed in
attention as `you took it back from claude-lead` until the delegate
posts a status on that task (`callboard note`) after the take-back;
then it is the delegate's again. An item of no task (a Callboard
session's temp files) stays the developer's until it goes away. Taking
back is a developer action, logged as a `take-back` event and never
delegated. Take-backs are kept by item key (`take_backs`), so a new item
on the same task, such as a later convergence, is delegated as usual.

**When the delegate needs the developer.** Decided on 2026-11-29: the
author asks for approval of the PR body, with
`callboard ask --task <its task> --kind pr-body --title "<title>" --file <body> "<question>"` (the
decision dialog, #17). That question is a `[decision]`, never delegated
and never answered under a delegation, and the developer's answer goes
back to the author's session. So the brief's `callboard request --kind approve-pr-body` is not
built: the request it described is the author's question. While the
question is open, the task is held on it, so its `[converged]` item
steps aside until the answer; the delegation stays in force, and `status`
still shows the delegate and its status.

Today the developer approves the text and chooses readiness. Callboard
publishes the PR (see [A draft at convergence](#a-draft-at-convergence)).

**Typed holds the delegate caused.** A delegate types into a session
(to ask the author to close its journal entry, say) with
`callboard say <participant> --as <agent> "<text>"`, which tags the
message and records the hold as the delegate's (see "Who is talking to a
session"). A delegate that types by hand runs
`callboard typing <participant> --as <agent>` first. What is typed at
most 10 minutes after that is the delegate's (`claimOf`): the hold's
`[typed]` item moves to Delegated, and `release --as <agent>` works for
it. Any other hold stays the developer's to release. Callboard keeps
when the typing that began each hold was done
(`participants.hold_since`), since `typed_at` moves to the latest report.

*When it was typed, not when it was reported.* A harness can report a
prompt long after it was typed, so the 10 minutes count from the typing
where the harness recorded it. Codex reports at the turn's end; its
rollout stamps each message as the session takes it, and Callboard finds
the message by the chain hash it already keeps (`takenAt`). Claude Code
queues what is typed while a turn runs and reports it when the session
takes it; the transcript's `queue-operation` lines say when it was queued
(`queuedAt`, read by the hook, which passes on only the times). Each such
time names one prompt: a second report that finds the same one, by the
same text, is another prompt, whose time is not known. With no time of
its own, a prompt takes the report's. When one report carries a
delegate's prompt and the developer's, the hold is the developer's.

*A release before the report.* The delegate releases when it is done
typing, which is often before any pass has recorded the hold. That
release is kept on the announcement (`typing_claims.released_at`), and
what was typed between the two never holds, however late it is reported
(a `typed-released` event says so). It covers only that typing:
`participants.released_at` stays, so what the developer typed before the
announcement, or after the release, still holds.
The announced prompt may also be stamped just after the release, since
the harness starts its hook as it takes the prompt. The first prompt
within 30 seconds of the release is therefore taken for it, unless the
announced one was already seen. A first prompt later than that holds, as
the delegate's, since the developer may have typed it. Any release, the
developer's too, ends the announcements before it, so typing again needs
a new one.

**The console** has a `delegated` view (`:6`): one pane per item a
delegate holds, grouped by delegate, with its kind, task, delegate, the
delegate's latest status and its age, and the minutes until it comes
back to the developer. The tab's title counts the items, with ⚠ while one
is near going stale. `a` on an item shows the delegate's latest notes
(up to three) and the command it would run; `:take` takes it back. The
attention view carries the summary line, "4 delegated to claude-lead:
see :3", as a banner below its panes, with ⚠ while one is near going
stale; a click opens the delegated view. The banner is not a pane: focus,
`j` and `k`, and the layout skip it. A task's
pane shows its delegates, and its thread shows each note and each
delegated action.

## Lead state: standing instructions, working notes, and the handoff

Task callboard.152. A workspace's lead agent works by more than its
delegations: grants and rules the developer gave it, and what it is
following. Both lived outside Callboard, in the harness's private memory
and a handoff file the lead wrote by hand. The developer could not see or
revoke them there; another harness could not read them, and a session
that died lost what it had not written down. They are now Callboard's,
per workspace and per delegate, as CLI commands over the database, so
nothing depends on one harness (`src/standing.ts`, `src/core/standing.ts`).

**A delegate** is an agent name that holds a delegation in a workspace.
Its record is per (workspace, agent). An agent with delegations in two
workspaces has two records, and names the workspace with `--workspace`.

**Standing instructions** (`G<n>`, table `standing`) record a kind
(`grant`, `rule`, `preference`, or `setup`, a fact about the developer's
setup), a topic, the text, the developer's words it came from with the
day, and an optional end: an expiry (`--until`) or some tasks only
(`--tasks`). One is in force while it is not ended, not expired, and, when
it names tasks, while one of them is open; that is computed when read, so
nothing sweeps it.

```
callboard instruction add --agent claude-lead --kind grant --topic "Merging" "Merge a PR once CI passes." --because "merge when CI is green"
callboard instruction add --kind rule --topic "Names" "<text>" --because "<the developer's words>" --as claude-lead
callboard instruction change G3 --text "<text>" [--until 2d | --tasks demo.4 | --no-end] [--because "<words>"]
callboard instruction end G3 [--because "<why>"]
callboard instruction use G3 --task demo.4 --note "merged PR #40" --as claude-lead
callboard instruction list [--agent A] [--workspace W] [--all] [--log]
```

The developer adds, changes, and ends any instruction; without
`--because`, the source is "set by the developer". A delegate records its
own only with `--because` quoting the developer, and changes or ends only
its own, quoting again; a change's quote becomes the source. Every change
is a `standing_log` row (who, why, the instruction before and after) and
a `standing` event, in one transaction, after the writer's memory log.

**Use counts** are the staging ground for I175. A delegate records each
time it acts under an instruction (`instruction use`, table
`standing_uses`), on a task or none; one for some tasks is used on those
only, and only while in force. `instruction list` and the console show
each instruction's count and last use, so the grants that recur can
become delegation kinds; `delegate list` shows how many of each
delegate's instructions are in force, and the command that lists them.

**Working notes** (`F<n>`, table `worknotes`) are the delegate's short
notes on what it follows and why: `waiting`, `promise`, `check`, or
`note`, on a task or none. Only the delegate writes them (`worknote add`,
`change`, `done`); the developer reads them with
`worknote list --agent A`.

**The handoff** (`callboard delegate handoff`) renders, as Markdown from
Callboard's own records, everything a fresh session of any harness
resumes from (the database, and, for a task's stage, the task's review
thread, which status reads too): the delegate's delegations; its
instructions in force, by kind, with source, end, and uses, then those
that stopped since the last handoff; its open working notes, by kind,
each with its task's state; the attention items it holds, and those gone
stale or taken back, which are the developer's now; its open questions
to the developer, and those answered since the last handoff; the tasks
it follows (its notes', its items', and those it posted a status on in
the last 7 days); and the commands that refresh each part, each naming
the workspace, so a delegate of two workspaces can run them as printed.
A delegate's run is recorded (`delegate_handoffs`) after it renders,
unless `--peek`; the developer's `delegate handoff <agent>` never is.
The record keeps what the handoff gathered, not only its time: the
instructions not in force and the questions answered. The next handoff
lists those it did not see, so a change in the same millisecond, or one
made between gathering and recording, is in the next one, and no handoff
repeats one. A first handoff lists every answer, and no instruction as
ended: nothing was followed from Callboard before it. `--answers` lists
every answer to the delegate's questions instead, whatever was recorded, and
records nothing. Waking the lead to
refresh its notes is a later task.

**A question that names no task.** A delegate asks the developer from
the developer's shell, without `--task`:

```
callboard ask --as claude-lead [--workspace W] [--file draft-brief.md]... "Add this brief as a task?"
```

Up to 5 files, each read when asked and copied read-only under the
question's documents directory (`question_files`). `questions.task_id` is
nullable, and a new `client` column names the workspace of such a
question; a CHECK keeps one of them set. An earlier database is rebuilt
once to the new definition, keeping every id (`relaxQuestions` in
`src/db.ts`). Attention lists the question as a `[decision]` under
"questions for you", initiative "Delegate claude-lead of acme", task `-`;
it is never delegated. The developer answers it with `callboard answer`,
`answered`, or the console's dialog, which shows the files rendered. No
session receives the answer: the delegate reads it in its next handoff.
A session Callboard launched still asks on its own task, and the next
pass rejects a task-less ask found in a lane's spool directory.

**Who runs what.** The commands of a delegate's record are in the
developer lane, lists included, but no delegation kind covers them:
`delegateSelf` in `src/cli/access.ts` lets an agent run them for itself, with
`--as` from the developer's shell, or under its agent name from a session
Callboard launched, in a workspace where it holds a delegation. A session
whose agent holds none gets the developer lane's refusal. The developer
runs `worknote list` and `delegate handoff <agent>`; `worknote add`,
`change`, `done`, and `instruction use` are the delegate's alone.

**The console.** The delegated view shows, after the items delegates
hold, one pane per delegate of the workspace in view: its instructions in
force, each with kind, topic, text, the developer's words and day, end,
and uses; a count of those no longer in force; its open working notes;
and the handoff command. `a` puts `:instruction end G<n>` on the command
line, which revokes one. The console finds a question's workspace by its
task or, with none, by its own `client`, and an instruction's by
`standing.client`, so another workspace's console refuses both as
unknown. Its PR-body diff refuses any question that is not a PR body.

## Pauses, caps, and signatures

- **Open questions.** An open question holds the task's pending handoffs.
  Other tasks continue. An answer given through `callboard answer` is
  delivered to the asker. `callboard answered` records that you replied
  in the terminal, and Callboard sends nothing.
- **Repeated commands.** A developer command whose effect already happened
  says what happened, when, and how, instead of only refusing. `answer` or
  `answered` on an answered question prints, for example, "Q2 was already
  answered at 07:58 through Callboard: 'no alias'". Repeating it is
  harmless and exits 0; a different answer or note is not recorded and
  exits non-zero. `ack` names when the round was acknowledged and whether
  `ack` or `close` did it. `release` names the earlier release. `verdict`
  names the verdict you already set and when; a different one replaces it
  and the output says what it replaced. A round that carries its own
  verdict ignores yours, so `verdict` says which verdict the reviewer
  wrote, and when, and records nothing. Times are local, with the date
  when it is not today.
- **Round cap.** After `review.max-rounds` reviewer rounds without
  convergence (10 by default), Callboard stops and asks. The preference
  is set on any layer, like the others; `callboard cap <task> <n>` sets
  one task's own cap, which overrides it on every layer.
  `callboard cap <task>` with no number, and `status`, say which cap
  applies and where it came from. The hold's attention item names the
  cap in effect, `callboard cap` for this task, and the `pref set`
  command for the layer the value came from. The hold stays in force if
  the author replies or submits again, until the cap that applies is
  raised. The count starts over after an accepted convergence, and
  catch-up rounds count toward it. The default was five until 2026-12-01:
  a docs task's editor, refining wording one finding at a time, reached
  it while its findings were down to one sentence. Prediction stays
  pure: `taskSnapshot` resolves the cap (`roundCapFor` in `src/prefs.ts`)
  and passes it to `predict` as `cap`.
- **Submissions after an author round.** A submission of a new commit
  replaces the pending review handoff with one for that commit, and so does
  one of the same commit that says it is no longer a plan (or now is). A
  submission at the same commit with unchanged type updates a pending
  request in place. Once the request was sent, added inputs trigger
  nothing. An added note does when the reviewer converges on the commit
  without it: the submission counts as made after that round
  (`lateNotes` in `src/core/predict.ts`), so one more request carries it.
- **Signatures.** Callboard checks the latest round's `agent` and `role`
  against the assignment. A mismatch is held and shown, including when
  the name belongs to the other role.
- **After convergence.** An author round that follows a converged review
  is held. A new `callboard submit` reopens the review. A submission no
  review has covered still asks for its review when the author's round is
  on the same commit (callboard.259).
- **Plans** (callboard.189). `callboard submit --plan` marks a revision as
  a plan (`submissions.plan`). An answer to findings on a plan stays
  a plan until a submission changes that. Normally plan convergence
  gives the author the `implement` turn. If code already awaits review,
  skip that turn. Neither path treats the plan verdict as code approval.
  Plan approval triggers no PR-body request, `[converged]` item, briefing, or push. The
  implementation is submitted without the flag, and its first review is a
  `first-review`, with the submission's note. The flag is the only signal:
  Callboard does not guess from the diff.
- **What a review request carries** (callboard.224). Every request (first
  review, re-review, catch-up) carries uncovered submissions with their
  commits, notes and inputs. First review presents its target separately
  before the earlier list. Lists run oldest first. Coverage uses the
  earliest matching handoff or the earliest possible one if the commit
  is absent or unmatched. Context can recur. Accepted convergence covers
  all submissions counted before it.

  Suppose the last recorded send before convergence asked for the plan at
  the signing tip and missed code submitted at that same commit before
  signing. Callboard counts that code as submitted after the verdict and
  refreshes its pending first review against that round. The code still
  needs a verdict. Switching delivery off preserves evidence of the send.
  Without a recorded send, manual relay can let the same signature settle
  the latest implementation. See [Review](guide/review.md#steps) and
  `callboard@b1e70c9:src/core/predict.ts:242`.

## Relays in shadow mode

With delivery off, relaying each prompt is your job, so `callboard
attention` lists every agent turn whose prompt is due as a `[relay]` item
with the commands to run; in the console, `a` on the item shows them.
`callboard relay show <task>` prints the prompt Callboard would send and
the turn's trigger (for example `round:6` or `submission:3`). The item
clears when you run `callboard relay done <task> <trigger>` after pasting,
or by itself once the recipient reads the round that gave it the turn.
Callboard refuses the trigger if the thread has moved to a newer turn, so
an acknowledgement never covers a turn you have not seen. A first review
has no such round, so it clears only on `relay done`. With delivery on,
Callboard's own handoffs replace these items. `shadow prompt` and `shadow
relayed`, the commands' names until 2026-11-30, still work and print the
new name.

## Messages between tasks' sessions (callboard.153)

An agent sometimes has news another task's agent needs: it rewrote a
branch the other task's work sits on, and the other author must rebase.
`callboard say` into another session is the developer's action, so the
agent asks Callboard to deliver a message instead:
`callboard message send --task <own task> --to <task>.<role> "<text>"`
(or `--file F`). It is a signal: a session sends it only for its own
task, to an author, reviewer, or worker of another open task in its own
workspace. A session of another workspace reads as no session at all.
Outside a lane the CLI checks the target at once; in a lane, which cannot
read the database, ingest makes the same checks, and a lane's message
naming another workspace's session is rejected like any of its signals,
and its sender is told (Refused signals).

Each message is `X<n>` in its own table, `messages`, not a question: an
open question pauses its task's exchange, and a message must not pause
the sender's work. `callboard attention` lists each open one as a
`[message]` item under "Questions for you" unless a lead holds it under Delegated; in the
console, `a` on it opens a dialog to deliver it, edited if you like, or
decline it with a reason. `callboard message deliver X<n> [--file F|-]`
and `callboard message decline X<n> [--reason TEXT]` do the same, and
`callboard message list [--all]` shows them. It marks an edited copy as
edited and points to the `message-delivering` event for who edited it:
`decided_by` names whoever withdrew the message, once someone did.

Deliver makes a handoff of kind `message` to the target, which goes
through the engine's own path (`sendHandoff`): at once when the session is
idle at an empty input box, otherwise when a pass finds it so. It respects
the developer's typed hold and `callboard release`, waits for a parked
task's resume, and goes with delivery on or off because the developer
or authorized lead approved it. Unlike `say`, it leaves no hold of its own
behind. Like Callboard's other prompts (#135), it waits behind an answer
to the same session that has not gone, or whose send was cut short; with
delivery on, it is sent after that pass's answers. The prompt names the
sender's agent, role, and task, says when
the developer or lead edited it, and tells the recipient how to answer: with a
message back. On delivery the sender gets any edited text.
Only the recipient prompt disclaims developer permission for a lead relay.
An edited copy can remain listed even after withdrawal. The outcome is
`message-outcome`: once the message is typed, once it is declined (with
the reason), or once it cannot go (its target's task closed first, or its
planned target was replanned away or its task discarded before it
started: the message names the session, rather than referencing its row,
so neither is blocked). A decline and its outcome are one transaction, and
a message records its spool entry, so one read again after a crash is
recorded once. A message whose sender's task is closed can still be
delivered, and nobody is told.

Neither kind is a turn of the review. A message asks for no answer, so
only its own marker (the harness reporting `[callboard handoff H<n>]`, or
the marker in its transcript) or `handoff resolve` counts as its receipt;
a round, read, or signal of the recipient's own work never does. Neither
owes a signal: `[stopped]` reads the session's obligation from the
Callboard prompt before them. Messages let through without approval are
left for later.

**A delegate may decide** (callboard.243), under the delegation kind
`messages`. One delegation must cover both tasks: two that cover one each do
not say the two may talk. A delegate never decides on a message sent under
its own agent name; the item then goes to the next covering delegate, else
the developer. It may edit, and withdraws only what it approved itself.
`messageRefusal` (`src/delegate.ts`) holds the rule on scope and sender, and
is asked again under the tick lock, since the developer may have removed the
delegation while the command waited. Both prompts name the delegate, mark an
edited text as the delegate's version, and tell the recipient that the
developer did not approve the message and that it gives no permission of
theirs. The decision is logged on both tasks, whoever made it. `decided_by`
holds the delegate's name or `developer`, so `delegate add` refuses a
delegate called `developer`.

## Refused signals (callboard.221)

A session's signal goes through the spool, so the command that sent it can
only say it was queued; most checks come when a pass reads it. A refusal is
kept in `rejected_signals` with its workspace, its task, and its sender.
`src/rejected.ts` holds the rules.

For CLI permission refusals see “Refusals are recorded” under Agent lanes.
Two counted refusals since dismissal from one known session suffice even
for different commands. An unknown participant triggers the alert at once.

- **The sender is told.** For a submission, question, report, derived task,
  message, PR, idea, or answer to the advisor from an author, reviewer, or
  worker of an open task, with delivery on, the refusal makes a handoff of
  kind `signal-rejected`: what was refused, why, and the command that sends
  it again. No turn of the review supersedes it, and it asks for no signal,
  so a submission still owed is still owed.
- **For queued signals, the developer sees what no session will act on.** `[signal-rejected]`
  is listed when the sender is unknown, external, or ended, when its task is
  closed, when delivery is off, and when a session that had been told sent
  the same again. So is a handoff note's refusal, since the park that asked
  for the note ends its session.
- **An advisor and the writer are told too,** but only the session that sent
  the signal, by the launch it named: a later session of theirs is on other
  work. A launch not confirmed yet, or confirmed late, is not over: the
  notice waits for it (I512). While the notice waits, that session is not replaced or given other
  work, and a writer that ended its turn is not listed as undecided. Once the session is gone, the notice is cancelled and the item is the
  developer's (`dropStaleNotices`). The memory-maker is told with its next
  batch.
- **It is listed under its task,** and in a view narrowed to its workspace.
  A signal from a lane is that lane's workspace's, whatever it names.
- **A workspace never reads what another holds.** A lane's signal that names
  another workspace's task or session is refused in the same place, and in
  the same words, as one that names nobody's. Where Callboard finds that a
  branch or a PR is another workspace's task's, the sender and the narrowed
  view read only that the signal conflicts with work outside the workspace.
  The code that looks up the other task says so (`conflictWith`): the reason
  is never searched for names, since it also holds the sender's own words.
  The developer's full view keeps the whole reason.

## Shadow review, removed on 2026-11-30

Until 2026-11-30 you could judge each recorded prediction right or wrong
(`callboard shadow list|mark|unmark|review|report` and the console's
shadow view), which is how M1 earned trust in the predictions before
delivery was turned on. With delivery on for the developer's initiatives,
the review had served its purpose and was removed (journal:
`2026-11-30-drop-shadow-review`). Callboard still records every
prediction, with the delivery it was made under, because the engine
delivers from them; the marks already stored stay in the database, and
nothing reads them. `shadow` followed by a removed subcommand says it was
removed and names `relay show`.

## Idle turns

`callboard attention` lists turns that have gone quiet under "Something
looks wrong", after that section's other items: a launched session idle on its turn for more than `idle-after`
minutes (default 30, `callboard config set idle-after <minutes>`) with no
new round or signal, or an external session's turn open that long.
Time before a task's latest resume never counts, and a session that is
still launching is not listed.
Callboard cannot see an external session, so for those it reports only
how long the turn has been open, counted from your relay in shadow mode.
A turn still waiting for your relay is listed as a relay, not as idle.
An author working on a first revision
is listed only if Callboard launched it and it is idle. Callboard never
prompts an idle session again; the list is for you. A session that
stopped without a signal after Callboard's or a delegate's prompt is
listed sooner, as `[stopped]`, and not here (see "Who is talking to a
session"). A turn counts from the pass that saw it begin. The thread, or
an answer, can move it before that pass, and the time on record is then
the turn's before it, so until a pass has recorded a turn nobody is idle,
or stopped, on it (callboard.221).

**Waiting, not idle.** A launched session that finished its turn while
work it started still runs and makes progress (for example `npm run check`
waiting in the test queue, or a long build) needs nothing from you: it is
waiting, not idle. It is not listed among the idle turns, so not pushed
either (decided 2026-12-03, after four authors waiting on `npm run check`
in the test queue, one for over an hour, showed as idle turns). It shows
as waiting instead: a `Waiting` line in the task's `status` with what it
waits on and since when; the task's glyph `◔` on the console; and in
`callboard delegated` and the console's delegated view under each delegate
whose delegation covers the task. Attention gives it no block of its own,
as it asks nothing of you (decided 2026-12-06, I205): a delegated task's
waiting session counts in the delegated line ("2 delegated to
claude-lead"), as any item a delegate holds does, and the rest share one
line, "3 sessions wait on their own work: see callboard status", which on
the console is one dimmed pane under "Waiting on work they started". What
it waits on reads "waiting for a test run: 3 runs ahead, 42m 05s so far"
for a run in the test queue, "waiting on background work: <command>,
<how long>" otherwise, and "<command> (polling)" for a poll loop.

It becomes an idle turn, under "Something looks wrong", once:

- the work ends and the session still does not go on;
- the work makes no progress for longer than `idle-after`: a command uses
  no CPU time, itself or through any process under it, and in-harness work
  writes nothing to its records (see Agents below; a command the watcher
  has not measured yet counts as making progress); its item says the work
  may be hung. A poll loop, a command whose tree is only shells and the
  short commands they poll with (`sleep`, `pgrep`, `test`, and the like),
  makes no progress of its own whatever CPU time its forks use: one that
  waited on a `pgrep` matching its own shell held a session as waiting for
  two hours (decided 2026-12-06, I211). It is stale after `idle-after` of
  nothing but polling, unless other work of the session moves;
- or the session has waited longer than `waiting-after` (default 120
  minutes, `callboard config set waiting-after <minutes>`), however the
  work goes and even when `idle-after` is the longer of the two, so a
  session that waits forever still reaches you; its item says it has
  waited that long on work that still makes progress.

A test run in the queue polls the machine every few seconds, so it always
uses some CPU time: `waiting-after` is what bounds its wait. How Callboard
sees the command and the queue is under Agents below.

## The merge line (callboard.294, agreed with Yao on 2027-01-01)

Once the developer approves its text, a PR is in the merge line of its
repository and its task's base branch (`src/mergeline.ts`). The journal entry
`2027-01-02-merge-line.md` has the decisions. Callboard merges nothing because
of it; whoever merges follows it.

- **Order.** By `tasks.merge_place`, which only a move sets, then by the first
  approval, then by number. Each PR then pulls those it is stacked on to just
  before itself. Joining writes nothing. A PR whose approval lapsed, or that
  closed and was reopened, comes back in its old place among the rest, and
  decides nothing of their order while it is out. The line spans
  workspaces, and a view of one counts the others' PRs without naming them.
- **How a PR stands** replaces plain `converged` in `status`, the console, and
  the `[converged]` item: `merging next · CI on current main`, `behind #260 ·
  stacked on it`, `3rd to merge`, or `1st in line, not ready · conflicts with
  main`. The last is held up: a person or an agent has to act, or nobody is
  fetching the CI result it lacks. It keeps its place, and the first that is not
  held up merges next. What only takes time holds nothing up.
- **Moving one.** `callboard merge first <task>` moves a PR and those it is
  stacked on to the front, logs who did it (`merge-first`), and prints the new
  line. It is the developer's, or a delegate's with `converged` for every PR it
  moves or passes, never past one the developer moved.
- **Who follows it.** CI's retests take its order; one that is held up is tested
  by itself, never as the first of a pair. An auto-merge run whose text
  was approved waits until it is the one merging next; once its merge failed,
  it is held up, as Callboard tries a head once. A solo run has no text
  to approve, so it is in no line. Nor is a fork's PR.
- **Off.** `merge.order` set to `none` on a repository, the developer's choice:
  nothing of the line is shown, and no run waits for it.

## Converged and finished tasks, and pushes

With delivery on, an exchange can run from submission to convergence
without you, so `callboard attention` also lists news. Converged is not
done: you still read the work, acknowledge it, open a PR, merge, and
close the task, so the item says what happened, not that the task is
over. (It was `[done]` before; pushed `done:` keys were carried over to
`converged:` keys, so nothing is pushed twice.)

- **`[converged]`.** One item for each task whose current prediction is
  converged and that you have not acknowledged. It names the reviewer
  that converged, the round and commit, how many reviewer rounds the
  exchange took, and your input to it: questions, verdicts you set, and
  relays you acknowledged. The exchange is the rounds since the
  convergence the task last reopened from, and your input is counted over
  the same span. With delivery off and no recorded input, the item says
  you relayed its prompts. `[converged]` items come after everything that
  needs a decision.
- **`[finished]` and `[no-go]`.** One item for each solo task whose
  worker signalled `done` with a report you have not acknowledged:
  `[finished]` for the outcome `done`, `[no-go]` when the worker could
  not do the chore. It names the worker, how many questions it asked
  you, and the report's first line. `a` in the console opens the report
  dialog; `callboard report show <task>` prints it in a terminal. Both sort with `[converged]`. "Finished" elsewhere in
  this section covers both outcomes: the worker has stopped.
- **`callboard ack <task>`** acknowledges the converged round or the
  finished report, not the task. A new `callboard submit` that reopens
  the task and converges again gives a new round and a new `[converged]`
  item. `ack` refuses for a task that has neither converged nor finished,
  and has no `[round-changed]` item.
- **`[round-changed]`.** When a round's content changes after Callboard
  first read it, the engine logs a `round-changed` event, and attention
  lists the task's latest such event: "read the round, then callboard
  ack <task>". `ack` records the event it acknowledged
  (`round_change_acks`), which clears the item; a later change, to the
  same round or another, is a new event and a new item. `ack` clears
  both a convergence and a round change when the task has both. A
  delegate's `ack` never clears it, and `ack --all` covers only
  convergences and reports. In the console, `a` on the item offers
  `:ack <task>`.
- **Several at once.** `callboard ack <task>...` handles each task on its
  own: one that is unknown or has not converged or finished gets its own
  error line, the rest are acknowledged, and the exit status is non-zero
  if any failed. `callboard ack --all` acknowledges every task with a
  `[converged]` or `[finished]` item: open, in an active initiative,
  converged or finished, and not yet acknowledged. `--workspace <name>` and `--initiative <id>` narrow it.
  Either form prints one line per task, then a total such as
  "acknowledged 4 tasks". With nothing to acknowledge, `ack --all` says so
  and exits 0. When `attention` lists two or more such items, their
  action also offers `callboard ack --all` (with `--workspace` when the view
  is filtered). Agents never run `ack` or `close`, and no prompt mentions
  them.

`callboard config set notify-command '<command>'` pushes each new
attention item, idle turns included, so you need not poll. After each
pass, `tick` and `watch` run the command once for every item never
notified before. It runs under `sh -c`, with a one-line summary as its
last argument and in `CALLBOARD_NOTIFY_TEXT`, and the item's kind (for
example `converged`, `finished`, `no-go`, or `decision`) in `CALLBOARD_NOTIFY_KIND`. For example:

    callboard config set notify-command 'notify-send Callboard'

- **One push per item.** Each item has a key that stays the same across
  passes, for example `decision:Q4`, `relay:<task>:round:6`, or
  `converged:<task>:<round>`, `finished:<task>:R<report>`, or `no-go:<task>:R<report>`. The pass records the key before it starts the
  command, so a restarted watcher never pushes an item twice. A crash
  between the two loses that push rather than repeating it. One item is
  news twice: a PR-body question that returns for another commit than it
  was last raised for is forgotten there, and so is pushed again.
- **No backlog.** Setting the command records every item listed at that
  moment as already notified. Only items that appear afterwards are
  pushed. `callboard config set notify-command ''` turns pushes off.
- **Never in the way.** A detached runner (`callboard notify-run`) starts
  the command in its own process group and watches the group until it is
  empty, so a process the command left running after its shell exited is
  covered too. At `notify-timeout` seconds (default 30) it kills the whole
  group. The pass does not wait for the runner. A
  command that fails or times out is logged as a `notify-failed` event on
  the item's task, and each push as a `notify` event. A failure the runner
  cannot write to the database (locked past the wait, say) goes to the
  spool, and the next pass logs it. So does a runner that could not start
  or was stopped, with its exit status.
- **One line.** The summary is the item's kind, task, and text on one
  line, at most 240 characters. A `[decision]` summary names the question
  and who asked it but leaves out the question's words, so no question
  text or prompt text from any workspace reaches a notification. Read the
  question in `callboard attention`.

`callboard config show` prints the command and timeout.

## After convergence: to an open PR, and watching it (callboard.27)

When Callboard accepts a reviewer's convergence on a pair task, including
the catch-up check, it tells the author the next step. The prompt goes
through the handoff path, with a nonce, so it creates no typed hold, and
it goes once per converged round: its trigger key is `converged:<round>`.
A typed hold delays it as usual. A new submission before delivery
supersedes it. Convergences that Callboard saw before this version
(`followups_since`, recorded when the database is first opened) get no
convergence prompt, since their authors were nudged by hand. Their
recorded PRs are still watched, and a merge, failing checks, or a
conflict still reaches the author.

What the prompt asks for depends on where the task stands, checked in
this order:

1. **A private name in what the push would publish** (`private`). Hold
   the push. The prompt gives locations without names. The author rewrites
   affected commits of their own and submits again. For a match below
   their work or a base they cannot fetch, they ask the developer and
   wait (see **Private names**).
2. **A PR is open.** Callboard pushes the converged commit itself (below).
   If the branch changes a journal entry that is not closed with the PR's
   number in its `prs:` (`journal`, trigger `converged:<round>:journal:<pr>`),
   the author closes it: one commit that sets `status` (`shipped` or
   `no-go`), `updated`, and `prs`, and changes nothing else, submitted with
   no note. Callboard checks the commit itself (below) and pushes it. A
   commit that changes more is reviewed. Callboard reads the entry's `status`
   and `prs:` from its frontmatter in the converged commit.
3. **The branch has no commits beyond its base** (`no-pr`, callboard.70,
   asked by the developer on 2026-12-03): nothing to push, so no PR body.
   Callboard asks the developer one question itself, on the author's behalf:
   answer `close it` alone and the task closes with no PR (its close reason
   says so); any other answer ("close it after the artifacts are delivered"
   too) goes to the author as the task sent back, with what the developer
   expected. `close it` never goes to the author. When the task cannot close
   yet, the watcher closes it on the first pass that finds nothing in the
   way: no open question, and every live session ready for `/exit`. Meanwhile
   `[close-waits]` says what the close waits on, except while sessions are
   only finishing a turn, for up to `park-timeout`. If the author submits
   again first, the answer closes nothing, and `[close-waits]` says so until
   that review converges. The same holds while the branch has commits beyond
   its base that nobody submitted. A reopen ends the answer too. The decision stands for one converged review round
   (`questions.round`): a newer submission, a later convergence (a revision
   sent back and reviewed again at the same commit gets a fresh decision),
   commits on the branch, or a PR withdraws it, and an answer to it is
   checked against the task once more before anything closes. Like a PR body, the decision is about publishing,
   so it does not hold the exchange. A branch that gains commits returns to
   the steps here at its next convergence. The briefing is still offered
   when the advisor is on.
4. **Otherwise** (`pr-body`), unless a PR-body question is already before
   the developer, waiting, or approved. Draft the PR body with
   `skills.pr-body` (default `pr-guide`) into `pr-bodies/<branch>.md` next to
   the worktree, run `callboard private-check --task T --file <path>`, make
   sure nothing names a workspace the work is for, and ask with the decision
   dialog's question kind, with the PR's title:
   `callboard ask --task T --kind pr-body --title "<title>" --file <path> "PR body for <branch> is ready for your approval. …"`.
   For a docs task, the prompt also says that the PR body states what
   the docs were checked against, in one line (`Checked against
   <repo>@<rev>`). Then stop and wait. The question says that approving it
   lets Callboard push the branch, open the PR with that title and body
   exactly, and push again after each review of it converges.

**A text the change moved past** (callboard.261). A PR-body question keeps
the commit its text was written for (`questions.text_commit`: the one
converged, or under review, when it was asked). When a later commit
converges, `textToRenew` in `src/engine.ts` compares what the branch
changes at the two (`changedSince` in `src/followup.ts`: the older change
put on what the newer commit stands on, as a rebase would, against that
commit's files, so a merge of the base or a clean rebase counts as no
change). If anything but the journal differs, the
question keeps waiting, and its author gets the `pr-body` prompt with what
differs and Callboard's copy of the text. They ask again, with the same
text if it still holds, and that question replaces the old one. There is
no separate command to confirm: asking is the confirmation. Where nobody
would prompt the author, or the developer has already approved an edited
text that the advisor still checks, the question stays the developer's as
it is, with `ageLine` beside it.

**Which revision you approved** is a separate question. Even when a
journal-only or base-only update needs no new wording, a newer submission
before the PR carries the approved text requires another approval.
While the advisor checks an edit, the same Q returns after convergence.
A clean check for the older revision sends nothing, even if Q has already
reopened. A check from before Callboard stored the commit also needs a
fresh approval. For a recorded approval that hasn’t taken effect,
`lapseApprovals` withdraws the question and creates a replacement unless
a later PR-body question already exists. See [Publication step 3](guide/publication.md#steps).

The journal step comes after the PR opens, so the entry's close names the
PR: that one commit replaces both the close before the PR and the `prs:`
commit after it. Filling `prs:` at merge instead was rejected:
Callboard would have to commit to the base branch, outside any review.
Until the entry closes, `callboard journal` run in the developer's own shell
shows the PR number Callboard recorded for the task whose branch changes
the entry (read-only from the database; a session's `journal` reads the
files alone).

**A convergence carried over to the journal's close** (callboard.240). The
entry's text is finished and reviewed before the review converges, so its
close is three fields. Callboard checks that commit when it takes in the
submission (`src/carry.ts`). It accepts the commit only when the PR is open
with its approved text; the commit is the branch's tip, with the commit the
convergence stands on as its only parent; the submission has no `--plan`,
`--rebase-of`, or `--note`; and this round carried no close already. The commit
may modify only entries the branch had changed, with their modes and every
byte outside the frontmatter the same, and only `status`, `updated`, and
`prs` differing in it. Afterwards every entry the branch changed must be
closed with this PR's number. A git failure or anything else refuses it, and
the submission is reviewed as any other.

The submission's row records the result (`carry`, `carry_round`,
`carry_from`, `carry_note`). No round is copied or stamped again. The
prediction stays converged at the same round and names the commit it stands
on now, which is what publishing, the follow-ups, a merge, and an
acknowledgment read. The carry counts only while that round is the last one
and still an accepted convergence, and the parents lead back to its commit
(`settleCarries`). The round cap, the catch-up rule, and the skills check
leave the submission out, and the round keeps its one briefing. `status`,
`[converged]`, and the console say that Callboard checked the close, not a
reviewer, and `callboard log` has a `convergence-carried` event, or
`convergence-not-carried` with the reason.

The author still writes the three fields. Callboard would otherwise have to
commit to a branch checked out in the author's worktree, and whether the work
is `shipped` or `no-go` is the author's to say.

**When a PR-body question is before the developer.** A PR body is about
publishing, not about the review, so its question never holds the exchange
(`predict` counts only plain questions). On a pair task it waits
(`waiting`), out of attention, until the latest submission's review has
converged, before the first submission too: a newer submission sends an
unanswered one back to waiting, and when that review converges it is
raised again, for the newly converged commit. So no body is approved
before a review converged. A convergence with no commits beyond the base
withdraws it (`withdrawn`): that branch gets the no-PR decision instead. A
task with no review (no author and reviewer) has nothing to wait for, so
its question is open; nothing is ever published for it. A newer PR-body
question from the task withdraws an unanswered one. When the task's review
thread cannot be read, a pair task's question waits rather than opening.
`callboard answer` on a waiting or withdrawn question says so, with the
reason, and records nothing (idea I54).

**Example: reviewing a returning draft.** On pair task T, with no PR open,
the author asks Q1 with the body “The command displays the result.”
Before the developer answers, the author submits a revision that also saves
the result to a file. Q1 leaves attention while the revision is under review.

When review converges, Q1 returns to attention. Because Q1 was waiting,
Callboard skips step 4’s prompt to the author for a new draft. The developer
opens Q1’s dialog with `a` and switches between the body (`p`) and the code
change (`d`). The diff runs from the merge base to the newly converged
commit and includes the file write. The body still reads “The command
displays the result.” Callboard
copied the text when the author asked. Even if the author edits their draft
file (`pr-bodies/<branch>.md`), approving Q1 as shown would publish that
original sentence.

- To fix the wording in Q1, the developer presses `i`, edits the body to
  read “The command displays the result and saves it to a file”, and chooses
  **Approve**. Unless the `advisor` preference is `off`, the advisor checks
  the edited body first. With no findings and Q1 still on the revision the
  developer approved, the edit can go through. If a newer revision
  overtakes the check, inspect its diff and approve Q1 again after
  convergence, even if the wording still fits. If the dialog lists findings,
  the developer can revise the body and choose **Approve** again, or choose
  **Approve anyway**.
- To ask the author for a revision, the developer writes “Please describe
  both the displayed result and the saved file” and chooses **Send comment**.
  The dialog shows the PR title under the question. If it also needs a
  change, the developer includes the new title in the comment so the author
  can supply it with `--title`. The comment answers Q1 and leaves publication
  pending. Callboard asks the author to revise Q1’s copy and ask again.
  The new question opens at once because review has already converged.
  The developer reads and approves the corrected copy there.

If the author spots the omission while Q1 is still unanswered, they
correct their own draft file, run `callboard private-check --task T --file <path>`,
and make sure nothing names a workspace the work is for. As in step 4, they ask with
`callboard ask --task T --kind pr-body --title "<title>" --file <path> "<question>"`.
This creates Q2 and withdraws Q1 whether Q1 was open or waiting. If the
revision is still under review, Q2 waits until convergence. If review has
already converged, Q2 opens at once. The developer reads and approves the
corrected copy on Q2.

**The answer.** A PR-body question is one asked with `--kind pr-body`
(see the decision dialog below). The developer approves it with the
console's Approve, `callboard answer Q<n> --approve`, or the answer `open
it` alone (a full stop or `!` allowed). Since Callboard acts on an approval at
once, it must be unconditional: "open it once CI is green" is a comment.
Only typed text is read this way; the console's Approve and `--approve`
are recorded from the flag, never from the answer text they write.
Before the approval is recorded, the title and the body approved are
checked for names marked private (when the repository may be public); a
hit refuses the approval and names the places, never the names. The
question records the document version approved
(`questions.approved_doc`): the developer's edit when they made one, else
the asker's copy. Callboard tells the author it needs to do nothing. Any
other answer is a comment: the author revises the body and asks again.
From convergence to an open PR with its number in the journal, the
developer answers one question.

**Callboard publishes** (callboard.70, `src/publishing/publish.ts`). The
developer asked on 2026-12-02 that the GitHub steps not depend on the author's
session: an author in a lane has no credential, and a parked or ended one
cannot push. Each pass, for each open pair task with an approved PR body, with
delivery on or off and whether or not its sessions run (before an approval it
publishes only [a draft at convergence](#a-draft-at-convergence)). What a pass
does next is one pure function's to say (`nextPublish`,
`src/core/publish.ts`), which a test checks in every case:

- **Where origin pushes.** Callboard pushes only to a GitHub repository it
  can name from origin's fetch URL: the one it checks for private names
  and opens the PR in. An ssh host alias or another host is refused before
  any transfer, though git could push there. Once a PR is recorded, that
  repository must be the PR's, and the PR's head (as the watcher reads it:
  `headRepositoryOwner`, `headRepository`, `headRefName`) must be the
  task's branch in it, so a later commit never goes where the PR does not
  follow: a PR from a fork, or from another branch, recorded with
  `callboard pr`, gets no push, and the item says why. A PR whose head the
  watcher has not read yet waits for it; one Callboard opened records its
  head at once. Before every push, the one before opening the PR included, each of
  origin's push URLs (`git remote get-url --push --all origin`: git pushes
  to all of them, after `pushurl` and `pushInsteadOf`) must name that
  repository or be a path on this machine. A push to a path counts only
  once GitHub's branch head is the commit (`gh api
  repos/<owner/name>/git/ref/heads/<branch>`); until then the push is a
  failure. git moves `origin/<branch>` on such a push, by Callboard or by
  hand, so with a path among the push URLs Callboard does not take it as
  GitHub's branch. Callboard never writes `origin/<branch>`: after its own
  push it asks the watcher to poll the PR at once instead.
- **What counts as pushed.** With a PR recorded, only the PR says so: its
  head as the watcher last read it from GitHub, or a push Callboard made
  to the PR's head branch since the PR was recorded. `origin/<branch>`
  does not, since it may be where an earlier push URL went. Without a PR,
  Callboard's own push counts, and so does `origin/<branch>` (a push by
  hand) when every push URL is on GitHub.
  Otherwise the step is a failure that says what to change in origin's
  configuration. A URL's user and password are never shown or stored,
  there or in git's errors.
- **Push.** With the latest submission's review converged, Callboard runs
  `git push origin <commit>:refs/heads/<branch>` in the task's repository,
  with the developer's own git credentials, no terminal (a credential
  prompt fails at once), and a two-minute limit. Except for a pending
  stack move (see **The forced push**), Callboard never forces a push.
  Outside that exception, if a commit does not descend from
  `origin/<branch>` (a rebase, or someone else's push), Callboard refuses
  before trying, and the item gives the
  `--force-with-lease` command for the developer to run. A push that git
  rejects is the same. The commit is pushed once `origin/<branch>` is it,
  by Callboard or by hand.
- **Open.** With no PR recorded and the commit on origin, Callboard pushes
  the converged commit again (a no-op while origin has it; git refuses when
  someone moved the branch since, which is raised instead), asks GitHub
  for the branch's head (`gh api repos/<owner/name>/git/ref/heads/<branch>`)
  and refuses unless it is the converged commit, then runs `gh
  pr create --repo <owner/name> --base <base> --head <branch> --title
  <approved title> --body-file <approved copy>`, recorded as `callboard pr`
  records one (`recorded_by` callboard). A PR so never opens on commits
  whose review did not converge, whatever this machine's `origin/<branch>`
  last showed. Approvals from before this version
  (`publishes_since`) were pushed and opened by their authors: Callboard
  opens no PR for them, and pushes their later convergences.
- **A new body.** With a PR open and a newer approved PR-body question,
  `gh pr edit <url> --title … --body-file …`. Callboard never edits a body
  otherwise.
- **Private names.** Before opening the PR or setting a body, the approved
  title and body are checked again, for names marked private since the
  approval: a hit is a failure, shown with the places only. A body for a
  PR already open, at approval, when set, and on `pr restore`, is checked
  against the PR's repository, wherever origin points now; `pr restore`
  refuses on a hit. The branch's commits are checked as
  before, and a hit holds the push.
- **No commits.** A converged commit with no commits beyond the base is
  never pushed and gets no PR, whatever was approved.
- **Connectivity.** Git’s `The requested URL returned error: 502` qualifies
  for automatic retry. Plain `HTTP 502: Bad Gateway` alone doesn’t.
  Follow the item in [Publication step 5](guide/publication.md#steps).
  Recognized network errors and timeouts group tasks in one `[github]` item, showing a
  publication ahead of a read for the same task. An outage alone preserves
  approval. A newer submission before the PR carries the approved text
  invalidates it, even on an open PR. Check the diff and approve again
  after convergence. Once the text lands, later revisions need no repeat
  approval for it. Guarded
  publication attempts resume after 1, 2, 4, 8, 16 then 30 minutes, capped
  there. An answered call can advance reads. A previously unreachable poll
  or publication succeeding also advances waiting publications. An inapplicable
  push drops out while review reopens and can return. Disappearance proves
  neither success nor recovery. For uncertain processes and stale reads
  follow [Publication steps 5 and 7](guide/publication.md#steps).
- **Failures.** Every attempt is a `publishes` row. An ordinary failure raises
  `[publish]` with git's or gh's error and the command to run by hand, and
  is not tried again until `callboard pr retry <task>`. It shows only while
  that retry would do something, by the rule a pass publishes by
  (`triedAgain`, which asks `nextPublish`). So it clears when the
  work is done by hand: `origin/<branch>` at the commit, or a PR recorded
  with `callboard pr --task T --url <url>`; when a newer approval
  replaces it, or a later push of Callboard's succeeded; when the PR closed or
  merged; and, for a step that needs a converged review (a push, an open, a
  ready), when a new submission reopened it. A refused edit drops away
  when the new submission invalidates its approval. Origin moving
  ahead of a failed push does not clear it: that is someone else's
  commit, not the converged one. Each operation (a push of one commit, opening
  the PR or setting a body for one question) is judged by its own latest
  attempt, so a later success at another (a newer commit pushed) never
  hides a failure still outstanding. A successful read of the approved title and body clears an edit failure even on a ready PR.
- **An edited body.** The watcher reads the PR's `body`. When it differs
  from the approved body Callboard last set (line ends and trailing space
  aside), `[pr-body-edited]` shows the lines that differ. `callboard pr
  restore <task>` puts the approved body back; `callboard pr keep <task>`
  saves GitHub's as the developer's version of that question and approves
  it. Neither is delegated.

#### A draft at convergence

Requested by the developer on 2026-12-28, and off unless
`pr.draft-at-convergence` is on for the workspace or the repository. When a
pair task's review converges, Callboard pushes the commit and opens a draft
PR without waiting for the PR body, so CI can run while the developer reads.
The first approval normally sets the approved title and body and marks the PR ready.

- **When.** Only with automatic delivery on, for a task that is not parked
  or closed, for an implementation (never a plan), and for a round that
  Callboard first saw with the setting on (`rounds.draft_ok`). It must
  still be on at publication (`mayDraft`). Enabling it skips rounds first
  seen off. The checks on where origin pushes, on private names, and
  on empty branches are those of any other push. A later converged commit
  goes to the same branch; an unconverged one is never pushed.
- **What it says.** A fixed placeholder title and body
  (`draftText`, `src/core/ghwrites.ts`) that hold nothing of the task but
  the branch's name, which the push publishes in any case.
- **Unapproved.** `draft_prs` keeps, by repository and number, each PR whose
  text the developer has not approved. The draft belongs to the task it was
  opened for: until that task's approval is on it, `callboard pr` refuses it
  for another task, and a record another task has of it already (made while the
  answer to the create was lost) is removed, with a `[signal-rejected]` item,
  as soon as Callboard knows the PR is its own. That task then publishes its
  own work. Recorded after the approval, the PR is handed over.
  `approved_at` is set only on evidence
  that GitHub has the approved text: Callboard's edit was answered, `pr
  restore` or `pr keep` went through, or a poll reads it, also when the
  developer set it by hand after a failed edit. The first edit goes only over
  the placeholder or an approval's text; changes someone made to it stay, and
  raise `[pr-body-edited]`. Until then
  nothing asks anyone to merge the PR (`prHold`), a schedule does not merge
  it, the briefing is not posted, and the journal's close waits. The author
  is asked for the PR body as before, and hears of failing checks and
  conflicts.
- **The approval.** `callboard answer Q<n> --approve [--ready | --draft]`,
  and two buttons in the console's dialog. A PR to be opened, or one whose
  text was never approved, is marked ready unless the developer adds
  `--draft`. An approved draft stays one unless they add `--ready` or run
  `callboard pr ready <task>`, which is never delegated. A request not
  carried out yet passes to a newer approval.
- **Ready.** The text goes first. Then one child reads the PR's state, head,
  title, and body, and runs `gh pr ready` only on an open draft at the
  converged commit with the approved text. A request is settled once, by the
  `ready` row in `publishes`, also by the first poll begun since that finds
  the PR ready, so a PR someone turns back into a draft stays
  one. Text edited on GitHub in between, the title too, raises
  `[pr-body-edited]`, and the ready goes on after `pr restore` or `pr keep`.
- **Ordinary failures** raise `[publish]`, as for any other step. An approval after a
  draft that could not be opened opens the PR itself. A PR that may be
  someone else's is named there and nowhere else, and counts as unapproved
  if the developer records it.
- **Close** leaves the draft open on GitHub and gives the command to close
  it.

**The PR watcher.** A task with a recorded PR is polled with `gh pr view
<url> --json state,mergedAt,mergeCommit,statusCheckRollup,reviewDecision,headRefOid,headRefName,headRepository,headRepositoryOwner,mergeable,latestReviews,comments,title,body,isDraft`,
read-only. It polls at most every `pr-poll` seconds (default 120;
`callboard config set pr-poll <s>`), and at once after the task's own
push: a move of the local `origin/<branch>`, or a push Callboard made. A poll that
returns the same thing as the last only reschedules. A `gh` that fails is
logged once (`pr-watch-failed`), listed as `[pr-watch]` or grouped under `[github]` for connectivity, and retried at
twice the interval each time, up to 30 minutes. A merged PR is no longer
polled. GitHub’s `CLOSED` state sets a ten-minute interval while the PR
remains eligible. Closing the Callboard task changes eligibility. Even
without a dependent task, a PR last seen open or of unknown state remains
eligible until Callboard records a poll begun since close or seven days
elapse, whichever comes first. A later merge can go unnoticed. Check
GitHub directly. The independent stack rule under **A lower task closed
around its merge** can keep polling going beyond either limit.

A pass gives GitHub 3 seconds in all (`src/github.ts`). Each call it makes
is a child of its own; one that has not answered by then goes on by itself,
and a later pass takes its answer in. So slow replies delay the PR's news,
never a delivery. A poll stored passes after it began keeps the time it
began (`polled_at`), and one that Callboard's own push, edit, or merge
overtook is dropped and read again. A scheduled run's PR is not merged while
a newer read of it is unanswered.

A push, a PR, or an edit is recorded by what it was for whenever its answer
comes, and a task has one at a time. When the answer is lost (the process
was killed, or `gh` failed after GitHub had the request), Callboard looks
at GitHub before it records anything:

- An open PR is Callboard's when it is newer than any found before the
  create, on the converged commit, by the same `gh` account, with the
  approved title and body. Then it is recorded, whatever its state. With any
  other new PR, inspect the ambiguity before retrying. With none, a
  connectivity failure can retry automatically. A replacement approval
  uses the latest failed open’s comparison number when available, falling
  back to draft evidence. A newer candidate prevents blind creation.
- For a missing edit after an ordinary failure, `callboard pr
  retry` reads the PR and writes in one step, and only over the text found
  before the first attempt. Text someone else wrote since stays, and
  `[pr-body-edited]` offers both.
- A push is made again (one that is forced, for a stacked task, only over the
  same commit as before); a briefing's comment is looked
  for by its marker; after any merge, answered or not, nothing merges until
  the PR has been read again.

A call counts as ended only once every process it started has gone, so a
`gh` that outlives its wrapper is never taken for a lost one. Callboard
signals only a process it can show to be the call's own, by a variable in
its environment. On a system without `/proc` it cannot, so it signals
nothing: a write past its limit whose process group number is still in use
holds the task's publishing, and `[publish]` asks the developer to look and
say so with `callboard pr retry`. So does one past its limit whose session
number belongs to a process with no environment to read: during an `exec`
that lasts a moment, but a process started with none (`env -i`) stays so. A
process shown to be the write's own holds it whatever the developer says.
When a PR was
recorded for the task (`callboard pr`) while Callboard's own open was under
way, the recorded one stays, and `[publish]` names the one opened.

- **Merged.** The author is told "PR #N merged as <sha>; your work is
  done: stop here" (`pr-merged:<n>`). For an ordinary merge in an active
  initiative with delivery on, the watcher closes the task once nothing
  waits on close (`mergedCloseWaits` and `closeMerged` in `src/close.ts`).
  Until then `[merged]` says what still waits. With delivery off or after
  reopening a merged task, the developer handles close. Scheduled runs
  follow their own close policy. Every other open task PR in the repository
  is polled at once.
- **Conflicts.** When the PR reports `CONFLICTING` and its head is the
  converged commit, the author is told to merge `origin/<base>` (the PR's
  base as polled, which a retarget may have changed) into the
  branch in one merge commit, rerun the checks, and submit it as a normal
  revision, with a note that points the reviewer at
  `git show --remerge-diff HEAD` (`rebase:<head>`, a key from before
  merging was the fix). Its convergence is pushed like any other: no
  history is rewritten, and with squash merges the merge commit leaves no
  trace. Only where the repository keeps the base's history linear (a
  ruleset or the branch's protection requires it, or it merges pull
  requests only by rebase, as `gh api` reads once each time the PR begins
  to conflict; `prs.linear_history`) is the author told to rebase and
  `callboard submit … --rebase-of <old head>`. That submission's review
  prompt says it is a rebase and gives
  `git range-diff <fork>..<old> <base>..<new>`, and its convergence needs a
  force push, which Callboard leaves to the developer (`[publish]`).
  The prompt lists the files, from `git merge-tree` of the PR's head and the
  base (`src/conflicts.ts`), fetched first as a launch fetches it. When git
  finds no conflict or cannot tell, the prompt lists none: GitHub says there
  is one.
- **A conflict during a review** interrupts nobody. When the reviewer signs
  findings, Callboard fetches the base (the open PR's, else the task's) and
  tries the merge with the branch's tip. If it conflicts, the findings prompt
  names the files and asks for the merge in the same revision, with a PR or
  without one. Where the base's history is linear, it names the files and
  asks for no merge, since the rebase needs a submission of its own. The
  prompt waits for a slow fetch for later passes, at most 60 seconds. After a
  fetch that fails, the base as last fetched stands. A round that converges
  leaves the conflict to the prompt above. With delivery off, `callboard
  relay show` fetches the base and reads its rules the same way, and waits.
- **A conflict with another open PR** of the workspace, into the same base in
  the end (a stacked PR counts by its task's base), and not one it builds on, is
  a note on the `Check` line of `callboard status`, with the files, and
  prompts nobody. It says that the second to merge may conflict, since two
  heads that conflict can still merge one after the other when they left the
  base at different points. Only tasks still watched are compared. A closed task's PR
  can still get a follow-up read or be polled for a stack (see **The PR
  watcher**). Callboard omits the comparison while either PR conflicts with the base
  itself, or when a head is not in the repository.
- **Failing checks.** When a check on the head (the converged commit)
  concludes `FAILURE`, `ERROR`, `TIMED_OUT`, or `STARTUP_FAILURE`, the
  author gets the failing check names and `gh run view <run> --log-failed`,
  to fix and submit as a normal round (`checks:<head>`, once per head);
  Callboard pushes the fix once its review converges.
- **Closed without merging.** `[pr-closed]` for the developer; the author
  is told nothing.
- **Review activity.** Changes requested, or a review or comment by a
  person (not a bot, not the developer's own `gh` login), raises
  `[pr-review]` with the PR link. Nothing goes to the author; the PR
  workflow task decides how review threads become rounds.
  `callboard pr seen <task>` clears `[pr-review]` and `[pr-closed]` until
  newer activity.
- **Status and console.** The task's line shows the PR on one line, for
  example `PR #98 open · checks failing · changes requested`.

**Private names.** `privacy.names` is a list of names that must not
appear in a public repository, set by the developer on the global or
workspace layer only. For a task, the global and workspace lists are joined.
`pref add` and `pref remove` change some names of one list and keep the rest
(`changeNames` in `src/prefs.ts`), read and written in one transaction. They
and `pref set` say how many names changed, never which.
Callboard checks each submission's commit and each converged commit:
every commit's own diff since the branch left `origin/<base>` (a push
publishes every commit, so a name a later commit removed still counts), the
commit messages, each commit's author and committer (name and address), and
the branch name. An author or committer is the developer's git identity, or
may be, so its author is told to ask, and the item says both ways on: dismiss
it, or commit with another identity. A check from before these were read is
made again, and keeps its dismissal as below. The local base decides nothing here:
it may hold commits origin lacks, which a push publishes too. The scan also
reads commits of lower tasks that origin’s base lacks, even when GitHub
already holds them on their own branches. In `src/privacy.ts`,
`publishedTo` gives the start and `scanBranch` reads the range. Where this repository has no
`origin/<base>`, every commit is read. A merge of two parents counts for what its
resolution added (`git show --remerge-diff`), not for what its parents
already had. git skips that for an octopus merge, and still exits 0, so
an octopus merge, and any merge on a git older than 2.36, counts for its
whole diff against its first parent: it may report more, never less. The check applies when the origin is
public according to `gh repo view`, cached for an hour, or when
Callboard cannot tell. A commit's result is kept for the repository it
was checked for: it is checked again when origin names another, or when
a repository that was private is public now. It also records the commit it
read from (`read_from`), and counts only while it read every commit the
range now holds. One from before that was recorded is made again. A new
check of the same commit with nothing more in it keeps the developer's
dismissal. Another commit starts without one.
Origin's refs may be out of date. A copy that is behind makes the check
read too much. One that holds commits GitHub has no longer, as after a
rewrite of the base, would make it read too little. So before each push, a
forced one too, Callboard asks GitHub for the base's head (`checkedThere`),
fetches it when it differs, and checks again if GitHub lacks the commit read
from. What GitHub said is kept (`base_there:` in settings) while
`origin/<base>` stays at the commit it disagreed with, so the next pass, the
author's prompt, and `private-check` go by it too. While that head cannot be
fetched, the push waits. When git cannot read the commits, a commit's changes, the
messages, or origin's address (`Unscanned`), no result is recorded and
nothing is pushed. The log and a `[private-name]` item say why, and each pass
tries again. `private-check` then exits 2. A merge base git cannot give makes
the check read every commit. Commits that only
another branch of origin holds are read again: too much, never too little.
`callboard ci run` pushes nothing. A hit raises `[private-name]` and turns the
convergence prompt into `private`. `callboard private-name dismiss <task>`
clears all recorded branch matches for that task together. Attention
shows locations from the latest blocking check. Leave a real match held.
Dismiss only if every recorded match is safe to publish.
A name may be marked after text went up. So each poll of a PR also checks what
it shows, its title, its body, and each comment that carries a briefing,
against the list as it is now (`checkShown`), whether or not the poll brings
anything new. A hit raises `[private-name]` too, kept as `private_shown:<task>`
in settings. Callboard changes nothing on GitHub: the developer edits the text,
and the next poll clears the item, or they dismiss it with `private-name dismiss <task> --pr`. That
and a dismissal of commits leave each other alone: one name that may stay in
the text must not let another be pushed. A
merged PR is polled no more. A closed task's may be for a while (`closedRead` in
`src/prwatch.ts`), but attention lists no closed task, so a hit there is not
shown. The scan takes paths from git's
list of them (`--name-only -z`), since a diff gives an empty or a binary file's in
no line of its own; the content of a file git calls binary is not read. It has git print UTF-8, unescaped paths, and no signature lines,
whatever the developer's settings (`PLAIN` in `src/privacy.ts`).
Callboard's own text reports
places, never names: prompts, events, `notify-command` pushes, scoped
views, and agents' views. A name inside a path, a remote, or a branch in
that text is replaced by `<private>` (`the path docs/<private>-notes.md`).
The names appear only in the developer's unscoped `attention` and
`pref show`. The author checks with
`callboard private-check --task T [--file <path>]`, which checks the checkout’s HEAD
against the last known base and cannot clear a hold. It prints places
and exits 1 on a hit. Briefings mention it when a list is set. It opens
the database read-only and changes nothing, so it runs where the
session may not write to Callboard's home, as in a Codex sandbox: through
the WAL while a writer has the database open, and immutable when no
`-wal` or `-shm` file exists and it may not create them. A lock another
process holds is waited for, and the command fails if it outlasts the wait.

## Closing a task

`callboard close <task>` ends a converged or finished task; it is the
step that ends a task. `callboard close <task> --abandon --reason
"<text>"` does the same for one that has neither converged nor finished.
The close records the outcome (converged, finished, no-go, or abandoned), the
reason, and the time. Closing a converged or finished task also
acknowledges it, as `ack` would. Then it shuts down what Callboard started
for the task, in three steps.

1. **Check first.** Callboard types `/exit` only into a session it would
   deliver to: idle per hooks, an empty input box, no dialog, and no
   typed-prompt hold. If any launched session fails a check, the whole
   close is refused before anything changes, and the refusal names the
   session and the reason. `--force` skips the check. A session that
   fails it is then killed without `/exit`, because a keystroke could
   answer a dialog, such as the one Codex shows about a running task.
   The check runs again just before each `/exit`, since a session can
   change in between.
2. **End each launched session.** Callboard pastes `/exit` and presses
   Enter through the same bracketed-paste path delivery uses. Claude Code
   2.1.332 and Codex 0.172.0 both exit on it. It then waits up to
   `close-grace` seconds (default 15; `callboard config set close-grace
   <s>`) for either a `SessionEnd` hook event or the tmux pane reporting
   it is dead (`remain-on-exit` keeps the pane). Once Callboard sees
   either signal, it removes the tmux session.
   While a background shell or agent runs, Claude Code asks
   before it exits ("Background work is running … The following will stop
   when you exit:", then `1. Exit and stop tasks`, an optional `2. Move
   to background and exit`, and `Stay`). The close answers that dialog
   and no other. When the screen ends with exactly that dialog, with
   option 1 focused, it presses `1` once and records the work the dialog
   listed as stopping. It presses `1`, not Enter, because a digit picks
   its option directly, while Claude Code focuses `Stay` instead when
   the dialog shows an error. Any other screen is left alone. Codex
   0.172.0 asks nothing on `/exit` with a background terminal running.
   If the session outlasts the grace period, only `--force` kills it.
   Otherwise the output and the subsequent `[close-left]` item quote
   the last lines of its screen. You can also run `close` again on a
   closed task to address remaining sessions without changing the outcome.
   The log records the exit path in `session-ended` or the reason the
   session remains in `session-left`. Only an ended session lets Callboard
   mark its launch ended.
3. **Remove worktrees that lose nothing.** For each participant whose
   session ended, Callboard runs `git worktree remove` (never `rm -rf`),
   only when all of these hold:
   - Callboard created the worktree. Launches record that. A launch from
     before Callboard kept track counts only when the worktree sits at
     the exact path Callboard plans, `.callboard-worktrees/<branch>-<role>`.
   - It is under `<repo>/.callboard-worktrees/` and is not the main
     checkout.
   - It is clean: no uncommitted or untracked changes. Ignored files go
     with it, as they do with `git worktree remove`.
   - Its checked-out commit is in the task branch's upstream (pushed) or
     merged into the task's base: the local branch, `origin/<base>`, or
     origin's default branch (`origin/HEAD`). A local base that has not
     been pulled for days does not keep a worktree whose commit is already
     upstream. A reviewer's detached HEAD is judged by its own commit,
     which is what removal would lose. A squash merge does not count, so
     such a worktree is kept.

   Otherwise the worktree stays, and the output says why. The branch is
   never deleted.

A participant recorded with `callboard assign` is never touched. The close
names it as yours to close, and its worktree is left alone.

`callboard close` records the outcome before ending sessions. When the
watcher closes a task whose PR merged, it records the outcome only after
each live session it manages has taken `/exit`. If one is unready or a
send fails, the task stays open for another pass
(`callboard@9a268e0:src/close.ts:193`, `src/close.ts:677`).

Callboard records the start of shutdown, progress as each session starts to close,
and the finish even on failure. Ordinary status hides closed tasks.
Use `callboard status <task>` or `callboard status --all` to see whether
close is still ending sessions.
During that work, Callboard suppresses `[close-left]`. If close crashes,
that protection expires `close-grace` plus 30 seconds after its last
recorded progress. The same rules apply to `close --all` and
`initiative archive --close-tasks`.

A session can start writing a park note after the initial readiness check.
`callboard close` can then finish with a live session still waiting for
`/exit`. When close says “the watcher ends it once idle”, wait. Each pass
checks each pending session for delivery readiness. A failed send leaves
the session eligible for retry.

`callboard log` is the developer’s command. An agent working on a task
asks the developer to read the task log, in a lane or outside one
(`callboard@9a268e0:src/cli.ts:1160`, `src/cli.ts:1452`, `src/cli.ts:1628`).
Look for these entries.

- `session-left` with “not ended” means close left the session without
  sending `/exit`. Later passes add no shutdown entry while it stays busy.
- `close-waits` means a pass tried to end it but the final readiness
  check or send failed. A later pass will retry.
- `exit-typed` confirms a successful send. If `session-left` then reports
  “/exit typed” and “no exit within”, the session outlasted the grace
  period.

See `callboard@9a268e0:src/close.ts:231`, `src/close.ts:402`,
`src/close.ts:450` and `src/close.ts:694`.

Read the reason in `[close-left]` to decide what to do.

- **Pending send.** Through `park-timeout` (default 10 minutes from close),
  attention omits a live pending session recorded as working or idle with
  no typed-prompt hold. When the watcher recognizes a dialog, it records
  `permission` and the item appears on that pass (`src/engine.ts:1144`).
  A busy screen can mask a dialog (`src/adapters/tmux.ts:396`).
  The timeout limits silence only. The watcher keeps checking readiness.
  A qualifying prompt report can still put that launch on hold. When
  done, use the release command the item gives.
- **Sent and still running after shutdown grace.** Attach and exit when
  safe. The watcher never resends or kills the session. Later reports
  cannot create a typing hold while the task stays closed. Reopening
  rechecks saved reports for running or offline participants under the
  usual rules (`holdReopened`). Even `/exit` can hold a surviving session
  if reported as a prompt. Its origin alone cannot distinguish it from
  someone continuing the conversation.
- **Exited pane.** Wait for cleanup. The watcher removes panes and
  eligible worktrees once no remaining session of the task is live or
  unreadable. A name now used by another launch does not delay the others.
  Callboard leaves the new session and the old participant’s worktree
  alone (`src/close.ts:247`, `src/close.ts:363`).

After close, Callboard keeps a late note only if a park asked that
same launch for one. The note must contain at least one non-whitespace
character and fit within 64 KiB of UTF-8 text, including whitespace
(`callboard@9a268e0:src/core/prompts.ts:849`). Callboard logs a kept
note as `handoff-note`. It rejects notes from any launch that no park asked.
A replacement launch cannot answer the earlier request, and a request
tmux refused to type does not count. The rejection leaves no entry in
the task log (`callboard@9a268e0:src/engine.ts:634`, `src/engine.ts:199`).

To check for a rejected note, the developer runs `callboard attention`
in their own shell and looks for `[signal-rejected]`, which names the
note's task. A view limited to the task's workspace lists it too. Outside a lane,
Callboard limits an agent’s view to its own workspace even without the
flag. Inside a lane, Callboard refuses the command. In either case,
the agent asks the developer to check (`callboard@9a268e0:src/cli.ts:1321`,
`src/cli.ts:1452`, `src/cli.ts:1498`, `src/view.ts:976–982`).
For holds and attention see `src/engine.ts:359`, `src/close.ts:911`
and `src/view.ts:913` at the same revision.

Recording the outcome first keeps the watcher from sending a handoff
while a manual close types `/exit`. If the command crashes midway, the
task stays closed and its progress record survives.

A closed task stops ticking. It gets no predictions or handoffs; its
pending handoffs are cancelled; and a `submit`, `ask`, `derive`, or
`done` for it is rejected as a signal.

A task whose review converged, or whose worker reported, is refused by
`ack` and `close` while a question of its sessions is open. The refusal
names the question and the `callboard answer` command, which only the
developer can run. A `[merged]` item stays the developer's until then, and
goes back to the delegate who covers it once the question is answered.

`callboard reopen <task>` makes the task active again and plans
its ended participants again. It also ends a park that was under way, or
done, when the task closed. `callboard start` then launches fresh
sessions and recreates a removed worktree. `start` and `retry` refuse a
closed task. A task reopened after its PR merged stays open until the
developer closes it: the watcher's own close of merged tasks leaves it, and
`[merged]` says so.

`callboard close <task>...` closes several tasks, each on its own. A task
that is refused, for example one that has not converged, gets its own
`refused:` and error lines; the rest still close, and the exit status is
non-zero if any task was not closed. A total follows, such as "closed 2
tasks; 1 failed (demo.1)". `--abandon` stays per task: it takes exactly
one named task.

`callboard close --all` closes every open task in an active initiative
whose prediction is converged or finished, narrowed by `--workspace <name>`
or `--initiative <id>`. It never includes any other task, and it refuses
`--abandon`. It is never silent. It first lists what it would close: each
task with its converged round or its report; each session it would end
and how, judged by the same readiness check as the close (with `/exit`
and what happens if it does not exit within `close-grace`; killed at
once under `--force`, with the reason; or not ready, so that task's close
would be refused); each external session it leaves alone; each worktree with whether it
would be removed (and why) or kept, and any refusal that would apply
now. On a terminal it then asks `[y/N]`, and anything but yes closes
nothing. With no terminal on standard input it requires `--yes`, and
without it closes nothing. Each close is judged again when it runs, with
the same refusals as `callboard close`.

`callboard initiative archive <id>` refuses while the initiative has open
tasks, and lists them. `--close-tasks` closes each first, with the same
refusals as `close`, checked for every task before any task closes. A
task can still change while earlier ones shut down. If its own close is
then refused, the initiative stays active, and the output lists which
tasks closed and which are still open. Archive has no `--abandon`, so an
unconverged task must be closed by itself first.

Claude launches now carry a `SessionEnd` hook. Codex 0.172.0 also has
one, but Codex runs a hook only after you trust it, either in a startup
dialog or with `--dangerously-bypass-hook-trust`. Callboard does neither,
so for Codex the dead pane is the exit signal.

A session that no longer exists counts as ended. tmux 3.6 answers
`display-message -t '=<name>:'` for a session that is gone, while other
sessions keep its server running, with empty fields and status 0, so the
adapter read such a session as one carrying another launch, and close left
it, and its worktree, alone. The adapter now reports a session with no
creation time as absent, and close removes the worktree as it would after
`/exit` (callboard.68, seen 2026-12-02 after a test cleanup killed every
session).

## Parking and resuming a task (callboard.68, requested by Yao on 2026-12-02)

`callboard park <task> [--reason TEXT] [--now]` ends a task's sessions
while its work waits (a PR in review, an answer to come) and keeps the
task and its worktrees. `callboard resume <task>` starts fresh sessions
that begin where the old ones stopped. A delegate holding the `park` kind
may run both, never `resume --force`.

**The note.** Park asks each live session for a handoff note through a
prompt from `src/core/prompts.ts` (`parkNotePrompt`): where it is, what is
committed and what is not, what it was about to do, what it waits on, and
what to check first. The session sends the note on standard input,
`callboard handoff-note --task T --file -` with a here-document, so it
writes no file, which a sandboxed harness could not do outside its
worktree (a signal, at most 64 KiB). The note is recorded against the
launch that sent it (`CALLBOARD_LAUNCH`), not whichever launch is latest
when the watcher reads it. In a workspace's lane (`lanes.enabled`) the
command writes to the lane's spool like any other signal it may send, and
the watcher reads it from there; the session's resume starts in the lane
again. The request is a handoff of kind `park-note`, delivered by
the same rules as any other, and the watcher sends it even with delivery
off, since parking is the developer's explicit step, as close is. Once
every note is in, or at `park-timeout` (default 600 s; `callboard config
set park-timeout <s>`) without the rest, the watcher ends the sessions as
`close --force` does. It sends `/exit` when the session can accept it
and kills a session that outlasts `close-grace`. It records the task as
parked, with the reason, who parked it, and which notes came in. Ending a
session, here as in close and `launch abandon`, also stops the background
commands it left running, which a harness that exits can leave behind
(I104): the commands under its pane, and every process of each, are read
before the session ends, and once it has, each of those processes still
running as read (the same pid and start time), even one whose shell has
exited, and every process under it, gets SIGTERM, so a test run waiting in
the queue gives up its place. The `session-ended` event and the line the
command prints name what was stopped. A session whose harness had already
exited has no tree left to read, so its work is not stopped. A session
the developer typed into is never ended: park refuses while one is held,
and a park in progress waits for the release. `--now` ends the sessions at
once, without notes; given while a park is in progress, it ends that park
with the notes already in. `callboard resume` while the notes are being
written calls the park off, and the sessions keep running. The watcher and
resume each take that step with one conditional write, so whichever comes
first wins: a park called off never ends a session, and a resume that
comes after shutdown began says to run it again once the sessions have
ended. The same holds for each note request: one is created only while
its park is still the task's, delivery claims only a request still
pending, the watcher sends only the current park's requests, and calling
the park off cancels the pending ones in the same transaction, so a request is either sent (the session writes
its note and stops, and resume says so) or never typed in. Once the park
is recorded, each watcher pass ends whatever session from before it still
runs, so a watcher stopped partway leaves none behind. Each session is
read afresh before it is ended: one the developer typed into meanwhile is
left running, and so is one with a prompt hook still unread in the spool,
until a pass has read it, and one whose screen shows it busy while its
hooks say nothing Callboard sent is in progress: Codex reports a typed
prompt only when that turn ends, so until then the busy screen is the
only sign of it, and so is a draft in its input box. The `[parked]` line
names such a session and how to exit it sooner; it is ended once the turn
ends. The adapter's reason for a draft says only that the input box
holds unsent text, never what, since Callboard stores its reasons (a held
handoff, the event log). The `[parked]` line says to release a held
session, and resume refuses until it has ended. A session from before the
park whose harness had already exited is ended too, which kills the tmux
session its dead pane kept. Ending a session records its participant as
ended only while that launch is still its latest, so a shutdown that
finishes late never marks the session that replaced it. A role waiting for memory keeps its place in the
queue while the task is parked or being parked, and the watcher starts it
once the park is over, either way.

**Resume.** Resume relaunches every role whose session ended, under the
same launch rules and memory gate as start. The first launch of each role
after a resume carries a resume section in its briefing: how the previous
session ended, its note (or that it left none), what Callboard knows (the
latest submission, the thread and how to read it, the turn, its own open
questions, the PR), and which prompts that session received and never
finished. A prompt counts as unfinished when the session signed no round
after it and sent no signal since. A handoff note does not count, nor does
a plain question to the developer: it pauses the prompt, and the answer
comes as a prompt of its own (a PR body to approve does count). Those
prompts are not quoted: they are put back to pending, so delivery's own
rules send each to the new session once it is idle, and cancel one the
work has moved past (a review request for a revision since replaced).

The briefing's last paragraph says what to check first and whether to wait.
For a reviewer, it takes the place of "Reply only with the word ready."

**If you are the resumed participant**, read the handoff note and check
what it names first. If your predecessor left no note, run
`git status` and `git log`, and read the review thread.

- If the paragraph says "Then stop and wait", end your turn. At least one
  prompt was pending when Callboard wrote the briefing, either one your
  predecessor left unfinished or one waiting for your role. Once you're
  idle, Callboard sends each prompt that still applies. If the work has
  moved past all of them, none arrives. Stay idle until prompted.
- If it says "then go on where it left off", no prompt is due. Continue your
  predecessor's work in the same turn.

**If you are the developer watching the session**, look at its first prompt.
It contains the briefing or names the file to read if the briefing exceeds
8,192 bytes. Check the last paragraph of the briefing.

- After "Then stop and wait", expect the session to end its turn after the
  check so it can receive any prompt that still applies.
- After "then go on where it left off", expect it to continue immediately.
  If it stops instead, type into the session to tell it to continue.

After "Then stop and wait", a session can stay idle because no prompt applies
any more. That is right while another participant has the turn, and
`callboard attention` does not list it. If it is the session's own turn and no
work it started is still running, attention lists it as `[stopped]` after
2 minutes or as an idle turn after 30 (the defaults). Once it is listed, read
its last reply and type what it should do next. Until then, leave it alone.

If you type into the session, run
`callboard release <task>.<role>` when you're done so automatic delivery
can resume. For Codex, wait until its turn ends. If you release early as
developer, the release covers messages that Codex’s own session log
shows it had taken by then, even though Codex reports them at turn end.
A message typed earlier but still waiting behind a tool can hold later.
At turn end, check with
`callboard probe <task>.<role>` and release again only if held.

A launch that fails to start leaves the prompts pending and the note unused.
The next launch gets both because Callboard looks back to the last session
that ran. Callboard starts it again by itself after 5 minutes, 30 minutes,
and 2 hours (`src/startagain.ts`); `callboard retry <task>.<role>` starts it
now. Only a note written for the park that ended
the session counts: one written for a park that was called off is not a
handoff, and sessions lost without park have none.

**Any other relaunch.** `start` and `retry` of a role whose previous
session received a prompt and never finished it put that handoff back to
pending, so the new session gets it once it is idle (idea I9). `callboard
handoff resolve H<n> --resend` also accepts a handoff an earlier session of
its recipient received, and sends it to the current one; a handoff the
current session received still has nothing to resolve.

**Sessions lost without park.** A session the watcher finds gone (killed,
crashed, ended by hand) is offline with its launch still confirmed. While
another session of the task runs, attention shows one `[session-ended]`
line for the task, with `resume`, and leaves out the prompts that wait for
the ended session. Once no session of the task runs and `lost-grace` has
passed since the last one ended (default 60 s; `callboard config set
lost-grace <s>`), the watcher parks the task as lost: the same rules as a
park, without notes, and one line, "its sessions ended unexpectedly at …".
It also kills the tmux sessions their exited harnesses left (tmux keeps a
dead pane), as a relaunch does for the one it replaces. Starting a role
again by `start` or `retry` instead of `resume` ends the parked state as
resume does, and that session's briefing carries the resume section.

**Attention while parked.** At most one `[parked]` line per task, and
only while there is something to see or do (I272): the park in progress,
the sessions lost, or news since the park. While the notes are being
written the line says whose are missing and until when; during shutdown
it says which session is still being ended, or that you typed into one.
Once the sessions have ended, a task parked on purpose with nothing new
waits only on a resume, which is the developer's own step (or a
delegate's), so it has no line, whoever parked it: `status` and the
console's workstreams show it, with its `Parked` line. It is listed again,
with the reason, the notes that came in, since when, what it waits on (its
open PR, the developer's open questions, else the turn), and `callboard
resume`, once its open PR has unseen review activity or an advisor still
needs the author's answer to a question asked before or after parking;
answered, or the review seen, it leaves again. A task parked as lost keeps
its line. Callboard shows the line without pushing it during note
collection. During shutdown, the line is eligible for a push if a session
stays open because you typed into it. A lost park, a review, and the
advisor's question are eligible for a push. A configured
`notify-command` runs at most once per item.
Events while parked are
handled by kind:

- *Deferred to resume.* Every handoff to its participants (review rounds,
  answers, PR-body asks, follow-ups) is created as usual and held with the
  reason "deferred: the task is parked…"; once resumed, each goes to the
  fresh session when it is idle. The developer's answers to its questions
  are such handoffs.
  Only the task's own sessions wait: the workspace's advisor is in a task of
  its own and runs on, so an answer to the advisor's question goes to it at
  once. Its question to the parked author waits. Every question the
  advisor still waits on is named on the `[parked]` line with
  `callboard advisor answer`, whether it was asked after the park or the
  author took it in before and had not answered. The developer can then
  answer for the author instead of holding the briefing until the resume. Park
  and resume never touch the advisor's sessions, standby or the
  memory-maker: they belong to the workspace's advisor initiative, which is
  not one park takes.
- *Dropped and logged, not shown.* Idle turns, `[stopped]`, typed holds,
  permission prompts, held or unconfirmed handoffs, relays, launch
  problems, and cleanup items about its ended sessions. The `parked` event
  in the log says so. A signal or question made moot by a later one is
  dropped by the rules that already apply (a superseded handoff is
  cancelled).
- *Still shown.* What needs the developer whatever the sessions do: a
  question to answer (`[decision]`, including a PR body to approve; the
  answer waits for the resume), a derived task to accept (`[derive]`), a
  private name in the branch, a PR merged or closed, a PR that cannot be
  read, a submission warning, a held convergence (no verdict, round cap,
  missing role), a docs check, a converged or finished task, and a round
  that changed. A PR review is said on the parked line instead of as its
  own `[pr-review]` item ("PR #54: changes are requested … the author has
  not been told"), with `resume` and `pr seen`; a merged PR, or a closed
  one the developer has not seen, replaces the parked line with its own
  item. Once `pr seen` clears a closed PR's item, a lost park's line is
  back; a park on purpose has none.

`status` shows a `Parked` line, each note's first line, and `callboard
park show <task>` for the notes in full; the console's task pane shows the
same, and `:park` and `:resume` run the commands. The data is on the task
(`park_requested_at`, `parked_at`, `parked_how` park | lost, `park_reason`,
`park_by`, `resumed_at`; a resume later than the others ends the parked
state) and in `handoff_notes`.

An advisor session that exits by itself frees its slot: the briefing it was
writing goes back to the queue and starts again in a fresh session (at most
twice; a third exit fails it), and a question or check it was answering
goes to the next free session, without the developer (seen 2026-12-02, when
the same session loss held a briefing behind an offline advisor).

## The web console (decided with Yao)

`callboard console [--port N] [--workspace W]` serves a local web console on
`127.0.0.1` and prints the URL to open. `callboard watch --console` serves
the same console from the watcher. It is one self-contained page, with its
CSS and script inline and nothing loaded from elsewhere, built with
`node:http` and no new dependency. The interaction spec is
`docs/board-mock.html`. The console takes its modes and keys from vim; it
does not embed or need vim.

**One view model.** `src/board.ts` turns Callboard's state into view data:
workstreams (initiatives), tasks, sessions, each task's thread,
attention, and repositories. It holds no HTML. The page renders it, and
the planned tmux-pane fallback will render the same data as text. Every
line that `status` or `attention` also prints comes from their code
(`stage`, `waitingFor`, `sessionLine`, `attention`, `idleTurns`,
`describePrediction`), so the console cannot disagree with them; a unit
test checks that it does not.

**Which workspace.** A banner across the top of every view names the
console's workspace on that workspace's color, and stays while panes
scroll. The browser tab's title starts with the name (`acme · Callboard`),
and its icon is the color with the name's first letter. Each dialog has the
same strip at its top, and a `y/n` question has the name before it. The
color never stands alone: the name is always there as text, at 4.5:1 or
more in every theme. The style sheet gives a color the same value in every
theme, so a workspace looks the same whichever one is on.

Callboard picks each workspace's color when the workspace is set up, and
keeps it (`clients.color`), so restarts and later workspaces do not change
it. The pick is the first of blue, orange, green, pink, teal, brown,
purple, and olive that no workspace stores as its automatic color or
currently displays. If none is free, Callboard picks the color the fewest
workspaces display, breaking ties in palette order. An override can make
even two workspaces match (`callboard@9a268e0:src/core/colors.ts:23`).
`callboard pref set --workspace W
workspace.color <color>` overrides it, and `pref unset` goes back to the
picked one. The pick follows the order workspaces were added and never
reads their names, and a workspace's board carries only its own color.

A console started without `--workspace` says "All workspaces" in gray. Its
dialogs show the workspace of what they act on, and where a view names a
workspace, the name is on that workspace's color.

**Modes and levels.** Click a tab or use the command on it to open a view
(`:1 workstreams`, `:2 attention`, `:3 agents`, `:4 repositories`,
`:5 ideas`, `:6 delegated`, `:7 console health`).
In Normal mode, which the status line shows as `NORMAL`, `Tab` opens the
next view and `Shift+Tab` the previous one. Both wrap around. From Agents,
press `Shift+Tab` to return to Attention.

The order lives in one list, `CONSOLE_VIEWS` in
`src/core/views.ts`: the server puts it into the page, which builds its
tabs from it, and every text that sends the developer to a view, in the
page or in the CLI's usage, names the view through `viewKey`, so a
reorder cannot leave a wrong number behind. Bare `1`–`9` still
move focus between panes:

- *Workstreams*: one pane per initiative. `Enter` zooms to its tasks, and
  `Enter` again to a task's sessions (author and reviewer, or the worker)
  and its thread, side by side. A queued or planned task is listed
  dimmed, with its stage ("queued after callboard.16", "queued, ready",
  or "queued, held"), and its task
  pane carries status's `Start` line. Its `[ready]` item shows in the
  attention view; the task stays dimmed until it starts.
- *Attention*: one pane per item of the developer's, idle turns
  included, under a heading for what each asks of the developer (PR
  bodies to approve, questions, finished work to read, something that
  looks wrong, housekeeping; `src/core/attention.ts`), each with its
  count; `}` and `{` go to the next and previous section, and
  `callboard attention` groups the same way. Then one pane for the items
  delegates hold, which opens the delegated view. `Enter` opens the
  item's task.
- *Delegated*: one pane per item a delegate holds, grouped by delegate
  ("Delegations" above). `Enter` opens the item's task, `a` shows the
  delegate's notes and the command it would run, and `:take` takes the
  item back.
- *Repositories*: one pane per repository Callboard works in. Each shows
  the open tasks in it across initiatives, with branch, state, and
  template; the worktrees under `.callboard-worktrees/`, with the session each
  belongs to, whether Callboard made it, and for one left over after a close, why it
  is still there (close's own `worktreeVerdict`, judged now); the running
  sessions; the bridge version; a warning when the developer's primary
  checkout has uncommitted or untracked paths, which agents must not
  touch; and the repository's open pull requests in two sections, with
  one CI state each: *yours* (`gh pr list --author @me`) and *to review*
  (the searches `review-requested:@me` and `reviewed-by:@me`, each with
  `-author:@me`, merged so each pull request shows once). No others are
  fetched: on a busy repository they would bury the developer's own.
  Each section shows at most 50, says when GitHub has more and links the
  search that lists them, and keeps its own cache, loading state, and
  error. Without `gh` or a GitHub remote, one line says why there are
  none. The console never writes to GitHub. `Enter` zooms to the repository's tasks, then to
  sessions as in workstreams. Quiet repositories fold; `n` starts a new
  task and `/` searches ("Adding tasks" above).
- *Console health* (`:health`): the console itself, from `GET
  /api/health`, read every 2 s while the view is open. One pane for the
  server: since when it runs, which Callboard (its commit, and the hash
  of its page), whether this page came from it, the pages connected, and
  the board's last build. One for the actions the developer did there,
  newest first, each with when the console received it, when its command
  started and ended, how it ended, and what it waited on. One for the
  requests in flight and the slow ones, and the times the event loop was
  held up a second or more, with the requests that ran then. One for the
  watcher's last pass and the tick lock's holder. The record is in memory
  only, the last 300 of each kind (`src/consolelog.ts`); the event stream
  pushes each change to an action, so the view and the dialog that sent
  it hear at once. When the event stream's `hello` names another
  Callboard than the one that served the page (the console restarted
  with a new one), a banner says to reload and the tab shows ⚠.

The template a task shows is the one its last `plan` event names, or its
shape (pair, solo) when no event names one.

A converged or finished task shows `✓`, dimmed. A solo task whose worker
reported a no-go shows `⊘` in red instead, and so do its `[no-go]`
attention item and the report's row in its thread. `a` on either offers
`:ack`, as for a finished task.

**Keys and commands.** Normal mode: `h`/`l`, left and right arrows, or
`1`–`9` move focus to the previous, next, or numbered pane; `j`/`k` and
the up and down arrows move to the pane below or above; `Enter` zooms in,
`-`, Backspace, or Esc zooms out, `o` shows only the focused pane, `=` makes
every pane the same size, `zo`/`zc`/`za`/`zR`/`zM` fold workstreams, `a`
runs the focused pane's action, `i` types into a session, `?` shows help.
Uppercase `T` cycles through the themes.
Esc closes one layer per press, the top one first: a text box, then a
dialog, then the search, the command line, or help, then a zoom level; at
the top level it does nothing. In attention, which has one level, Esc
leaves `o` or a conversation as `-` does, but where there is neither it
stays quiet instead of saying so.
Command mode (`:`): `:1` to `:7`, `:health`, `:streams` (`:ws`), `:attention`
(`:att`), `:delegated` (`:del`), `:repos` (`:r`), `:ideas` (`:ideas all`), `:queue`, `:agents`
(`:ag`; `:agents all`), `:sort` and `:usage` (in agents) and `:filter` (in agents and ideas), `:e <workstream|task|repository|#198|Q306>` with Tab completion, `:only`,
`:layout auto|columns|rows|grid`, `:fold` and `:unfold` (a name, `all`,
or the focused workstream), `:theme`, `:help`, and the developer actions below.

For PR and open question lookup, including name collisions, see
[Attention, step 1](guide/attention.md#steps).
In Workstreams the breakdown sums to open tasks. Running includes those
waiting on you. Parked, converged, finished and no-go have separate
counts while open. Closed is separate.
An unknown command gets a vim-style `E492`. The statusline shows NORMAL,
INSERT, or COMMAND, the level, the focused pane, the layout in use (for
example `grid 3×2` or `columns 3`), and counts of decisions,
items, idle turns, typed holds, and live sessions. It also shows available
memory, swap, pressure, and Callboard's share, red when a launch would
wait, and a warning with the command to start the watcher when the
watcher has stopped.

**Choosing a theme.** In Insert mode, keystrokes go into the session's
text box. If the statusline shows INSERT, press Esc once to return to
Normal mode. Esc leaves the text box without releasing the session.

Type `:theme` and press Enter to see the current theme and all three
names on the command line. With or without a theme name, Enter runs
`:theme` and returns you to Normal mode, with the answer still showing.
In Normal mode, uppercase `T` cycles from `dark` (the default) to
`solarized-light`, then `solarized-dark`, then back to `dark`.

Try `:theme solarized-light` and press Enter. Tab completes theme names.
Press `T` for Solarized Dark and `T` again for `dark`. To return directly
to `dark` from any theme, type `:theme dark` and press Enter.

Both `:theme` with a name and `T` save your choice in this browser's
`localStorage` under `callboard.theme`, separate from the layout settings
in `callboard.view`. On reload, the console applies the saved theme
before the first paint. If the saved value is missing or unrecognized,
the console starts in `dark`. If the browser blocks storage, the console
gives no warning and the change lasts only until you reload the page.

The browser keeps a separate choice for each console address (scheme,
host, and port). Another browser or machine, or a console on another
port, uses its own saved theme or starts in `dark`. Another open tab
of the same console keeps its current theme until you reload it. On
reload, it shows the last theme saved in any tab at that address.

**Developer actions run the CLI.** `:answer`, `:answered`, `:verdict`,
`:cap`, `:ack`, `:take` (`delegated take`), `:release`, `:delivery on|off`, `:close`,
`:start <task>` and `:start <task> --role <role> --force` (to start a
launch that waits for memory), `:title`, `:name`, and `:brief` (`task title`,
`task name`, `task brief`), and the new-task form's `initiative add`, `task add`,
`plan`, and `task discard` each run the `callboard` command of the same
name as a child process, so they share
its code, its checks, and its messages. `a` on an attention item puts the
matching command on the command line, for example `:answer Q3 ` for a
decision or `:release <participant>` for a typed hold; Enter runs it.
`:delivery` and `:close` ask for `y` first. Agents' signals (`submit`,
`ask`, `done`, `derive`) are not actions. A question is the exception to
`a`: it opens the answer dialog (below). A `[finished]` or `[no-go]` item
is the other: it opens the report dialog (see *Reading it* under solo
tasks). Both dialogs show, under a heading that names the task by ID and
name, the exact command to attach to the session the item is about (the
asker's, or the worker's) with a button that copies it, for when an answer
in the dialog is not enough. When that session is not running, the line
says what happened to it instead (gone or exited since the watcher's
last pass; its name now carries another launch; not started; ended, with
`callboard retry <participant>` while the task is open; an external
session; a session Callboard does not know), never a dead command. The
board computes it (`attachOf` in `src/board.ts`), asking the runtime
whether the session is there, alive, and on the participant's latest
launch rather than trusting the stored status, and the open dialog
updates the line on each board without touching its drafts.

**Pane geometry (requested by Yao on 2026-11-29).** Columns side by side
fail at both ends: a dozen attention items make slivers that wrap a
session's screen into fragments, and one or two panes on a wide screen
make lines too long to read. The rule, in `src/core/layout.ts`: a column
is comfortable between `minCol` (60) and `maxCol` (120) characters wide,
and a row is useful at `minRow` (16) lines or more. The console takes the
fewest rows whose columns stay at or above their minimum and whose rows
stay at or above 16 lines. When no arrangement fits, rows get 16 lines
each and the pane area scrolls down, keeping the focused pane in view;
the scrollbar's width comes off the panes first. No column is narrower
than its minimum unless the window is, and none wider than its maximum:
the panes narrow and centre instead. A short last row shares the full
width. A session mirror asks for its terminal's width plus the pane's
padding (Callboard starts tmux at 200 columns, and `/api/screen` reports
the pane's width as it is now), capped at the window, so it wraps as
little as the room allows; a PR body asks for 100. On a 1440×900 laptop
(181 by 40 characters) three panes sit side by side, six form a 3×2
grid, thirteen form a scrolling 2×7 grid, and one pane is 120 wide.

- *One function for both boards.* `layoutPanes` takes the room in
  characters and lines, each pane's kind (`session`, `thread`, `item`,
  `repo`, `stream`, `task`) and width range, the focus, `only`, the rule,
  and whether sizes are equal. It returns each pane's cell (column track,
  row, span), the tracks, the width when it differs from the room, the
  row height when the area scrolls, and a label. It is pure, with no DOM,
  so the planned tmux-pane board can use it. The page cannot import a
  TypeScript module, so the console puts the function's own source into
  the page (`Function.prototype.toString` gives the code Node runs, with
  the types stripped). The function therefore refers to nothing outside
  itself; a unit test runs its source alone in a VM.
- *Rendering.* The pane area is a CSS grid. The page measures its font's
  character width and line height and sets the tracks, the rows, and the
  width from the layout. It recomputes 150 ms after a resize, when the
  pane count changes, and when a mirrored terminal changes width.
  Redraws keep the selection, scroll, and focus behavior from #12: pane
  scroll positions are restored only after every pane is placed, and the
  pane area keeps its own scroll position.
- *Rules and sizes.* `:layout auto` is the default. `columns` puts every
  pane side by side across the full width, and scrolls sideways rather
  than go under 60 characters; in attention it makes a row of columns for
  each section, and those rows keep the minimum height, scrolling down
  (and sideways too) when they do not fit; `rows` stacks them; `grid` is auto with
  no more panes in a row than the square root of their count. `=` makes
  every pane the same size, ignoring session and document widths, and
  `=` again gives them back. The choice is per viewer, kept in the
  browser's `localStorage` (`callboard.view`) when it allows and for the
  page otherwise.

**Quiet workstreams fold (requested by Yao on 2026-11-29).** In the list
of workstreams, an initiative with no open task and no attention item is
quiet, and folds into one pane at the end, `N quiet workstreams`, which
lists each one's name, its last activity (the latest time it or a task
of it was created, or a task closed), and its count of closed tasks. The
fold is one pane to the layout, so quiet initiatives push no active one
into scrolling. `zo` on the fold shows its workstreams as panes, `zc` on
one folds it again, `za` toggles, `zR` opens all, and `zM` closes all;
`:unfold` and `:fold` do the same from the command line. Only a quiet
workstream folds. One that gets an open task or an attention item is no
longer quiet and shows by itself, and it folds again the next time it is
quiet. The board marks each stream `quiet` and carries `closed`, `last`,
and `lastAgo`, so the tmux board can fold the same way. The workstreams
opened are kept per viewer with the layout.

**Session panes.** A pane for a session Callboard launched mirrors its
tmux screen, captured with the adapter's `inspect`, refreshed every 1.5 s
while the pane is visible, and only while the session is still the one
Callboard launched (tag and launch ID). It shows the `tmux attach`
command for the real terminal. An external session shows that it is
external, with no mirror. `i` focuses an input box: Enter sends, Esc
leaves. The text goes in through the adapter's bracketed paste, exactly
as Callboard delivers a prompt. It carries no Callboard nonce, so the
harness's prompt hook reports it as typed and the next pass engages the
typed-prompt hold; the pane then shows the hold and a **release** button,
which runs `callboard release`. The console refuses text that the hook
would not judge typed (one carrying a Callboard nonce, or a harness's own
notification), since it would not hold.

**Questions that carry a PR body (requested by Yao on 2026-11-29).** A
converged task's author asks for the PR body's approval with
`callboard ask --task T --kind pr-body --title "<title>" --file <path> "<question>"`. The
`ask` command reads the file when it runs and sends its text through the
spool, so the developer reviews the body as it was when asked; later
edits to the file reach nobody. When Callboard ingests the question it
stores the text as version 1 of the question's document, in a
`documents` row and in a read-only file,
`<home>/documents/Q<n>/v1-agent.md`, which the author can read. A plain
`ask` has no kind and works as before. The kind is the only one so far;
`ask` refuses another, a kind without a file, a file without a kind, an
empty file, and one over 64 KiB.

- *The pane.* The attention pane of a PR-body question shows the
  question's first line, the task, the stored copy's path as a small
  detail, and the body rendered as Markdown: headings, lists, task
  lists, code, tables, quotes, and links that open in a new tab. The
  parser is `parseMarkdown` in `src/core/markdown.ts`, with no
  dependency; the console puts its source into the page, as it does
  `layoutPanes`, and `MD.render` in `src/console.html` draws its tree.
  The terminal's `report show` reads Markdown with the same parser. The
  renderer builds every element itself and puts document text in text nodes; it
  never parses the document as HTML. A link is one only when its target
  is http(s) or mailto; any other target is shown beside its label as
  text. Every search in it is bounded, so no input makes it rescan the
  text. A page test feeds it hostile Markdown. The pane is wider than
  its neighbours, so the body stays readable beside many items.
- *The dialog.* `a` on any question opens a dialog. For a PR body it
  holds the stored copy in an editor, and a separate comment box. The
  editor has four views, one at a time, each with a button pressed while
  it shows, and opens on the preview, with the focus on it, so the
  dialog's keys work at once: *edit* (`i`), the text box; *preview* (`p`), the text as
  edited, unsaved edits included, rendered with the pane's Markdown
  renderer; *diff* (`d`), the code change the body describes; and
  *edits* (`e`), the developer's edits against the copy, offered once
  there are some. Pressing a view's key again, or `i`, goes back to the
  text box with its text, cursor, and draft as they were. The diff is
  the task's change from the merge base of the commit with its base
  branch (the local branch or origin's, whichever the commit joined
  last) to the commit recorded on the question (`questions.commit_sha`).
  Callboard records the converged commit when the author asks and updates
  it when a waiting question reopens. If the question has no recorded
  commit, the view uses the task’s latest converged commit and says so.
  The console reads it on first use from `GET /api/diff?question=N`, which runs
  read-only `git diff` in the task's repository (its worktrees share the
  commits), never takes the tick lock, and refuses another workspace's
  question as one that does not exist. The view names the commit, the
  round that converged on it, and the base; lists the files with lines
  added and removed; and shows each file's diff under its header, in a
  section that collapses. Each file's diff is found by its path, so a
  file whose type changed (one that became a symlink) shows as its
  deletion and its addition. Lockfiles and files that look generated
  (`src/core/codediff.ts`) start collapsed. Past 1,500 lines of one file,
  4,000 in all, or 4 MiB of output, the diff is cut off with a note
  naming the `git diff` command that shows all of it. A commit no longer
  in the repository, a missing base branch, or a task whose review has
  not converged is said in place of the diff. **Approve** answers `open it`; when the body changed, the answer
  also names the developer's version (saved as version 2,
  `v2-developer.md`, marked as the developer's) and summarizes the diff
  in lines removed and added, and the author is told to use that file
  exactly. A comment written beside an approval goes with it as a note.
  **Send comment** answers with the comment, so the author revises and
  asks again; an edited body goes with it and is saved the same way. A
  plain question gets the comment box only, with **Send answer**, which
  replaces `:answer` for long answers. Keys typed in a box are the
  text's; Esc leaves the box, and Esc again or Cancel closes the dialog.
  Closing keeps both drafts, per question, in `localStorage` when the
  browser allows it and in the page otherwise.
- *One answer path.* The dialog runs `callboard answer` through the
  console's action list, as `:answer` does:
  `answer Q<n> --approve [--comment TEXT] [--body -]` or
  `answer Q<n> --comment TEXT [--body -]`, the edited body on stdin. The
  CLI composes the answer text (`src/core/document.ts`) and saves the
  version in the same transaction that records the answer. `answer` is in
  the developer's lane (Agent lanes, above), with all its flags, so a
  session Callboard launched cannot approve or comment.
- *While it goes.* The page names each action, and the console logs it
  by that id and tells the page of each change. Until it ends, the dialog
  says what it waits on, with the seconds so far: sending, until the
  console says it has it (after a few seconds, that it may be busy or the
  browser may be holding the request); queued behind an action sent
  before on the same question (the console runs one action per item at a
  time); waiting for the tick lock, naming its holder; running. Cancel
  then cancels it: the console drops a queued action, stops a running
  command, and refuses an id it has not received yet if it comes later.
  The console stops a command that has run 5 minutes. The dialog closes
  when the console confirms success, unless you wrote more after sending.
  If the reply is lost, the board must show the exact answer sent before
  the page can confirm success
  from the timeline alone. The dialog stays open for text still to copy
  or an uncertain match. A failure or timeout explains how to try again.
- *Nothing written is lost without a word.* A send goes to the console
  even when the page cannot redraw itself; the status line then says to
  reload. Esc while an answer goes closes the dialog, and the page still
  follows the answer: the question's pane says it is on its way, `a`
  opens the same dialog again, and a failure stays on the pane until the
  developer sends again. A comment or answer kept as a draft shows on its
  question's pane as not sent, also after a reload. When a PR body is
  asked again while its dialog is open, the dialog names the question
  that replaced it, keeps the draft, and opens the new one with the
  comment in it (a comment left on a withdrawn PR-body question moves to
  the one that replaced it; edits to the old body do not). A comment
  typed while the advisor checks an edited body stays in the dialog when
  the approval goes. The text boxes are read only while an answer goes.
  A question's row in the task's timeline carries the answer recorded, so
  after a lost reply the page counts its own as recorded only when the
  two match; the recorded one may be an approval the advisor had checked,
  an earlier try, or an answer from elsewhere. An answer with an edited
  body is never a sure match, since the recorded text names the body's
  file and not what it holds. What was not recorded, or cannot be told,
  stays in the dialog, or, with the dialog closed and the question gone,
  in an attention pane of its own until the developer has opened it and
  closed it again.
- *The conversation afterwards.* Once the dialog submits, the question's
  pane becomes the asker's session pane: the screen mirror and the input
  box, as in the workstreams view, and `a` focuses the input. It keeps
  the question's place after the item resolves. Typing there holds the
  session as typing anywhere does, and the pane says how to release it.
  On each board update, the pane closes by itself once the question's
  item is gone and the session holds nothing the developer typed
  (released, or never typed into), unless the developer is typing to it:
  its input has focus or holds a draft. A message sent from the pane
  keeps it until the board shows the hold that message makes, and then
  until the release; each message waits for its own hold. Closing it
  this way keeps focus on the pane the developer was on; when that pane
  is gone, focus goes to the first pane after it that is still shown, or
  the list's top. The status line says "Q7 answered and released: back
  to attention". The developer closes it by hand at any time with `-` or
  Backspace (Esc first, from the input box); it also goes when the
  developer leaves the attention view, or when the task's stage changes
  from what it was once the answer was recorded, held or not. Closing it
  by hand focuses the item that followed it, or the last one. In the
  attention view, which has one level, `-` first turns off `o`; on any
  other pane it says there is nothing to zoom out of. In the grid the
  conversation is a session pane: it asks for its terminal's width and
  may take a row of its own, and the other items stay in the grid below
  it, reached with `j` and `k` or by scrolling.
- *The author's side.* The author's briefing says only that the steps
  to an open PR arrive as prompts after convergence (see After
  convergence); the convergence prompt says how to ask, so no
  instruction is given twice. The answer prompt for a PR-body
  question names Callboard's copy of the body the developer answered
  about: their version when they edited it, otherwise version 1. The
  author's own file may have changed since it asked. On approval,
  Callboard publishes the approved title and that copy of the body.
  On a request for changes, the author revises from that copy and asks
  again. Before asking, the author runs
  `callboard private-check --task T --file <path>` on the draft and checks
  that the body, diff and commit messages name no workspace the work is for.
  Callboard checks the branch before it pushes. `private-check`
  covers every name the developer marked private (`privacy.names`);
  beyond it, the author looks only for names it saw in its brief, task, or
  thread. The prompt says it cannot list workspaces and needs no list:
  `callboard workspace list` is the developer's, and an author that tried it
  raised a `[signal-rejected]` item each time (callboard.41). The prompts say "workspace", not "customer": the
  lanes test checks that no prompt to one workspace's sessions contains the
  other workspace's name, and its other workspace is named `customer`.
- *The editor is reusable.* `Editor(o)` in `src/console.html` is a
  multi-line text box with optional views besides it (its edits against
  an original, a Markdown preview, and views a dialog adds) and a small
  API (`value`, `set`, `focus`, `focusView`, `changed`, `view`, `show`, `toggle`). A
  queued task's brief dialog shows its edits view with `e`, as the
  approval dialog does. Every dialog that opens a draft document (the PR
  body, a queued task's brief, an idea's brief in its edit form, and the
  new-task form's brief when it starts from one) opens it rendered
  (`opens: 'preview'`) and `i` edits it; with no text yet, it opens on
  the text box. A draft kept from an earlier opening opens rendered too,
  with its edits, and a note that they are unsaved (`kept`). Reply boxes
  (an answer, a comment) open on the text box: they are for writing. Starting tasks
  from the console (callboard.21) and the change brief's PR pane
  (callboard.25) are to use it.

**Live updates.** The page receives the board over Server-Sent Events. The
console rebuilds it when SQLite's `data_version` shows another connection
committed (a tick, a CLI command), after an action, and every 10 s for
ages and idle turns, and pushes it only when it changed. Pull requests are
fetched in the background and kept for 60 s.

**No request waits on a build (callboard.100).** A board build runs `git`,
`tmux`, and `gh` synchronously, in code the watcher's pass shares, and took
10 to 21 s on a busy machine; on the thread that serves requests it froze
the page, the usage pane, and actions, and left finished `gh` children
unreaped. The console now builds the board in a `worker_threads` worker
(`src/consoleworker.ts`) with a read-only connection of its own, running
`buildBoard` unchanged, and serves everything else from the last board the
worker sent. One build runs at a time: a change while one runs is covered
by one more build after it, never a queue of them. That build starts after
a pause as long as the last one took, at most 5 s, unless a request or a
page's own action waits for it (`src/core/boardage.ts`). Pull requests are still
fetched on the main thread: a build gets a copy of their cache and names
the sections it found missing or stale. The page gets a `state` event
beside the board; once the board shown is over 30 s old, after a build
failed, or after the worker stopped, a notice in the workspace bar says
how old the board is and why, until a fresh board comes. A build that is
only slow says nothing. A worker that keeps stopping is started again
after 1 s, then 2 s, and so on up to a minute. The usage pane's pivot runs
in a second worker, so it waits on no build; a read that takes over 20 s
answers with an error, and its worker is replaced. `GET /api/board`, for
scripts and tests, answers with a board that covers every change the
console had seen when the request came, joining the build that runs if it
covers them. A board 10 s old answers no request, since a board shows
more than the database (`git`, `tmux`, `gh`, ages): the request waits for
the next build, as a page's board would be rebuilt by then. If the build
that covers the request fails, or none finishes within 15 s, it answers
503 and says why, rather than with an older board.

**Never the tick lock.** The console reads through its own database
connection and writes nothing itself. It runs beside a watcher, or inside
one, and takes no lock of its own. A `:close` behaves exactly as
`callboard close` typed in a terminal, including its brief look at hook
events, which it takes between the watcher's passes.

**One URL across restarts (requested by Yao on 2026-11-29).** Each start
used to make a new token, so after a restart an open page's event stream
was refused and the page kept showing its last board: the developer saw a
`[ready]` item that had already cleared. The token now lives in
`<home>/console.json` (mode 0600), with the port each console served on,
keyed by `--workspace`. A restarted console takes the same token and, when
it is free, the same port, so an open page reconnects by itself.
`callboard console --new-token` (and `watch --console --new-token`)
replaces the token. While the page can't reach the console, or the
console refuses its token, a notice in the workspace bar says
"connection lost" and, opened (a click, `!`, or `:notice`), whether it
will reconnect by itself or the URL changed, and points to the URL
`callboard console` printed; the board is dimmed until the stream is
back.

**Security.** The server binds to `127.0.0.1` only. A random token,
kept across restarts as above and printed in the URL, must be carried by
every request, including the page and the event stream. The `Host` header must name the
server, which stops a DNS-rebinding page. A state-changing request must be
JSON and must not carry a foreign `Origin`: any page the developer visits
can send requests to localhost, and the token and the Origin check are
what stop it. The page sets a Content-Security-Policy that runs only its
own script (by nonce) and connects only to itself. Agent, thread, and
screen text goes into the page as text nodes, never as markup. With
`--workspace`, the board, the screen mirror, and every action are limited to
that workspace's initiatives, and a request for another workspace's task looks
the same as one for a task that does not exist.

## Agents (callboard.22, requested by Yao on 2026-11-29)

The console's agents view (`:3`, `:agents`) and `callboard agents
[--workspace W] [--all] [--task T] [--state S] [--profile P] [--sort
task|state|profile|context|age]` show what each session Callboard launched
is using, and each profile's quota. The data comes from `src/agents.ts`;
the page and the CLI only render it.

**One row per session.** Its type (harness, model, reasoning effort, and
profile, such as `~/.claude`); its name (agent, task, and role); its state
and for how long: running/working, running/idle, idle and waiting on
background work, waiting for permission, at a dialog, typed into (yours
until you release it), starting, exited, or failed; the tokens in its
context against the model's window, as a number and a bar; the tokens used
so far in the session; when it was launched and last active; and its
memory (the resident memory of its process tree, as `callboard resources`
measures it). Ended, exited, and failed sessions are left out unless asked
for (`--all`, `:agents all`). An ended session whose logs were deleted
(see "Session logs" below) says so, with when and their size: its tokens
are still counted from what was read before. Rows sort by task, state (waiting for you
first), profile, context (fullest first), or age, and filter by task,
state, or profile.

**Follow a named advisor.** Suppose you know the session name
`claude-advisor`. Open Agents with `:3` or `:agents` and press `1` to
focus **sessions**. In the first column, look for the session name at the
end of the dim second line. If several workspaces have a `claude-advisor`,
use the first line to tell them apart. For example, in
`advisor-acme advisor · demo.1`, `advisor-acme` is the task ID of workspace
`acme`'s advisor. The task it serves is `demo.1`. A second advisor
for that workspace is named `claude-advisor-2` on task `advisor-acme-2`.
A row labeled `advisor · standby` has its notes loaded and no assigned case.

Use `j` or Down for the next row and `k` or Up for the previous one.
Past the last or first row, these keys move focus to the pane below or
above if there is one. Press Enter to open the picked row. A click also
picks and opens a row. Hovering over it shows its destination.

```text
1  sessions
2  advisor or memory-maker pane     while open
   usage (or skill coverage)
   profile panes                    one per profile shown
   writer · <workspace>                one per workspace with a writer
```

*Agents panes in focus order. Use `h` and `l` for the previous and next
panes, or press a pane's number to focus it. Opening an advisor or
memory-maker pane inserts it second. Closing it moves each later pane
one place earlier.*

**Read the advisor's pane.** Opening the serving advisor's row focuses
`claude-advisor · advisor · acme` beside **sessions**. The **serves**
field identifies its case, and **since** tells you how long it has had
that assignment. Read **state** (the session's state now) alongside
**doing** (its work on the case). For example, **doing** can say the
advisor is writing a briefing or answering a question. When **doing** reads
`idle, serving the briefing on demo.1: it keeps the case for your questions about it`,
the advisor has finished its work on that briefing and is waiting for
follow-up questions.

To attach in a terminal, copy the tmux command under **attach** and run
it. If no command is available, the field reads `no session to attach to`.
Watching does not hold the session. Sending a prompt from that terminal
holds it until you release it. To leave the session running, detach with
tmux's prefix key, then `d` (by default Ctrl-b, then `d`). If **doing**
reports that you typed into the session, it shows when and gives a
complete release command, such as `callboard release advisor-acme.advisor`.
Run the command as shown in a terminal to hand the session back.

- **Read the open task with the advisor.** From the advisor's pane,
  press `b`. The reading dialog shows the briefing, or the task brief
  before a briefing is written, with a box beside it for your question.
  The question goes to the advisor that serves the case.
- **Follow the open task in Workstreams.** From the same pane, press
  `a` or click the task link under **serves** to open its sessions and
  thread. Press `b` from any of the task's panes to read it with the
  advisor. Use `:3` to return to Agents.
- **Return to the session list.** Press Esc from the advisor's pane to
  close it and focus **sessions**.

These task actions require an open task under **serves**. A closed task
appears as text, for example `demo.1 (closed)`. A case can also be an
item such as `idea:I2`. To read that idea with the advisor, open Ideas
(`:5`), move to `I2` with `j` and `k`, and press `b`. Your question goes
to the advisor that serves `idea:I2`. For an item without an open task,
`a` in the advisor's pane gives the command for the workspace's advisor pool.

**Standby and ended advisors.** A standby advisor's pane shows
**standby** and **since**. If you typed into that session, **typed**
shows when and gives the complete `callboard release` command. Run it
as shown to put the advisor back on standby. To include ended sessions in the list, use
`:agents all`. Opening an ended advisor's row points you to
`callboard advisor status --workspace <workspace>` for its pool.

**Memory-maker.** Look for `<harness>-memory-maker` on task
`advisor-<workspace>-memory`. Its row opens a pane titled
`<harness>-memory-maker · memory-maker · <workspace>`. It shows the
changes the workspace's advisors have proposed and are waiting for it to
review, plus up to five latest changes and the total change count. Press
`a` or click **memory** to open that workspace's advisor memory in a
dialog with its notes, changes, and the proposals behind each change.
Copy the **attach** command into a terminal when available. Esc from the
memory-maker's pane closes it and returns focus to **sessions**.

**Writer and ordinary tasks.** The writer's row focuses the existing
[writer pane for its workspace](#the-writer-callboard66). Press `1` there to
return to **sessions**. An ordinary task's session row opens its task
directly in Workstreams if open, or reports that the task is closed.
The [journal entry](journal/2026-12-03-agents-session-navigation.md#evidence)
cites the source of each key and destination.

The model and effort are the ones in effect: what the session's own log
last reported (Claude Code writes the effort on each assistant message, and
Codex's `turn_context` carries model and effort), then the launch's
`--model`, then the profile's settings (`settings.json` `model` and
`effortLevel`; `config.toml` `model` and `model_reasoning_effort`), and
"default" when nothing states one. Callboard passes no effort at launch
today.

**Where the counts come from.** Only from sessions Callboard launched, and
only counts, never prompt or response text:

- Claude Code (and the fake harness, which writes the same shape): the
  transcript a hook named (`transcript_path`), checked to be under the
  session's profile. The tokens in context are the latest assistant
  message's input, cache read, and cache creation tokens. A message written
  once per content block counts once, as does one in both a session's and
  its subagent's transcript; a subagent's messages count toward tokens
  used, not toward context.
- Codex: the rollout under `CODEX_HOME/sessions` for the session's thread.
  Its latest `token_count` gives the tokens in context
  (`last_token_usage`), the window (`model_context_window`), and the
  cumulative total.

The watcher reads them: each pass reads what was appended to each file
since the offset it last reached, at most every 30 s per file, and keeps
the latest reading in `session_usage` and each response's tokens in
`usage_calls` (see Usage and estimated cost), from which the tokens used
and a window's share are added up. A long transcript is therefore
read once, as it grows, and the console and the CLI read only the table.
State comes from the hooks, as everywhere else, so it is live in the
console; the counts are at most 30 s behind while the watcher runs.

**One pane per profile.** Each profile bound to a workspace in view, and each
profile a recent session ran under, shows the quota windows its provider
reports: for each, percent used, when it resets, and any model-specific
limit; and Callboard's share, the tokens its sessions on that profile used
in that window, overall and by task.

- Codex reports its limits in the rollout (`rate_limits` on `token_count`:
  primary and secondary windows, each with percent used, length, and reset
  time; a model-specific limit has its own `limit_id` and name). The pane
  shows the latest report for each limit, from Callboard's sessions and
  from the end of the profile's newest rollout: only its rate-limit
  records, which hold the same account's limits.
- Claude Code reports the account's limits to the status line command:
  `rate_limits.five_hour` and `seven_day`, each with percent used and reset
  time, for a subscription, after the first reply (documented in Claude
  Code 2.1.332's status line schema). Callboard launches each Claude
  session with its own status line command, `callboard statusline --launch
  N`, which keeps those figures, the context window's size, and the effort
  level in `<home>/status/L<N>.json`, then runs the profile's own status
  line command (from its `settings.json`) with the same input and prints
  what it prints, so the screen shows what it did before. Callboard calls
  no undocumented endpoint and never reads a credentials file.
- Where the provider has reported nothing (Claude Code under an API key,
  or before a reply), the pane says "measured by Callboard, not the
  provider's quota" and shows only Callboard's own count over the last 5
  hours and the last 7 days. A window whose reset time has passed since the
  report is marked out of date.

**Accounts stay separate.** Rows and panes come from the database scoped
like every view: a console started with `--workspace iop` lists iop's
sessions and iop's profiles only, and an agent running `callboard agents`
sees its own workspace (the command is in the read lane). Reading is limited
to the files of sessions Callboard launched under each profile, plus the
end of a Codex profile's newest rollout for its rate-limit records.

**Usage and estimated cost** (callboard.47, decided by Yao on 2026-11-30
as idea I6; a pivot since callboard.52). `callboard usage` and the agents
view's usage pane show what the sessions used, roughly cost, or how
consistently they invoked each skill, as a pivot: rows nested by any
number of dimensions with subtotals (`--rows`, or `--by`), one dimension
across with a total column (`--cols`), filters on any dimension
(`--where D=V[,V…]`, one dimension per flag), a measure (`--measure
cost|tokens|calls|coverage`, cost by default), `--top N` per level with
the rest folded into "other", and `--since`, `--until`, `--workspace`
(lanes as every read), `--json`. The dimensions are task, initiative,
workspace, role, agent, profile, harness, model, template, phase, subagent,
turn, prompt, round, skill, day, week, and class (the token class: input,
cache-read, cache-write-5m, cache-write-1h, output, reasoning). Rows sort
by the measure, largest first; days, weeks, phases, rounds, and classes
keep their own order. `callboard usage export --csv|--json` gives the
rows under it, one per call and token class with every attribute and its
estimated cost, or one per turn (`--turns`) with its skills; no text. On
the console, `:usage rows=… cols=… measure=… D=V top=… since=…` chooses
(Tab completes settings, dimensions, and the slice's values), Enter zooms
into the pane, where j/k/h/l move a cursor over the cells, Enter drills
into one (its row's and column's values become one filter step), and Esc
or `-` backs out the last step; it reads `GET /api/usage`. The rules
(classes, prices, phases, turns, the pivot) are in `src/core/usage.ts`,
the queries in `src/usage.ts`.

- *Calls.* While it reads a transcript or rollout, the watcher also keeps
  each model response in `usage_calls`: its tokens by class, its model,
  and when. Claude's classes are input, cache read, cache write (5-minute
  and 1-hour, as `usage.cache_creation` splits them; with no split, 1-hour
  for a session's own response and 5-minute for a subagent's) and output.
  Codex's come from the cumulative `token_count` and the turn's model:
  input, cached input, cache write, output, and reasoning (cached input
  and cache writes are part of Codex's `input_tokens`, reasoning part of
  its `output_tokens`, so each is taken out of the class holding it). A
  response is keyed by its message ID (else its request ID), so one
  written to several lines or files counts once, each count at the largest
  value any line gave, and belongs to the file with its earliest line (a
  session's own response wins a tie). A Codex call is keyed by its place
  among the rollout's counts with new tokens, so a resumed thread whose
  count starts again makes new calls, and a reread makes the same ones.
  The agents view's tokens used and the quota panes' shares are added up
  from the same calls, so every view counts a response once. A reading kept before calls were
  kept is read again from the start, and launches older than a week are
  read once, five a pass.
- *Subagents.* Beside each Claude transcript `<dir>/<id>.jsonl`, the
  watcher reads `<dir>/<id>/subagents/agent-*.jsonl` (Claude Code 2.1.332's
  layout, checked on this machine), attributes its calls to the launch,
  and keeps the type and description from `agent-*.meta.json`
  (`usage_subagents`). Codex's own subagent rollouts (its auto-review)
  write no token counts, so they cannot be counted.
- *Cost.* A price per model and token class, in dollars per million
  tokens: the published list prices for the models in use, dated, built in
  (`DEFAULT_PRICES`), and the developer's own on top (`callboard config set
  price <model> input=… cache-read=… …`, `config unset price`, listed by
  `config show`). A model's entry also covers its IDs with a date or
  version after it. A class or model with no price shows its tokens and
  "no price", and is left out of the cost. Every cost is labeled an
  estimate. A model never takes a related model's price: prices within a
  family differ. The first time sessions use a model that no entry
  covers, a `[price]` attention item names it, a profile it was seen on,
  the provider's pricing page, and the command that sets a price. The
  watcher keeps each workspace's models in `usage_models` as it reads
  calls (once from the calls already kept, after an upgrade), and the item
  is derived from that table and the prices on each read, so any price
  clears it. There is one item per model; a workspace's view has only the
  models its own sessions used. `callboard price dismiss <model>` quiets
  one in every workspace (`price_dismissals`).
- *Phases.* Each submission before follow-up starts a numbered review,
  including time answering findings. Signed rounds alone don’t advance
  the number. Follow-up starts at the first convergence after the last
  findings or converged plan. Catch-up submission alone doesn’t end it.
  Plan convergence returns to implementation unless code review has
  already started. Even at an author reply commit, the recorded plan
  request can distinguish that verdict from a code verdict at the same
  commit. See [Usage](guide/usage.md#steps) and
  `callboard@b1e70c9:src/usage.ts:215`.

- *Turns.* A turn is one participant's work from the prompt that
  started it (its launch, or a handoff: first-review, findings,
  re-review, catch-up, answer, journal, pr-body, …) until the next one.
  A handoff's turn starts when its delivery started (`sending_at`): a
  delivery recovered after Callboard stopped is stamped sent only when it
  is recovered, after the session may have worked on it.
  It is labeled with its task, role, the phase when it started, the
  prompt, and its round: the round it wrote, else the one its prompt
  names. The first round, submission, or report in it says what ended it.
  A turn runs to the next prompt rather than to its signal so that every
  call and skill use falls in exactly one turn. Calls and skill uses fall
  in the turn whose span holds their time; a turn with no call and no
  skill did no work (a launch whose first prompt came right after it) and
  is left out of coverage.
- *Skills.* `skill_uses` holds each skill a session was observed to
  invoke: Claude's through the PostToolUse hook (the Skill tool, or a
  skills-mcp tool), Codex's from the MCP calls in its rollout
  (`item_completed` with an `McpToolCall` of a skills server), read by
  the watcher with the token counts. A Codex session that reads a skill's
  `SKILL.md` with a shell command (a `CommandExecution` whose output shows
  the file's front matter and text after it) used it too, kept
  as `read`, and coverage says how many of its hits are only that. A
  listing, or a search that shows less than that, is no read. A skills server's tools named as a
  skill is (kebab-case) count; its catalog and vault tools do not. The
  record's source is the hook event or the call's ID, so nothing counts
  twice. The skill dimension of a call is each skill invoked in its turn,
  so a turn's calls count under each of its skills and the skills add up
  to more than the total, as the output says. Coverage counts turns: of
  the turns in a group, the share that invoked the skill (skill in the
  rows or columns, or one `skill=` filter, which then does not drop the
  turns that skipped it); a total over several skills counts a turn that
  invoked any of them. `--list-missing <skill>` lists the turns in the
  slice that did not invoke it, with task, role, phase, round, prompt,
  when, and what ended it. Coverage has no model, subagent, or class,
  which belong to calls.

**Idle, but waiting on background work.** A session idle while a command
it started still runs is shown as `idle · waiting on background work:
<command>, <how long>` (or `waiting for a test run: …`) in the agents
view, in `status`, and on the console's session panes; on its turn, it is
waiting rather than an idle turn while that work makes progress (see Idle
turns).
Callboard sees the command in the session's process tree, never only on
the screen: the pane's process is the harness, and each command an agent
runs is a direct child of it. A child counts when it is a shell running a
script (`<shell> -c <script>`; Claude Code 2.1.332 wraps every command so,
and the command shown is the one inside its `eval '…'`), or when its
standard input is a terminal or `/dev/null` (a command a harness runs in a
terminal of its own, as Codex does). The harness's MCP servers and helpers
talk to it over a pipe or socket and run no shell script, so they are left
out (checked on this machine with Claude Code 2.1.332 and Codex 0.172), as
are Callboard's own hook and status line commands. The longest-running
command is shown, with how many others run.

Work inside the harness counts the same: a Claude Code subagent run in
the background, a background task or monitor, and a Codex subagent the
session spawned (`subagent: reader_trial, 4m 10s`, `background task: npm
run check`, `monitor: wait for CI`). It need not show in the process tree,
so the watcher reads it from the session's own transcript or rollout, the
files it reads for usage, and from each Codex subagent's rollout under the
session's profile (src/inharness.ts names the record shapes). It ends on
its notification, or, for work the session stopped itself with `TaskStop`,
which Claude Code sends no notification for, on that call's result. A task
the tree also shows counts once. Work with no progress for longer than the
idle-after setting shows how long it has been quiet ("no progress for
45m 00s") and no longer holds back `[stopped]`, so a hung subagent does
not hide a stuck session. Codex runs its notify program at the end of a
subagent's turn too, with the subagent's thread: only the session's own
thread's turn ends count as its turns.

**Progress and the test queue.** On each pass the watcher reads the CPU
time of every command an idle session waits on, its own and that of the
processes under it and the children they waited for (`utime`, `stime`,
`cutime`, `cstime` in `/proc/<pid>/stat`), and keeps it in
`background_cpu` with when it last moved; a command is named by its pid
and start time, so a reused pid is another command, and the row goes
once the command ends or the session is no longer idle. Views only read
the table: the console opens the database read-only. A command with no
CPU time for longer than `idle-after` is stale, like quiet in-harness
work. A poll loop's CPU time is kept but never moves its last progress,
so it is stale after `idle-after` from when the watcher first saw it; a
tree with nothing under its shell, as a loop is between two polls, counts
as polling too, so no sample between polls reads as progress. A command waits for a test run when a process under it holds a
ticket in the test runner's queue (`test/admission.ts`): the `flock` that
holds `callboard-test-wait-<pid>.ticket` names it in its arguments, and
`/proc/locks` names that process as the lock's holder. A command that
only names a ticket (a leftover one, or another run's, as `tail -f` on it
would) waits for no test run and keeps its ordinary label. The
ticket's JSON gives the run's arrival. The runs ahead are counted as the
runner counts them, by the same code (src/testqueue.ts, which
`test/admission.ts` uses): waiters are tickets whose lock is held, runs in
progress are run files whose lock is held and held slot locks of an older
runner that name none of those runs, runs moved to the head of the queue
(`callboard tests first`, below) go first, and the lanes' rules say which
of the other lane's runs count. The runner sees a lock is held
by trying it, under its admission lock, where a run also registers its
ticket. The watcher never tries one: a try could take a new ticket's free
lock just before its runner does, and an older runner's registration
then fails (this runner waits up to 2 s for a lock it has just made). It
reads `/proc/locks` instead, which lists held flocks by device
and inode and takes no lock. The kernel writes the file a page at a time
by position in its list of locks, so a lock freed elsewhere during a
reading can shift a lock held all along out of it. So the watcher reads
it again, up to ten times in all, before it believes that nobody holds a
ticket or run file that is there, and counts a lock held in any reading. A session in a lane runs its
tests in a pid namespace and a `/tmp` of its own, so the queue is read
through that `flock` process's `/proc/<pid>/root`. A background task or
monitor that the harness records and the process tree also shows counts
once, as the command, with the later of its last CPU time and its last
event as its progress.

## Memory and cleanup (decided with Yao)

On 2026-11-29, systemd-oomd killed the developer's Firefox, with the
console open in it. `/tmp` was tmpfs and held 8.7 GB, 3.5 GB of it in
5,339 `cb-e2e-*` directories the end-to-end tests never removed; about
twelve Claude and Codex sessions held 4.3 GB, many idle on converged
tasks; and three test runs overlapped. Callboard now measures memory,
holds launches when it is short, says what uses it, and stops leaking its
own.

**Measuring** (`src/resources.ts`). On Linux, Callboard reads
`MemAvailable`, `SwapTotal`, and `SwapFree` from `/proc/meminfo`; memory
pressure as PSI `some avg10` from `/proc/pressure/memory`; each tmpfs
mount's use with `statfs`; and, for each session it launched, the resident
memory of the tmux pane's process tree from `/proc`. It runs no other
program for memory, and has no dependency. On other platforms, or when a
file cannot be read, a figure is unknown, and an unknown figure never
holds a launch. `CALLBOARD_MEMINFO`, `CALLBOARD_PRESSURE`, and
`CALLBOARD_MOUNTS` point it at other files; the tests use them, and never
consume real memory. Disk use of temp directories comes from `du`, run by
the sweep below.

**Thresholds** are developer preferences, with the task's layers applying
to its launches:

| Key | Default | Layers | A launch waits while |
| --- | --- | --- | --- |
| `resources.min-available` | `4GiB` | any | available memory is below it |
| `resources.max-sessions` | none | any | the task's workspace runs that many Callboard sessions; set globally, it applies to each workspace |
| `resources.max-pressure` | `20%` | any | PSI `some avg10` is above it |
| `resources.reserve` | none | workspace only | (on workspace X) a launch for another workspace would leave less than its threshold plus X's reserve available |
| `resources.cleanup-size` | `500MiB` | any | List each ended session’s recorded temp directory at or above this size, excluding live paths. Apply the same threshold separately to the test directory total. Launches never wait on this setting. |

**Workspaces (decided with Yao).** Memory belongs to the whole machine, so
the gate decides on machine-wide figures (available memory and pressure)
and on the limits of the launching task's own workspace: its session count
against `resources.max-sessions`, and the memory other workspaces reserved.
A launch for workspace C waits while available memory is below C's
`resources.min-available` plus every other workspace's `resources.reserve`;
its reason says "memory reserved for other work" and names no workspace.
A workspace's reserve never holds its own launches. `pref set` refuses
`resources.reserve` on any layer but a workspace's.

Callboard and the developer may see every workspace. What stays separate is
the agents: an agent works only in its own workspace's lane. So the
developer's views (the console, and `resources` or `attention` run from
the developer's shell) show the full breakdown, by workspace and task. A
view the developer narrows with `--workspace W`, and any run from a session
Callboard launched (it carries `CALLBOARD_PARTICIPANT`), is scoped to one
workspace: `resources`, the status bar line, the watcher warning, and the
`[waiting: ...]`, `[memory]`, and `[cleanup]` items show that workspace's
sessions, waits, and leftovers only, and the rest as one figure,
"everything else on this machine": total memory, less available memory,
less the sessions shown. That figure includes processes that are not
Callboard's, and says nothing about whether other workspaces exist. In a
launched session the agent's own workspace always wins: `--workspace` never
moves its view, `resources --workspace` naming another workspace is refused
before any lookup, and a participant this home does not know (a session
pointed at another Callboard home) sees no workspace's detail. A
sweep finding is shown in a scoped view only when Callboard knows it is
that workspace's (the temp files of one of its ended sessions). Scoping
`status`, `attention`'s other items, and the other read
commands for agent sessions is a separate task.

**The gate.** Every launch goes through `launchParticipant`: `start`,
`retry`, a derived task's start, and a launch that was waiting. A tmux check can
defer even a forced start before resource checks, and a pending base
fetch can defer it afterward. Only a launch the gate holds offers force,
and only the gate's waits become `[waiting: ...]` items. When a threshold
of the gate's is not met, the launch is not made. Callboard records it in
`launch_waits` (since when, what asked for it, and why), and the
participant keeps its status. `start` prints `waiting:` with the reason
and the command that starts it anyway. A task with a waiting launch has
started: it is not "planned, not started", and a task queued `--after`
another is not listed as `[ready]` once its launch waits, so the two
items never appear together. The session limit counts participants
that are launching, running, unconfirmed, or ambiguous.

**Shortage and policy.** Each reason the gate gives has a kind
(`WaitReason` in `src/gate.ts`). Memory, another workspace's reserve, and
pressure are a `shortage`: nobody chose it. The session limit is a
`policy`: the developer chose how much runs at once, so a wait on it is
Callboard doing as told. When both hold a launch, both are said. `status`,
`resources`, the console, and attention say each reason in the same words,
worked out afresh rather than read from `launch_waits`, whose text is from
the last try: "session limit: 2nd in line, 12 of 12 sessions
(resources.max-sessions)".

A start without `--force` takes no place that an older launch of its
workspace waits for (`placesTaken` in `src/gate.ts`): when an older one that
could start now would have no place left under its own limit, the start joins
the line, and its outcome names that launch. One that could not start now, as
one of a parked task or one its own initiative's limit holds, keeps no place
from it.

`src/launchwaits.ts` decides what a wait asks, and of whom. There is one
item for a task, labeled with its causes:

| Wait | Item | Whose |
| --- | --- | --- |
| shortage | `[waiting: memory]`, `[waiting: pressure]`, or with `and session limit` when both hold | the delegate that started the task, else the developer |
| session limit only | none; its place in line is in `status`, `resources`, and the console | |
| session limit, and the delegate that started the task may close a finished one | `[waiting: session limit]`, with that close | that delegate |
| session limit, and every session holding a place waits on the developer | `[waiting: you]`, one for the workspace, naming that work | the developer |

A shortage item gives the largest consumers (Callboard's sessions by task,
ended tasks whose sessions are all idle first, and tmpfs) and the commands
that help: close a task that is done, change the threshold on the layer that
set it, or start the task now (`callboard start <task> --force`). A session
that works, is starting, was just prompted, or went quiet within
`stopped-after` may still free its place, so `[waiting: you]` is not
raised while one does. Neither is it raised for a turn that has only gone
quiet: `idle-after` lists that. A session whose next turn is a role's whose
own launch waits for a place does count: neither goes on without the
other, so the item offers to start that role now.

An item is dated from when someone could first act, not from when the
launch began to wait, since a delegate's time to answer
(`delegate-stale`) counts from there. For a shortage that is when it
began: each pass keeps it in `launch_waits.short_since`, and clears it when
no shortage holds the launch, or nobody is told of one: its task is parked,
or it waits for a fetch or tmux. No item is older than its task's last
resume. For the session limit it is when the delegate
could first close the finished task; under `cleanup`, once the task has sat
idle for `idle-after`. The text says since when the launch has waited.

A prompt held because its session's own launch waits is not listed as
`[handoff-blocked]`: it goes once the session starts, and the launch's item
says so when that needs someone.

**Starting by itself.** Each pass calls `startWaiting`, which judges the
oldest waiting launch first and starts it once eligible, rechecking tmux,
resources and fetch. A shortage of the oldest holds every launch behind it,
since the machine is one. A session limit holds only the launches it
counts, those of its own workspace's tasks. It
starts one per pass, and none while another launch is still requested or
started, so the memory a new session takes shows in the next judgement.
The developer's own `start` is judged at once. Without `--force` it
still joins the line if it would take a place an older launch of its
workspace could use. Callboard never stops, closes, or kills anything
to make room. Closing the task drops its waiting launches.

**Reporting.** `callboard resources [--workspace W]` prints available memory
and the total, swap used, pressure, the session count, each tmpfs mount,
Callboard's sessions by workspace and by task with the command that closes
each finished one, workspace reserves, test temp space as the sweep last
measured it, everything else on this machine, waiting launches, and the
watcher's last pass. A scoped run leaves out tmpfs, reserves, test temp
space, and other workspaces, as above. The console's status bar shows a one-line
version. When available memory falls below the global
`resources.min-available` while Callboard sessions run, attention raises
`[memory]`, naming the largest consumers, ended and idle tasks first; each
pass keeps the time it began, so the item stays one item (and one push)
while memory stays short.

**Cleanup on close.** Callboard sets `TMPDIR` for every session it
launches and records, per launch, where the harness keeps that session's
temp files (`launches.temp_dir`). Claude Code keeps them in
`$TMPDIR/claude-<uid>/<worktree slug>/<session id>`, the slug being the
worktree path with every character other than a letter or digit replaced
by `-` (observed with 2.1.332); a closed cache-rs author had left 705 MB
there. Codex keeps its sessions under `CODEX_HOME` as the session's
record, not as temp files, so it records none. When `close` ends a
session, it removes that participant's recorded temp directories, and
only a path of exactly the harness's shape for that session and worktree,
so a wrong record removes nothing else.

**Sweep, report, and let the developer decide.** The developer asked
whether a solo worker should clean up after other sessions. Decided: no.
Callboard does it by rule, because it records what it creates, and an
agent costs memory and is a risk unattended. On ordinary passes Callboard sweeps
at most once every five minutes. Attention lists the following under
`[cleanup]`, each with a command:

- a tmux session named like Callboard's (`cb<tag>-<task>-<role>-L<n>`)
  with no launch in this database: one of this home's, or one of another
  home that works inside a temp directory, as a test run's do. Another
  home's session elsewhere is that home's to track.
  `callboard cleanup session <name>`.
- the temp files of a Callboard session that has ended, at or above
  `resources.cleanup-size`, by the directory its launch recorded here. The sweep skips live paths.
  `callboard cleanup temp <path>`. Temp directories of other programs, and
  of sessions Callboard did not launch, are not listed (callboard.277): one
  may be in use, and the item's command deletes it.
- test temp directories (`cb-e2e-*`, `cb-test-*`, `cb-run-*`), when their combined
  size reaches `resources.cleanup-size` across the system temp directory,
  the configured test temp directory and `/dev/shm` (counting each root once). The report says how
  much of it is in memory.
  `callboard cleanup tests` kills matching home sessions and removes
  directories whose selected timestamps show no touch for an hour.
  An active run can look old. [Check first](guide/waiting.md#only-for-tasks-on-callboard-itself).

Attention also lists a converged or finished task whose sessions have all
been idle longer than `idle-after`. Use `callboard close <task>` when done.

Each sweep replaces the findings in `cleanup_findings`.

**Session logs (callboard.180).** The harnesses keep each session's raw
log: Claude Code's transcripts under `<profile>/projects`, Codex's
rollouts under `<profile>/sessions`. Callboard deletes those of the
sessions it launched, `sessions.keep-days` (default 30, global or
workspace layer; `off` keeps them) after their task closed, once the close
finished and no session of the task runs. Standing roles (advisors, the
memory-maker, the writer) never close, so theirs stay, as do external
sessions and agy's. Only the files a launch names go: the transcripts its
hooks reported, their subagents' transcripts and meta files, a Codex
launch's rollout; each a regular file reached from the session folder
through real folders, never a link, then the folders they leave empty,
never the session folder itself. Each transcript is read by the usage
reader from its start to its end just before it goes, and goes only if it
is still the file that was read. A launch whose files cannot all be read
waits. The record is `session_logs` and a `logs-collected` event in the
task's log; a collected launch is never read again, so a later
`USAGE_VERSION` cannot re-read it, and the usage pane counts the sessions
in its range this applies to. The watcher sweeps once a day, at most ten
launches and 256 MB of transcript a pass, until none is left;
`callboard gc [--dry-run] [--workspace W]` sweeps now. The design and its
review are in `docs/journal/2026-12-18-session-log-gc.md`. Deleting is the
developer's; `gc --dry-run` is also a read, limited to its own workspace
from a launched session, and with `--as <agent>` to the workspaces where
that agent holds a delegation.

**Cleanup in Attention.**
`callboard attention --workspace W` includes session temp findings for W,
subject to delegation. Use the developer’s unfiltered `callboard attention`
for the test total and untracked tmux sessions. Neither has a workspace.
Check the [path and contents](guide/attention.md) before cleanup. The
developer’s `callboard cleanup temp` can recursively remove a directory
even without a finding. See `callboard@3252ac2:src/gate.ts:1007` and
`callboard@3252ac2:src/cli.ts:1067`.

**A stopped watcher.** On 2026-11-29 the watcher was restarted with
`tmux respawn-pane -k` and exited within seconds, most likely because the
old process still held the tick lock; the pane closed with the message,
and for 16 minutes nothing was processed. `watch` now waits up to 30 s
for the watcher already running to exit (it holds `watch.lock`), saying so,
before it gives up with the command to stop the other process. Each pass records its time
(`last_pass_at`) and `watch` its interval. When no pass has run for three
intervals (and at least 30 s), counted from the last pass or from the
latest launch if that is later, while Callboard sessions run, `status`
opens with a warning, attention lists `[watcher]` first, and the console's
status bar shows it. The two locks say why: `watch.lock` names the watcher,
and `tick.lock` whoever works now. With no watcher, the text gives the
command that starts one for this home. With one whose pass is long, or
that waits for another command, it says so, and what that process is doing,
and suggests neither a second watcher nor a kill.

**The tick lock is held per pass (2026-12-03).** The watcher used to take
the tick lock once and keep it for its whole life, so every command that
needs it failed while a watcher ran: `say` waited 30 s and died, `park`'s
immediate pass and the refresh before `close` skipped their work without a
word, and a lead's messages to a session waited hours for a gap between
two watchers. Now two locks do the two jobs (`src/ticklock.ts`):

- `watch.lock` keeps one watcher at a time; a watcher holds it for its
  whole life, and a second `watch` waits 30 s for it, then refuses.
- `tick.lock` keeps one process at a time reconciling and typing into
  sessions. The watcher takes it at the start of each pass and lets it go
  at the end, sleeping without it; `say`, `park`, `tick`, and the refresh
  before `close` (and `archive --close-tasks`, `resume`) take it between
  passes. A command that finds it held waits up to 30 s, and leaves a
  ticket under `tick.waiters/` while it does; the watcher starts no pass
  while a live ticket is there, so a waiter gets the lock within a pass.
  The ticket's name carries the waiter's pid and deadline, so it is whole
  the moment it appears.
  A refresh that still could not take it says so and goes on with what the
  last pass recorded; `park` says its requests go in on the next pass.

Who holds a lock is decided by a kernel lock: SQLite's exclusive lock on
`<lock>.db`, taken with `BEGIN EXCLUSIVE` through `node:sqlite`, so
Callboard takes no dependency for it. It is a POSIX record lock, which the
kernel lets go of when its process exits, however it exits, so a holder
that crashes leaves nothing another process has to break, and no step of
taking the lock has to be undone after a crash. A first design without
one, a pid file broken under a guard file when its holder had exited,
still let two processes in when one died while breaking a dead holder's
lock: whoever removes a dead guard can always be overtaken. The `.db`
file is never removed, so every process locks the same one; nothing is
written to it, and its journal is kept in memory. Once a process has the
kernel lock, everything it does to the pid file is under it, and the
kernel lock is let go of if any of it fails, as it is when letting go of
the pid file fails. A take of a
lock the process already holds (the simulator runs commands in its own
process) counts, and the lock goes with the last.

Each lock is also a file holding its holder's pid alone, as every
Callboard before this one writes and reads it, so an older command run
against the same home still sees a held lock and never removes it, and
every command can name the holder. Only the holder of the kernel lock
writes or removes it: it clears an exited holder's file and links its own
into place, written whole under a temporary name. The file's modification
time is when it was taken, on Callboard's clock, and a sidecar,
`<lock>.<pid>`, says what for (`a watcher's pass`, `callboard say`) and
which process instance wrote it: the boot id and the start time in
`/proc/<pid>/stat`. A holder that died left its pid behind, and the
number may since have gone to an unrelated process, which must never be
named as the holder or offered to `kill`. So a pid on file with a
sidecar names the holder only while some process holds the kernel lock
(status, attention, and the other health reports take and let go of it
at once when it is free) and only while the live process with that pid
is the instance the sidecar records. A busy kernel lock alone does not
do: its holder may be the process clearing the dead holder's pid, held
up there. A holder that cannot be named is reported as "a callboard
process whose pid is not on file", is never called stuck, and is offered
no `kill`. That includes every holder whose writer cannot be shown: a
sidecar that cannot be read, says nothing, or records no instance, and
any holder where process identity cannot be read at all (a system
without `/proc`, where no holder of this Callboard is named or reported
stuck). Only a pid file with no sidecar at all is an older Callboard's. An
older Callboard takes the pid file alone, with no sidecar, so its live pid
is honoured whoever holds the kernel lock, and an empty file less than a
second old is an older Callboard's between creating it and writing its
pid, and is waited for. (An older command and a new one that both find
an exited holder's file can still race to replace it, as two older
commands always could; only an upgrade can bring that about.) A process
that holds the kernel lock but has not yet written its pid is
contention like any other: a waiter waits out its time for it, and what
it says names no pid. A second watcher refused by such a holder of the
watcher lock says how to find its pid (`fuser -v <home>/watch.lock.db`)
instead of giving one to kill. A file
system error (no space, no permission) fails the command; it is never
taken for the lock.

A watcher from before this change takes no watcher lock and holds the
tick lock, pid alone and no sidecar, for its whole life. A new `watch`
waits 30 s for such a holder, as for any watcher (an older command's hold
lets go in seconds), then refuses with the command to stop it.

The holder writes each step it starts to `tick.progress` ("reading a pull
request from GitHub", with the PR and task for the developer's full view
only). When nothing has moved for two minutes (its step has not changed, or
it reports none and has held the lock that long)
in a holder of this Callboard, or by an older Callboard's when its
passes are overdue too: none for two minutes and for three of the
watcher's recorded intervals, as the watcher's health counts them (its
watcher's hold is its whole life, and its passes run all the while, every
`--interval`), a waiter says so at once, naming the
pid, what it holds the lock for, and how long (for an older Callboard's,
how long no pass has run), and gives up after its wait with the same
words; the watcher prints it once and logs a `tick-lock`
event; attention lists `[lock]` in place of `[watcher]`, first under
"Something looks wrong", since the watcher may be running and waiting
for it; `status` opens with it;
`resources` shows it in place of its `Watcher` line; and the console's
status bar shows it. Each says how to free it, `kill <pid>`, and when no
watcher runs either.

A tmux that does not answer cannot hold a pass, or the lock, for longer
than a call's limit. Every tmux command Callboard reads runs with a 10 s
timeout, and then throws `TmuxTimeout`: no answer is never read as "no
such session". The adapter's later calls fail at once for 10 s. A command
that fails at once says as little, unless tmux says it has no such session
or no process listens on its socket path any longer: it throws
`TmuxUnreachable`, a `TmuxTimeout`. So does an answer from a new server
while an earlier one still listens on the same path. And so does a session
not found where this process looks that runs on the server it was started on:
a launch keeps the socket path of its server (`launches.place`, which only the
adapter reads), and the adapter asks there before it says a session has gone.
A watcher started with another `TMUX_TMPDIR`, or another server name, then
lists `[tmux]` with the right directory and ends nothing. The pass
leaves out each step that starts, ends, or judges a session, does the
rest, and records since when, which attention lists as `[tmux]`, first
under "Something looks wrong". A prompt cut off while it was typed is
`uncertain`, only an already requested launch stays `requested` through unanswered creation, and `/exit` is typed once per
launch by the watcher: a close leaves that session running, and a park
ends it after `close-grace` when it is idle or holds only that `/exit` in
its input box.

`submit`, `ask`, `done`, and the other agent signals take no lock: they
write to the spool, and the next pass takes them in. They were never
blocked by the watcher. What becomes of a signal the pass refuses is under
Refused signals.

The simulator normally runs passes and commands one at a time in one
process. With `--closing`, a watcher pass can run while a developer’s
close waits with the tick lock free. The scheduler bars another pass
inside that pass. Live commands and the watcher run in separate processes
(`callboard@b1e70c9:test/sim/scheduler.ts:518`, `test/sim/closing.ts:162`).
To replay a race, see [The simulator](agents/tests.md#the-simulator).

**Tests clean up after themselves.** `setup(t)` and `tempDir(t)` in
`test/helpers.ts` register a `t.after` that kills the test's tmux
server and removes its directory, pass or fail, with a process-exit
hook as a backstop. Before removing the directory it waits for every
process started with the test's home (`CALLBOARD_HOME` in its
environment) to end, and kills and names any still running, since one
that outlived the directory would write it back. Each test's Callboard
runs its sessions on a tmux server of its own, `tmux -L cb-test-<tag>`, named in
`CALLBOARD_TMUX_SERVER` (Callboard's adapter takes a server name: that
variable, else `callboard config set tmux-server <name>`, else the
user's default server; the watcher and the console read the setting on
each use, so a change reaches them while they run). tmux runs one
command at a time per server, so on a shared server every test's `capture-pane` and paste queued behind
every other test's and behind the developer's own sessions, and a test's
cleanup ran on the developer's server. `CALLBOARD_TEST_SHARED_TMUX=1` puts
the tests back on the default server, to compare. Each test's Callboard gets its own `TMPDIR` and fake
memory files inside that directory. The fake agent ends its own tmux
session when its test directory is gone, or after ten minutes. `npm test`
runs `test/run.ts`, which first waits until the machine has room for the
run (see Test admission below). A file's name gives its tier, in whatever
directory of `test/` it is (`test/suite.ts`):
`test/e2e-*.test.ts` run sessions in tmux, `test/cli-*.test.ts` run
Callboard commands against a home of their own but start no session
(`setup` fails a test there that starts a tmux server), and the rest are
unit files. It runs unit and CLI files together, `CALLBOARD_TEST_UNIT_CONCURRENCY` at once
(default 8), then end-to-end files `CALLBOARD_TEST_CONCURRENCY` at once
(default 4; at Node's default of 15 the load reached 50 on 16 cores and
seven timing-dependent tests failed). It
puts the run's files in a new `cb-run-*` directory under
`CALLBOARD_TEST_TMP` (or `/dev/shm`, or the system temp directory where that
cannot hold it: `test/place.ts`), runs the suite, then
`test/leftovers.check.ts`, which fails if any `cb-e2e-*` or `cb-test-*`
directory, or any tmux session or server of a home the run made, is
left, and finally removes the run's directory. It finds a server by the
socket it listens on in `/proc/net/unix`, so also one whose socket file is
gone; and a new test home takes no tag whose socket path a server still
listens on (`tagFree`), as Callboard would find tmux unreachable there.

**Ending one test file.** On Linux, `watchBudgets` runs two checks
each time it polls `/proc`. It sets the polling interval to at most
5 seconds, though a poll can run late.

- The **budget watch** ends a file that runs too long. The tier fails
  even if the file exits 0 in response to SIGTERM.
- The **output watch** ends processes that keep a file's output open
  after the file exits. That alone changes neither the file's result
  nor the tier's (`callboard@62651661e3:test/run.ts:289`, `test/run.ts:645`).

The budget watch follows the file's process and its descendants. After
the file exits, a child the watch has seen still counts against the
budget while it stays in the run's process group. A detached child
that leaves the group and loses its link to the tracked process tree
escapes this watch (`callboard@62651661e3:test/file-budget.ts:89`,
`test/file-budget.ts:128`).

Each file gets the greater of ten times its last recorded passing
duration and the configured minimum (20 minutes by default). A file
with no recorded time gets the minimum. The runner excludes time spent
waiting at the CPU gate and counts at most two polling intervals
for any gap between observations. The budget therefore sets no wall-clock
deadline. At the limit, `endFile` sends SIGTERM to the processes tracked
for that file. It waits up to 15 seconds for the file's own process
to exit. If it exits in time or has already exited, the runner gives
the remaining processes up to 5 more seconds. If either wait times
out, the runner sends SIGKILL to all remaining targets. Other files run on
(`callboard@62651661e3:test/file-budget.ts:24`, `test/file-budget.ts:133`,
`test/run.ts:290`, `test/run.ts:226`, `test/run.ts:198`,
`test/runner-budget.test.ts:25`, `test/runner-budget.test.ts:37`).

The output watch can find a detached child that escaped the budget
watch if it still holds the file's stdout or stderr. `node:test` waits
for the file's output to close as well as for its process to exit.
A child that keeps either stream open can hold up the tier and keep
the run's place in the queue. At startup, `test/output-preload.ts`
records the file's stdout and stderr sockets. While the file runs,
`outputWatch` leaves their holders alone. Once it observes the file's
exit, it gives them until the next poll to exit on their own
(`callboard@62651661e3:test/output-preload.ts:13`, `test/left-output.ts:1`,
`test/left-output.ts:71`).

The watch then checks open descriptors in `/proc` for either socket,
regardless of parent or process group. Unrelated processes do not match.
`endLeft` targets each holder and its descendants, even those holding
neither socket. It sends SIGTERM once and allows 5 seconds for them
to exit. During that wait it looks for new holders, such as a process
that a holder starts as it exits. These new targets get no SIGTERM
from this cleanup. When the grace period expires, `endLeft` sends
SIGKILL to every original or new target still running.
Once the streams close, the run can finish and release its queue place
(`callboard@62651661e3:test/left-output.ts:33`, `test/run.ts:198`,
`test/run.ts:234`, `test/run.ts:259`, `test/run.ts:275`,
`test/runner-left-output.test.ts:33`, `test/runner-left-output.test.ts:45`,
`test/runner-left-output.test.ts:80`).

When the test process running the tier exits, the runner stops polling
and waits only for cleanup already underway. Unit and CLI files share
that process. The table assumes the file has exited, no budget overrun
has occurred yet, and the child is outside any other holder's process tree
(`callboard@62651661e3:test/run.ts:308`, `test/run.ts:579`, `test/run.ts:641`).

| Child still running after the file exits | What the watches do | Effect on the tier |
|---|---|---|
| Holds stdout or stderr, detached or not | The output watch ends the holder and its descendants if the socket stays open until the check | None unless the budget watch also detects an overrun |
| Previously tracked, still in the run's process group, holds neither stream | The budget watch ends it if the file reaches its limit before polling stops. Otherwise it runs on | Fails only on overrun |
| Still in the group, holds neither stream, lost its link to the file between polls before the budget watch ever saw it | Neither watch ends it. It runs on | None |
| Holds neither stream, has left the group and has no tracked ancestor | Neither watch ends it. It runs on | None |

While the file still runs, a detached child whose parent chain leads
back to the file is still a descendant. At the budget limit the runner
ends both and the tier fails. Separately, a test's own cleanup can
stop its Callboard home's tmux server
(`callboard@62651661e3:test/file-budget.ts:89`, `test/file-budget.ts:128`,
`test/runner-left-output.test.ts:68`, `test/helpers.ts:372`).

Full and quick summaries list budget overruns separately from output
cleanup. For each file that needed output cleanup, they name the
commands that held its output open. The runner skips recording that
file's duration because it includes the wait for output to close.
Recorded durations help set later budgets and determine the default
order of unit and CLI files
(`callboard@62651661e3:test/run.ts:581`, `test/run.ts:589`, `test/run.ts:637`,
`test/run.ts:670`, `test/run.ts:684`, `test/run.ts:717`,
`test/runner-left-output.test.ts:61`).

Before the limit, the runner writes the files it is running, each with the
time used and its budget, to `callboard-test-run-<pid>.files` (or
`callboard-test-quick-<pid>.files`) at each sample, for `callboard tests`.
Files the CPU gate holds are left out. The run's output names a file only
at a quarter, half and three quarters of its budget. Five minutes is the
earliest first notice with the default minimum. Change the minimum with
`CALLBOARD_TEST_FILE_BUDGET_MS`.

**Stopping the whole run.** On SIGINT or SIGTERM the runner ignores
repeats. With process data it sends SIGSTOP to the active group leader
alone and checks for state T for up to one second. On timeout it sends
SIGCONT and falls back. Only after confirmation does it forward the
signal to the group during the pause, wait up to five seconds for other
members and send SIGKILL to the whole group if they persist. It then
tries SIGCONT on the leader.

Keeping the reader alive but paused prevents it starting files, closing
the pipe early (EPIPE before cleanup) or, for `node --test`, interrupting
cleanup with a second SIGTERM. A full pipe can stall a file until
escalation. If SIGKILL leaves an orphaned reader in state T, follow
[Waiting, step 5](guide/waiting.md#steps).

Either path enters `shutDown`, which signals the group again on the
confirmed path and for the first time otherwise.
It waits up to 15 seconds for the group leader. Only if the leader
exits in time does the runner allow
the remaining members up to 5 more seconds. If the leader times out or
the group persists, the runner sends SIGKILL to the group and waits up
to 5 more seconds. It warns if processes still run and proceeds with
cleanup. Linux excludes zombies. Allow roughly 31 seconds of possible
waits with a confirmed pause, about 25 without `/proc`, plus cleanup.
Neither sets an exit deadline (`callboard@b1e70c9:test/run.ts:245`).

If shutdown starts while the runner is ending a file, it waits for
that cleanup too, even if the group leader has already exited
(`callboard@00d4a334ac:test/run.ts:473`, `test/runner-budget.test.ts:45`).

The runner sweeps its directory, releases any admission and removes its
listing. Killing the runner outright releases its queue lock but skips
the sweep. SIGKILL to the runner alone never reaches the tests, which
run in their own process group and can continue. A later run can
sweep an orphaned directory once the owner's lock is free. For legacy
directories it checks both PID disappearance and inactivity
(`callboard@9a268e0:test/run.ts:151`, `test/run.ts:389`,
`test/run.ts:129`, `test/admission.ts:457`, `test/admission.ts:728`).

**Test admission (decided with Yao).** Until 2026-11-29 a run took one of
`CALLBOARD_TEST_SLOTS` machine-wide slots, default 1. That ended the
overload of three suites at once, but with four tasks in progress every
author, reviewer, and lead check waited in one queue, 15 minutes at a
time while the machine sat at load 5–7. Decided by the developer: test
slots are inferred from machine usage, and the measure is projected CPU,
memory, and disk I/O use, not the load average (answer to Q13, the same
day). `test/admission.ts` decides:

- **Use now.** Through `src/resources.ts`: busy cores from `/proc/stat`
  (CPU time not idle and not waiting for I/O), the busiest whole disk's
  share of time doing I/O from `/proc/diskstats`, `MemAvailable`, and PSI
  `some avg10` for memory. The first check measures over 2 s, later ones
  over the 10 s since the previous check.
- **What a run adds.** A run admitted with no other run in progress, at
  either end of its admission window, measures every 10 s the CPU and disk
  use above what it found at admission and how far available memory fell,
  keeping only windows with no other run in progress at their start or
  end. When it runs to its end it logs the 80th percentile of the CPU and
  disk figures and the largest memory figure, if it kept at least three
  windows. A run admitted beside another learns nothing, even if it ends
  alone: its baseline holds the other run's use. A run stopped by a signal
  logs nothing. The projection for a run is, per resource, the median over
  the last five runs that measured it, per unit of size, times this run's
  size. A run's size is its end-to-end concurrency plus half its unit
  concurrency, as far as it has files for them: 8 for the full suite with
  the defaults, 0.5 for one unit file. Before any history a unit of size
  is 1 core, 192 MiB, and 2.5% of the disk's time. Since the lanes
  (below) only memory and disk are learned so; expected CPU comes from the
  run's files.

  Memory and disk use only history with matching placement
  (unmarked older records count as disk). Without matching measurements,
  memory placement adds 0.1 GiB / 8 per unit to memory and projects zero
  disk. Admission estimates placement in advance. The finished log gives
  actual `files=memory` or `files=disk` (`project` in `test/admission.ts`).
- **The rule.** A run starts when, with its projection and that of every
  run whose files started in the last 20 s, or have not yet (so not yet
  measured), added, busy CPU stays within 80% of the cores, the busiest disk within
  80% of its time, and available memory at or above
  `resources.min-available`; memory pressure is at or below
  `resources.max-pressure`; and fewer runs are in progress than
  `CALLBOARD_TEST_SLOTS`, when set. An unknown figure never holds a run, and a run always starts
  when no other is in progress, so a busy machine still makes progress.
- **At most two slow runs with end-to-end files at once.** Until 2026-11-30
  it was one: two suites' end-to-end tests at once failed on timing on
  this machine (run side by side, main failed 4 and this branch 5 of the
  same 26 tests, which passed alone; handoffs left unsubmitted in a fake
  agent's input box). Once the end-to-end tests waited for events on tmux
  servers of their own (`2026-11-30-test-event-waits.md`), that rule
  became the queue: runs waited minutes while the machine sat at 1 to 3
  of 16 cores busy. Decided by the developer on 2026-11-30: a run with
  end-to-end files waits while `CALLBOARD_TEST_E2E_RUNS` (default 2) runs
  that have them are in progress, and says so; 1 restores one at a time
  (measurements in `2026-11-30-two-e2e-runs.md`). Runs of unit files only
  start by the measurements, beside anything. While its end-to-end tests
  may run, such a run also holds the slot locks of the runner before this
  one (`callboard-test-slot-<n>.lock`), with its pid written in them, so a
  runner on a branch without this change waits for it, and this runner
  does not count it twice; a slot another run of this runner holds is
  left to it. Since the lanes the limit counts slow runs only.
- **First come, first served.** A waiting run holds a ticket,
  `callboard-test-wait-<pid>.ticket` under `$XDG_RUNTIME_DIR`, with its
  arrival time, locked with flock(1) like a run's lock file. Only the
  earliest live waiter may start; the others wait behind it, even on an
  empty machine, and say "1 earlier run waiting first". A ticket whose
  lock is free is a dead waiter's: it is skipped and removed. A run
  registers its ticket under `callboard-test-admit.lock`, as it does its
  run lock file, since its ticket exists before its lock does; a locked
  ticket without a pid and an arrival time holds nobody. Asked on
  2026-11-29 after a run waited 31 minutes on the old single slot while
  later runs took it first. Runners from before this change take their
  slot without a ticket, so they can still go out of turn.
- **Two lanes, by cost (callboard.241, 2026-12-29).** The developer:
  quick checks queue too, and go first; weigh runs by estimated cost, in a
  fast and a slow lane. A run's cost is the CPU time its files used when
  they last passed (`callboard-test-cpu.json`), in core-minutes, plus 0.25
  for a quick check's typecheck; a file with no record counts as 1. It is
  fast when that is at most four fifths of its checkout's whole suite, the
  *line*. Its expected CPU is, for its larger tier, the files' CPU time
  over the time the tier should take.
  - Each lane is the one line of arrivals and moves, less the other lane's
    runs. A lane's first run that its lane's limit or the quick place holds
    does not hold the other lane, and a fast one the quick place holds does
    not hold the cheap ones behind it.
  - The first fast run goes next, unless fast runs of twice the line would
    then have passed a slow run that its limit lets go: that one goes, and
    the count (`callboard-test-lanes.json`) starts again. It also does
    when a slow run joins a line with no other slow one.
  - A run of more than 2 core-minutes that is fast, or a quick check in
    either lane, holds the *quick place* while it runs
    (`callboard-test-quick-place.lock`), so one goes at a time. A cheaper
    one needs only room.
  - A run that cannot write the directory, as in Codex's sandbox, can still
    take the locks there. It leaves no ticket, waits its turn by its arrival,
    and always takes the quick place. The slow lane's first run charges each
    such holder one line, as it cannot write the count. A slow one, or one
    that finds no lock file, fails at once and says what to do.
  - Beside an older runner: its quick check counts as in progress and as
    holding the quick place; its waiter counts as slow, and no fast run
    ahead of it yields to it, as it waits for every run before it.

  This replaced two rules: runs with no end-to-end files passing those the
  end-to-end limit holds, and a cap worked out from the cores. Evidence
  and the replay are in `2026-12-29-test-queue-lanes.md`.

The two preferences are read from the global layer of the developer's
Callboard database, read-only (a runner on another branch must not
migrate it), with the defaults when there is none. While it waits, a run
says why, at the first check, when the reason changes, and once a
minute: "waiting for the machine: CPU 11.2 of 16 cores busy (this run
adds about 6, and starts while the total stays within 12.8), 1 run in
progress; next check in 10 s". Admitted after a wait, it says how long it
waited.

Each admitted run holds `callboard-test-run-<pid>.lock` under
`$XDG_RUNTIME_DIR` with flock(1), kept by a `cat` reading the runner's
pipe, so a run killed with `kill -9` frees its place. The file holds the
run's start, projection, and lane, and when its test files started. A file whose lock is free is a dead run's,
and the next admission check removes it. A check holds
`callboard-test-admit.lock` while it reads the runs and registers its
own, so two runs never decide on the same picture. A held
`callboard-test-slot-<n>.lock` of the runner before this one counts as a
run in progress. `$XDG_RUNTIME_DIR/callboard-test-runs.log` gets an
`admitted` line per admission (the time, pid, CPU, disk, memory,
pressure, runs in progress, size (`cost=`), lane, core-minutes, projection
and what it came from, the wait, and whether the run started on room or because it was alone) and a
`finished` line per run that ends (what it added, and how many windows it
measured alone or shared); the projection reads the `finished` lines.
Without flock, runs go one at a time with a pid lock file.

**Quick check (decided with Yao, 2026-12-03).** Every author round used
to pass `npm run check`, and the reviewer reran it each round: a
three-round task cost about seven full runs of 16 to 21 minutes, each
through admission, and on 2026-12-03 full runs waited 30 to 80 minutes.
Today `npm run check:quick -- [test/<name>.test.ts ...]` selects
typechecking, unit and CLI files except those scope safely omits, and
existing end-to-end files required by quick scope even with no paths.
Paths add files, including otherwise omitted unit and CLI files. Unknown
scope selects all unit and CLI files and only named end-to-end files.
Socket omissions apply afterward. See “The unit and CLI files it leaves
out” under [Check scope](#check-scope-callboard109-requested-by-yao-on-2026-12-04)
and quote the scope summary in the round.

Full or unknown scope still requires full. Follow [Review exchange](../AGENTS.md#review-exchange).
Where `check.full` is `ci`, CI makes that full run after convergence; where
it is `local`, the author makes it before. The reviewer runs neither. The
merge lead follows the PR’s Check line.

Until callboard.241 a quick check never entered admission ("quick check
doesnt enter the test queue and is allowed to run freely", the developer's
words). Now it waits in the queue as any run does (Two lanes, above): the
checks slowed each other, from about 5 minutes alone to 19 at worst.

**Test queue view (callboard.102, 2026-12-03).** The developer asked
"how do you check the state of the test queue?": the lead pieced it
together from the log (no waiting runs in it), `pgrep` (no task), and
`uptime`, while a waiting run said why only in its own output. Each run
can announce itself under `$XDG_RUNTIME_DIR`. A waiting run's ticket
also carries the directory it tests (a real path), the Callboard session
it was started from (`CALLBOARD_TASK`, `CALLBOARD_PARTICIPANT`, and
`CALLBOARD_HOME_ID`, which every session Callboard launches carries;
none for a run started by hand), its commit, its cost, how many files it
names, and `format: 2`; at every check the waiter
writes why it waits to `callboard-test-wait-<pid>.why`, which goes with
its ticket. A run's lock file carries the same, its arrival, and who
moved it first. A quick check of a runner from before the lanes holds
`callboard-test-quick-<pid>.lock` instead, for listing alone, and waits
for nothing. It runs unlisted if flock is unavailable or announcement fails.

With `CALLBOARD_LANE` set even your own runs can’t be listed. Find and
verify your runner from its originating session ([Waiting, step 5](guide/waiting.md#steps)).
For lane tickets the watcher’s `queuePlace` reads `/proc/locks` and uses
the flock process’s `/proc/<pid>/root` to reach the ticket.

Outside a lane, `callboard tests [--workspace W] [--json]` (`src/testqueue.ts`) reads these
files and changes nothing. A run is alive while its file's flock is held,
as admission judges it, not by its pid: a session in a sandbox with a pid
namespace of its own cannot see the runner's pid, but it can test the
lock. It tests the locks under the admission lock, which a run holds
while it makes and locks its ticket or run lock, so it never meets a file
between the two. It opens every file read-only, the admission lock
included, and makes none: a sandboxed session may see the directory
read-only. With the admission lock busy for 2 s, or not made yet, it
tests the locks all the same, and can miss only a run registering at
that moment; only without flock does the pid stand in. A try of a lock
that a run has just made never costs that run its registration: the run
waits up to 2 s for its own ticket, run lock, or the quick place. Every try
is for a shared lock, which only a holder's exclusive one refuses, so no
reader is taken for a holder. It
cannot read `/proc/locks` instead, as the watcher does: in a lane's pid
namespace, `/proc/locks` leaves out the locks of processes outside it. It lists the runs
in progress, those waiting in each lane, in order, and older runners'
quick checks, outside the queue, each with its cost, its task or
its directory, full suite or files named, its commit, how long it has
waited or run, and why it waits. The runs in progress are the ones
admission counts: a held slot lock that names no run of this runner is an
older runner's run with end-to-end files. It is listed by its slot, since
its pid and start are not recorded, and it counts toward the end-to-end
limit. While one runs, the summary says a new run's wait is not known. A run started from a session belongs
to the session's task when the session is of this Callboard home, and to
none of this home's tasks otherwise: a session of another home in a
shared worktree is never shown as, moved for, or delegated with a local
task. A home is known by an identity made once in its database
(`homeId` in `src/db.ts`, a random UUID in `settings`), never by a path:
a symlink can name another home later, and a lane sees a layout of its
own. Callboard gives it to every session it launches, in a lane or not,
as `CALLBOARD_HOME_ID`. A session launched before homes had an identity
names its task but not its home: its runs belong to no task and take no
task's request until it is relaunched, since its task could be another
home's. A run started by hand belongs to the task that owns its
directory: of the tasks that used one worktree (reused on a later
branch), an open one, then the latest. The waiting runs are numbered in
each lane, and each says when it can start, as admission counts it (the
same `turnOf`): next, once the machine has room; next, once an end-to-end
place frees, or the quick run in progress ends; or after how many runs. A
run that holds the quick place and could not list itself shows as "in a
sandbox, not listed". A run in progress shows about how long it has left:
the median `took=` of the last five finished runs that cost about as much,
or else what its files should take, less the time it has run. The summary gives the load and about how long a new
full run would wait, modeled on the end-to-end limit alone (the runs in
progress free their places as they end, and each waiter with end-to-end
files ahead takes the next place for its usual time), under the
end-to-end limit the caller set (`CALLBOARD_TEST_E2E_RUNS`), else the one
the latest run recorded in its ticket or run lock, else the default. From a session
Callboard launched, and in a workspace's console, runs of other
workspaces' tasks and runs of no task are counts only, but for a run
started by hand in a worktree of one of the workspace's repositories, which
is listed with its folder. The counts are of every run, and say how many are
not of the workspace. A waiting run's `why:` line ends with the runs in
progress it waits for: each one's kind and about how long it has left, with
the task only of a run that is listed. The Agents pane
keeps those counts, rounds run times to minutes and omits load and open
files. Outside a lane the CLI shows up to four longest-running reported
files per run or quick check, with elapsed time and budget. Use `--json`
for all reported files. An older runner can leave that list empty. A
whole-run estimate is separate from each file’s limit. For the lane
alternative see [Waiting, step 11](guide/waiting.md#only-for-tasks-on-callboard-itself).

A run whose queue directory is another one (`XDG_RUNTIME_DIR` set to it)
waits for no run of this queue, but uses the same machine. On Linux
`callboard tests` finds such runs in `/proc`, by their command and
environment (`src/testrunsapart.ts`), and names each with its directory and
task, after the queue. They are not counted and cannot be moved. Runs that
the runner's own tests start are left out: those under another run, and
those whose queue is in a test run's own directory.

For scripts, replace boolean assumptions about `held` with `limit` for
slow end-to-end capacity, `place` for the single quick place and null for
neither. Lane, cost and estimates can be unknown. For a ten core-minute
suite, eight is still fast. Listed quick checks in either lane and fast
runs need the place only above two core-minutes. An unlisted sandbox
run always takes it. Background quick runs too. A fast head yields when
some fast cost has passed an eligible slow head and the next run would
take that total over twice the dividing line. Moving first or undoing
changes only order within the lane. See [Waiting steps 8–9 and 14](guide/waiting.md#only-for-tasks-on-callboard-itself).

`callboard tests first <task>|<pid> [--undo]` moves a waiting run, or a
task's next run, to the head of its lane ("having the ability to get to
the head of the test queue is valuable", 2026-12-03). It writes a
request beside the tickets, `callboard-test-first-pid-<pid>.json` or
`callboard-test-first-task-<home tag>-<task>.json` (with the task and
its home's identity), whole, with a rename; it never edits a ticket, whose arrival each waiter
keeps in memory. It reads the queue and writes the request under the
admission lock, so no run is admitted between the two, and a check never
removes a request on an older reading. A task with a run waiting moves
that run by pid. A task with none gets a request for its next run, which
only a run started from one of its own sessions takes: not a run started
by hand in its worktree, nor a run of a task that took the worktree over
since, which a request bound to the directory would have moved. A
request moves one run: a task's request moves the earliest of the task's
waiting runs, so of an author's and a reviewer's run waiting together,
the reviewer's keeps its place. A run that cannot write the queue's
directory could not remove the request, so the request waits for the
task's next run that is listed. Every waiter reads every request at each check, under the
admission lock, and orders the waiters by one rule
(`src/core/testqueue.ts`, `inOrder`): a run moved first goes before
every run that was not, of two the one moved later goes first, and
otherwise arrival. A ticket without `format: 2`, from a runner that has
not merged this, is never moved, and that runner counts ahead of it
exactly the runs that arrived before it. So no move crosses such a
waiter: each one starts a segment of the queue, and a move reorders only
the runs within its segment; `tests first` then says the run moved up
to a place behind it rather than to the head. Every waiter, old or new,
counts ahead of it the runs listed before it, so no two wait on each
other. A run moved first still waits for room on the machine. The
admitted run removes the requests that moved it, and no other: no run
moves when another is admitted. A task's request that no run took within a day, or a pid's
whose run no longer waits, is ignored and removed. `--undo` with a pid
takes back whatever moved that run, its task's request for its next run
included, but never another home's task's request. The admitted log line ends with `first=<who>` for a run a
request moved. It is the developer's, or a delegate's under the `tests`
kind for a task the delegation covers.

Callboard reads the time through one clock, `src/clock.ts` (`nowMs()`,
`nowIso()`); `test/clock.test.ts` fails if any other file in `src/` calls
`Date.now()` or `new Date()`. With `CALLBOARD_TEST_CLOCK=<file>`, the clock
is the real one plus the offset in milliseconds in that file, read on every
call, so the CLI, the watcher, the console, and the hooks of the sessions
Callboard launched (which get the variable in their environment) all move
together. A test calls `advance(e, ms)` instead of waiting out close-grace,
idle-after, launch-timeout, receipt-timeout, the watcher-health limit, the
sweep interval, or a PR poll's backoff; a wait on the clock (close waiting out its grace,
`watch` between passes, the tick-lock wait) polls it in short real steps,
so an advance ends it at once. The variable is ignored, with a warning,
unless `CALLBOARD_HOME` is inside `CALLBOARD_TEST_TMP` or a `cb-run-*`
directory, so it never moves a real home's clock; a session launched
without it has it removed from its environment.

A test that waits for a real process (a fake agent in tmux, a watcher, a
notify command) waits for the event, not a deadline: `waitFor(what,
pred)` in `test/helpers.ts`, or `e.tickUntil`, which runs a pass between
checks. The fake agent appends a progress marker to
`<profile>/events/<role>-<session>.log` for each step (started, each
prompt with its nonce, each round, commit, and submission, the end of its
turn, its exit), and a script that must stay busy waits at a gate the
test opens instead of sleeping. A wait's budget is 120 s by default and
counts time at the rate a busy machine gives a process: `test/run.ts`
writes the runnable processes per core to `<run root>/busy` every second,
and a second at four per core counts as a quarter (up to six times
stretched). A wait that runs out names what it waited for and prints the
fake agents' last markers, Callboard's last events, and `status` and
`attention`.

## Docs tasks (decided with Yao)

Design overviews, READMEs, tutorials, and code comments drift, and no task
owns fixing them. Documentation also does not fit "a branch in one
repository": it can describe several repositories, live outside them, and be
wanted with no code change behind it, such as a tutorial. A docs task is a
pair task with a `docs` template, Codex writing and Claude editing, that
reads repositories it does not change and writes to an ordinary task branch.
This is stage 1, requested docs tasks. Stage 2, starting docs tasks when a
tracked repository changes, is the writer (below), which builds on the
pins, the recorded revisions, and the `docs` template.

Good docs are **correct**, **accessible**, and **helpful** (Yao,
2026-11-29). Callboard checks much of correctness mechanically. The other
two are about the reader: people first, agents less. An agent's judgment of
them stands in for a reader's experience and is not the same thing, so your
read is the final judgment.

- **Templates carry more than harnesses.** `Template` (`src/launch.ts`) has
  four optional fields. `labels` names a role for you: the docs template's
  reviewer is the *editor* in `status`, `plan`, `attention`, `template list`,
  and the console, and stays `reviewer` in the store and the review
  exchange. `charter` is added to every briefing of a task planned with the
  template. `skills` lists, per role, entries of a kind of work (`prose`,
  `comments`, `diagram`, `page`, `journal`, `pr-body`) with a default skill,
  and `when`: `always`, or the situation in words. Your `skills.<work>`
  preference replaces the default. `docs` makes the template's tasks docs
  tasks: they name readers and get the behavior-change check. A template saved
  without these fields behaves as before. `template set docs ...` changes
  harnesses and keeps the built-in charter, labels, and skills.
- **Readers.** A docs task names each reader and goal in your words, for
  example `--reader "a new user who wants to run a first review
  exchange"`. Agents count as readers only when they really are, as of
  `AGENTS.md`. A docs task with no reader cannot start: `start` says so and
  gives `callboard docs readers <task> --reader ...`.
- **Inputs and target.** `task add ... --template docs --track
  <repo>[@rev][:paths] --reader <text> --brief-file <request>` is the whole
  setup; `plan` then uses the task's template. `--track` is repeatable and
  may name the target repository itself. The first `plan` pins each tracked
  repository at the named revision, or at its default branch's tip
  (`origin/HEAD`'s branch, else `main` or `master`; Callboard never
  fetches). At launch, each session gets its own detached worktree of each
  tracked repository at the pin, at
  `<tracked repo>/.callboard-worktrees/track-<task>-<role>`, listed in its
  briefing as read-only. The write target is the task branch: the same
  repository's `docs/`, a separate docs repository, or a new one.
- **The charter** (the `docs` template's): nothing changes what software
  does; user-facing text in code (CLI output, help text, error messages) is
  software authorship and goes in a proposal for a `pair` task (Yao,
  2026-11-29); every claim is checked against the tracked repositories at
  their pins and cited as `repo@rev:path:line` where a reader would want to
  verify it; diagrams are drawn liberally, each with a caption and a text
  alternative, and each round names the diagram skill that made it. The
  editor reads every changed passage cold as each named reader, gives exact
  replacement text where a rewrite is the fix, and does not commit.
- **What blocks a docs review** (callboard.240). The editor used to raise
  every point where a fresh reader guessed, and a new reader guesses at a new
  place each time, so docs tasks took twice the rounds of code. Now a finding
  is a goal a reader did not reach, something wrong or risky a reader did or
  would have done, a false or contradictory claim, or a failed check or
  skill. Where a wrong guess can lose work (recovery, deletion, ending a
  process, a forced push), every guess is a finding, as is a guess the editor
  cannot show to be right. A right guess, or wording that could be better, is
  a note: it goes under `## Notes`, does not block, and is the author's to
  take or leave. A note changes no step, condition, or claim, and edits that
  depend on each other go in one note.
- **Taking notes after convergence** (callboard.240). A note gives its edit
  as pairs of fenced blocks, `old <file>` and `new`. The author may take
  notes of the converged round in one commit, and the convergence carries
  over to it with no round, by the record the journal's close uses (see
  "After convergence" above). Callboard accepts it only on a docs task, once
  per round, where each changed file is a documentation file named by a note,
  not a journal entry, with its mode unchanged. In the converged files each
  `old` text taken occurs exactly once and none overlap, and the new files
  equal the converged ones with some notes applied, each in all its pairs,
  byte for byte (`notesProblem` in `src/core/carry.ts`). Anything else is
  reviewed. The PR-body prompt offers this when the round has such notes.
- **Reader trials.** A trial is a fresh subagent with only the docs and one
  goal. The first round runs one per stated goal, at most three per round. A
  later round runs one only for a goal not covered yet, one whose last trial
  failed, or one whose section changed in substance. The editor checks other
  fixes by reading them against the source. Callboard reads no trial, and a
  converged round needs none in its text. Trials show helpfulness to an agent
  reader directly and are only a proxy for people.
- **Skills.** Author: `technical-prose` always; `sweep-comments` always
  for a round that changes code comments; `architecture-diagram`,
  `dataflow-diagram`, and `format-layout-diagram` when that kind of
  diagram is created or materially changed; `sharable-artifact` for an
  HTML page; `engineering-journal` when the target keeps a journal.
  Editor: `technical-prose` always; `sweep-comments` and the diagram
  skills when checking those.
- **Proof that skills were invoked.** Claude's sessions already run a
  `PostToolUse` hook for every tool, so the hook records a skills-mcp tool
  (`mcp__skills-mcp__<skill>`) or the `Skill` tool's skill name, and
  nothing else of the call; a second hook that matches only those tools
  would fire for them twice. Codex 0.172 writes each MCP tool call to its
  rollout under `CODEX_HOME/sessions` as an `item_completed` event whose
  item is an `McpToolCall` with `server` and `tool` (checked against local
  rollouts on 2026-11-29), so Callboard reads Codex's skill use from there,
  counting a server whose name contains "skill". Both are *observed*. A
  session that used a skill another way declares it on one line of its
  round, or of the `--note` of `submit`: `Skills invoked: technical-prose,
  sweep-comments`; those are *declared*. A round (or submission) passes
  when every `always` skill of its role was observed in the session that
  wrote it before it was written, or declared in it. Otherwise it raises
  `[skills]`, and it holds the editor's convergence while it is in the
  exchange under way. `status`, `docs show`, and the console's task view
  show each round's observed and declared skills.
- **The behavior-change check** (called text-only before callboard.61)
  catches a docs task changing what software does: code, configuration,
  or build. It applies when the target is a code repository
  (it has a source file whose comment syntax Callboard knows, at the
  merge base or at the commit, so removing the last source file cannot
  switch the check off), on the diff from the task base's merge base to
  the commit. Documentation
  passes: prose (`.md`, `.rst`, `.txt`, and the like), images, diagram
  sources, a README, and HTML under a `docs` or `doc` directory. A source
  file passes when what is left after removing comments is the same: a
  lexer for `//`, `/* */` (`///` and `//!` are line comments; Rust's
  nest), and `#` (only at a word start in shells, YAML, and TOML), that
  keeps string literals (with every character of a multiline one,
  whitespace included), JavaScript regular expressions, and Rust char
  literals as code. For TypeScript and JavaScript, when `typescript` is
  installed in the target repository, the transpiled output with comments
  removed decides instead, in a child process so the repository's code
  never runs inside Callboard; a change to a type alone passes that
  comparison, as the rule says. Anything else, including a new, deleted,
  or renamed source file with code in it, raises `[behavior-change]`
  ("demo.1 changes behavior (code or configuration) in commit …, which a
  docs task normally doesn't") listing each file and the hunks that touch
  code, and the editor cannot converge past it.
- **Your decisions.** `callboard verdict <task> behavior-change accept` and
  `verdict <task> skills accept` record that you accept what attention
  lists. An acceptance of behavior changes carries forward by file: the
  check judges the whole branch at each new commit, and a later commit is
  covered while every file it lists is one you accepted changes in on an
  earlier commit of the task, however that file changed since (the
  check's files are stored with it, `docs_checks.problems`). A failed
  row stored before that is handled by whether you decided it. One you
  decided keeps only the files its stored detail names, since that is
  what you saw: it is never checked again or rewritten, because a fresh
  check (with TypeScript installed or removed since, say) could list
  files you never decided, and files past a cut-off in its detail are
  left out, so a later change to one is listed rather than covered. A
  file's line in that detail counts only when it can be told for
  certain: exactly one split of it leaves a path and one of the check's
  whole reasons, and git says the commit changes that path. A path can
  hold ": " and a reason's words, and a path with a line break splits a
  line in two, so a commit that changes such a path (as a file, or as
  the source of a rename, which the rename's reason names), or one that
  is gone, yields no files from its detail. One
  nobody decided is checked again from its commit, which lists every
  file; when that commit is gone its files are unknown, and only your own
  decision covers it. A file outside that set
  brings the item back, listing only the new files and how many accepted
  ones it leaves out. Before callboard.61 an acceptance carried over only
  to exactly the same changes, which asked the developer to accept again
  at every revision; covering files gives up noticing a later change
  inside an accepted file, such as code commented out by a new comment
  opener. `behavior-change reject [--note TEXT]` (`skills return` for a
  missed skill) sends it back, and is available once the editor has
  converged, because before that nobody waits on it: the behavior changes
  go to the author to revert and submit again, a missed skill to the
  role that missed it. `text-only accept|return`, the old name, still
  works and prints the new form. The rename moved the stored kind, the
  attention keys already pushed or taken back, and docs-return handoff
  triggers to `behavior-change` when the database opens. The prediction for a
  held convergence is `waiting-on-yao` with `docs-check`; a sent-back
  check is that role's turn, with a `docs-return` handoff.
- **Tracked worktrees stay untouched.** At each submission Callboard
  checks every session's tracked worktrees: still at the pin, nothing
  modified or untracked. Otherwise it raises `[docs-scope]` with what
  changed; the item clears at the next clean submission. `close` removes
  the tracked worktrees it created once they are unchanged at the pin.
- **What the docs were checked against.** When Callboard sees a docs
  task converge, it records each tracked repository's pin with the round.
  `status` shows "Checked against callboard@e6732e2", as does the
  `[converged]` item. The author's briefing carries the PR-body steps
  every author gets (`ask --kind pr-body`, #17), and for a docs task adds
  that the PR body states, in one line, what the docs were checked
  against: "Checked against callboard@e6732e2". A docs task is a pair
  task, its writer the author and its editor the reviewer, so it is
  published like any other: its body question waits for a converged
  review, the developer approves text and chooses readiness, Callboard
  publishes (see [A draft at convergence](#a-draft-at-convergence)), and a branch with
  no commits gets the no-PR decision instead (After convergence, above).
  The workspace's writer session, which queues docs tasks, never pushes or
  opens a PR.
- **Lanes.** `task add --track` and `--template`, `plan`, `verdict`,
  `docs readers`, and `docs helped` are the developer's actions; a skill
  reaches Callboard from a session only as a hook event, a signal. `docs
  show` is a read scoped to the session's own workspace, and a docs task's
  tracked repositories appear only in views of its own workspace.
- **Your read.** The `[converged]` item of a docs task asks whether it
  helped the readers it names; `callboard docs helped <task>
  yes|partly|no [--note TEXT]` records the answer with the round, and
  `status` and `docs show` show it, so later docs work can learn from it.
  The change brief will ask this directly when it exists.

## The writer (callboard.66)

A docs task starts when you ask for one. The writer is the standing part:
one session per workspace that turns what it learns into docs tasks and sees
them through to their PRs. It never edits docs itself. It is off until you
turn it on: `callboard pref set --workspace W writer on`.

- **One per workspace, never a pool.** The writer lives in an initiative and
  task of its own, `writer-<workspace>`, with lifecycle `writer`, so the views
  of active work leave it out, as they leave out the advisor's (`status
  --all`, the repository search, `initiative`). `writer.harness` (`codex`,
  `claude`, or `fake`; default `codex`) and `writer.model` choose what it
  runs on, under the workspace's profile for that harness; its agent name is
  `<harness>-writer`. It runs beside the advisor pool, as the memory-maker
  does: it takes no `advisor.max-sessions` or standby slot, counts apart
  from `resources.max-sessions`, since a workspace has one, and waits at the
  memory gate like every launch. Its directory is
  `<home>/writers/<workspace>/`, where it drafts each brief. With
  `lanes.enabled` on, it starts in its workspace's lane. Unlike the workspace's
  other sessions, it writes only its directory: the workspace's repositories,
  the ones it tracks among them, the source repositories its docs tasks
  track, the workspace's worktrees, and their git
  metadata are all bound read-only, even where `lanes.paths` asks for a
  writable path inside them. Its prompt says the views are not
  there, and carries the text of an idea's brief document, which the lane
  may not bind; its signals go through the lane's spool. A repository the
  writer tracks must not be another workspace's (one of its initiatives' or
  tasks', or one its writer tracks, or a directory overlapping one, unless
  it is the very repository the workspace has too): `writer track` refuses
  one, and since
  a repository can be given to another workspace later, the rule is checked
  again at each use. A tracked repository another workspace claims is left
  out of the lane and of the drift check (`not checked: ...` in `writer
  status`), with a `writer-repo` attention item until the developer
  untracks it or settles whose it is. Its memory is its own to write,
  not the memory-maker's: that one session gives the advisor pool one
  writer of its memory, and the writer already is the one session that
  writes its own. Park and resume (#63) treat it as they treat the
  advisor: its task, in an initiative of its own, is never parked; parking
  a docs task holds none of the writer's prompts; and a relaunch carries no
  prompt over from the previous session, which served another input. A
  session that exits by itself frees its place: a hold typed into it holds
  nothing, and the next input's session replaces it.
- **A fresh session per input.** Inputs (`W<n>`) queue oldest first. With
  none in progress, the oldest waiting one starts a fresh session whose
  first prompt carries the writer's notes and that input alone; a session
  still open ends first. A decided input keeps the session until its turn
  ends, because ending the turn tells Callboard the notes are in. With
  nothing waiting, an idle session ends, unless you typed into it, it has
  an open question, or an answer is on its way to it.
- **Three inputs.** An idea of its workspace labeled `docs`, proposed or open,
  needing nothing from you, with no task queued from it, is taken in once.
  While it waits or the writer is on it, it closes, saying why, when you
  queue a task from the idea, drop it, or mark it done; and when you take
  the label off or it comes to need something first, after which the idea
  enters the queue again once it qualifies. An input closed this way while
  the writer is on it is done at once when its session has ended its turn
  or never started (its launch is called off), and otherwise when the turn
  ends. A decision the writer sent before you changed the idea, read after,
  counts for nothing: your reason and the way back stand. The other inputs
  are drift (below) and your request, `callboard writer ask [--workspace W]
  "<request>"` (or `--file`), at most 4000 characters.

  **An idea whose brief is a document.** Suppose your design file is
  `~/design/setup.md`, outside the repository. Begin the file with the
  reader goal and acceptance criteria. For example, "Walk a first-time
  user through setup. By the last step, they can confirm setup succeeded
  by seeing 'Ready'." The writer reads the document as a proposal and
  uses the goal and criteria when it drafts the docs task's own brief
  and names its readers.

  ```sh
  callboard idea add "Write a first-time setup guide" --workspace acme --brief-path ~/design/setup.md
  callboard idea label I12 docs
  ```

  Use the idea ID printed by `idea add` in place of `I12`. For an existing
  idea, `callboard idea edit I12 --brief-path ~/design/setup.md` attaches
  the document and replaces any text brief. To find the attached file,
  run `callboard idea show I12` and look for `brief: <path>`.
  The new idea in this example is open and has no blocker. Attach the
  document first because adding the `docs` label makes the idea eligible
  for the writer. In the console,
  enter the path in the idea dialog's **Brief document** field. The file
  must exist when you attach it. Callboard reads it each time it prepares
  a writer session for this idea. Edits reach the next session. To find
  the writer's question and its ID, run `callboard attention`.

  - **Readable file.** The prompt names the path and includes up to the
    first 64 KiB (65,536 bytes), ending before any UTF-8 character the
    limit would split. For a longer file it says "this is its beginning
    only". When the reader goal and criteria fit in that excerpt, the
    writer can use them. If a criterion falls beyond the excerpt and the
    writer needs it, it can ask
    `callboard ask --task writer-acme "What counts as successful setup?"`.
    Answer with the question ID, for example
    `callboard answer Q7 "Setup succeeds when the user sees 'Ready'."`.
  - **Unreadable file.** The prompt names the path, says Callboard could
    not read it, and gives the error. For a missing file this can be
    `ENOENT: no such file or directory, open '/home/you/design/setup.md'`.
    If permissions prevent the read, the error can be `EACCES: permission
    denied, open '/home/you/design/setup.md'`. In either case the prompt
    tells the writer, "Do not decide without it: ask the developer for it
    with callboard ask." Reply with the brief text, for example
    `callboard answer Q8 "Walk a first-time user through setup. End with a
    check that they see 'Ready'."`

    For a brief too long to send this way, make the file readable again.
    Restore the file or its read permissions. If it moved, update the path
    with `callboard idea edit I12 --brief-path ~/design/new-setup.md`.
    Run `callboard writer restart --workspace acme` so a fresh session reads
    the file. The question stays open after restart. Answer it with the
    same ID, for example `callboard answer Q8 "I restored access to the
    setup brief. Please use the excerpt in your new prompt."`[^writer-brief]
- **Drift, with no list to keep.** The writer tracks each repository of
  its workspace where a task's PR merged, from the first such merge on,
  checked from that merge's first parent (or the default branch's tip when
  the merge is not in the repository). `writer track <repo>` adds one no
  task changed; `writer untrack <repo>` stops checking it, closes its
  waiting drift, and keeps a later merge from tracking it again. At most
  every 5 minutes per repository, the watcher reads the default branch's
  tip from local refs, the local branch or `origin/<branch>`, whichever is
  ahead; Callboard never fetches. When the tip moved, a change to docs
  only passes, and so does a change to files no doc names. A rename counts
  as both its old and its new path, and every changed path is looked for. Otherwise the
  writer gets an input with the range, the commits, the changed files, and
  the docs that cite them. A doc cites a file by its path, or by a file
  name distinctive enough to count (with an extension, at least six
  characters), found with `git grep` over the docs (`*.md`, `*.mdx`,
  `*.markdown`, `*.rst`, `*.adoc`, `*.txt`, and HTML under `docs/` or
  `doc/`) of every repository the writer tracks. One waiting drift input
  per repository grows to each new tip. The citation check filters what
  reaches the writer; it is not the judgment, and the writer's prompt says
  that a doc can be wrong without naming a file.
- **Its decisions.** For each input the writer does one of three things.
  It starts a docs task: `callboard writer task W<n> --brief-file F --repo
  R --reader "<reader and goal>"... [--track <repo>[@rev][:paths]]...
  [--initiative I] [--title T] [--name N] [--branch B]`. It closes the
  input because nothing needs to change: `writer close W<n> --because
  "<why>"`, which you read in `writer status`. Or it asks you, `callboard
  ask --task writer-<workspace> "<question>"`, and ends its turn; your answer
  is typed into its session like any answer.
- **The docs task.** Callboard checks the ask: the input is this session's
  and in progress; the target and every tracked repository are the
  workspace's (an initiative's, a task's, or one the writer tracks); at least
  one reader; an active initiative of the workspace, named, or the idea's, or
  the workspace's only one; and a branch no checkout, origin, or task has,
  whose worktrees (named by the branch with each `/` made `-`) no other
  task maps to and no directory occupies, named or picked. Then, in one transaction, where the input and its idea
  are checked again (an idea you took elsewhere starts nothing, and closes
  the input): an idea input's idea
  is accepted if proposed; a drift or a request gets a new open idea
  labeled `docs`, proposed by the writer, with the source "filed by
  <agent> (writer, from W<n>: ...)"; and the task is added from the idea
  with the `docs` template, the brief, the readers, and the tracked
  repositories. It is planned from the docs template and started under the
  ready delegation's rules: only when it is not held and waits for no task,
  and through the memory gate, recorded as requested by a delegate with the
  writer's name. A plan that fails leaves the task queued, and says what
  failed.
- **Following it.** `writer status` shows each input's task and where it
  stands (waiting to start, running, its PR, closed) until the task closes
  or its PR merges. The PR body, the behavior-change verdict, `docs
  helped`, and merging stay yours.
- **Memory.** One store per workspace, with notes of four kinds: structure,
  voice, readers, and your decisions. Each change is logged with what
  prompted it and the input the writer was on. `writer remember` and
  `forget` are the writer's; you read the notes with `writer memory
  [--log]`, and correct them by telling the writer.
- **Lanes.** The writer reads only its workspace's repositories (Claude Code
  gets Read rules for them; Codex reads without asking) and takes in only
  its workspace's ideas. Its signals are `writer task`, `close`, `remember`,
  `forget`, and `ask` on its own task. Every other task signal (`submit`,
  `pr`, `done`, `derive`, `idea propose`) is refused. It holds no
  delegation: every developer action is refused from its session, even
  when a delegation names its agent. Its prompt names each forbidden task
  command in full, and says in the same rule that `callboard writer close`
  and `callboard writer task` are its own: Codex's approval review reads
  the prompt, and rejects a command the rule could cover. `writer track`,
  `untrack`, `restart`, and `dismiss` are never delegated. Each signal carries the session it came
  from: a decision from a session that has since ended decides nothing,
  even for an input a restart gave to the same writer, and a question or a
  note belongs to the input its session was given, from the moment its
  launch is created. An answer goes only to the session on its question's
  input; a later session for that input reads it in its first prompt.
- **Turned off,** the writer starts nothing new; an input whose session has
  not started yet waits again, and one whose session started finishes.
- **When it goes wrong.** A session that failed to start (its launch failed
  before it took a prompt, as when the network is down) decided nothing, so
  Callboard starts the input again by itself after 5 minutes, 30 minutes,
  and 2 hours, the rule for every such start (`src/core/again.ts`). The input waits meanwhile, saying why and until when, and
  the queue waits behind it, since the next start would fail the same way.
  `writer retry W<n>` resets its count and queues it by number for
  the next pass. `writer restart` ends the workspace session, requeues
  the input in progress, clears paused delays and counts and tries the
  queue immediately. Failed inputs stay failed until retried or dismissed.
  Launch conditions still apply. The fourth
  failure in a row fails the input. So does, at once, a launch that was
  blocked by a setting, or a session that ran and then failed or exited
  before deciding. A failed input is `[writer-failed]` in attention:
  `writer retry W<n>` queues it again, and `writer dismiss W<n>` leaves it
  for good, recorded as `dismissed`. A turn that ended with no decision and no question
  leaves the input in progress with that reason, shown as
  `[writer-waiting]`, as is an input worked on for over 30 minutes;
  restart can give that work to a fresh session. The writer's questions
  are decisions in attention.
- **In the console.** In Agents, click the writer's row
  (`<harness>-writer`), or pick it and press Enter. Focus moves to
  `writer · <workspace>`, after the profile panes. You can reach that pane
  with `l` even when the writer has no session row. Press `1` to return to
  **sessions**. The **session** field gives the writer's status and,
  while it runs, its terminal attach command. Its **queue** lists inputs,
  and **decided** shows up to ten recent decisions. For an older task,
  look under **docs tasks it started**. It lists every input that
  produced a docs task, closed tasks included, with the input ID beside
  the task. Click an open task's link to follow it in Workstreams. The
  writer pane has no keyboard shortcut for these links. A closed task
  remains as text marked `(closed)`. The console does not open it.
  The **tracks for drift** section lists the repositories
  the writer watches. The ideas view shows the same pane after the ideas,
  and a docs idea the writer took in shows its input.
- **Known limit.** A docs task that changes only comments in a source file
  a doc names, once merged into a tracked repository, reads as drift: the
  check sees a code path change and does not read the change itself. The
  writer reads it and closes it when nothing needs to change.

[^writer-brief]: The path check is at `callboard@bacb8c3:src/ideas.ts:155`.
    `idea show` prints the path at `callboard@bacb8c3:src/ideas.ts:534`.
    The writer takes in eligible labeled ideas at `callboard@bacb8c3:src/writer.ts:494`.
    Each launch builds the prompt at `callboard@bacb8c3:src/launch.ts:594`,
    reads the selected path at `callboard@bacb8c3:src/writer.ts:1200`, and
    limits the excerpt at `callboard@bacb8c3:src/writer.ts:1219`. The prompt
    messages are at `callboard@bacb8c3:src/core/writer.ts:229`. Restart
    queues the input again at `callboard@bacb8c3:src/writer.ts:1355`. The
    fresh prompt lists the open question at `callboard@bacb8c3:src/core/writer.ts:286`.
    Callboard captures read errors at `callboard@bacb8c3:src/writer.ts:1235`.

## Recurring tasks (callboard.73, requested by Yao on 2026-12-03)

A workspace's routine maintenance (a weekly summary, a daily pass over a
notes repository, a weekly research digest) runs on a schedule: at each
due time the watcher queues a task from a saved brief, so the developer
does not start it.

```sh
callboard schedule add <name> --initiative I --every day|week [--on sun] [--after HH:MM] [--tz UTC] --brief-file F
    [--title T] [--template solo|pair|docs|<saved>] [--repo PATH] [--base B] [--branch-prefix P] [--model M]
    [--pr review|auto-merge|auto-merge-unless-asked] [--start] [--catch-up latest|all] [--from YYYY-MM-DD] [--reader R]...
callboard schedule edit <name> [--brief-file F] [--every day|week] [--on sun] [--after HH:MM] [--tz UTC]
    [--title T] [--model M | --no-model] [--start | --no-start] [--catch-up latest|all]
callboard schedule list|show|pause|resume|rm
```

- **A run.** Each due time queues a task in the schedule's initiative and
  repository: its title is the schedule's title with `(due <date>)`, its
  name the schedule's name and the month and day, its branch the prefix
  (the name and a hyphen by default) and the date, its origin `schedule
  <name>`. It is planned from the template (solo by default), with
  `--model` on the role that runs it (the worker, or the author). It is
  `[ready]`, and attention says the schedule queued it and pushes it;
  with `--start`, Callboard starts it as a delegate with `ready` would:
  only when it is `[ready]`, and a launch waits for memory as any does.
  Due times are in the schedule's zone (any IANA name; UTC by default), on
  its wall clock across a change of offset, and read `nowMs()`. A time a
  change back repeats is due at its first instant; a time a change
  forward skips is read with the offset before the change (02:30 on the
  day clocks go from 02:00 to 03:00 is due at 03:30).
- **No pile-ups.** While the last run's task is open, `all` waits.
  Under `latest` the watcher records a skip, the open task's `Schedule` line in
  status says so, and two or more in a row are a `[schedule-skipped]`
  item until that task closes. Due times that all came between two passes
  are one skip record that counts them, and count as that many skips. A run's task that reported done still
  holds the next run until it closes: the developer closes it under
  review, and Callboard closes it after an auto-merge.
- **Missed due times.** Under `latest` with no open task, times missed (the
  watcher stopped, the machine off) queue one run on the next pass, which
  counts them (`covering N missed due times too`). With `--catch-up all`,
  each runs, oldest first, the next once the last one's task closes;
  none is skipped. Pausing stops runs; resuming counts due times from
  then on, so those that passed while paused queue nothing.
- **The window.** The brief's `{{since}}`, `{{until}}`, and `{{previous}}`
  are filled for each run: from the end of the last successful run's
  window (or `--from`, else when the schedule was added) to the run's due
  time, and that run's task, PR, and report (at most 4,096 characters of
  it; see The whole last report). A run
  succeeds when its task reports done, its PR merges, or it closes as
  finished or converged; one that fails (a no-go, an abandon, a discard)
  leaves its window to the next run, so windows never skip or overlap.
  Keeping findings from repeating is the routine's job. Any other
  `{{...}}` in the brief is refused when the schedule is added or edited.
- **The whole last report.** Where the report is longer than
  `{{previous}}` shows, the text ends with the path of a file that has all
  of it, `<home>/previous-reports/<task>.md`, named for the run that reads
  it. Each launch of the run's sessions puts the file there whole, as the
  report was given (`previousReport`), in place of any another session still
  reads, and the session may read that one file: Claude Code gets a `Read` rule, a
  lane a read-only bind, and Codex reads outside its worktree already.
  Closing the task removes it. A session cannot use `callboard report show`,
  which is the developer's. The text and the report behind it are kept on
  the run when it is queued (`schedule_runs.previous`, `previous_report`),
  so the brief, the briefing's section, and the file agree at every launch,
  also after the last run was reopened.
- **Editing.** `schedule edit` changes the brief, the time, the title, the
  model, starting, and catching up, in place: the runs and the window stay,
  and a run already queued keeps its brief. It refuses the PR policy and
  the template, which a run still open reads from the schedule, and what
  makes another schedule (where the work goes, `--from`). It is the
  developer's, as adding is. `schedule show` says when the brief last
  changed (`brief_changed_at`).
- **The next due time after a change.** `changeCadence` keeps outstanding
  times from the schedule's earlier cadences in `owed_json`. `pending`, also in
  `src/core/schedule.ts`, puts them before new times. A new time must be more than half
  the new period (12 hours daily, 3.5 days weekly) after the last retained
  time or, with none, the last handled due time. Weekly to daily also
  excludes daily times up to the edit. Under `all`, retained times run
  first, one task at a time (`nextDueOf`). Under `latest`, the watcher
  takes the last time due (`dueBy`), so one run can cover old and new
  times together. `nextDue` predicts the same choice as `dueStep` in
  `src/schedule.ts`. Resume clears outstanding times and preserves the
  last successful cutoff. Each run keeps the zone it came due in (`schedule_runs.tz`), so
  its date stays the one in its task's title and branch.
- **The briefing.** A run's sessions (worker, author, and reviewer) get a `Scheduled run` section: the
  schedule, the due date, the window, the last successful run, how its PR
  is handled, and that a decision only a human can make goes through
  `callboard ask`, never only in a PR description. A solo run reports with
  `done`, or `done --outcome no-go` saying what failed, which stays open
  for the developer as any `[no-go]`.
- **Pull requests.** A pair or docs run goes through review, and Callboard
  publishes it once the developer approves its body, as any pair task. A
  solo run's routine opens its own PR (a routine's runner may own
  publishing): the scheduled worker may push its own branch, never forced,
  open a PR from it, and record it with `callboard pr`, which a solo task
  takes only from a scheduled run's worker. Its guardrails, its section,
  and its developer preferences say so alike: it pushes that branch
  only, whatever the push policy, and the private-name check still comes
  before every push. The schedule's PR policy:
  - `review` (the default): the PR waits for the developer.
  - `auto-merge`: Callboard merges once the run reported done (solo) or
    its review converged on the PR's head with the journal entry closed in
    it (pair: the PR opens, the author closes the entry with its number,
    and Callboard checks that commit, or the reviewer converges again if it
    changes more), no question is open, and the PR is
    the run's own: in the GitHub repository the task's checkout fetches
    from (a checkout Callboard cannot name on GitHub matches none), its
    head the task's branch there (not a fork's) and its base the task's
    base, as last polled, since a solo run's worker names the PR it
    records. A merged PR that is not the run's does not close its task.
    Nothing merges on a read that failed. Every check on the head
    must have succeeded (a skipped or neutral check counts); a cancelled
    one, one that needs action, or a result Callboard does not know holds
    the merge. A head no check reported on waits 10 minutes, so a CI that
    registers its checks late is not read as having none, and then merges
    only on a read from after the wait, which Callboard asks for once on
    its next pass, whatever the poll interval; after a failed read, the
    watcher's own retry time holds. The PR must be
    mergeable with no requested changes: `gh pr merge <url> --squash
    --match-head-commit <head>`, the head as last polled, as the lead
    merges. It then closes the task
    (`finished` or `converged`); a run that reported done with no PR is
    closed at once. A merge that fails is not tried again on the same
    head.
  - `auto-merge-unless-asked`: the same, unless the run asked the
    developer anything; then its PR waits for the developer.
  Anything that keeps an auto-merge PR from merging and needs the
  developer (a PR that is not the run's, checks that failed or did not
  all succeed, a conflict, requested changes, a closed PR, a failed merge
  or close, a run that asked) is a `[schedule-merge]` item with the
  command to merge by hand, also once the schedule is removed; for a PR
  that is not the run's, the item says to record the run's PR or fix the
  PR's branch or base instead, and never offers to merge it.
- **Errors.** A run that cannot be queued (its repository gone, its
  template removed) is recorded, with why, as a `[schedule-error]` item;
  the next due time tries again.
- **Removing and discarding.** `schedule rm` stops new runs and frees the
  name; a run already queued goes on, and the history is kept. Discarding
  a run's task fails the run, so its due time is not queued again.
- **Where it shows.** `schedule list` and `show` (a session reads only its
  own workspace's), status's `Schedule` lines on a run's task (under an
  auto-merge policy, also why its PR is not merged yet), and in the
  console's ideas view a `schedules · <workspace>` pane per workspace: each
  schedule's cadence, template, policy, last run, next run, and state, and
  its recent runs.
- **The simulator.** A run configured with `schedule` (never drawn from a
  seed) adds a daily schedule beside the pair task, half-day clock jumps,
  and the developer closing runs and pausing the schedule; the `schedule`
  invariant holds after every event: at most one run of a schedule has an
  open task, runs come only at its due times and in order, and each
  queued run's window starts where the last successful one ended.

## Stripped copies of the sources (callboard.247)

Node strips the types from about 100 files each time `callboard` starts, which
was most of a start's CPU time. `bin/callboard` now loads
`src/copies-preload.cjs` first. For each `.ts` file of the checkout's `src/`
and `test/`, it reads the source, takes its SHA-256, and gives Node the copy of
that name. With no such copy, it strips the source and writes one. There is
still no build step.

- **Never old code.** A copy's name is its source's content, so an edit, a
  pull, or a branch switch gives another name, whatever the files' times say.
  Node still finds modules in the real tree, so a deleted file is not found.
- **Paths, lines, and columns** are the source's: a module keeps its source's
  URL, and stripping leaves spaces.
- **Whole copies only.** A copy is written to a file of its own and renamed. It
  ends with a line that names its source's hash, and one without that line is
  not used.
- **Failures change nothing.** A copy that cannot be read or written leaves the
  file to be stripped in memory, as before.

| Under `<home>/code/` (mode 0700) | Holds |
| --- | --- |
| `own/<node version>/` | copies from every checkout that uses this home |
| `lanes/<checkout>/own/` | what a lane sees: copies of the installed checkout's sources as they are now, and nothing else |
| `tmp/` | files being written |

**Lanes.** A copy keeps its source's comments and strings, so the store in
`own/` would show a lane text from checkouts it does not see. A lane gets its
own directory instead, read-only. Callboard fills it before each lane starts,
removing every copy that matches no current source. If that fails, the lane
starts with no copies and strips in memory. A watcher pass fills it again when
a source changed. Until that pass, a running lane can still read the text as it
was just before the edit. A link inside `src/` is not followed.

**Old copies.** Once a day a pass removes copies written over 30 days ago, and
the lanes' directory of a checkout that is gone. A running process has its code
in memory, and strips what it loads later, so removal breaks nothing.

Node's compile cache would save a little more, but it matches a file by size
and CRC-32, not by content, so it is not used.

## Stored data

SQLite holds:

- assignments, launch intent and outcomes, and submissions
- each round's number, agent, role, verdict, commit, and sha256 hash
- handoffs: trigger, round, commit, round hash, exact prompt, and the
  sent, read, and acted-on times
- questions, with their kind, a PR body's title and the version you
  approved, and the versions of a document a question carries: the asker's
  copy and your edit, each also a read-only file under `<home>/documents/`
- predictions and your marks, and timestamped events
- which tasks each task waits for (`task_after`), and its place in its
  initiative's queue (`tasks.queue_place`); a task's earlier briefs
  and titles, in its `brief` and `title` events
- acknowledged convergences (task and round), solo workers' reports and
  whether you acknowledged them, and the keys of attention items already
  pushed through notify-command
- each closed task's outcome, reason, and time, and whether Callboard
  created each participant's worktree
- the developer's preferences by layer, the preferences section each
  launch's briefing carried, and the section appended to each handoff
- launches waiting for memory, each launch's temp directory, the sweep's
  cleanup findings, and the time of the last pass
- who asked for each launch, and for each launch waiting for memory; a
  briefing too long for the command line, as a file under
  `<home>/briefings/` until its session is closed
- for docs tasks: tracked repositories and their pins, each session's
  tracked worktree, readers, skill invocations (observed or declared, with
  the launch and time), cached check results with your decisions, what
  each convergence was checked against, and your read of it
- for each workspace's writer: its inputs (`writer_inputs`), the
  repositories it tracks with why and the last check of each
  (`writer_repos`), and its notes and their log (`writer_notes`,
  `writer_memory_log`)
- each task's PR as last polled (`prs`), its body included, and each
  private-name check by commit (`private_checks`), whose names only the
  unscoped views show
- each push, PR, and body Callboard published, or failed to, with the error
  and the command to run by hand (`publishes`)
- the developer's delegations, each delegate's status lines
  (`delegate_notes`), its announcements that it is about to type into a
  session (`typing_claims`), when each typed hold began, the items
  the developer took back (`take_backs`), and each message a delegate
  typed with callboard say (`says`), with its text and the evidence that
  the session submitted it
- each change to a round the developer acknowledged (`round_change_acks`)
- each workspace's schedules (`schedules`), removed ones kept, and every
  due time Callboard acted on (`schedule_runs`): the window, the task it
  queued or the open task it skipped for, why none was queued, and what
  Callboard's merge of its PR did
- for each launch's transcript or rollout, the offset the watcher read to
  and the latest reading (`session_usage`): model, effort, tokens in
  context, and Codex's rate limits; each
  response's tokens by class, model, and time (`usage_calls`), and each
  subagent transcript's type and description (`usage_subagents`); and,
  as files under `<home>/status/`, the figures each Claude session's status
  line received (rate limits, context window, effort). No text from either

Hook events store only the event name, session ID, transcript path,
notification type, the Callboard nonces found in prompt text, and whether
some prompt was harness-internal or typed without a tag. For a
skill tool, the hook passes on the skill's name, kept in `skill_uses`. They
store no prompt text and no environment values.

## Not in M1

- Artifacts, knowledge capture, repo norms, TODOs, and the cold-project
  view, as the letter scoped them out. A task's own PR is watched (see
  After convergence), but review threads are not yet rounds.
- Enrolling sessions started elsewhere. `callboard assign` records an
  external session for predictions in shadow mode, but it never makes that
  session deliverable.
- A terminal board. `status`, `attention`, and the web console are the
  views; a tmux-pane fallback for the console is a later task, rendering
  the same view model (`src/board.ts`) as text.
- A per-account filter beyond `status --workspace`.

## Ideas (callboard.44, decided with Yao on 2026-11-30)

Ideas are work discussed but not yet scheduled, kept in Callboard so the
developer chooses the next work from one list instead of reconstructing
it from conversations, design documents, journal entries, and PR bodies.
`callboard idea` keeps them in the `ideas` table, each shown as `I<n>`,
with a workspace (required), an optional initiative, a one-line title, a
brief (text, or the path of a design document), a blocker (`none`,
`decision`, `task`, `idea`, or `outside`, with the task or idea it waits
on and what it waits for in words), the day it was first discussed, a
source, and free-form labels (`idea_labels`, any number per idea, with no
fixed meaning). A parent idea holds the stages of a staged design
(`idea split`).

Status is `proposed`, `open`, `done`, or `dropped`. Done and dropped are
the developer's marks: closed tasks never make an idea done, because they
do not prove it is finished. A dropped idea keeps its reason and is never
deleted, so nobody proposes it again. Tasks point at their idea
(`tasks.idea`); `idea queue` adds one with `task add --idea`, the idea's
title and brief as its defaults, as many times as the idea needs. The
shown status of an open idea is "in progress" while any of its tasks is
open, or any of its stages is in progress, with the tasks' progress
("3 tasks: 2 merged, 1 running") and a parent's stages'. The pure rules
are in `src/core/ideas.ts`.

Agents propose: `callboard idea propose --task <task> "<title>"
[--note-file F]` is a signal, through the spool like `ask`, from the
session's own task only; the idea lands as `proposed` in that task's
workspace, with the agent in `proposed_by`. The briefings name it in one
line, so work for later goes there and not into a PR body, a reviewer's
finding, or a worker's report. An agent reads
`idea list` and `idea show` for its own workspace only; every other `idea`
command is the developer's.

The console's ideas view (`:5`) is a table (labels, ID, title, status
with progress, blocker, first discussed, source), proposed ideas first,
then newest first discussed, filtered by status, blocker kind, and label;
done and dropped ones show with `A`. The pane beside it shows the picked
idea's brief (rendered as Markdown, or the document's path), its tasks,
and its stages. Its keys queue a task (the new-task form, prefilled), edit,
label, split, mark done, drop with a reason, accept a proposal, and
reopen; each runs `callboard idea` or `task add --idea`. Ideas are not in
attention: they are a list to choose from, not something waiting on the
developer. The tab's title carries no count: the proposed ones and the
open ones that need the developer show in the Ideas view.

An open idea whose blocker is a decision of the developer's takes an
answer (callboard.50): `callboard idea answer I<n> "<text>"` (or
`--answer-file F`) keeps the answer in `idea_answers` with its time and
the blocker's text it answered, so the history reads as question and
answer, and clears the blocker. With `--queue [task add options]` it adds
the task first, as `idea queue` does, so a refused task add leaves the
idea as it was. A proposed idea is accepted first; a done or dropped one
is reopened first; an idea blocked on a task, another idea, or something
outside takes no answer. In the ideas view, `a` on such an idea opens a
dialog built like the PR-body approval dialog: the question as its
heading, the idea's title, source, first discussed day, labels, tasks so
far, earlier answers, and brief (rendered, or the document's path), and
one box, with Answer, Answer and queue (then the new-task form from the
idea, as `q`), Drop (the box's text is the reason), and Cancel. The draft
is kept per idea, as the PR-body dialog keeps its drafts. The idea's pane
and `idea show` list its answers.

The command line does the same for a named idea or the picked one:
`:queue`, `:accept`, `:done`, `:drop` (`:drop I3 WHY` without the
dialog), `:reopen`, `:label` (`:label I3 WORD...` adds labels), `:split`,
and `:e I3` to edit. Tab completes the ideas each command can act on,
then a repository after `:queue I3` (those of its initiative) and the
labels in use after `:label I3`. A command that stops because it needs
one more argument, such as `:queue I3` when its initiative has several
repositories (or `q` on that idea), opens the command line again with
what was typed and a space, and the hint under it says what to name, so
Tab completes there instead of switching views. The "Tab completes" hint
shows only while the command line is open.

Operator decisions · [callboard@fe26427:src/db.ts:1740](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/db.ts#L1740) · [callboard@fe26427:src/background.ts:161](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/background.ts#L161) · [callboard@fe26427:src/message.ts:199](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/message.ts#L199) · [callboard@fe26427:src/engine.ts:276](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/engine.ts#L276) · [callboard@fe26427:src/core/ghwrites.ts:135](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/core/ghwrites.ts#L135) · [callboard@fe26427:src/publish.ts:411](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/publish.ts#L411) · [callboard@fe26427:src/publish.ts:1233](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/publish.ts#L1233) · [callboard@fe26427:src/core/testqueue.ts:312](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/core/testqueue.ts#L312) · [callboard@fe26427:test/changed.ts:48](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/test/changed.ts#L48)
