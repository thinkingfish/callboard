---
status: open
opened: 2026-12-23
updated: 2026-12-23
---

# Keep the daily digest out of tests that are not about it

Callboard task `callboard.183`, branch `digest-time-test-flake`, single-PR
lifecycle.

## Goal

`test/e2e-close-race.test.ts`, "close --all that leaves a session running
raises [close-left] once it finishes; so does a close that died", failed
twice at line 120: in the full check at bba1310 on 2026-12-18, which
finished at 18:00 PST, and in CI run 51399789658 on 2026-12-23 (PR #159), at
17:56 UTC on a runner whose zone is UTC. `attention` was expected to say
"Nothing needs your attention" and listed `[digest] Digest for acme` instead.
Fix that test and every end-to-end and CLI test exposed the same way.

## Decision Criteria

Written after the cause was found, before the fix was run: a test whose
clock is frozen just before 18:00 and then advanced across it fails before
the fix and passes after, whatever time the run starts at; the tests about
the digest still get theirs.

## Scope

In: the end-to-end and CLI tests' shared home (`setup` in
`test/helpers.ts`). Out: `src/`, which behaves as designed.

## Evidence

A test home's database records `digests_since` when it is made
(`src/db.ts`). `digest.at` defaults to 18:00 in the machine's zone, so the
first pass after 18:00 writes a digest of any task closed since the home was
made, and attention lists it. A run is exposed when its real time plus what
the test advances crosses 18:00.

To find every exposed test, a scratch copy of the code (never committed)
made a digest due on every pass of any home with no `digest.at`
preference, and ran all 41 end-to-end and 33 CLI files without the fix.
Four existing tests failed on a digest nobody asked for:

- `test/e2e-close-race.test.ts`: "close --all that leaves a session running
  raises [close-left] once it finishes; so does a close that died" (the
  reported one).
- `test/e2e-close.test.ts`: "closing a converged task ends both sessions with
  /exit, removes clean merged worktrees, and keeps a dirty one".
- `test/cli-notify.test.ts`: "notify-command pushes each new item once across
  restarts, never the backlog, and survives a bad command".
- `test/cli-queued.test.ts`: "a queued task, then one queued after it: no
  hold; the first is [ready] at once, the second once the first closes".

Four other failures came from where the copy lived, not from the digest:
three in `test/cli-check-scope.test.ts` (no `node_modules` there) and one in
`test/e2e-namespace.test.ts` (the copy was under `/tmp`, which the test
lists).

The eight unit files that run engine passes, and `test/console-page.test.ts`,
passed under the same forced digest, so none of them needs the fix. The simulator was not
examined.

With the fix copied in, the same forced digest left all of
`test/e2e-close-race.test.ts`, `test/e2e-close.test.ts`,
`test/cli-notify.test.ts`, `test/cli-queued.test.ts`, and
`test/cli-digest.test.ts` passing.

## Design and Implementation

`setup(t)` sets `digest.at` to `off` in the global layer. A test about the
digest sets `digest.at` on its workspace, which wins over the global value,
so those tests are unchanged. Leaving `[digest]` out of each assertion was
the alternative; it would have to be repeated in every test, and remembered
in each new one.

Setting the preference makes the home's database, which a test home did not
have before its first command. One test relied on that: the full check at
1a4353f failed in `test/e2e-cleanup.test.ts`, which makes a stand-in
`launches` table by hand ("table launches already exists"). It now replaces
the table `setup` made.

The new test in `test/cli-digest.test.ts` freezes its clock at the next
17:59, closes a task, and advances five minutes. It advances ten seconds
before the close because a digest's window leaves out the instant it starts:
with the clock frozen and no advance, the test passed before the fix.

## Outcome

Open until the PR merges.

## Appendix: Skills Invoked

The author's first session was ended by a park; skills it invoked are not
recorded here.

- `engineering-journal` — this entry.
