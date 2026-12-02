---
status: shipped
opened: 2026-12-01
updated: 2026-12-02
prs: [56]
---

# Make test cleanup unable to kill a real Callboard session

## Goal

Twice a test run's cleanup ended every real Callboard session on the
machine: on 2026-11-30 at 15:01:58, and on 2026-12-02 at 02:30:27Z, five
seconds after a full `npm test` run finished. Every session of the
developer's real home went offline at once, across clients; the watcher
and consoles, which have other names, survived. Agents lost their
conversations, and retried sessions started cold.

This is Callboard task `callboard.67` (idea I7). Lifecycle mode: single-PR.

## Decision Criteria

Written after the work started, from the task brief:

1. A run that shared no home's sessions with the default tmux server
   never kills a session on it. Refuted by a session on a scratch default
   server, named with a tag the run recorded, that a run's sweep or a
   test's cleanup ends.
2. A test home never takes a real home's tag or the tag of a session on
   the default server when the test starts. Refuted by `takenTags` missing
   one of them, or by `freeHomeDir` keeping a directory whose home's tag
   is taken.
3. On a shared default server (`CALLBOARD_TEST_SHARED_TMUX=1`), cleanup
   still ends the test's own sessions and only those. Refuted by a test
   session left behind, or by a same-tag session working elsewhere that
   cleanup ends.
4. Real homes' tags and session names do not change: `homeTagOf` in
   `src/gate.ts` is untouched.

## Scope

In: `test/tmux-server.ts`, `test/helpers.ts`, `test/run.ts`,
`test/leftovers.check.ts`, a new `test/e2e-cleanup.test.ts`, and
`defaultHome()` in `src/paths.ts`. Out: `callboard cleanup` and the
attention sweep in `src/gate.ts`, which list or kill only on the
developer's request.

## Evidence

The mechanism, read from the code before the change:

- A home's session tag is `cb` plus 4 hex digits of a hash of its path
  (`homeTagOf`, `src/gate.ts`): 65,536 values. `setup` in
  `test/helpers.ts` made each test home with `mkdtemp` and wrote its tag
  to the run's `tags.txt`.
- `sweepRun` in `test/run.ts` killed each tag's test server, then listed
  the default tmux server and killed every session whose name started
  with any recorded tag, whether or not the run shared that server.
- `setup`'s cleanup did the same on the default server when the home had
  no server of its own.
- So a test home whose tag equaled the real home's (`cb44dd-` in the
  second incident) made the run's sweep kill every real session.

Derived, not measured: with about 100 homes per run, a run collides with
one given tag with probability about 100 / 65,536, about 1 in 650 runs.

## Design and Implementation

Three layers, each enough alone for the incidents seen:

1. **The default server only when shared.** `setup` records a home that
   runs its sessions on the default server in the run's `shared.txt`
   (its tag and that server's socket, so a sweep reaches the server the
   home used, whatever the sweeping process's environment). `sweepRun`
   (moved to `test/tmux-server.ts` so a test can call it) kills each
   recorded tag's own server by its exact name, and lists the default server only for the homes in
   `shared.txt`. Its decision rests on what the run recorded, not on the
   sweeping process's environment, so an orphaned run's root is swept the
   way it ran. A test's cleanup kills only its own server unless it shared.
2. **No real home's tag.** `freeHomeDir` makes the test directory and
   rejects it, removes it, and makes another, while its home's tag is
   taken: the tag of the developer's `CALLBOARD_HOME` (as the test
   process started with it), of the default home (`defaultHome()`, now
   exported from `src/paths.ts`), of any Callboard-named session on the
   default server, or of a test server whose socket exists. Real homes'
   tags are unchanged; `tagOf` in `test/tmux-server.ts` mirrors
   `homeTagOf`, and a test checks they agree.
3. **Exact identity on the shared server.** `ownSharedSessions` names a
   shared home's own sessions: named with its tag and working inside the
   test's directory (a test's cleanup) or the run's root (the run's
   sweep), where no real session works. A name is no proof: a real home
   with the same tag names its sessions `<tag><task>-<n>-<role>-L<launch>`
   too, so a real session can take a test launch's exact name once the
   test's session has exited. A session of a real home's tag is never
   named. Each kill is one tmux command the server runs on the live
   target (`if-shell -F -t <id> <format> kill-session`), which kills it
   only while the server's pid and the session's name are the listed
   ones. A session id is unique only within one server: when the last
   session goes the server exits, and the next server on that socket
   numbers its sessions from `$0` again (review round 3 observed this; a
   regression test reproduces it). So a session started since the
   listing, on the same server or a new one, is not killed.

   Revision 1 also accepted a session whose name the home's database
   recorded as a launch (`launches.adapter_ref`). Review round 1 refuted
   that: a launch's name outlives its session, so cleanup would kill a
   real same-tag home's later session of that name working elsewhere. The
   rule was dropped; no end-to-end test launches a session outside its own
   directory (launches work in worktrees under the test's repository).

`test/leftovers.check.ts` now counts a default-server session as left by
the run only when it works inside the run's root, so a real session that
shares a recorded tag is not reported as the run's.

`test/e2e-cleanup.test.ts` runs every case against a scratch default
server: it unsets `TMUX` and points `TMUX_TMPDIR` at a directory of its
own before any tmux call, and checks the scratch server starts empty. It
also points `CALLBOARD_TEST_TMP` at that directory, so the homes it makes
are recorded in a registry of its own and never in the outer run's, and
it sets shared or isolated mode explicitly in each case, so it passes
under `CALLBOARD_TEST_SHARED_TMUX=1` too.

## Outcome

Shipped on branch `test-cleanup-safe`, which merges this entry; the
review converged at revision 3 (`83e570f`). All four decision criteria
hold: test cleanup kills a test's own server by name, touches the default
server only for homes that shared it and there only the test's own
sessions, and a test home takes no real home's tag; `homeTagOf` is
unchanged.

Verification:

- `test/e2e-cleanup.test.ts`, 7 tests, pass, with and without
  `CALLBOARD_TEST_SHARED_TMUX=1`. At revision 1, with the old prefix kill
  put back into `sweepRun` and into `setup`'s cleanup, three of them
  failed: the real session was killed by a test's cleanup, by a run's
  sweep, and by a shared run's sweep naming a real home's tag. A case
  added in revision 2 ends a test launch and starts a same-name session
  elsewhere before cleanup; it survives. A case added in revision 3
  lists a test session, restarts the server, starts a same-name session
  that gets the listed id, and kills the listing: the new session
  survives. With the kill by bare id put back, that case fails.
- `npm run check` on 2026-12-01 at revisions 1, 2, and 3: typecheck
  clean; 410 unit tests pass; 140 end-to-end tests at revisions 1 and 2,
  141 at revision 3, pass; the leftover check passes.

## Derived Documents

`AGENTS.md`'s test notes say what cleanup touches.

## Deferred or Reopen Items

None.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
- `review-exchange` — answering review rounds 1 and 3.
