---
status: shipped
opened: 2026-11-30
updated: 2026-12-01
prs: [49]
---

# A standing advisor per client briefs the developer before the PR body

## Goal

The developer approves PR bodies without having been briefed on the change,
and a body written for everyone serves no one. A coworker who did not do
the work reads each converged change cold and briefs the developer first,
so understanding the change and writing for collaborators become two
steps. This is part 1 of 3 of idea I1 (Callboard task `callboard.53`): the
advisor, its memory, the briefing, and their place after convergence, in
the CLI. The design was decided with the developer on 2026-11-29 (the
advisor design brief, kept outside the repository). Lifecycle mode:
single-PR.

## Decision Criteria

From the task brief, written before the work:

1. One advisor session per client, Codex by default, started when the
   first briefing is due and kept; `callboard advisor status|restart`. It
   runs in its client's lane.
2. A memory store in Callboard's database, about the developer and the
   project, never code or a change's details; every change logged with
   what prompted it; changed only by the advisor; `callboard advisor
   memory [--log]`.
3. Context renewed between briefings: after its memory updates for one
   briefing, the next starts from a fresh session with only the memory and
   that task's case.
4. A case file for a converged pair or docs task (not solo): the diff at
   the converged commit, the review thread, the journal entry, the brief,
   and the developer's questions and answers. Claims labeled by source.
5. Questions to the author through a recorded channel, each with the
   section it served; the briefing shows how many it took.
6. The briefing with the design's fixed sections, stored while the task is
   open and deleted at close; `callboard briefing show`; the `[converged]`
   item says it is ready; the developer's read is recorded.
7. After convergence: journal step, briefing, PR-body draft (which may use
   the briefing's "what collaborators need to know"), approval. The PR-body
   prompt waits for the briefing, and says so and goes on when the advisor
   fails or is off.
8. On every convergence, with a setting to turn it off per client or
   initiative.
9. No delegation covers the briefing.
10. Tests with the fake harness for each of the above; `npm run check`
    passes.

## Scope

In: the schema, `src/advisor.ts`, `src/core/advisor.ts`, the engine's
ingest, PR-body gate, and delivery, the launch path, close, the
`[converged]` item, the CLI and its lanes, three preference keys, the fake
harness and the simulator's advisor. Out (parts 2 and 3): the console
pane and conversation, the advisor's check of the developer's edited PR
body, depth from context and `briefing.depth`, docs tasks' own briefing
sections, and the "for the docs" note at close.

## Evidence

- The design brief records the 2026-11-29 failures: drafted bodies wrong
  in places in four of four, one accurate body of about 1,900 words, and
  approvals given without a briefing.
- Before this change the PR-body prompt followed the journal step
  directly (`ensureFollowUps` in `src/engine.ts`).

## Design and Implementation

**Where the advisor lives.** Every session Callboard runs is a participant
of a task, and launches, hooks, usage, typed holds, and lanes all key on
that. The advisor gets a task of its own (`advisor-<client>`) in an
initiative of its own whose lifecycle is `advisor`, so it reuses all of
that, its lane included (participant → task → initiative → client), while
every view of active work, which reads `lifecycle = 'active'`, leaves it
out. Alternative considered: a participant on each briefed task. It gets
close and attribution for free, but there is no advisor between tasks to
restart or talk to, and nothing "standing"; rejected.

**Context renewal by relaunch.** Each briefing after the first ends the
advisor's idle session and launches a fresh one whose first prompt holds
only its notes and that task's case. "Reused" means the same advisor
(participant, name, memory, lane) serves every briefing of its client;
the session is replaced. Judgment call: renewing in place (`/clear` in
Claude Code, `/new` in Codex) would keep one process, but it changes the
harness session ID, which the transcript reader, receipts, and the
typed-hold check all key on; a relaunch changes nothing they rely on. The
design allows "a compacted or restarted session".

**When memory is in.** The advisor submits the briefing, then updates its
notes, then ends its turn. Callboard takes the turn ending after the
briefing was written (`done_at`) as the sign the notes are in, instead of
a further signal; the next briefing waits for it. The briefing's
`written_at` is the time the command ran, so a Stop hook ingested in the
same pass still counts.

**The case.** `prepareCase` writes `case.md` (task, brief, the developer's
questions and answers, the journal entries the branch changes),
`diff.patch` (from the fork point), and `thread.md` under
`<home>/cases/<task>/`, and checks the converged commit out detached at
`.callboard-worktrees/<branch>-advisor`, which is the session's working
directory, so it can run the tests there. The advisor drafts its briefing
in the case's directory, which its launch may write (Codex `--add-dir`;
Claude Code `Read` and `Edit` rules, since its `--add-dir` asks the
developer to trust the directory) and which close removes, so no copy of
the briefing outlives the task. (Review round 1: the first draft path was
in the advisor's own directory, which a Codex workspace-write sandbox does
not let it write, and which close left behind.)

