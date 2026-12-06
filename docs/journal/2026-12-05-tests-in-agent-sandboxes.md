---
status: shipped
opened: 2026-12-05
updated: 2026-12-05
prs: [106]
beta_skills: [pr-guide]
---

# Let the suite run in agents' sandboxes and worktrees

## Goal

Agents run the checks in places a developer's checkout is not: inside
Codex's sandbox, and in worktrees that link another checkout's
`node_modules`. Two reports describe how that breaks the checks:

- **I191**: inside `codex sandbox -c sandbox_mode=workspace-write`, a
  synchronous spawn whose standard input is a pipe throws
  `spawnSync <cmd> EPERM`, although the child ran and exited 0.
- **I198**: in a worktree whose `node_modules` is a symlink, the check's
  scope counts the symlink as a changed file in no class, so every quick
  check there asks for the full check.

This entry resolves both. The lead marks I191 and I198 done once the PR
merges.

## Decision Criteria

Written after the work started, from the task's brief (callboard.114):

1. Every synchronous spawn in `src/` and `test/` gets a standard input the
   sandbox can close, and a check fails when a new one could pipe it.
2. The unit and CLI files, and the end-to-end files, are run inside
   `codex sandbox -c sandbox_mode=workspace-write`. Each file that still
   fails there is listed, with the sandbox rule it needs broken.
3. A worktree with a `node_modules` symlink and a docs-only change gets
   the quick check, shown by a test that fails before the fix.
4. A full `callboard check` passes on the final commit.

## Scope

In: how Callboard's processes and the suite's start children and write
output, `.gitignore`, and the scope test. Out: Codex's sandbox settings,
the lanes feature, and other flaky tests (the console's has a task of its
own in this wave).

## Evidence

All measured on this machine: Codex 0.173.0, Node v22.23.2, Linux 7.0.

### I191: the sandbox forbids shutdown(2)

`strace -f` around the reproduction shows the call the sandbox refuses:

```
$ strace -f -e trace=shutdown codex sandbox -c sandbox_mode=workspace-write -- \
    node -e "require('child_process').spawnSync('true', [], { stdio: 'pipe' })"
1020028 shutdown(22, SHUT_WR)           = -1 EPERM (Operation not permitted)
```

Node's pipes to a child are socket pairs. After a synchronous child
starts, libuv shuts down the write end of its standard input, and Codex's
seccomp filter refuses `shutdown` with EPERM. So every synchronous spawn
with a piped standard input fails in three ways:

| Call | In the sandbox |
| --- | --- |
| `spawnSync('true', [])` (stdin a pipe, no input) | `error: EPERM`, status 0: the child ran |
| `execFileSync('true', [])` | throws `spawnSync true EPERM` |
| `execFileSync('cat', [], { input: 'hi' })` | hangs until its timeout: `cat` never reads the end of its input |
| any of these with stdin `'ignore'`, `'inherit'`, or a file's fd | works |
| `spawn(...)` (asynchronous), stdin a pipe, `stdin.end()` | works |

On main (ed11388), `test/board.test.ts` and `test/queue.test.ts` fail in
the sandbox with `spawnSync bash EPERM`, as I191 says.

### A second rule: getsockname(2), and output Node drops

The first sandbox run of the quick check, with I191 fixed, failed in
files that had nothing to do with standard input, and hung. A Node child
whose standard output is a pipe printed nothing:

```
$ codex sandbox ... -- node -e "<spawn node -e \"process.stdout.write('go')\" with stdout a pipe>"
close 0 ""                       # outside the sandbox: close 0 "go\n"
```

`strace` shows why: Node asks what fd 1 is, and the sandbox refuses.

```
1023202 getsockname(1, 0x7fff3ac30000, [128]) = -1 EPERM (Operation not permitted)
```

With `getsockname` refused, libuv cannot tell a socket pair from any
other socket, so Node's handle type for fd 1 is `UNKNOWN` (measured with
`--expose-internals` and `guessHandleType(1)`: `UNKNOWN` inside, `PIPE`
outside). For an fd of unknown type Node gives `process.stdout` a plain
`Writable` that drops every write. `fs.writeSync(1, ...)` still works;
only Node's stream is lost. Inside the sandbox this hides:

