---
status: shipped
opened: 2026-12-29
updated: 2026-12-29
prs: [200]
beta_skills: [pr-guide]
---

# Keep the tests' files in memory

Callboard task `callboard.232`, branch `tests-in-memory`. Single-PR
lifecycle.

## Goal

The developer asked for all test runs to move to `/dev/shm`, to protect the
disks. `/tmp` is on the system disk on purpose, so nothing else moves. Speed
is not the reason, and is not claimed here.

## What was measured

Each run was started by a wrapper that adopts and waits for every process the
run leaves, so the kernel's count of bytes written covers them all, and that
counts each `fsync` and `fdatasync` by the kind of file system it is on.
Bytes are those handed to a disk's file system; "dropped" are those deleted
or cut before they were written out.

| Run | Bytes | Of those dropped | Flushes on a disk | Flushes in memory | Most kept at once |
| --- | --- | --- | --- | --- | --- |
| Full, before (6aeb96d) | 4,356 MB | 830 MB | 170,010 | 4 | 73 MB |
| Full, after (b1cc9da) | 7.4 MB | 6.6 MB | 0 | 172,465 | 72 MB |
| Quick, after | 4.1 MB | 4.0 MB | 0 | 121,181 | 11 MB |

Each full run had one failure, which changes no figure. Before, a lane test
found the measuring checkout, which lay under `/tmp`. After, a park test
expected the end of a command that Callboard cuts at 80 characters, which a
path 5 characters longer pushed past the cut; the test no longer depends on
it. No other test depended on the length of the path.

Of the 73 MB, 69 MB was V8's coverage output, which only a full
`callboard check` records.

What still goes to the disk is small files made and removed at once: the
claims of session tags in `/tmp/callboard-test-tags-<uid>`, which runs of
every branch must share, tmux's sockets, the temporary standard input files
of `src/spawn.ts`, and git's index lock in the checkout. The coverage map of
a full `callboard check` passes through a directory in `/tmp` as before.

## What changed

`test/place.ts` decides where a run's root goes, for `test/run.ts` and for a
process it did not start (a test file run on its own, `npm run sim`). Those
two now make a `cb-run-*` root of their own, with its lock, where they used
to put loose directories in `/tmp` that no later run could tell were dead.

**Fallback.** The files go to the system temp directory, with one line that
says why, when `/dev/shm`:

- does not exist, or is not a tmpfs;
- cannot hold a script and run it, tried with one, which finds a read-only
  mount and a `noexec` one alike;
- has less free than the limit below.

They also go there when less memory is available than the limit above
`resources.min-available`, below which Callboard starts no session.

**Limit.** 512 MiB a run (`MEMORY_LIMIT`; `CALLBOARD_TEST_MEMORY_LIMIT` sets
another), seven times the most a full run kept. Measuring a run's root walks
all of it, so the runner reads what the whole file system holds twice a
second, which is one call, and walks only when that has grown enough for the
run to have passed its limit. A run over it stops as at Ctrl-C, exits 1, and
names the largest directory and the test files it was running.

**Leftovers.** A run removes the ended runs' roots in both places, by the
lock that already told them apart. `callboard resources`, the sweep, and
`callboard cleanup tests` look in `/dev/shm` too, at `cb-e2e-*`, `cb-test-*`,
and `cb-run-*` directories only, never a file or a link of such a name, as
another program's shared memory is a file there.

**Admission.** A run's log line says where its files were (`files=`). Memory
and disk are projected only from runs that kept theirs in the same place, so
the first runs after this merges start from the defaults.

**A test that needed a used disk.** CI's first run on the PR failed one test
of `callboard resources`: it named its own directory as a tmpfs, and
attention lists one only when it holds 64 MiB. A disk always did, and so did
the developer's `/dev/shm`, at 70 MB; a new runner's is nearly empty. The
test names the checkout's file system instead.

## Decisions

- **Tests never see the real `/dev/shm`.** Callboard under test runs
  `cleanup tests`, which would find other runs' directories there. The
  runner, each test home, and each simulated world point `CALLBOARD_SHM` at a
  directory that does not exist, and a test about it names one of its own.
  Review round 1 found that the runner alone did, which left out a file run
  on its own with `CALLBOARD_TEST_TMP` set.
- **`TMPDIR` stays unset for the run.** Tests that need one set it, and only
  the small files above follow it.
- **The limit is looked at, not enforced.** A tmpfs quota needs root. A test
  that writes several GB in half a second passes the limit before it is
  seen; the mount's own size, half the memory, bounds it.
- **A process that never returns to its event loop is not measured.** This
  can hold for a test file run on its own, or `npm run sim --seed`, whose
  watch runs in the process itself. `test/run.ts` watches from outside.
- **No durability setting in `src/` changed.** SQLite flushes as before; a
  tmpfs has nothing to do for it.

## Validation

Written first, and failing on the behavior before the change:

- `test/place.test.ts`: where the files go, each reason to fall back, the
  limit, and a file run on its own.
- `test/runner-place.test.ts`: a whole run in memory, one with little memory
  available, and one over its limit.
- `test/admission.test.ts`: what a run is projected to add.
- `test/cli-test-files.test.ts`: `callboard resources` and `cleanup tests`.

CI follows the same rule: a GitHub runner has a `/dev/shm`. A run there that
fell back would say so in its log.

On 19175db, the last commit before this entry closed:

- The full check passed on a clean tree: 100 unit, 41 CLI, and 42 end-to-end
  files. A run before it on the same commit failed one test,
  `test/e2e-restart.test.ts`, whose test home drew the name of a tmux server
  that another run had left; `test/e2e-tmux-stuck.test.ts`, unchanged here,
  leaves one per run.
- CI passed both of its jobs, and neither log says that the files fell back
  to the disk.

## Outcome

Shipped in PR #200, which merges the branch `tests-in-memory`. A full run
hands a disk 7.4 MB in place of 4,356 MB, and flushes none in place of
170,010 times (measured, in the table above).

Not measured or tested:

- The figures are from b1cc9da. The later commits change cleanup, test
  isolation, and the assertions of two tests, and were not measured again.
- The fallback on a `noexec` mount was tried by hand, on `/run/lock`, and has
  no test of its own.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: ranking by the consequence of a missed defect put the
  code that could delete other programs' shared memory first.
- **Friction**: the body named the commit its check passed on, as the skill
  asks, and CI then failed on that commit. The body waiting for approval was
  out of date and had to be submitted again.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: the tests above.
- `superpowers:receiving-code-review`: the findings of review rounds 1 and 4.
- `review-exchange`: the author's rounds.
- `pr-guide` (beta): the PR body.
- `engineering-journal`: this entry.
