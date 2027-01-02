---
status: open
opened: 2027-01-02
updated: 2027-01-02
prs: []
---

# Grow the simulator, part 2: tmux and GitHub that do not answer

Callboard task `callboard.297`, branch `sim-silence`, for idea I393. Single-PR
lifecycle. This is the plan, for review before any code. Part 1 and the split
into parts are in `2026-12-29-sim-close.md`.

## Goal

The simulator runs a task while tmux and GitHub are slow, silent, or out of
reach, and checks after every event that Callboard takes no silence for an
answer: a session is not ended, a PR is not missing, and a prompt is not
undelivered because nobody answered.

## What the simulator does today

- `SimRuntime` (`test/sim/runtime.ts`) replaces `inspect`, `status`,
  `deliver`, `kill`, and the rest of the tmux adapter. It always answers. So
  the adapter's own code for a tmux that does not (its timeout, its 10 s
  pause, its look where a session was started) never runs in the simulator.
- A pass waits up to an hour for the scripted `gh`, and nothing in the script
  fails, comes late, or loses an answer.

## Evidence

Measured on 2027-01-02 at a load average of 6 to 11, with a throwaway model
in a scratch copy of `3ba97de3`. Nothing of it is on this branch.

**The real adapter runs on a modeled tmux.** With a model in place of the
`tmux` program only, seeds 4, 9, 11, 18, and 30 closed with no failure.

**Both tmux bugs show.** tmux went silent before a call, one time in fifty,
for one to four calls. The probe looked for a running session recorded as
`offline`.

| tmux | Code | Seeds that show it |
| --- | --- | --- |
| Does not answer | As it stands | 0 of 8 |
| Does not answer | #183 put back | 5 of 8 |
| Looked for at another path | As it stands | 0 of 4 |
| Looked for at another path | #264 put back | 2 of 4 |

#183 had to be put back whole. With only its reading of a timeout as "no such
session" put back, none of 4 seeds showed it: the check #264 added asks tmux
again, and the adapter's pause makes that fail.

**The outage of 2027-01-02, at every point.** Seed 9 with the PR flow makes 12
or so calls to GitHub. With a 12-minute outage starting at each of the first 11
in turn, every run ended with the PR opened and marked ready, and closed. So
did one whose `gh pr create` reached GitHub and lost its answer: one PR.

**Cost.** A run of that seed takes about 3 s of CPU, and 4.4 to 5.5 s with an
outage. All 11 points take about 50 s, too much for `npm test`.

## The model

### tmux

A new `SimTmux` models the server, below the adapter: it answers the commands
Callboard sends (`display-message`, `paste-buffer`, `kill-session`, and so on)
from the simulated sessions. Everything above that is the real adapter.

| Event | What happens |
| --- | --- |
| tmux stops | Each call takes its 10 s and fails. What it asked for is kept, in order. |
| tmux goes on | What was asked happens now, in that order, except `load-buffer`, which left nothing when #183 measured it. |
| The watcher looks elsewhere | Its calls go to another socket path, with no server there or with a server that has none of the sessions. |
| The server is replaced | Another server answers at the same path, and the first runs on with its sessions. |
| The right server again | Undoes either of the last two. |

Any of them can come between any two calls, inside a pass or a command. The
watcher and the developer's commands get an adapter each, since they are two
processes: only the watcher looks elsewhere, and each has its own pause after
a timeout.

### GitHub

A new `SimGithub` answers in the simulator's process, as `test/gh-here.ts`
does for other tests, so no run waits for a real process. `git push` still
runs the real git, into the local origin. It also answers the read of a CI
run's jobs, which the script does not.

GitHub has two sides, **publishing** (the push, the PR, its text, ready, and
what they read first) and **polling** (the PR and its CI run). Either or both
can be:

- **out of reach**, so each call fails at once in the words of `gh` or git;
- **slow**, so a call stays open over passes. GitHub then acts, and answers,
  as two events of their own. Time can pass either limit of a call;
- **losing answers**: GitHub acts, and the connection breaks or the call's
  process is gone.

### The developer

They also run `callboard pr retry`, when attention lists `[publish]`. Nothing
else is new: an outage should need nothing from them.

### Options and seeds

