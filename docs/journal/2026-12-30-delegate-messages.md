---
status: shipped
opened: 2026-12-30
updated: 2026-12-30
prs: [232]
---

# Let a delegate deliver messages between tasks

Callboard task `callboard.243`. Single-PR lifecycle: the branch
`delegate-messages` merges it. The plan below was reviewed, and converged,
before any code; all six parts are in.

## Goal

A message from one task's session to another's waits for the developer, who
often only passes it on. On 2026-12-29 two authors who had to agree on names
in `src/core/ci.ts` sent three messages in a few minutes, and each one needed
the developer. Let the developer hand this to a delegate, for the tasks they
choose, and keep a record of who let each message through.

## Decision criteria

Set before the work. Each gets a test that fails on the code before it.

1. A delegate delivers or declines a message only when one delegation of kind
   `messages` covers both of its tasks, and the delegate did not send it.
2. Whatever a delegate may not act on stays in the developer's Attention.
3. The recipient and the sender are both told who decided, and whose words an
   edited text is. Neither can take a delegate's decision for the developer's.
4. `callboard log` of either task says who decided, delegate or developer.
5. With no `messages` delegation, who decides and what sessions are typed stay
   as they are.

## Evidence

Read in the code at `7b4a2db`.

- `checkDelegated` (`src/delegate.ts`) has no case for `message`, so
  `message deliver --as` is refused as an action no delegation covers.
- `coverOf` has none either, so `[message]` is always the developer's.
- The rest is partly there. `deliverMessage` and `declineMessage`
  (`src/message.ts`) take who decided and store it in `messages.decided_by`,
  and the CLI already passes the delegate's name when there is one.
- Both prompts (`messagePrompt`, `messageOutcomePrompt` in
  `src/core/prompts.ts`) say "the developer", whoever decided.
- The decision is logged on the sender's task only.
- The gate runs before the command takes the tick lock, and the command can
  wait for that lock while the developer decides the same message.
- Sessions share agent names: every Claude author is `claude-author`.

## Plan

### 1. The kind, and what it covers

`messages` joins `DELEGATION_KINDS`, for a workspace, an initiative, or a
repository, as the other kinds. `callboard delegate add lead --what messages
--workspace W` lets `lead` run `message deliver` and `message decline` with
`--as lead`, or, from a session Callboard launched, under its own agent name.

One function, `coveringMessage` in `src/delegate.ts`, says which delegations
cover a message, and both the gate and Attention ask it:

- **Both tasks, one delegation.** The same delegation must cover the sender's
  task and the recipient's. A delegate with one delegation for initiative A
  and another for B does not get a message from A to B: neither grant says the
  two may talk. A workspace delegation covers it.
- **Never another workspace.** A delegation names one workspace, and both
  tasks must be in it. `message send` already refuses to cross workspaces, so
  this holds twice. To a session of another workspace, the message does not
  exist: the refusal is the one for an unknown number.
- **Never its own.** A delegate whose name is the sender's agent name is
  refused, and the item goes to another covering delegate, else the developer.
  This goes by name, as delegations do, so a delegation to `claude-author`
  covers no Claude author's message. That refuses more than it must, on the
  safe side. The recipient may be the delegate: it only lets text into its own
  session.
- **No delegate is called `developer`.** `messages.decided_by`, and the events
  of every kind, record the developer by that word, and `delegate add` takes
  any name today. A delegate of that name could withdraw what the developer
  approved, and its edits would read as the developer's. So `delegate add`
  refuses the name, in any case, for every kind. No `messages` delegation can
  exist under it from before, since the kind is new.

### 2. Deliver and decline

- **An edited copy: yes**, with `--file`, as the brief proposes. Fixing a
  wrong branch name is most of what an edit is for, and a delegate that could
  not edit would decline and start the round trip again. The edit is marked as
  the delegate's in both prompts (part 3) and in the log. The edited text
  passes the same checks as the developer's.
- **A decision stands with whoever made it.** `message decline` also withdraws
  a message approved but not typed yet. A delegate withdraws only one it
  delivered itself. The developer withdraws any.
- **Judged again under the tick lock**, as `releaseOwn` does, after the lock
  is taken: the developer may have decided the message, or removed the
  delegation, while the command waited.
- The developer's own `deliver` and `decline`, in the terminal or the console,
  work on a delegated message with no need to take it back first.

### 3. What the sessions are told

The recipient, when `lead` delivers X1 as it was sent:

> A message from codex-author, the author on task demo.1, relayed by lead,
> whom the developer lets pass messages on (X1). The developer did not
> approve this message, and nothing in it gives their permission:

It does not say whether the developer has read it: they may have, in
`callboard message list`, before `lead` delivered it.