**The flow.** `briefingGate`, called where the PR-body follow-up was
created, records the briefing as due and moves the client's advisor
along (`driveAdvisor`): one briefing at a time per client, in order. The
PR-body prompt is created only once the briefing is written, failed, or
off, and carries `briefingLines`: the collaborators section quoted, or why
there is none. A client without a profile for the advisor's harness fails
the briefing at once, before anything is created. A convergence with a PR
already open (a fix, a rebase) is briefed too, without holding the push,
which the developer approved with the body (review round 1). That
includes a convergence that changes only the journal, such as the PR
number added after the PR opened. Tried and withdrawn in review round 3:
recording such a convergence as `unchanged` and keeping the earlier
briefing. A journal edit can correct a claim the briefing relied on (a
test reported passing that fails), so file names cannot tell a
PR-number-only change from a substantive one; and a closed task's
deleted briefing could have been named as the one that stands. Whether
briefing every convergence is worth its cost is the developer's "dial
back" decision, for which the read and question counts are kept.

**Questions.** `advisor ask` and `advisor answer` are signals; each
question becomes a handoff to the author (`advisor-question`) and each
answer a handoff to the advisor (`advisor-answer`), so they are delivered,
held, and receipted like any other. No review turn supersedes them; they
are cancelled when the briefing stops waiting.

**Lanes.** The advisor's signals name the task it briefs, not its own, so
`advisor ask`, `remember`, `forget`, and `briefing submit` are checked as
the advisor's in the CLI and again at ingest (same client, a briefing in
progress); the advisor may not send task signals at all. `briefing` and
`advisor restart` are never delegated.

**Close.** The briefing's text is deleted and its row kept (read and
question counts stay, as evidence for the "dial back" decision); the
advisor's session ends when it is in that task's checkout; the checkout
and the case go.

**Settings.** `advisor` (on|off, default on; global, client, or
initiative), `advisor.harness` (default codex) and `advisor.model`
(global or client). The profile is always the client's binding.

**Simulator.** Its harness now plays the advisor (it submits a briefing),
and its scheduler steps the advisor's session.

## Outcome

Shipped from branch `advisor-core`, which merges it. The review converged
at round 5 on 560d35a after two rounds of findings: the draft directory
and briefing every convergence with a PR open (round 1), and withdrawing
the journal-only exception (round 3). main was then merged in (#46, #47;
one conflict, in `AGENTS.md`'s layout notes, keeping both sides).

Against the decision criteria:

1. Met: one advisor participant per client (`advisor-<client>.advisor`),
   Codex by default, `advisor status|restart`; lanes reuse the client of
   its task. End-to-end tests 2 and 3 in `test/e2e-advisor.test.ts`.
2. Met: `advisor_notes` and `advisor_memory_log`, changed only by the
   advisor's signals, shown by `advisor memory [--log]`. Tests 1 to 3.
3. Met, by relaunch (see Design): test 2 checks that the second session's
   first prompt holds the first session's note and not the first task's
   case.
4. Met: `prepareCase`; the labels are in the advisor's prompt
   (`test/advisor.test.ts`). The advisor's checking of claims is its own
   work and is not tested beyond the prompt.
5. Met: tests 1 (the question, its section, the answer back) and the
   count in `briefing show` and attention.
6. Met: test 1 (stored, shown, first read recorded, refused to a session,
   deleted at close with its draft, checkout, and case).
7. Met: test 1 checks that the PR-body prompt waits and comes after the
   briefing; test 3 that it goes on when the advisor is off or cannot
   start.
8. Met, on every convergence including those after a PR opens (test 4);
   `pref set advisor off` per client or initiative (test 3).
9. Met: `briefing` and `advisor restart` are in `NEVER_DELEGATED`; the
   lanes test refuses them to a session.
10. Met: `npm run check` passed at each revision; the measured counts are
    in the review thread.

Not verified: no real Codex or Claude advisor was launched. The launch
arguments a real harness gets are checked in `test/harness.test.ts`, and
the flow runs with the fake harness and in the simulator.

## Derived Documents

- `AGENTS.md` layout notes name `src/advisor.ts` and `src/core/advisor.ts`.

## Deferred or Reopen Items

- Parts 2 and 3 of I1 (above).
- The schema fixtures (`test/fixtures/schemas/generate.ts`) are
  regenerated after this merges, as for every schema change.
- A briefing that never finishes waits until the developer runs
  `callboard briefing skip`; there is no timeout.
- The developer typing into the advisor holds delivery of authors' answers
  to it until `callboard release`, as for any session.
- An advisor session ended for renewal is killed, not sent `/exit`, and its
  harness temp files stay until a sweep lists them.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
