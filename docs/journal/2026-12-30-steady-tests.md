---
status: shipped
opened: 2026-12-30
updated: 2026-12-30
prs: [231]
---

# Stop tests from failing at random

Callboard task `callboard.256`, from ideas I460, I472, I410, I458, I459, I432,
I452, and I450. Single-PR lifecycle for the branch `steady-tests`, which merges
this entry.

## Goal

A check fails when the change is wrong, not when a test home draws an unlucky
name or the machine is busy.

## Decision Criteria

- No test leaves a tmux server running, and a run that does fails and names it.
- A test home never takes a tag at whose socket path a server listens.
- Each idea is reproduced on main (`1112e10`) before its fix. One that is a
  result of another gets no fix of its own.

## The leaked tmux servers (I460, I472, I410)

A test home's tag is one of 65,536, and its tmux server is named for it. A
server whose socket file is gone still runs, and Callboard finds it by the
socket it listens on. It then says, rightly, that tmux cannot be reached. A home
that drew the tag of such a leftover could do nothing that needs tmux for as
long as the test ran.

On 2026-12-30 at 19:14, 200 such socket paths were listed. Every leftover
process had one of two command lines, and each came from one test:

| Test | What it left | Why |
| --- | --- | --- |
| `test/e2e-tmux-stuck.test.ts` | `tmux -L cb-test-<tag> new-session -d -s look cat` (35) | It moves the first server's socket file away, starts a second server at the path, and its cleanup moved the dead file back over the live one. `kill-server` then reached nothing. |
| `test/tmux-unreachable.test.ts` | `tmux -u -L cb-lost new-session -d -s other cat` (165) | `node:test` runs `t.after` hooks in the order they were added. `tempDir`'s came first and removed the socket's directory, so `kill-server` reached nothing. |

The first kind causes the random failures. The second runs in a directory of its
own, so it can collide with nothing, but uses memory.

What changed:

- `e2e-tmux-stuck` never puts the old file back. The path stays the second
  server's, and the ordinary cleanup ends it. The ideas suggested ending it by
  its process ID, which this makes unnecessary.
- `tmux-unreachable` ends its servers before its directory goes.
- `tagFree` refuses a tag at whose socket path a process listens. It reads
  `/proc/net/unix` itself. The adapter's `socketListening` answers yes when that
  list cannot be read, which would leave no tag free on a system without one.
- The leftovers check finds servers by the sockets they listen on: at a run's
  tags, and anywhere under the run's root. It names each with its process ID. A
  server that was just ended can listen for a moment more, so it looks again for
  2 s after its first look, and only a look begun after that fails the run.
- Lanes share the kernel's list of sockets, but each has its own `/tmp`, and so
  its own claims. The check therefore counts a server at a tag only if its
  process runs in the check's own mount namespace. One whose process it cannot
  see does not count: a run sees every process it started, so that one is
  another lane's or the host's. In the run's root any server counts, since no
  other run has that path. `tagFree` stays unfiltered, as Callboard's own look
  would take the other lane's server for one at the home's path.

## What the leak explains (I458, I459, I432)

With a server put at each test home's path and its socket file removed, on the
fixed branch, the three tests failed with the messages their ideas report:

| Idea | Test | Failure |
| --- | --- | --- |
| I459 | `cli-schedule`, "a paused schedule queues nothing" | `0 !== 1`, after 450 ms |
| I432 | `e2e-advisor-pool`, "a question whose session was freed" | `timed out waiting for C1 typed into the first session`, with `tmux-stuck` logged and never cleared |
| I458 | `e2e-followup`, third test | `tmux could not be reached`, `No such file or directory` |

So each is a result of the leak, and has no fix of its own. This shows that the
leak is enough to cause them. The runs that first failed did not keep their
tags, so it does not prove that it did.

I432 asked what tmux said at that first look. The `tmux-stuck` event now keeps
tmux's own words, so the next case shows its socket path.