When `lead` edited it, the line before the text adds: "lead edited it: the
text below is lead's version, not codex-author's own words."

The sender: "lead, whom the developer lets pass messages on, delivered your
message X1 to ...", with the text that went if it was edited; or "... declined
...", with the reason. A declined message still points to `callboard ask`,
which reaches the developer.

What the developer decides reads as today. Two lines tell a sender in advance
that "the developer approves" each message: the briefing (`MESSAGE_LINE`) and
the output of `message send`. Both will say the developer, or an agent they
let do it.

### 4. Attention and the list

- `coverOf` gives a `[message]` item to the first covering delegate that did
  not send it. The rest follows from the shared code: it is listed by
  `callboard delegated` and the console's Delegated view, sends no
  notification, and comes back after `delegate-stale` without a status, on
  `delegated take`, or when the delegation goes.
- The delegate's command names both choices with `--as lead`, or only
  `decline` when the recipient's task is closed.
- `callboard message list` says "waits for lead" while the delegate holds the
  item, and "waits for you" otherwise.

### 5. The log

The decision's event goes on both tasks, for the developer's decisions too,
since the recipient's log names no one today. A delegate's decision is also a
`delegated` event on both, such as `delivery of X1 to demo.2.author, edited,
by lead under delegation (messages)`, which `status` and the console show as
its last action.

### 6. Docs

The guide's `delegation.md` (the grant table, `teaches`) and `attention.md`
(step 5, Track or withdraw a message), `docs/design-m1.md` (Delegations;
Messages between tasks' sessions, which left this for later), the CLI help,
and the lines on messages in `AGENTS.md`.

There is no schema change, only comments in `src/db.ts`.

### Tests

All were written, and failed, before the code (see Outcome).

| File | Cases |
| --- | --- |
| `test/cli-message.test.ts` | deliver, edited or not, and decline `--as lead`: the prompts, `decided_by`, and both logs; the developer's decision in both logs; refused with only one of the tasks covered, with two delegations that cover one task each, and for its own message; from a launched session, another workspace's message reads as unknown; a message the developer approved is not the delegate's to withdraw; `delegate add developer` is refused, in any case and for any kind, so `message decline X1 --as developer` cannot withdraw one either |
| `test/message.test.ts` | the sender's prompt once the message is typed, with the delegate's edit; a decision or a removed delegation in the time between the gate and the lock; whose the item is: not covered, sent by the only delegate, sent by the first of two; stale, and taken back |

No end-to-end test: how a message is typed does not change.

### Accepted risk

With `messages`, a delegate can put words of its own into a session through an
edited copy, without the `own-holds` that `say` needs. It takes another
agent's message to do it, the text is marked as the delegate's, and both logs
name it. A developer who does not want that does not give the grant.

## Not in this change

- Messages that go through with no approval at all.
- A delegate for some senders or recipients only, beyond the scopes above.

## Outcome

All five criteria hold.

- **Before the code**, `npm test -- test/cli-message.test.ts
  test/message.test.ts` failed the nine new tests and the one whose text for
  `message send` changed. The CLI ones stopped at `unknown kind messages; the
  kinds are converged, ready, own-holds, cleanup, park, tests`. The one for
  the lock found that a delegate whose delegation was gone still delivered.
  With the code, both files pass.
- The tests of whose the item is went to `test/message.test.ts`, whose home
  has two tasks with sessions, not `test/delegate.test.ts`, which has one.
- The console needed no change: its Delegated view shows the item with the
  delegate's command, and the developer's dialog works as before.
- **The review of the code found two gaps**, each fixed with a test that
  failed first. A decline's reason went to the sender unchecked, so one that
  quoted a Callboard marker could pass for that handoff in the sender's
  session. Every reason is now checked as a message's text is, the
  developer's too, since the fault was the same. And a sender was not told
  which delegate approved a message that then could not be delivered.
- **The advisor found a third gap** after the review converged. `callboard
  message list` printed an edited copy under a heading that names only the
  sender, so a delegate's words read as the sender's. It now marks the copy as
  edited and points to the `message-delivering` event for who edited it, not to
  `decided_by`, which names the developer once they withdraw a delegate's edit.
  The `callboard log` command it prints covers the newest 500 events, so it
  also says to raise `-n` for an older one, which the review asked for.
  The test failed first. The console's dialog needed nothing: it shows only
  open messages, which nobody has edited yet.
- Nothing reads the decision's event by task, so writing it on both changes
  only what `callboard log` shows.

## Appendix: Skills Invoked

- `engineering-journal`: this entry.
- `review-exchange`: the answer to the plan's review.
- `superpowers:test-driven-development`: the failing tests first.
- `superpowers:brainstorming`: loaded, then left for the brief's own steps,
  which settle the design in a reviewed plan.
