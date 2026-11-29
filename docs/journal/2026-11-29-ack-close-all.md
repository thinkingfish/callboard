---
status: shipped
opened: 2026-11-29
updated: 2026-11-29
prs: [4]
---

# Acknowledge or close several tasks at once

## Goal

Let the developer acknowledge or close finished tasks in one command.
Returning to several converged tasks meant running `ack` or `close` once
per task. Also, a repeated command whose effect had already happened only
refused, without saying what had happened. This was Callboard task
`callboard.6`.

## Decision Criteria

From the task brief, written before the work (kept outside the
repository; copied here). End-to-end tests cover:

- several tasks with one ineligible, where the ineligible task gets its own
  error line and the rest go through;
- `--all` with `--client` across two clients;
- `close --all` refusing without `--yes` when no terminal is attached.

Agents never run `ack` or `close`, and their prompts do not mention them.

## Scope

`callboard ack <task>...`, `callboard close <task>...`, `--all` with
`--client` and `--initiative`, the `close --all` preview and confirmation,
and the messages for repeated `answer`, `answered`, `verdict`, `ack`, and
`release`. `--abandon` stays per task.

## Evidence

- **Tests** (`test/e2e-ack-close-all.test.ts`): `ack and close several
  tasks: an ineligible one gets its own error line and the rest go
  through`; `--all with --client and --initiative across two clients;
  attention suggests ack --all`; `close --all lists sessions and
  worktrees, refuses without --yes when no terminal is attached, and asks
  on one`; and `repeating answer, answered, release, or verdict says what
  already happened and when`.
- **Review finding (round 1, P2, at 3d0ae7f).** The `close --all` preview
  labeled every live session "session ends with /exit", although under
  `--force` a session that is not ready (held, busy, or in a dialog) is
  killed at once without `/exit`. The reviewer reproduced it by typing
  into a fake author to set a typed-prompt hold. Fixed in f8621c7 (code and
  test) and 3221c75 (design doc): `closePreview` takes the close options
  and runs the same `deliverable` check, then says per session whether it
  ends with `/exit`, is killed with `--force` and why, or is not ready so
  the close would be refused.
- **Review result.** Converged at round 3 on 3221c75. `npm run check`
  passed with 68 tests (measured by the author, round 2); the reviewer ran
  the typecheck and the affected test file.

## Design and Implementation

- `namedTasks` in `src/cli.ts` turns positional tasks, or `--all` with its
  filters, into the list a command acts on. `--all` takes converged and
  unacknowledged tasks for `ack`, and converged and open tasks for
  `close`.
- `close --all` is never silent: it prints what it would end and remove,
  then asks on a terminal, and requires `--yes` without one. Each close is
  judged again when it runs.
- A repeated command reports what happened and when, for example "Q2 was
  already answered at 07:58 through Callboard: 'no alias'". A different
  answer to an answered question is not recorded.

The branch included the close work from #3 (merged in at bda6f2d), because
`close` was not yet on `m1-core`. Commits 3d0ae7f, f8621c7, and 3221c75.
#4 also carried f3b9900, a docs-only change to `docs/board-mock.html`. #4
merged on 2026-11-29 as 3c87860.

## Outcome

Shipped in #4.

## Derived Documents

- `docs/design-m1.md`, "Converged and finished tasks, and pushes",
  "Closing a task", and "Pauses, caps, and signatures".

## Deferred or Reopen Items

- Session state can change between the preview and the close. The close
  runs its checks again; the preview can still differ from what happens
  (reviewer's residual risk, round 3).

## Appendix: Skills Invoked

- The record is incomplete: this entry was written on 2026-11-29 from Git
  history, PR #4, and the `ack-close-all` review thread, and none of them
  names a skill invoked during the effort.
