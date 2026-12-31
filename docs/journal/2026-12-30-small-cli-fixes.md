---
status: shipped
opened: 2026-12-30
updated: 2026-12-30
prs: [223]
---

# Refuse unknown workspace names, clarify waiting messages, and stop crashing on closed output

Callboard task `callboard.225`, from ideas I335, I373, I262, and I261.
Single-PR lifecycle for the branch `small-cli`, which merges this entry.

## Goal

A mistyped workspace name is refused, not read as a workspace with nothing in
it. Messages about a wait say what is waited for and when to act. A command
piped into `head` or a pager ends quietly. `callboard help` lists every kind of
delegation.

## Decision Criteria

- No command that takes `--workspace` accepts a name there is no workspace of.
- No command prints a stack trace, or loses work it would have done, when its
  output's reader goes away.
- Each report is reproduced before its fix. One already fixed is left out.

## Unknown workspace names (I335)

Every command that takes `--workspace` was run against a test home with a
misspelled name (`acmee`) and with an empty one, as an unset shell variable
leaves it.

These accepted a name they should refuse, and now refuse it with
`no workspace <name>`, exit status 2, and no change:

| Command | Misspelled name, before | Empty name, before |
| --- | --- | --- |
| `ack --all` | "nothing to acknowledge", status 0 | the same |
| `close --all` (`--yes` too) | "nothing to close", status 0 | the same |
| `instruction change`, `instruction end` | ignored, and the change was made | the same |
| `idea add` | refused | took the only workspace there is |
| `idea show` | refused, as "no idea I1 for workspace acmee" | ignored |
| `digest`, `digest list` | refused | ignored |

These refused both already, and are unchanged:

- `initiative list`, `initiative add`, `task later`
- `schedule list`, `show`, `pause`, `resume`, `rm`
- `idea list`, `idea edit`
- `advisor status`, `briefings`, `memory`, `restart`
- `writer status`, `ask`, `track`, `untrack`, `memory`, `restart`
- `derive list`, `message list`
- `delegate add`, `rm`, `list`, `handoff`
- `instruction add`, `instruction list`, `worknote list`, `ask --as`
- `pref set`, `unset`, `keep`, `confirm`, `show`
- `status`, `agents`, `usage`, `usage export`, `attention`, `delegated`
- `resources`, `gc`, `tests`, `console`, `watch --console`

`schedule resume` was read in the code, where it shares its check with `pause`.
So were `instruction use` and `worknote add`, `change`, and `done`: only a
delegate runs them, and the delegate check refuses a workspace where it holds
no delegation.

## Waiting messages (I373)

- **An unsure write.** The item said to retry "once it does not" run, but an
  unrelated job in the session keeps `ps` from ever coming back empty. It now
  says to retry once none of the processes listed is Callboard's `git`, `gh`,
  or `ghwrite.ts`. The last is the helper that starts `gh`, so a list that
  shows only it is still a write under way.
- **A scheduled merge.** `status` on an auto-merge run's task has a `Schedule`
  line with the reason: `not merged yet: <why>`, or `not merged by itself:
  <why>` where it needs the developer. The words are the ones the merge itself
  decides by (`mergeStand`), so the two cannot disagree. A write to GitHub under
  way comes first, as it does for the merge: `merging PR #11 of ops.1, begun at
  <time>, is not settled yet`. The first version said nothing then, or when
  nothing held the PR and a pass had still to take it up; review round 1 found
  the former.
- **An unanswered PR read.** It was said only on the `Check` line, which a solo
  task does not have. Without that line, the `PR` line says it. Only a
  scheduled run's solo task can have a PR.
- **A launch waiting for a fetch: already fixed, left out.** `status` was
  reported to say it "starts by itself once memory is available". On main at
  `9dc8472`, a launch held by a slow fetch reads "fetching origin/main, which
  has not answered yet; starts by itself once the fetch ends". `37c2b29` (#214)
  fixed it.

## Closed output (I262)

Node reports a write to a pipe with no reader as an `error` event on the
stream. Nothing listened for it, so any command that printed crashed with
status 1. It reproduced with `help`, `status`, `plan`, `idea add`,
`handoff list`, `watch`, and `check`.

One handler, installed where `src/cli.ts` starts as a program, covers every
command:

- The rest of the output is dropped and the command goes on, with its own exit
  status. Exiting at once was rejected: `callboard check | head` would leave its
  tests running with nothing recorded.
- `watch` and `console` never end by themselves, so they stop. The error
  arrives between two turns of the event loop, and a pass is one turn, so a
  pass is never cut short.
- Any other write error, such as a full disk, still fails as before.

## Help (I261)

`delegate add` in `callboard help` lists `tests`. A test compares the list with
`DELEGATION_KINDS`, so a new kind cannot be left out.

## Results

Each test failed before its change, for the reason the report names, and passes
after it:

| Test | Failure before |
| --- | --- |
| `test/cli-closed-output.test.ts` (3 tests) | `Error: write EPIPE`, status 1 |
| `test/cli-workspace.test.ts`, "refuses a name there is none of" | `ack --all --workspace 'acmee'`: status 0, expected 2 |
| `test/cli-schedule.test.ts`, "auto-merge: Callboard merges…" | no `not merged yet` line in `status` |
| `test/cli-schedule.test.ts`, "status says on a solo run…" | the `PR` line ends at the URL |
| `test/cli-slow-github.test.ts`, the two unsure-write tests | the old "once it does not" |
| `test/cli-delegation.test.ts`, "callboard help lists every kind" | `tests` missing |

The closed-output tests give the command a pipe with no reader from the first
byte, so they do not depend on how fast `head` exits.

The failures were taken with each test file run on its own, on the source at
`9dc8472`: `node --disable-warning=ExperimentalWarning --test
--test-reporter=spec [--test-name-pattern='<title>'] test/<name>.test.ts`.

## Deferred

Proposed as ideas:

- Quitting the pager early on a long `report show` prints the whole text again,
  since the pager's own closed pipe reads as a pager that failed.
- `instruction change` and `instruction end` ignore `--workspace` when it names
  a real workspace that is not the instruction's.

## Appendix: Skills Invoked

- `superpowers:test-driven-development` — failing tests before each fix.
- `superpowers:systematic-debugging` — reproducing each report first.
- `engineering-journal` — this entry.
- `review-exchange` and `superpowers:receiving-code-review` — answering round 1.
