---
status: shipped
opened: 2026-11-29
updated: 2026-11-29
prs: [16]
---

# Agent lanes: a session reads its own client, signals its own task, and takes no developer action

## Goal

Keep the agents doing work in their lanes. A `callboard` command run from
a session Callboard launched sees only that session's client, sends
signals only for its own task, and takes no developer action. Decided
with the developer on 2026-11-29: "I'm not too worried about callboard
seeing multiple profiles, as long as the agents doing work stay in their
lanes." Customer is about to move to automatic delivery, so
this came first. This is Callboard task `callboard.23`.

Before this change, every launched session carried `CALLBOARD_PARTICIPANT`,
`CALLBOARD_TASK`, and `CALLBOARD_LAUNCH` (`src/adapters/harness.ts`), but
only `pref set|unset` checked them. From inside an iop session,
`callboard status`, `attention`, `shadow list`, and `derive list` printed
every client's work, and `delivery on`, `close`, `answer`, `verdict`, and
the other developer commands ran as if the developer had typed them.

## Decision Criteria

From the task brief, written before the work:

- From a session Callboard launched for an iop task, `callboard status`
  shows only iop's work, `callboard delivery on <any>` is refused, and
  `callboard submit --task <another task>` is refused. The same commands
  from the developer's shell behave as before.
- With two clients, a session of one sees none of the other's identifiers
  in any read command.
- Each developer command is refused from a session and works from the
  developer's shell.
- The check is in one place in `src/cli.ts`, before dispatch, with a lane
  for every command, and a command without one fails a test.
- Briefings and prompts never mention another client, proven by a test.
- `npm run check` passes.

## Scope

In: the lane table and gate in `src/cli.ts`; the own-task check and the
refusal records at ingest (`src/engine.ts`); the client of a repeated-refusal
item in attention (`src/view.ts`); the design notes, including a proposal
for namespaced lanes. Out: building the namespaces, which is a follow-up
task. The change stays in command dispatch, because callboard.16
(`resources`) and callboard.18 (task states) change `src/cli.ts` and
`src/view.ts` at the same time.

## Evidence

- **Tests.** `test/e2e-lanes.test.ts`:
  - Every command `main()` dispatches has a lane, and every lane names a
    dispatched command.
  - With two clients (iop and customer, each with its own repository,
    profile, preferences, question, derived task, and refusals), every
    read from an iop session runs, and none prints a customer
    identifier. The test fails if a read lane is added without being
    exercised. `--client` naming another client, or one that does not
    exist, is refused with the same message. So are `pref show --for`
    and `--initiative` for another client's task or initiative, and
    `pref show --repo`.
  - `submit`, `ask`, `done`, and `derive` for another task are refused
    when they run, in both flag spellings and with a repeated `--task`,
    and nothing reaches the spool but the refusals. A signal whose
    environment names the wrong task is rejected at ingest.
  - A hook naming another launch exits 0 and writes no hook event.
  - Each developer command (the test fails if one is missing) is refused
    from a session, leaves the database unchanged, and runs from the
    developer's shell without a lane message.
  - Refusals are logged. Two from one session raise an attention item in
    the developer's view and in its client's view, but not in the other
    client's. Dismissing it takes two new refusals to raise it again.
  - A session whose participant is unknown, or whose task is closed,
    reads nothing and may still signal.
  - A full exchange with delivery on runs next to customer's work, and no
    briefing or handoff prompt the iop sessions received names customer.
- **Review finding, round 1 (P2, at fe088b2): a task waiting for
  another client's task named it.** After the rebase onto #14, a
  developer can make an iop task wait for a customer task
  (`task after`). From the iop session, `status` printed
  `planned after custwork.1` and `waits for custwork.1 to close or merge`,
  and after the customer task closed, `attention` printed
  `custwork.1 closed as abandoned`. `--client` filtered the task list
  but not the tasks a listed task waits for. Fixed: `waited` in
  `src/queue.ts` takes the view's client, and names a task of another
  client only as "a task of another client", done or not. `status`,
  `attention`, and the console pass their client. The regression test
  in `test/e2e-lanes.test.ts` covers `status` and `attention` from a
  session and with `--client`, before and after the other task closes.
  The waits-for link is the only one that crosses tasks this way:
  a derived task joins its source's initiative.
- **Existing tests changed.** `test/e2e-prefs.test.ts` expects the new
  refusal text for `pref set`. `test/e2e-restart.test.ts` now expects an
  `ask` for another task to be refused when it runs, and checks the
  ingest rejection with an environment that names the wrong task.
  `test/typed-hold.test.ts` removes the session identity from its
  environment before it runs the hook. Without that, a test run from a
  Callboard-launched author's session sent the author's own launch, and
  the gate refused the hook, correctly.
- **Nested sandboxes, measured on this machine on 2026-11-29** (kernel
  7.0.0-44, bwrap 0.11.1, `kernel.apparmor_restrict_unprivileged_userns = 1`):
  a bwrap inside a bwrap fails with "No permissions to create a new
  namespace". Codex 0.172's `codex sandbox -- sh -c ...` works outside a
  bwrap and fails inside one with the same error. With
  `features.use_legacy_landlock=true` it refuses with "filesystem-restricted
  execution requires bubblewrap to isolate app-server sockets". Claude
  Code's sandbox was not measured.
