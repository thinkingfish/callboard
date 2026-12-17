---
status: open
opened: 2026-12-16
updated: 2026-12-16
---

# Make the close --all test wait for the answer to what it typed

Callboard task `callboard.167`, branch `close-all-flake`, single-PR
lifecycle.

## Goal

`test/e2e-ack-close-all.test.ts`, "close --all lists sessions and
worktrees, ...", failed in attempt 1 of CI run 49530124337 (2026-12-15, PR
#134, which does not touch close; attempt 2 passed). After the test typed
into the author, it expected `close --all` to name the typed hold and got
`not ready to exit (fake-author: harness shows it is working)`.

## Decision Criteria

Written after the cause was found: the test fails every time with the race
forced, and passes with the same race forced after the fix.

## Scope

In: that test file. Out: `src/`, which the evidence below clears.

## Evidence

**The product already puts the hold first.** `deliverable` (`src/engine.ts`)
checks the typed hold before the hook state and the screen, and `close`
takes in waiting hooks before it judges the sessions (`freshenSessions`,
`src/cli.ts`). The "harness shows it is working" refusal therefore means
that no hook had yet reported the typed prompt. The task's brief supposed
that busy won over a recorded hold; it does not.

**The test's wait was met by the old screen.** It waited for an input
prompt and `● ready`. The answer to the briefing had already left `● ready`
on the screen, so the wait could pass before the author read a key. The
tick after it then found no hook, and `close` ran while the author had just
turned busy and its prompt hook was still on its way. Waiting for
`state = 'idle'`, as the brief suggested, has the same fault: the author is
already idle before it is typed into.

**Forced (measured).** In an export of `8fc4cb6`, the fake agent takes in a
typed prompt, or its briefing, late (`setTimeout` around `onPrompt`):

| Taken in late | By | Before the fix | After it |
| --- | --- | --- | --- |
| typed prompt | 100, 200, 300 ms | fails with CI's refusal | passes (200 ms run) |
| typed prompt | 400, 500, 600, 1500 ms | fails: `session ends with /exit` | passes (1500 ms run) |
| briefing | 1500 ms | fails at the first `close --all` | passes |
| both | 1500 ms | not run | passes |

The briefing row is the race `2026-12-04-close-test-flakes.md` describes: a
session just started reads as idle until it takes in its briefing. This
test still had it.

**Load does not show it (measured).** Eight copies of the old file and
eight of the new at once, three rounds, load 24 to 38 on 16 cores: no
failure in either.

**Other tests that type into a session** do not have the fault. The
similar wait in `test/e2e-close.test.ts` is sound, since that author's
briefing ends at a gate and prints no `● ready`; the file passes with the
typed prompt 1500 ms late. The rest wait for the typed text with its
answer, for `typed_at`, or for the agent's exit.

## Design and Implementation

- The wait after typing matches the typed text followed by its answer, as
  `test/e2e-typed.test.ts` does.
- The test waits for the author's first turn to end before it reads the
  author as idle.
- A new test pins which reason `close --all` names. The author stays busy on
  the typed prompt at a gate. While its hooks are held back, the reason is
  the busy harness; once the prompt hook arrives, it is the typed hold,
  with the screen still busy. It passes on the code before this change,
  because the order was right. With the screen checked before the hold in
  `deliverable`, it fails.
- **Rejected: changing close's message.** Before the hook arrives Callboard
  has no hold to name, and the busy harness is the true reason.

## Outcome

Open: in review.

## Deferred or Reopen Items

None.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging` — the cause before the fix.
- `superpowers:test-driven-development` — the forced failure before the fix.
- `engineering-journal` — this entry.