`withSilence(cfg)` adds this to any configuration, from a random stream of its
own, and `npm run sim -- --silence` explores it, alone or with `--closing` and
`--drafts`. `configFor` does not change, and runs without the option keep the
old runtime and script, so their event logs stay the same.
`npm run sim -- --outages` runs one seed once for each call to GitHub, with a
12-minute outage starting there.

### Changes in `src/`

Three places, with no change in behavior outside a test:

- `src/adapters/tmux.ts`: running the `tmux` program, and waiting, become two
  protected methods.
- The same file: the two readers of `/proc/net/unix` share the path that tests
  can already set for one of them.
- `src/github.ts`: an answer given by a test may be "later", and a test may
  stand in for the wait. A call answered later has a real process that only
  sleeps, so the code that recognizes and ends a call's process runs as it is.

## The rules checked

The world judges each from its own record of sessions, arrivals, and what
GitHub holds, never by what Callboard believes. Each comes with a bug that
breaks it. Names in parentheses are where the fix is now.

### tmux

1. **A silent session is not an ended one.** While a session runs, on
   whichever server, Callboard does not record it as ended, offline, or never
   started. *Bugs: #183; #264; the check for a replaced server removed
   (`anotherServer`).*
2. **One session for a role.** No role has two sessions running at once.
   *Bug: a launch tmux did not answer is recorded as failed, so it can be
   started again (`askForSession`).*
3. **One arrival.** This is invariant 2, judged when the text reaches the
   session, which may be long after Callboard sent it. No session gets a
   handoff twice unless the developer resent it, and with `--closing`, the
   watcher's `/exit` arrives once. *Bugs: a prompt that timed out goes back to
   waiting; the earlier `/exit` is forgotten (`exitTyped`).*
4. **Perhaps typed is not "not typed".** From the request for the paste to the
   answer to the Enter, any call with no answer leaves the handoff uncertain,
   until a receipt or the developer settles it. That holds right after the
   pass, before anything arrives late. It covers the look-up of the session's
   pace between the two: when that times out, the adapter's pause keeps the
   Enter from being sent, and the text stays in the input box. A timeout of
   `load-buffer` alone typed nothing, so that handoff goes out later as usual.
   *Bugs: `deliver` drops `unsure` after an unanswered paste; the same, only
   after an unanswered Enter.*
5. **Silence stops the pass, and is said.** After a call with no answer, the
   pass types nothing more. Attention lists `[tmux]` after that pass, and no
   longer after one that tmux answered throughout. *Bugs: a pass types again
   once the 10 s pause is over, which #183's review found; the item is
   never cleared.*

Invariants 1 and 3 hold as now, on arrival too. Invariant 5 holds with
`--closing`, where a kill that was not answered may still happen.

### GitHub

6. **One PR.** GitHub never holds two PRs that Callboard opened for the task.
   *Bug: #181's second half, a create whose answer was lost is made again
   without a look.*
7. **What is recorded happened.** A push, a PR, a text, or a ready is recorded
   as done only if GitHub did it. A PR's recorded state is one GitHub had
   since that poll began, and a read that failed changes none of it. *Bugs: a
   write whose process is gone counts as done; a failed poll drops the PR.*
8. **GitHub's silence holds up nobody.** One pass waits at most 3 s for
   GitHub in all. *Bug: #181's first half, no limit on the wait.*
9. **An outage ends by itself.** Each approval is carried out once GitHub
   answers again, with no `pr retry`, and `[github]` then goes. *Bugs: a broken
   connection is not known for an outage (I495); a failed publish gets no next
   try.*

Rule 9 is judged by what GitHub held, not by how the run ends:

- **Carried out** means that GitHub once held the PR open and ready, on the
  converged commit, with the approved text. The world notes when it first did,
  and the note outlives the merge and the close.
- **An approval stops counting** when a newer one or a newer submission
  replaces it, or the developer closes or abandons the task, or merges the PR
  as it is. While the task is parked, it waits.
- **The drain.** A run that would end with an approval still to carry out goes
  on first: GitHub and tmux are back, and the clock moves past the longest
  pause (30 minutes) three times, with a few passes and the sessions' steps
  after each. The developer does not merge or close meanwhile. This depends
  only on the world's note, so it happens in a quiet run too, and when Callboard
  has recorded no next try.