- **Full suite under load.** Other tasks ran their suites at the same
  time (load average 18 to 30 on 16 cores), and `npm run check` failed
  tests that wait on tmux delivery timing. These were in e2e files the
  change does not touch (close, converged, exchange, prefs, restart,
  solo, typed). Before the rebase, the branch failed 14 and then 7 of 127,
  and the 7 files passed 30 of 30 with `--test-concurrency=1`. Unchanged
  `main` (ff33f1a), run as a baseline under the same load, failed 7 of 131,
  the same tests. After the rebase onto ff33f1a the branch failed 2 of 139
  (exchange, prefs), and both passed when run alone.
  `tsc --noEmit` passed, and the whole suite run with
  `--test-concurrency=1` passed 139 of 139 (508 s).

## Design and Implementation

- **One gate before dispatch.** `laneGate(argv)` in `src/cli.ts` runs
  first in `main()`. `resolveCaller` returns the developer when
  `CALLBOARD_PARTICIPANT` is unset. Otherwise it returns the participant
  and its task, and, given the database, its initiative and client, or a
  problem when the participant is unknown or its task is closed.
- **A lane for every command.** `LANES` lists each command as read,
  signal, or developer. A command whose subcommands differ lists them, and
  its other subcommands take the command's lane. A command missing from
  the table is refused to a session as unknown, so a new command fails
  closed for agents.
- **Scoped reads by default.** A read with no `scope` runs with
  `--client <its client>` added, and a `--client` naming another client
  is refused. A new read is therefore scoped unless its entry opts out
  with `scope: 'none'`. `pref show` has its own scope, because a
  repository layer is shared across clients.
- **Signals.** The four signals that name a task are checked against
  `CALLBOARD_TASK`, or the participant's task when that is unset. Ingest
  checks again against the participant the spool records (`ownTaskOnly`).
  A hook naming another launch is dropped, and ingest rejects a hook
  whose `session_launch` differs from its `launch`.
- **Refusals go through the spool**, which a sandboxed agent can write,
  rather than into the database. A refusal for a developer action needs
  only the environment, so it opens no database. Ingest logs each one as
  a `lane-refused` event, and on the second from one session it inserts a
  rejected signal keyed `lane:<participant>`. Keying on the session puts
  the item under that session's task in attention, and lets the existing
  `signal dismiss` clear it. Repeated refusals after a dismissal raise it
  again.
- **Reads not on the brief's list** (`log`, `probe`, `report show`,
  `plan show`, `handoff`, `client list`, `config show`) are classed as the
  developer's, not scoped. No agent workflow needs them, and each would
  need its own scope.
- **`resources` and `cleanup`** came with #15, after this work began.
  `resources` is a read that keeps its own scoping (`viewOf` in
  `src/gate.ts`), so its lane adds no `--client`, but an unknown
  participant or a closed task still reads nothing. `cleanup` is the
  developer's, as are `start --force` and `retry --force`. Two of #15's
  expectations in `test/e2e-resources.test.ts` changed to the lanes rule:
  a session's `attention --client <another client>` is refused rather
  than narrowed to its own client, and a session Callboard does not know
  is refused `resources` and `attention` rather than shown an empty view.
- **`cli.ts` can be imported.** `main()` runs only when the file is the
  process's entry point, so the test can import `LANES` and `laneOf`.

## Outcome

Shipped on branch `agent-lanes` (PR #16): the lane table and gate in `src/cli.ts`
(reads scoped to the session's client by default, signals only for its
own task, developer actions refused), the own-task check and refusal
records at ingest, and the repeated-refusal item in attention. Agent
review converged at round 3 on d80a3c4, after one finding (a task waiting
for another client's task named it in a scoped view) was fixed in round 2.
The whole suite passed 140 of 140 run with `--test-concurrency=1`. The
namespaced-lanes design is a proposal in `docs/design-m1.md` for a
follow-up task; this branch does not isolate clients.

**The limit, stated plainly.** This is a check on Callboard's own
commands, keyed on the environment Callboard sets. Every session runs as
the same Unix user. An agent that unsets the variables, opens
`~/.local/share/callboard/callboard.db` directly, or reads another
client's worktrees or profiles gets past it, because Claude Code's auto
mode and Codex's workspace-write sandbox both allow reading across the
home directory. Real separation needs the operating system. Yao,
2026-11-29: "we can give agents the equivalent of namespaces". The
proposal is to run each client's sessions in a bubblewrap mount
namespace. Each lane binds only that client's repositories and profiles,
read-only tools, a shared layer of open-source tools the developer lists
(`lanes.shared`), and that client's spool. A per-client socket from the
watcher would serve reads. The measurement above means the harnesses'
own sandboxes cannot run nested in a lane on this machine as configured,
so the proposal recommends turning them off inside a lane, where the
lane is the filesystem boundary, and lists the alternatives.

## Derived Documents

- `docs/design-m1.md`: "Agent lanes (decided with Yao)" and "Proposal:
  namespaced lanes (for a follow-up task)"; the signals and preferences
  sections point to them.
- `docs/design.html`: the "Agent lanes" section and a line under
  "Outside milestone 1".

## Deferred or Reopen Items

- Build namespaced lanes (the proposal in `docs/design-m1.md`), with its
  leak tests, before Customer's sessions rely on more than this check.
- `notify-command` pushes an item once per key. A repeated-refusal item
  raised again after a dismissal keeps its key, so it is not pushed again.

## Appendix: Skills Invoked

- `engineering-journal`: this entry and its index row.
