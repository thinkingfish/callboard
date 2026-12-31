---
status: shipped
opened: 2026-12-31
updated: 2026-12-31
prs: [247]
---

# Tests that fail only for a fault, and counts that say what is so

Callboard task `callboard.273`, from ideas I531, I530, I507, and I438. Single-PR
lifecycle for the branch `true-counts`, which merges this entry.

## Goal

A test fails when the change is wrong, not when a signal comes late. A reworded
prompt fails in seconds, not first in CI. Skill coverage and `callboard tests`
count what is there.

## Decision Criteria

- Each idea is reproduced on main before its fix, and its test fails first.
- The new test of prompts fits in the quick check: a light file, at most 2 s.

Main was `19e8f17e` when the work began. The branch was then rebased onto
`18163cf5`.

## The rename that met a late signal (I531)

`callboard workspace rename` takes in the spool and then refuses while a signal of
the workspace waits. A session's hook runs as a process of its own. When
Callboard ends the session, that process goes on and writes its signal. A signal
written between those two steps refuses the rename, which is right.

The test waited only until no session was left. With a hook held back and
released between the two steps, by a temporary patch, it failed with CI's
message. So did "the writer takes no input while its folder has still to move",
which has the same gap. The file's other renames are refused for a running
session, or run before any session starts, so no signal reaches them.

`sessionsOver` in `test/helpers.ts` waits, with passes, until no session is left,
three scans in a row find no process of the home but its tmux server, and the
spool is empty. Its own test holds a hook open and checks that the wait lasts.

## Codex sessions that read a skill's file (I530)

Coverage counted only calls of a skills server (`McpToolCall`). Codex 0.179 records
each shell command as a `CommandExecution` item, with its own reading of a simple
command: `read`, `list_files`, or `search`. It gives a longer one, such as
`cat SKILL.md; date`, as `unknown`, or with nothing.

- A command that names a `SKILL.md` counts as a read, kept in `skill_uses` as
  `read`, when its output shows the file: the whole front matter with the skill's
  `name:`, then at least five lines of text with a heading in them, before the next
  front matter. A listing shows less, and so does a look over the skills'
  descriptions, in a loop or with `head`. A search shows less too, unless it prints
  that much around its matches (`grep -C 99`), and then it counts.
- A skill's file quoted in a code block of another's is an example, and no read.
- Measured on the 47 skill files installed here: each file shown whole gives its own
  skill and no other, but for one that has no heading, which is not counted. All 47
  front matters shown together give none. Before round 7 of the review they gave 46.
- The first versions judged the command line instead. Rounds 1, 3, and 5 of the
  review each found lines that such a reading credits and that show nothing of the
  file (`cat SKILL.md || true` for a missing file, `sed -n '/^name:/p'`,
  `sed 5q README.md SKILL.md`). A command line does not say what a session saw, so
  that parser is gone.
- Codex keeps a command's whole output: 13,780 characters for a file of that length.
  A read that starts below the front matter is not counted. A look at a front matter
  followed by another file's text, with a heading in it, would be.
- The coverage total says how many hits are only reads, the `--turns` export has
  a `skills_read` column, and `docs show` says "read from its SKILL.md".
- The usage reader's version goes up, so each log still kept is read once more
  and past sessions are counted.

### The five calls matched as text

The brief allows no real session log outside this task, so the logs of
callboard.212, .238, .243, .256, and .263 were not opened, and their cause is
**not confirmed**. What was done instead: eight Codex 0.179.0 sessions were
started for this task and their logs read, three of them with a review
request's own sentence about the skill.

- Codex calls tools from a script. Several scripts name a skills tool and
  `review-exchange` and call neither, such as
  `ALL_TOOLS.find(t=>t.name.endsWith('__review_exchange'))`, which looks the tool up.
  Matched as text, these look like calls.
- Every completed call left an `McpToolCall` that main already counts. One call
  was cut off by the experiment's time limit, and left no such record.