- **No help.** The developer runs `pr retry` only when `[publish]` asks, and the
  world notes each. `[publish]` may ask only where a call's process was lost. If
  it asks after nothing but an outage, the rule fails, whatever follows.

The `publish` rules hold as now, and are checked both when Callboard asks and
when GitHub acts, since an approval may have been replaced in between.

Rule 9 is the only one about progress. The others of that kind are I394's.

## Tests

- **`test/sim-silence.test.ts`**: about ten driven scenarios, which between
  them fail on every bug above; one may cover several. One more run takes the
  task from approval to merge, and every kind of call to GitHub on the way
  first meets an outage. Its PR merges at the end, and rule 9 is judged by the
  note from before. One scenario pastes, times out on the
  Enter, and looks at the handoff before tmux goes on; another does the same at
  the pace look-up, and a third at `load-buffer`.
- **`test/sim-silence-seeds.test.ts`**: about four seeds, chosen so that
  together they take every event.
- **Unit tests** of the changes in `src/`.

No end-to-end test goes. `test/e2e-tmux-stuck.test.ts`, and the unit tests
`test/tmux-timeout.test.ts` and `test/tmux-unreachable.test.ts`, check the
real tmux that this only models.

### Time

| What | CPU, estimated from the probe |
| --- | --- |
| About 10 scenarios, at 2 to 3 s | 25 s |
| The run with an outage at each kind of call | 8 s |
| Four seeds, at about 5 s, with their drains | 22 s |
| Total | 55 s, of the 60 s allowed |

If it comes to more, seeds go first. Neither file may pass the 75 s in
`test/cpu-limits.json`.

### Files

New: `test/sim/silence.ts` (the option and the rules), `test/sim/tmuxserver.ts`,
`test/sim/github.ts`, and the two test files. `scheduler.ts` has 915 lines of
1,000 and gains the events and the choice of model, about 50 lines. Small
edits go to `developer.ts`, `drive.ts`, `invariants.ts`, and `main.ts`, and
`docs/agents/tests.md` gets the options.

## Decision Criteria

Written before the implementation.

1. Each bug named above, put back in a scratch copy, fails
   `test/sim-silence.test.ts` by the rule written for it. A rule that no bug
   breaks is not done.
2. At least 500 seeds of `--silence`, 200 of them with `--closing`, and the
   whole of `--outages` end with no failure but known issues. Each new bug in
   Callboard is fixed here if the fix is small, in a commit of its own with
   its shrunk run as the test. Otherwise it goes in `known.ts` with its
   regression and an idea.
3. The seeds and regressions `npm test` runs today give the same event logs
   before and after.
4. A seed of `--silence` gives the same log twice, and on replay.
5. The files added to `npm test` use at most 60 s of CPU.

## Tests first

Each rule is seen failing with its bug put back, and the submission quotes the
failures. Each change in `src/` starts with a unit test that fails without it.
A bug found in Callboard starts with its run, failing.

CI runs the full check, since the tmux adapter changes. I run the quick check.

## Risks

- **The model may be wrong instead of Callboard.** In part 1 several first
  failures were the simulator's. Each failure is traced in the code before it
  is called a bug, and the model follows what #183 measured of tmux 3.6.
- **Real time.** The process standing in for a slow call is the one real
  process whose timing could matter. It starts before the pass goes on and
  ends only on an event or at Callboard's own limit. Criterion 4 checks it.
- **The other stack changes `World` too** (I396). Hence new files, and few
  lines in the shared ones.

## Not covered

- Someone else editing the PR during an outage, failing checks, and conflicts:
  PR watching, I395.
- A tmux that answers each call slowly, but in time.
- `callboard cleanup`, the console, and lanes while tmux is silent.

## Review of the plan

Round 1 found that rule 9 asked for an open PR at the end of a run, where a
healthy run has merged it, and that a quiet run could end before a retry was
due and hide that none was. It is now judged by what GitHub held, after a drain. It
also found that rule 4 covered an unanswered paste and not an unanswered Enter.

## Outcome

Open: the plan is under review.

## Appendix: Skills Invoked

- `superpowers:using-superpowers`: loaded at the start of the session.
- `engineering-journal`: this entry.
- `superpowers:receiving-code-review`, `review-exchange`: the review rounds.
