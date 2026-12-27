---
status: shipped
opened: 2026-12-26
updated: 2026-12-27
prs: [175]
---

# Stop a test's own lock probe from hanging CI, and wait for a killed process to end

## Goal

callboard.200 asked for three test faults to be fixed:

- **I348**: `test/background-stop.test.ts` timed out in CI on PR #171,
  "waiting for the lock held".
- **I338**: `test/cli-notify.test.ts` checks that a process has ended the
  moment after it was killed. Read from the code, never seen failing.
- **I271**: nine `test/ticklock.test.ts` tests fail on Node 24.

## Evidence

### I348: the test's probe takes the lock its child tries for once

`flockHeld` sees whether a lock is held by taking it for a moment
(`flock -n`). The child also tried once (`flock -n -E 75`), so when the
probe had the lock at that instant, the child gave up for good and the wait
could not end. `test/e2e-park.test.ts` had the same pair.

With the lock held from before the child starts until it has tried, the old
code fails every time in both files, and the fixed code passes. The
background-stop test now keeps that hold; for the end-to-end test it was a
temporary edit.

`test/waiting.test.ts` (`holdFlock`) is not affected: its child already
waits for the lock.

**Real test runs cannot hang this way.** A run waits up to 2 s for its
ticket, its run lock, and a quick check's file (`BRIEFLY` in
`test/admission.ts`), because `callboard tests` may probe them. Slot locks
of older runners are still tried once, but a run that misses one tries
again at its next admission check.

### I338: gone, or only signalled

`process.kill(pid, 0)` also succeeds for a killed process nobody has reaped.
On such a process the test's old `alive` said true, and the one in
`test/runner-helpers.ts` said false.

### I271: already fixed on main, by #161

The report's commit (99057a7) still fails nine tests on Node 24.20.0 and
24.22.1, and passes on 22.23.2 and 26.14.0. Main at 255f9c7 passes all 19 on
each of them.

The journal-mode guess in the report was wrong. On 99057a7 under 24.22.1:

| Change to `test/lock-holder.ts` alone | Failures |
| --- | --- |
| `PRAGMA journal_mode = MEMORY`, as `src/ticklock.ts` sets | 9 |
| the timer refers to the connection, as #161 does | 0 |

The helper let go of its connection, which was then garbage-collected, and
the lock went with it. The real tick lock is not at fault: `acquire` keeps
its connection referenced. After a forced collection, a second process found
that lock held on Node 22.23.2, 24.22.1, and 26.15.1, and an unreferenced
connection's lock free on all three.

## Decisions

- **The child waits for the lock**, rather than the test reading
  `/proc/locks`. Waiting fixes the race whoever probes, and it is what the
  runner does with its ticket.
- **The killed process would outlast the wait.** The notify test's child
  sleeps 1000 s, not 30: a wait is up to 120 s, more on a busy machine, so a
  child that was never killed would otherwise end by itself and pass. With
  the kill taken out of `src/notify.ts`, the test fails.
- **`flockHeld`'s comment** said only the runner uses it, under its admission
  lock. It now says what a caller must know: whoever takes the lock meanwhile
  must wait for it.
- **Nothing changes for I271.**

## Outcome

Shipped in PR #175, which merges the branch `test-flakes-2`: 0f056fa (the
lock and killed-process fixes) and a5daab5 (a redundant cleanup hook removed
from the notify test). It changes tests, and one comment in `src/`. No
behavior changes.

- **I348 and I338** are fixed. **I271** needed no change: #161 had fixed it.
- **Check (measured).** `npm run check` passed on a clean tree of a5daab5 in
  24m 07s, recorded by `callboard check`: 89 unit, 37 CLI, and 41 end-to-end
  files.
- **Review.** `codex-reviewer` raised one finding in round 1, that the notify
  test's child could outlive a failed assertion. With that failure forced,
  `setup`'s cleanup ended the child, so the reviewer withdrew the finding.
  The review converged on a5daab5 in round 3.
- **Remaining limit.** If the test process itself is killed outright, no
  cleanup runs, and the notify test's `sleep` can last up to 1000 s.

## Appendix: Skills Invoked

The author's session was replaced before the close, so this list may be
incomplete.

- `engineering-journal`: closing this entry.