So the likely cause is that the five named the tool without a completed call, and
they stay uncounted unless they also read the file. A test holds that shape. Once
this runs, `callboard usage --measure coverage --list-missing review-exchange`
shows which of the 18 are still missing.

## Rules of fake agents (I507)

`test/prompt-rules.test.ts` renders every prompt of the prompt modules in
`src/core/`, reads each `match` rule in the end-to-end tests and their helpers,
and fails for a rule with an alternative that no prompt matches. It names the
file and line. It also fails for a new prompt function it does not render. It
takes 0.7 s, and is in the core that every pick runs.

With `answered in round` reworded, as on callboard.261, it names five rules in
0.7 s. Five other rewordings, in the prompts of the author, the parked session,
and the advisor, were each caught too.

Its limit: a rule passes when any prompt matches it. Four rules match more than
one kind of prompt (`Do not push it`, `answered your question`, `The developer
answered`, and `task demo\.2`), so a change to one of those kinds can pass.

## The test queue's counts (I438)

`callboard tests --workspace W` counted the workspace's runs first and the rest
after them, so a run that held the queue could stand behind "0 running".

- The figures count every run: `1 running (not of this workspace)`.
- A waiting run's `why:` line ends with the runs in progress it waits for, by
  kind and time left. It names a task only for a run that is listed.
- A run started by hand in a worktree of the workspace's repository, of no task,
  is listed with its folder. A run from a session of another Callboard home is
  not, whatever its folder.
- The console's pane says the same.

The runner's own waiting line in `npm test` output is unchanged: it knows no
workspaces.

## A time after midnight

Added by the lead while the task ran: main's CI failed at 21:3x UTC on
2026-12-31 (run 53041252364). `status` prints a time of another day with its
date, and `turn-errors` expected a bare `HH:MM` for the next try.

Each message that prints such a time (`clock` in `src/view.ts`) was compared with
the tests that match it. Two more expected a bare time: `start-again` and
`e2e-launch`, both for a failed start's next try. All three now accept the date,
as the other tests do.

A sweep with `CALLBOARD_TEST_MIDNIGHT=1` finds the last two, but not
`turn-errors`: its clock starts at 23:59, and the test is past midnight before it
looks. With the clock at 23:00, 19 unit files that read or set times pass.

## Results

Each test failed before its change:

| Test | Failure before |
| --- | --- |
| `e2e-workspace-rename`, "with a pair…", hook held back | `1 signal from workspace acme's sessions waits to be taken in` |
| the same file, "the writer takes no input…", hook held back | the same message, status 2 where 70 is expected |
| `home-cleanup`, "sessions are over only once…" | `true`, expected `false`: the wait ended with the hook still running |
| `docs`, "a Codex session whose command showed…" | `[]`, where the skill is expected |
| `usage`, "a skill a Codex session read from its file…" | no `read` use recorded |
| `testqueue`, "a workspace's view counts every run…" | `Test queue: 0 running, 1 waiting; other workspaces' runs…: 1 running` |
| `docs`, "a command that lists, searches…", against the code rounds 5 and 7 reviewed | the skill, where `[]` is expected |
| `testqueue`, "in the console, whose times are whole minutes…", after round 1 | `past its usual 15m`, with 20 s left |
| `testqueue`, "with nothing of the workspace…" and "a run in a worktree of no task…" | "No test run is in progress", and an empty list |
| `console-page`, "the agents view lists the test queue…" | `2 running`, expected `3 running (1 not of this workspace)` |
| `turn-errors`, "a turn that ends on a connection error…", at 23:00 | `go on at 2027-01-01 01:35` |
| `start-again`, "a session that failed to start…", and `e2e-launch`, "a reviewer that failed to start…", at 23:59 | `starts again by itself at 2027-01-01 00:04` |
| `prompt-rules`, with `answered in round` reworded | five rules named |

`docs`, "a script that names a skills server's tool…" passed before the change
too: it holds what main already did right.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging` — finding the window the late signal falls in, and what Codex records.
- `superpowers:test-driven-development` — failing tests before each fix.
- `engineering-journal` — this entry.