- the output of every Node child a test reads (the CLI by `cbRaw`, and
  the `node -e` children in `test/clock.test.ts` and
  `test/coverage.test.ts`, which then wait forever for their first line);
- each test file's report to `node --test`, so the runner saw only each
  file's exit status, and none of its tests;
- in a Codex session, the output of `npm run check` that
  `callboard check` reads into its log.

### I198: `node_modules/` matches only directories

A `.gitignore` pattern ending in `/` matches only directories, and
`git ls-files --others --exclude-standard` lists a symlink as a file.
`changesOf` (`src/scope.ts`) adds untracked files to a working tree's
change, so the symlink lands in no class of `check-scope.json`. The new
test in `test/cli-check-scope.test.ts` fails on `node_modules/` with
`node_modules` beside `docs/notes.md` in the scope's reasons, and passes
on `node_modules`.

## Design and Implementation

### Standard input: one helper, and a check of the imports

`src/spawn.ts` exports `execFileSync` and `spawnSync` with
`node:child_process`'s signatures and results. A child's standard input
is never a pipe: `'ignore'` (/dev/null) where the caller passes no input,
and, where it passes `input`, a temporary file holding it (written,
opened for reading, and unlinked before the spawn, so nothing is left
behind). A caller that names its own standard input (`'inherit'`, an fd)
keeps it. Every other file imports the two from there: 87 files changed
only their import line. `test/sandbox-io.test.ts` fails when a file in
`src/`, `test/`, or `bin/` imports `execFileSync`, `spawnSync`, or
`execSync` from `node:child_process`, or takes the module whole (a
default or namespace import, `require`, or `import()`), with the module
named in either quote style. Only `src/spawn.ts` and
`test/thread-reads.ts` (which counts git calls by replacing the module's
functions) may. The first revision read only single-quoted imports; the
review (round 1) showed a double-quoted one passing, and the check now has
a test of its own inputs.

The helper calls `node:child_process`'s functions as they are at each
call, so `test/thread-reads.ts` still counts every git process.

The brief offered two other ways:

- **`'ignore'` at each call, with a check that finds a call without it.**
  Most calls in `src/` already passed `stdio: ['ignore', ...]`, but a
  check would have to read each call's options from source text, across
  lines and through variables, and a call that passes `input` would still
  hang: it needs a file, not a flag. An import is one line a regular
  expression reads exactly.
- **Codex sessions running the tests outside the sandbox.** That is a
  sandbox setting, out of this task's scope, and it would not cover
  Callboard's own commands, which a sandboxed session runs inside the
  sandbox whatever the tests do.

### Output: src/stdio.cjs, where it is needed

