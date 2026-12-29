---
status: shipped
opened: 2026-12-29
updated: 2026-12-29
prs: [190]
beta_skills: [pr-guide]
---

# A check in an agent's sandbox passes what it can and says what it left out

Callboard task `callboard.213`, for idea I199. Single-PR lifecycle: the
branch `sandboxed-check` merges it. It follows
[Let the suite run in agents' sandboxes](2026-12-05-tests-in-agent-sandboxes.md),
which deferred it.

## Goal

A quick check inside Codex's sandbox always failed on the tests that need a
socket, and a reviewer could not tell those from real failures. Leave them
out there, name them, and never let such a run stand for a whole one.

## Decision Criteria

From the brief:

1. The runner probes once, and skips only the tests marked as needing a
   socket and the end-to-end files. Its summary names them.
2. The check record says the run was partial, and the review request,
   `submit`, `status`, and the lead's merge conditions never treat a partial
   pass as covering the commit.
3. Outside a sandbox nothing changes. A probe that fails where sockets
   normally work never skips silently, and nothing is skipped in CI.

## Evidence

Codex 0.179.0, Node 22, Linux 7.0, main at 6265166. In
`codex sandbox -c sandbox_mode=workspace-write`, `listen` fails with EPERM on
an abstract Unix socket, on one with a path, and on 127.0.0.1.

`npm run check:quick` there ran 1405 unit and CLI tests in 7m 26s: 1356
passed, 3 skipped themselves, and 46 failed. I199 counted 24 on 2026-12-05.

| Failed | File | Needs |
| --- | --- | --- |
| 16 | `test/cli-console.test.ts` | the console's listener |
| 5 | `test/cli-console-health.test.ts` | the same |
| 1 | `test/cli-ideas.test.ts` | the same |
| 12 | `test/tmux-timeout.test.ts` | a tmux server |
| 2 | `test/tmux-server.test.ts` | a tmux server |
| 1 | `test/close-left.test.ts` | a tmux server |
| 4 | `test/runner.test.ts` | the CPU gate's socket |
| 1 | `test/cpugate.test.ts` | the same |
| 3 | `test/namespace.test.ts` | the keyring proxy's socket, or one of the test's own |
| 1 | `test/offline.test.ts` | to connect to a local port, and be refused by it |

## Decisions

- **Only a refusal leaves tests out.** The probe (`test/sockets.ts`) listens
  on an abstract Unix socket and on 127.0.0.1. EPERM or EACCES is a refusal.
  Any other error, from either probe, is reported, and every test runs, even
  when the other probe was refused (review round 1). With `CI` or
  `GITHUB_ACTIONS` set, a refusal is reported too, and every test runs.
- **A test marks itself**: `if (noSockets(t)) return;`. It records its file
  and name before it is skipped, so a test filter or a reporter of the
  caller's own does not hide it. A new test that needs a socket and lacks
  the mark fails in the sandbox, as before.
- **The end-to-end tier is its own mark.** Its files run sessions in tmux by
  definition. `test/e2e-check.test.ts` would pass in the sandbox, and is left
  out with the rest.
- **Tests that start a runner on end-to-end files are marked too** (14
  more). That runner probes for itself, and there is no setting to tell it
  not to: such a setting could also hide a skip.
- **A partial pass exits 0**, and says "passed in part". A run whose every
  file was left out ran nothing, and fails.
- **The runner tells `callboard check` through a file**
  (`CALLBOARD_CHECK_PARTIAL`), as it does the coverage map. If it cannot
  write the file, the run fails. If Callboard cannot read it, the run is
  partial.
- **A partial pass covers no need**, not even a quick one with no end-to-end
  file, since it left unit and CLI tests out. A partial failure still counts
  as a failure. A partial run keeps no coverage map and records no times for
  the files that left tests out.

- **An older reader passes over a partial pass.** Its record's `result` is
  `partial`, and a `callboard` from before this change reads only `pass` and
  `fail`. The first revision wrote `pass`, which a watcher not restarted yet
  would have taken for a whole pass (review round 1).

An older `callboard check` is still a hazard as the writer: it does not know
of the file, and records a partial pass as a whole one. Until the installed one has this change, do
not record a check of this branch, or of one that contains it, in a sandbox.

## Tests

- `test/sockets.test.ts` runs the runner on a fixture project, with a preload
  that refuses each `listen` in place of the sandbox.
- `test/check.test.ts`: which run counts, and what each line says.
- `test/cli-check-scope.test.ts`: `callboard check` records it, with an
  unreadable report and a long one.

### In the sandbox, after

`npm test` with every unit and CLI file, split into parallel runs inside
`codex sandbox -c sandbox_mode=workspace-write`: all passed in part, with
each test left out named. The first pass left the 14 runner tests above
failing. With them marked, their files passed too.

The whole path ran there too, in a throwaway clone whose check command was
cut to three test files: this branch's `callboard check` recorded a partial
pass that named one test and one end-to-end file, and `mergeCheck` answered
"its only check passed in part, which does not cover what it left out".

## I248: what a sandboxed full check still hits

`callboard check` without `--quick` still fails in the sandbox before it
reaches the tests, on `Cannot find module '../lib/tsc.js'` (I248, out of
scope here). It fails every time these four hold together:

- the process is in the sandbox;
- `NODE_OPTIONS` loads `src/stdio.cjs`, which `callboard check` adds there;
- `tsc` is started through the symlink `node_modules/.bin/tsc`;
- its output is a socket pair, as a Node parent's pipe is.

With its output a shell pipe or a file, with an empty preload in place of
`src/stdio.cjs`, or with `node node_modules/typescript/bin/tsc`, it loads.
Why the symlink is then not followed is not known. `npm run check:quick`
starts `tsc` by its real path, so its type check passes there.

## Outcome

[PR #190](https://github.com/thinkingfish/callboard/pull/190) carries the change
on `sandboxed-check`, and the three criteria hold, checked on `75ddabb`:

- In Codex's sandbox, one `npm run check:quick` passed in part in 209 s: 1355
  tests passed, none failed, and it named the 60 it left out. Another 4 were
  skipped and not named as needing a socket. The same command failed 46 tests
  on main.
- A partial pass covers no need. Main's reader, given a partial record from this
  branch, answered that there was no check; this branch's answered `partial`.
- Outside the sandbox, `callboard check` ran the full check with a clean tree,
  and it passed in 16m 33s: 1419 unit and CLI tests and 175 end-to-end tests,
  none skipped. The rules for CI and for other socket errors are tested with a
  `listen` made to fail, not by a run in CI or on a machine with that error.

The review converged on that commit in round 3. Round 1 found that an older
reader took a partial pass for a whole one, and that a refusal hid the other
probe's error; `75ddabb` fixes both.

## Deferred or Reopen Items

- I248, above: the full check still does not start in the sandbox.
- A new test that needs a socket and lacks the mark fails in the sandbox until
  someone marks it.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: choices first, then where to look, then validation. The
  developer approved the PR body as written.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: the tests above failed first.
- `superpowers:receiving-code-review`: the findings of review round 1.
- `pr-guide` (beta): the PR body.
- `engineering-journal`: this entry's close.
