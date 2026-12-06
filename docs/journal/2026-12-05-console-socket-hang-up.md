---
status: shipped
opened: 2026-12-05
updated: 2026-12-05
prs: [105]
beta_skills: [pr-guide]
---

# Console tests that keep no idle connection

## Goal

Make `test/e2e-console.test.ts` fail only on real regressions. **I192**:
while callboard.111 measured the close tests (8 copies of
`test/e2e-close.test.ts` and `test/e2e-console.test.ts` at once, beside 8
copies of main, at load 16 → 125 on 16 cores), one copy of the console
file failed at `not ok 8 - live: a question arrives after a tick, is
answered from the console, and typing into a session holds it` with
`socket hang up` (`ECONNRESET`, after 39 s). The other 47 copies passed,
and that tree did not change the console
(`2026-12-04-close-test-flakes.md`).

## Decision Criteria

From the task's brief, before the work:

1. The cause is found, and the fix goes where it is: the console if the
   console drops requests (the developer's browser would see it too), the
   test if only the test is wrong.
2. A deterministic stand-in fails before the fix and passes after it.
3. `e2e-console.test.ts` passes 8 copies at once, three rounds, at the
   machine's usual load.
4. A full `callboard check` passes on the final commit.

## Scope

The console's HTTP clients in the tests: `test/e2e-console.test.ts`,
`test/cli-console.test.ts`, `test/cli-console-health.test.ts`, and
`test/cli-ideas.test.ts`. Not the console's server or its page.

## Evidence

### The mechanism

Node's global HTTP agent keeps connections alive, the default since
Node 19 (`http.globalAgent.keepAlive` is `true` on v22.23.2, measured). Each
test's `http` helper used `request()` with no agent, so a test's requests
to its console shared one connection, put back in the agent's pool
between requests.

Both ends time an idle connection out, and Node 22.23 leaves a margin
between them (read from `_http_agent`'s `keepSocketAlive` and a default
`http.Server`, on v22.23.2):

- The console's server keeps the default `keepAliveTimeout` of 5 s plus
  `keepAliveTimeoutBuffer` of 1 s: it closes a connection idle 6 s.
- The agent reads the server's `Keep-Alive: timeout=5` hint, takes off
  `agentKeepAliveTimeoutBuffer` (1 s), and drops a pooled connection idle
  4 s.

The agent's 4 s is a timer, and a timer runs only when the event loop
turns. The end-to-end tests run `callboard tick` and the other Callboard
commands in their own process (`test/inprocess.ts`), synchronously, and
`waitFor` with `tick` checks its predicate right after a tick and returns
without yielding. So when one synchronous stretch of a test's process
starts before the agent's 4 s are up and ends after the console's 6 s,
the agent never drops the connection, and the process never reads the
console's FIN, which waits in the kernel for the poll phase. The next
request takes the pooled connection, goes out on a socket the console has
closed, gets a reset, and fails with `socket hang up` (`ECONNRESET`)
before the console sees it. A stretch of 2 s is enough, if it falls
across that window.

How long a stretch runs, measured with `CALLBOARD_TEST_PROFILE` on one
run of the console file at load 28 on 16 cores (about 1.75 runnable per
core): the live test's 4 ticks took 178 ms on average, and its
`callboard workspace set` took 1.7 s; the PR-body test's 7 ticks took
223 ms on average. The failing run was at load 125, about 8 runnable per
core, where the same work takes several times as long (derived, not
measured on that run). The live test has several requests whose wait
before them ends in a tick or another in-process command (`/api/type`
after `tickUntil`, `/api/action release` after `probe`).

### Reproduced

A plain `node:http` server in one process and a client in another (a
script outside the repository, not kept): a request, then the client's
event loop left free for a while (a timer), then held with a busy loop,
then a second request.

| Free, then held | Second request |
| --- | --- |
| 0 s, 3.0 s | 200 |
| 0 s, 4.5 s | 200 (the agent's 4 s timer had not run, but the server had not closed) |
| 0 s, 6.5 s | `ECONNRESET socket hang up` |
| 0 s, 7.0 s | `ECONNRESET socket hang up` |
| 3.0 s, 2.5 s | 200 (the hold ended before the server closed) |
| 3.5 s, 2.0 s | 200 (the same) |
| 3.8 s, 2.5 s | `ECONNRESET socket hang up` |
| 4.2 s, 2.5 s | 200 (the agent's timer ran first and dropped the connection) |

The deterministic stand-in, kept in `test/cli-console.test.ts`: a request
to a real console, the event loop held 7 s with `Atomics.wait` (no CPU),
then a second request. On the tree before the fix it failed with
`error: 'socket hang up'`, `code: 'ECONNRESET'`; after it, it passes.

The I192 test itself: with the same 7 s hold inserted, for this run only,
just before its `/api/type` request (`const disguised = ...`), it failed
on the tree before the fix, `not ok 1 - live: a question arrives after a
tick, ...` with `error: 'socket hang up'`, `code: 'ECONNRESET'`, and
passed with the fix.

### Validation rounds

Method as in `2026-12-04-test-home-isolation.md`: an export of `aba8623`
(`git archive`), and 8 copies of `test/e2e-console.test.ts` started at
once, each with `node --test` and a `cb-run-*` root of its own as
`CALLBOARD_TEST_TMP`. After each round, each copy's root got
`test/leftovers.check.ts` and then `sweepRun`. Load is the one-minute load
average on 16 cores at the round's start, then the highest sample, taken
every 2 s, during the round. Measured 2026-12-05, while other sessions'
checks ran.

| File | Round 1 | Round 2 | Round 3 | Load (start → peak) |
| --- | --- | --- | --- | --- |
| e2e-console | 0/8 | 0/8 | 0/8 | 11 → 26, 24 → 31, 26 → 32 |

Every copy passed its 4 tests and left nothing (24 copies). These loads
are the machine's usual, well below I192's 125, where the old helper
failed once in 48; the rounds show the fix breaks nothing, and the
stand-in shows it removes the cause.

### Not the console

A server timeout does not fit: `server.timeout` is 0, `headersTimeout`
(60 s) covers only a request's headers, and `requestTimeout` (300 s) only
receiving a request, which a test's small bodies finish at once. The
event stream has its own connection, which the console keeps open with a
ping, and a stalled worker answers 503 or 504 rather than closing a
connection. The console's health log could not have shown the failure: a
request reset on a closed connection never reaches the server.

The reproduction shows the race for the Node test client only. The
console's only other client is its page, and what a browser does when a
request fails on a reused idle connection was not tested. Some clients
resend it, which for a POST is a heuristic (RFC 9110, section 9.2.2): no
response leaves open whether the server already acted. One property of
the console bounds the harm for actions, read from the code, not tested
for a resend: the page sends each `POST /api/action` with an id of its
own (`actionId()` in `src/console.html`), and the console answers a
second request with that id with 409 and does not run it again
(`src/console.ts`, `the console already has an action`).

## Design and Implementation

`consoleRequest(port, options, onResponse)` in `test/helpers.ts` makes a
request to a test's console with `agent: false`: a connection of its own,
closed after its response, so no request can find a connection the
console closed. The `http` and `subscribe` helpers of the four console
test files call it instead of `request()`. Its comment says why, once.

Rejected:

- Raising the console's `keepAliveTimeout`. It moves the race to a longer
  hold rather than removing it, and changes the server for a fault in its
  test client.
- Retrying a request that fails with `ECONNRESET`. A retry of `POST
  /api/action` could run an action twice if the console had seen the
  first, and a fresh connection per request leaves nothing to retry.

The stand-in runs in the CLI tier, since it needs no session. It costs
7 s of one test's time, waiting, not computing.

## Outcome

Shipped: branch `console-socket-hang-up` merges it, in PR #105.
codex-reviewer converged on `7d1ecb2` in review round 3, after round 1's
two findings on this entry's claims (a browser's resend stated as fact,
and the Node version of the keep-alive default) were fixed. Against the
criteria:

1. Met: the cause is the test client, a pooled keep-alive connection
   reused after the console closed it, and the fix is in the tests. This
   work did not show the console dropping a request it received; whether
   the page meets the same race in a browser was not tested (see Not the
   console).
2. Met: the stand-in in `test/cli-console.test.ts` failed before the fix
   with `socket hang up` and passes after it; so does the I192 test with
   the same hold inserted.
3. Met: 24 of 24 copies passed, 8 at once, three rounds, at loads 11 to
   32.
4. Met: `callboard check --task callboard.115` (`npm run check`) passed
   on a clean tree of `ac74fb3` and again of `7d1ecb2`, the reviewed
   commit, with 72 unit, 18 CLI, and 38 end-to-end files, and nothing
   left behind.

## Derived Documents

None.

## Deferred or Reopen Items

- A tmux server left after its test's cleanup, once in callboard.112's
  load runs (`2026-12-04-test-home-isolation.md`): this work found nothing
  about it. It stays deferred there.
- Whether the console page, in a browser, meets the same race and what
  the browser then does: not tested. Reopen with a browser trace of an
  action or a board request that failed on a reused connection.
- Reopen I192 if a console test fails with `socket hang up` or
  `ECONNRESET` on a tree with `consoleRequest`.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: "Separate these claims" (author report, observed
  check, independent review) kept the body's two results apart: the
  forced pause that failed before the fix and passes after, which shows
  the cause is gone, and the 24 copies at usual load, which show only
  that nothing broke. The advisor's suggestion for the body asked for the
  same split.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging`: the investigation's order, cause
  before fix.
- `engineering-journal`: this entry, opened and closed.
- `review-exchange`: the answer to review round 1.
- `pr-guide` (beta): the PR body.