`src/stdio.cjs` checks, for fd 1 and 2, whether Node gave the process its
dropping stream (a plain `Writable`) for an fd that `fstat` says is a
socket. Only then does it replace `process.stdout` or `process.stderr`
with a stream that writes each chunk to the fd at once (`writeSync`, as
Node's stream for a file does). Anywhere Node knows the fd, it changes
nothing. It loads first:

- in the CLI: `src/cli.ts`'s first import is `src/stdio.ts`, which loads
  it;
- in every Node process of a test run: `test/run.ts` adds
  `--require=<src/stdio.cjs>` to `NODE_OPTIONS` (`withStdio`), so the
  test files, their children, and the type check inherit it;
- in the check command `callboard check` runs, through the same
  `NODE_OPTIONS` (`src/check.ts`);
- in `test/coverage.test.ts`'s children, which replaced `NODE_OPTIONS`
  with the coverage preload alone and now add to it.

`withStdio` adds it only where a Node child would drop its output: once
per process, `pipesDropOutput` starts a Node child with its output a pipe
and nothing preloaded, which reports whether Node gave it the dropping
stream. Outside the sandbox the answer is no, and the environment of a
test run or a check command is what it was before this change.

The first revision preloaded `src/stdio.ts` with `--import`, in every
run and every check. The review (round 1) found that this breaks a
project's check command that runs Node with type stripping off:
`node --no-experimental-strip-types -e 'console.log(1)'` exits 1 with
`ERR_UNKNOWN_FILE_EXTENSION` for `src/stdio.ts` before it runs. The
preload is now plain CommonJS, loaded with `--require`, which any Node
version and any flags accept, and it reaches no process outside the
sandbox. `test/sandbox-io.test.ts` runs that command with the preload.

Where the preload is added, a full run that records the coverage map
puts its own preload after it. That happens only inside the sandbox,
where no full run records a map: the end-to-end files cannot run there.

### I198

`.gitignore` now has `node_modules`, which matches the symlink as well as
a directory. The scope's rule is unchanged.

## Outcome

Shipped on branch `tests-in-agent-sandboxes`, PR #106, which merges it.
Resolves I191 and I198. Review converged in round 3 at 7e5bce4, and a
full `callboard check` passed on a clean tree at that commit (5m 27s;
also at 564c209, 5m 25s). The decision criteria:

1. Met. Every synchronous spawn in `src/` and `test/` comes from
   `src/spawn.ts`, and `test/sandbox-io.test.ts` fails on a direct import.
2. Met: the runs below list each file that still fails in the sandbox,
   with the rule it needs broken (sockets).
3. Met: the new test in `test/cli-check-scope.test.ts` fails on
   `node_modules/` and passes on `node_modules`.
4. Met, at 7e5bce4.

### The sandbox runs

Inside `codex sandbox -c sandbox_mode=workspace-write`, with nothing set
by hand (the runner adds the preload itself):

- `npm run check:quick` at 01eb89c (round 1's fixes): type check passed.
  Of the 854 unit and CLI tests, 828 passed, 2 skipped themselves (one
  needs bubblewrap, one a pid namespace of its own), and 24 failed. All
  24 need a socket, which the sandbox forbids:

  | Tests | File | Needs |
  | --- | --- | --- |
  | 12 | `test/cli-console.test.ts` | the console's TCP listener: `listen EPERM: operation not permitted 127.0.0.1` |
  | 4 | `test/cli-console-health.test.ts` | the same |
  | 1 | `test/cli-ideas.test.ts` | the same (waits for the console's URL) |
  | 2 | `test/tmux-server.test.ts` | a tmux server: `error connecting to /tmp/tmux-1000/... (Operation not permitted)` |
  | 4 | `test/runner.test.ts` | the CPU gate's abstract Unix socket, which cannot listen there |
  | 1 | `test/cpugate.test.ts` | the same |

  Every other unit and CLI file passes whole, `test/sandbox-io.test.ts`
  among them. The run at 564c209 (the first revision) had the same 24 and
  one more: `test/sync-spawn.test.ts`, renamed while the run read it.
  This entry then said the renamed file, `test/sandbox-io.test.ts`, passed
  in the sandbox. That was refuted in review: its test that a pipe stays
  a `Socket` failed there, where the preload rightly replaces the stream.
  The test now expects each environment's stream. The runner's own CPU gate
  cannot listen in the sandbox either; it runs with no gate there, as it
  already did when the gate failed to open.

- `npm run check:quick -- test/e2e-*.test.ts` at 564c209 (38 files): 154 tests, 38
  passed, 105 failed, and 11 skipped themselves (they need bubblewrap).
  `test/e2e-check.test.ts` passes whole (13 of 13). The 37 other files each fail where they start a session:
  `tmux new-session: error connecting to /tmp/tmux-1000/cb-test-<tag>
  (Operation not permitted)`, and the waits for those sessions then time
  out. `test/e2e-console.test.ts` also needs the console's listener. No
  end-to-end file that starts a session can run in this sandbox: tmux
  needs `connect` and `bind` on a Unix socket.

The fake agent itself needs nothing the sandbox forbids; it never starts,
because the tmux session it would run in cannot.

## Deferred or Reopen Items

- Files that need a socket fail in the sandbox rather than saying so.
  Proposed as an idea: the runner could tell it cannot listen, run those
  tests only outside the sandbox, and say which it left.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: pinning each code link to the reviewed commit held
  for PR #106. The two links (`src/stdio.ts#L38`, `src/check.ts#L435`,
  at 7e5bce4) point at `withStdio` and the one line that changes another
  repository's check, and the PR opened on that commit.

The author's session was compacted after the PR body was drafted, so
this section records only what can still be checked.

## Appendix: Skills Invoked

- `engineering-journal`: this entry.
- `pr-guide`: the PR body.
