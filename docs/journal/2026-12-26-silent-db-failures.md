---
status: shipped
opened: 2026-12-26
updated: 2026-12-27
prs: [178]
---

# Never read past a held database lock, and leave a trace of a lost notify failure

Callboard task `callboard.202`, from ideas I328 and I257. Single-PR lifecycle:
the branch `silent-db-failures` merges it, as PR #178.

## Goal

- A command that only reads the database never does so while another process
  holds its lock (I328).
- When the background notify runner cannot record a failure, the developer can
  still find it (I257).

## Scope

`openDbReadOnly`, the notify runner, and the spool entry between the runner
and the next pass. Who may read the database, and what is pushed, do not
change.

## Evidence

### I328: two separate causes

**The sighting was the test helper.** It was seen on main at d718245, and the
command ended within 0.9 s. There, `test/lock-holder.ts` kept no reference to
its connection, so garbage collection could close it and release the lock.
a17e10a (#161) fixed that the same day; its message records 2 failures in 24
stress runs before and 0 in 48 after. That this caused the one sighting is
inferred: the fault below takes at least the 5 s busy timeout, so it cannot
have.

**The suspected fault is real as well.** `openDbReadOnly` opened the file
with `immutable=1`, which takes no lock, after any failed first read when no
`-wal` file existed. Measured on Node 22.23.2 (SQLite 3.51.3), with a 0.7 s
timeout:

| state | first read |
| --- | --- |
| lock held, `-wal` there | "database is locked" (code 5) after 0.7 s |
| lock held, `-wal` deleted | "database is locked" (code 5) after 0.7 s |
| no lock, directory read-only | "attempt to write a readonly database" (code 1544) at once |

The second row reached the immutable open. The last connection to close
deletes the `-wal` file while it still holds the lock, so a close stalled past
the 5 s wait is that state. The third row is the one the immutable open is for.

### I257

The log of the 2026-12-09 run is no longer kept, so why its runner recorded
nothing is not known. Both silent paths the report names exist on main:

- with the database locked past the wait, the runner exited 0 and left nothing;
- with a Node that ends before the runner's code, the events show `pushed`,
  no `notify-failed` ever comes, and the test times out after 120 s, which is
  what the report saw.

## Design and Implementation

- `openDbReadOnly` opens the file immutable only when the first read failed
  with `SQLITE_READONLY` or `SQLITE_CANTOPEN`: SQLite may not create its files
  there. Any other failure, a lock included, is the command's error.
- The runner writes a failure it cannot record to the spool, which needs no
  database. The next pass logs it as the usual `notify-failed` event on the
  item's task, with when it happened and why it could not be recorded then.
- The shell that starts the runner spools an entry, with the exit status, when
  the runner ends with a failure status. The runner exits 0 whenever it has
  reported, so that means it could not start, crashed, or was killed.
- Only the spool itself is read for these entries: one from a lane's directory
  is rejected as an unknown signal.

A separate log file was the alternative for the notify trace. The spool puts
the failure where every other notify failure is, `callboard log`, and needs no
file the developer must know of.

## Verification

Three new tests, each failing before the fix:

- `test/cli-db-lock.test.ts`, "a command that only reads never reads past a
  lock held longer than its wait …": `private-check` answered "No names are
  marked private for demo.1; nothing to check." while the lock was held.
- `test/cli-db-lock.test.ts`, "a notify failure the runner cannot record …":
  no event (`0 !== 1`).
- `test/cli-notify.test.ts`, "a notify runner that cannot start …": timed out
  waiting for the failure event.

`test/cli-followup.test.ts` still covers the immutable open in a read-only home.

## Outcome

Shipped on the branch `silent-db-failures`, as PR #178: 04dd522 (both fixes and
their tests) and 19ea64e (the test of a runner that cannot start now stops only
the runner, so it also holds under `CALLBOARD_TEST_SPAWN=1`).

- A command that only reads now fails with the lock's error when the lock
  outlasts its wait, instead of reading past it.
- A notify failure the runner cannot record, or a runner that cannot start,
  now shows as a `notify-failed` event in `callboard log`.
- The review converged at 19ea64e in round 3. `callboard check` passed there:
  `npm run check` on a clean tree, in 25m 38s.

## Deferred or Reopen Items

- A lock taken after an immutable open is still not seen: that connection
  takes no lock of its own. It lasts one short command, in a home the command
  may not write to.
- An entry the shell cannot write either (a full disk, a removed home) is still
  lost.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging`
- `superpowers:test-driven-development`
- `engineering-journal`