## The memory limit test (I452)

The fixture wrote 6 MiB in place, and the runner could look while it was still
writing. With the write slowed to 3 s, the test failed twice in two runs, at 4.1
and 4.2 MiB. The fixture now writes beside the run's root and moves the directory
in with one rename. Slowed the same way, the test passed three times in three.

## The CPU limit on a busy machine (I450)

One file used 101.3 s of CPU time beside other runs and 66.9 s alone, as I450
measured. The idea offered to judge the limit only when the CPU gate held
nothing back. The gate held files back in 381 of the 406 recorded runs here that
printed a summary, so that rule would nearly switch the limit off.

Instead, in a run whose gate held a file back, a file fails only past one and a
half times its limit, which is the growth measured. Between the two, the run
names the file and passes. A run with nothing held back is judged as before.
The cost is that a file may grow past its limit by up to half and only be named,
until a run with nothing held back judges it.

The gate never holds the only file of a run, so `npm test -- <file>` always
applies the exact limit, on a busy machine too. That is kept as a strict second
look, and the guide says to take it when no other run is in progress.

## Results

Each test failed before its change:

| Test | Failure before |
| --- | --- |
| `tag-claims`, "a home does not take a tag whose tmux server runs on" | the home took it |
| `leftovers`, "the check fails for a server whose socket file is gone" | the check's status was 0, expected 1 |
| the leftovers check, after `tmux-unreachable` and `e2e-tmux-stuck` | named `cb-lost (pid …)` and `cb-test-cb9c7f (pid …)` |
| `leftovers`, "a server just ended … is not left" | with one look at each tag, the tag's server was reported; with the wait counted from before a first look that outlasts it, both were |
| `leftovers`, "in another mount namespace" and "whose process this run cannot see" | the other run's server was reported |
| `tmux-unreachable`, "a kill tmux refuses is counted" | the words were an earlier call's |
| `tmux-unreachable`, "the event … keeps tmux's own words" | the event had only the general words |
| `runner-place`, "a run that keeps more in memory", fixture slowed | `keeps 4.1 MiB`, where the test wants 6 |
| `cpu-limit`, "on a busy machine", and "a run whose CPU gate held files back" | the file failed the run |

## Leftover servers

The servers that earlier runs left are not stopped by this change. Checkouts
without it go on leaving them. This bash script prints the process IDs of those
that belong to finished tests; it stops nothing:

```bash
ss -xlpH | grep -E '/tmux-[0-9]+/cb-(lost|test-cb[0-9a-f]{4}) ' | while read -r _ _ _ _ path rest; do
  pid=$(grep -oP 'pid=\K[0-9]+' <<<"$rest" | head -1); name=${path##*/}
  case "$(ps -o args= -p "$pid")" in
    *"-L cb-lost new-session -d -s other cat") owner=${path%/tmux-*} ;;
    *"-L $name new-session -d -s look cat") owner=/tmp/callboard-test-tags-$(id -u)/$name ;;
    *) continue ;;
  esac
  [ "$(readlink "/proc/$pid/ns/mnt")" = "$(readlink /proc/self/ns/mnt)" ] || continue
  [ -e "$path" ] || [ -e "$owner" ] || echo "$pid"
done
```

Run it on the host, outside any lane. It prints a server only when all of these
hold:

- it runs in the host's mount namespace: a lane's test still running has its
  socket file and its claim in a `/tmp` the host does not see
- its command line is exactly the one these two tests use
- its socket file is gone, so no test can reach it by name
- its test has ended: the test's directory is gone (`cb-lost`), or no home
  claims its tag any more (`cb-test-*`)

On 2026-12-30 it printed 202, and none with those command lines were left out.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging` — tracing the two leaks and forcing the condition on the other three tests.
- `superpowers:test-driven-development` — failing tests before each fix.
- `engineering-journal` — this entry.
