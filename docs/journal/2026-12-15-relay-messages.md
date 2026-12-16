---
status: shipped
opened: 2026-12-15
updated: 2026-12-15
prs: [137]
beta_skills: [pr-guide]
---

# Let an agent send a message to another task's session, through the developer

Callboard task `callboard.153`, on the branch `relay`. Intent-first: this
entry opens with the plan, which is reviewed before any code, and closes
in the PR that lands the work.

## Goal

A task's agent sometimes has news that another task's agent needs. For
example, it rewrote a branch the other task's work sits on, so the other
author must rebase. Today the agent cannot send it. `callboard say` into
another session is the developer's action and is refused, and the refusal
points to `callboard ask`. So the agent writes the message in its own
chat and asks the developer to copy it over. Callboard never sees the
message, attention does not list it, and it is lost if the developer is
not watching that session.

Give the agent a signal that asks Callboard to deliver a message to
another task's session. The developer approves each message before it
goes, and Callboard delivers it.

## Decision Criteria

Written before the work, from the brief:

1. From its own session, an agent asks for a message to go to another
   task's author, reviewer, or worker in its own workspace, inline or from
   a file. Callboard records the sender, the target, and the text.
2. A request to a session in another workspace is refused, and so is one
   sent for a task that is not the sender's own.
3. Each open request shows in attention, in the console and the CLI,
   with its whole text and the developer's actions: deliver, edit then
   deliver, decline with an optional reason.
4. Deliver types the message into the target session, behind the same
   holds and delivery checks as Callboard's other typing. The message
   names the sender's task and role.
5. The sender is told in its own session whether the message was
   delivered or declined, with the decline's reason.
6. When an agent's `say` is refused, the refusal names the new command
   as well as `ask`.
7. Agents' prompts and `AGENTS.md` describe the command and when to use
   it rather than `ask`.
8. No message is delivered without the developer's approval, but the
   records leave room for a delegate to approve later.

## Scope

In: the signal, its record, the attention item and its actions in the CLI
and the console, delivery, the sender's outcome, the refusal text, the
prompt text, `AGENTS.md`, the user guide's attention module, and the
design notes.

Out, per the brief: delivery without the developer's approval (a
delegate's approval, or messages let through), and messages to another
workspace.

## Plan

### The name: `callboard message`, not `relay`

The brief calls the feature a relay. But `relay` is already a command
(`relay show <task>`, `relay done <task> <trigger>`), and `[relay]` is
already an attention item. Both are the delivery-off flow, in which the
developer pastes Callboard's own prompts. A second meaning of `relay` in
the same CLI and the same attention list would make both harder to read.
So the command is `callboard message`, and the attention item is
`[message]`. The help, the prompts, and the docs still say that the
developer relays the message. Each request gets an ID with the letter
`X`, because `M` already names a delegate's `say`.

The reviewer supported this name in round 1. A different name changes
only the words.

### Commands, and who runs each

| Command | Lane | Who |
|---|---|---|
| `message send --task <own task> --to <task>.<role> "<text>"` or `--file <path>` | signal | a session Callboard launched |
| `message deliver X<n> [--file <path>\|-]` | developer | the developer; a delegate only through a future delegation kind |
| `message decline X<n> [--reason "<why>"]` | developer | the same |
| `message list [--workspace W] [--all]` | read | anyone; scoped to the session's own workspace for an agent |

- `--to` names a session the way `say` does: its participant ID,
  `<task>.<role>`.
- In `send`, the text and `--file` are mutually exclusive. The text is
  limited to `SAY_LIMIT` (16 KiB) and checked by the marker checks of
  `say`'s `sayRefusal`, which I will factor out as a separate function. A
  text that starts with `[callboard` or contains a Callboard marker would
  pass for Callboard's own prompt, and the prompt hook would read it as
  one.
- `deliver --file` delivers the developer's edited copy instead of the
  sender's text. `-` reads stdin, which the console uses, as `answer
  --body -` does.
- `list` prints the open requests, each with its whole text, then, with
  `--all`, the settled ones with their outcome.

`laneGate` checks `send` the way it checks `idea propose`. `--task` must
be the session's own task, and the writer and the advisor are refused.
They send no task signals except `ask`, and they have no use for this
one. A call from the developer's shell, with no `CALLBOARD_PARTICIPANT`,
is refused: the developer can type into the session, and a delegate can
use `say --as`.

`send` checks what it can before it writes to the spool. Outside a lane,
it opens the database read-only, as `private-check` does, and refuses at
once in each of these cases:

- the target is unknown;
- the target's task is closed or is the sender's own, in which case the
  review exchange carries the message;
- the target is in another workspace;
- the target's role is not author, reviewer, or worker;
- the target is external, meaning it is not a session Callboard launched.

A session in a lane cannot reach the database, so ingest repeats every
check and rejects the signal as usual, raising a `[signal-rejected]`
item. `ownWorkspaceOnly` and `ownTaskOnly` already check the spool
entry's task and participant. I will add `to` to what
`ownWorkspaceOnly` checks, and `message` to `OWN_TASK_SIGNALS`.

### Storage: a table of its own

```sql
CREATE TABLE IF NOT EXISTS messages (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,   -- X<id>
  task_id          TEXT NOT NULL REFERENCES tasks(id),  -- the sender's task
  from_participant TEXT NOT NULL REFERENCES participants(id),
  to_participant   TEXT NOT NULL REFERENCES participants(id),
  text             TEXT NOT NULL,   -- as the sender wrote it
  sent_text        TEXT,            -- as delivered: the developer's edit, or NULL for the sender's text
  status           TEXT NOT NULL,   -- open | delivering | delivered | declined | undelivered
  reason           TEXT,            -- a decline's reason, or why it was not delivered
  decided_by       TEXT,            -- 'developer'; later, a delegate's name
  decided_at       TEXT,
  handoff_id       INTEGER,         -- the handoff that carries it to the target
  outcome_handoff  INTEGER,         -- the handoff that tells the sender
  created_at       TEXT NOT NULL,
  settled_at       TEXT
);
```

The messages do not go into the questions table, for three reasons:

- An open question pauses its task's exchange (`deliverPending`'s
  `paused: question Q<n> is waiting on Yao`, and the predictor's
  `waiting-on-yao`). A message must not pause the sender's review: the
  sender carries on, and only the target is affected.
- A question has one participant, its answer goes back to the asker, and
  its columns are an answer, a document, and a PR title. A message has a
  sender and a target, an edited text, and two handoffs. Sharing the
  table would make every column nullable for one of the two uses, and
  every reader of the questions table would have to filter messages out.
- `decided_by` leaves room for a delegate to approve messages later
  without a schema change. The delegation kinds would gain a `message`
  kind, which covers `message deliver` and `message decline`.

### Delivery: the handoff path, behind `say`'s checks

When the developer delivers, Callboard creates a handoff, with kind
`message` and trigger `message:X<n>`, to the target participant in the
target's task. The handoff's prompt is Callboard's:

```
[callboard handoff H<h>]
A message from <sender agent>, the author of task demo.7, relayed by the developer (X<n>)[, who edited it]:

<text>

It came through the developer, not the review exchange. Nobody reads your reply here; to answer the sender, send a message back:
callboard message send --task <your task> --to demo.7.author "<text>"
```

`message deliver` takes the tick lock, as `say` does. It ingests the spool,
refreshes the participants, creates the handoff, and tries `sendHandoff`
at once. When the target is idle, the developer sees the message typed
immediately. Otherwise the handoff waits, like any other, and the next
pass that finds the target deliverable types it.

The brief asks that delivery reuse `say`'s path. `say()` makes its
checks itself (`src/speakers.ts`), and `sendHandoff()` makes the same ones
through `deliverable()`:

- the session is running, verified, and on its confirmed launch;
- the developer's typed hold refuses delivery, until `callboard release`;
- the session is idle by its hooks, and idle at an empty input box.

`say()` differs in one check: it lets a delegate type through a hold its
own earlier typing caused. `deliverable()` refuses any typed hold, the
delegate's included. That is right here: a session a delegate is talking
to is not interrupted by a relayed message, which goes once the delegate
releases it.

The handoff path has three things `say()` lacks, and this feature needs
all of them:

- **It waits for a busy target.** `say()` refuses a session that is
  working, and a target author is usually working. With `say()`, the
  developer would have to return and press Deliver again, which makes
  them the courier again.
- **It leaves no delegate's hold.** After `say()`, delivery to the
  session is held for the delegate until `callboard release --as`.
  That is right when a delegate is holding a conversation in the chat.
  After a relayed message, nobody converses there: the target acts on the
  message, and Callboard's own prompts must keep reaching it.
- **It has receipts and recovery.** `confirmReceipts` and the
  `[handoff-unconfirmed]` item cover a prompt that never arrived. A
  crash mid-send leaves the handoff `uncertain` for the developer to
  resolve (`reconcileSending`, narrowed for these kinds below). Park
  defers the handoff. The receiving agent's briefing already explains the
  `[callboard …]` tag.

So nothing in the delivery is duplicated. `deliver` calls the same
`sendHandoff`, and the pass sends with it too. The one difference from
the brief's wording is the delegate's hold after `say`, which a message
does not take; the reviewer agreed in round 1.

Handoffs of kind `message` and `message-outcome` are not turns of the
review. `deliverPending` never cancels them as superseded, as it already
does for `answer`. They are sent with delivery on or off: delivering is
the developer's explicit step, as park and publish are. `processTask`
sends them in a short step before its `if (!delivery) return`, and
`deliverPending` skips them.

Evidence of receipt, for these two kinds, is only their own marker:

- `deliveryEvidence` counts a round signed past `base_round`, a read
  position past the handoff's round, and any signal since the send as
  proof that a handoff arrived. That inference is sound for a turn, which
  asks for exactly that answer. A message asks for no answer, and the
  recipient's next round, submission, or question can be about its own
  work. If Callboard crashed between claiming a message's handoff and
  typing it (`sending`, before `adapter.deliver`), an unrelated round
  would mark the message sent, and the sender would be told it was
  delivered when the target never saw it (review round 1, finding 1).
- So for `message` and `message-outcome`, `deliveryEvidence` skips the
  round, read-position, and signal inferences. It keeps the marker:
  the harness reported a prompt carrying `[callboard handoff H<h>]`,
  or the marker is in the transcript. It also keeps the developer's
  explicit `callboard handoff resolve H<h> --delivered` or `--resend`.
- A crash mid-send therefore leaves a message's handoff `uncertain`
  until its marker shows or the developer resolves it. The outcome to the
  sender is created only when the handoff becomes `sent`, which happens
  once.

Neither prompt owes a signal, and neither may hide one that is owed
(review round 1, finding 2). `unsignalledStop` reads the obligation from
the latest Callboard prompt alone (`owed = prompts.find(callboard)`), so
putting the two kinds in `NOTHING_OWED` would let a relayed message or an
outcome erase an earlier unanswered turn. For example, an author stops
without submitting, gets a decline outcome, and goes idle again: the
missing submission would drop out of attention.

So instead, when `unsignalledStop` picks the prompt that sets the
obligation, it passes over prompts from `message` and `message-outcome`
handoffs, and takes the Callboard prompt before them. `last`, the
latest prompt of any kind, is unchanged. The effects:

- An earlier turn left unanswered still raises `[stopped]`, after
  either kind.
- An earlier turn already answered stays clear: its signal came after
  its own prompt.
- A session whose only recent Callboard prompt is a message is never
  raised for it, because the prompt before it decides.

### How the sender learns the outcome

Callboard creates a handoff of kind `message-outcome`, with trigger
`message-outcome:X<n>`, to the sender, in the sender's task:

- **Delivered:** created once the message's handoff is `sent`, meaning
  tmux took the text. The outcome says when, and, if the developer edited
  the message, gives the text that went.
- **Declined:** created at once, with the reason if one was given.
- **Not delivered:** created when a message waiting to be delivered can
  no longer go (see below), and says why.

The step that settles messages runs in every pass, for the requests that
are `delivering`. If the handoff is `sent`, the message becomes
`delivered`. If the handoff is `cancelled`, the message becomes
`undelivered`. Either way, the step then creates the outcome. `deliver`
runs the same step right after a send that succeeded at once.

### When the target or the sender is not there

| Case | At Deliver | While waiting to be sent |
|---|---|---|
| Target is working, or the developer typed into it | handoff created; waits; Deliver says why and that it goes when the session is idle | sent at the next pass that finds it deliverable |
| Target's task is parked | handoff created; waits for the resume (the `deferring` hold) | sent after `callboard resume` |
| Target's session ended (exited or lost) | handoff created; waits; the existing `[session-ended]` line covers it | sent to its next launch once idle; the developer can decline instead (see below) |
| Target's task is closed | refused: "demo.12 is closed: decline X3" | the settle step cancels the handoff; the message becomes `undelivered`; the sender is told |
| Sender's task is closed | delivery still allowed; the item says no outcome reaches the sender | no outcome handoff is created |
| Sender's task is parked | normal | the outcome waits for the resume, like the sender's other prompts |

The sender's task being closed does not make the news stale for the
target. The developer decides, and the item says that the sender will
not be told. `decline` also works on a message that is `delivering`
whose handoff is still pending. It cancels the handoff, so a message
waiting on a session that ended can be withdrawn.

### Attention: CLI and console

There is one item per open request, `[message]`, keyed
`message:X<n>`. It belongs to the sender's task, as a question does,
and goes under "Questions for you", the default section for a kind that
is not named elsewhere.

```
[message] demo.7  X3 from claude-author (author on demo.7) to demo.12.author (codex-author, working):
  <the whole text>
  → callboard message deliver X3 [--file <your edited copy>]; or callboard message decline X3 [--reason "<why>"]
```

Its push brief is one line: "X3: claude-author asks you to relay a
message to demo.12.author". A message waiting to be delivered needs no
item of its own. The existing `[handoff-blocked]`,
`[handoff-unconfirmed]`, and `[session-ended]` items cover a handoff
that is stuck.

Console:

- The item's pane shows the sender, the target with its current state,
  and the text rendered as Markdown. Its action row reads "a → deliver,
  edit, or decline".
- `a` opens a dialog with the text in a textarea. **Deliver** sends it;
  if the text was changed, it goes as the developer's edit, through
  `--file -`. **Decline** takes an optional reason.
- `ACTIONS` in `src/console.ts` gains `message`, with
  `deliver X<n> [--text=<edit>]` and `decline X<n> [--reason=<why>]`,
  and a new target kind, `message`. The workspace scope check reads the
  sender's task. The target is always in the same workspace, which ingest
  has already ensured.
- The `[message]` tone is `hold`, as for a question.

### The refusal and the prompt text

- `agentDelegateGate`'s plain refusal, and the lane branch's refusal of a
  developer action, gain a sentence when the command is `say`: "to pass
  a message to another task's session, ask the developer to relay it:
  callboard message send --task T --to <task>.<role> "<text>"". Both
  still name `ask`.
- The briefing for authors, reviewers, and workers gains a short
  paragraph after the `ask` lines. It says to use `message send` for news
  another task's session needs, such as a rewritten branch its work sits
  on, and `ask` for what needs the developer's judgment. It also says
  that the developer approves each message, that the sender is told the
  outcome, and that it should not stop and wait for it.
- `AGENTS.md` "Signals to Callboard" gets the same entry.

### Tests first

Each of these fails on current main.

- `test/cli-message.test.ts` (CLI tier; no session):
  1. `message send`, run with a session's environment, records a request
     at the next tick, and `callboard attention` lists `[message] X1`
     with the text and both actions.
  2. A send to a participant in another workspace is refused by the CLI.
     The same request, written as a lane's spool entry, is rejected at
     ingest with a `[signal-rejected]` item.
  3. `say` from a session is refused with a message that names
     `message send` and `ask`.
  4. `message decline X1 --reason …` settles the request and creates the
     `message-outcome` handoff to the sender, with the reason in its
     prompt. Also: `send` for another task, to the sender's own task, to
     an advisor, or from the developer's shell is refused.
- `test/e2e-message.test.ts` (end-to-end; two tasks, fake agents):
  1. Deliver types the message into the target session, and the fake
     agent's prompt marker shows the sender's task and role. The sender
     then gets the "delivered" outcome.
  2. Deliver to a busy target waits, and the message goes once the
     target is idle. The fake agent waits at a gate the test opens.
  3. Decline types the outcome, with its reason, into the sender's
     session.
  4. An edited Deliver types the developer's text, and the sender's
     outcome quotes it.
- Recovery (end-to-end, beside `test/e2e-receipt.test.ts`): Callboard
  crashes after claiming a message's handoff and before typing it
  (`CALLBOARD_CRASH_AT=after-claim`, a new crash point if none fits). The
  target then signs an unrelated round. The handoff is `uncertain` and
  the sender gets no outcome. A late marker, or `handoff resolve
  --delivered`, makes it `sent`, and exactly one "delivered" outcome is
  created.
- `[stopped]` (unit, `test/speakers.test.ts`):
  - an author with an unanswered turn, then a `message-outcome` and then
    a `message` prompt, still raises `[stopped]`;
  - an author whose turn was answered before either kind stays clear;
  - a reviewer whose only recent Callboard prompt is a message stays
    clear.
- Unit: the prompt text in `src/core/` (the message prompt and the
  outcome), and the attention section of `message`.
- The console page test (`test/console-page.test.ts`) covers the dialog's
  commands, if its existing pattern covers the answer dialog. Otherwise
  `test/cli-console.test.ts` covers the action.

The simulator (`test/sim/`) checks invariants over handoffs. I will
check that the two new kinds keep them, and add `message send` to its
developer and agent moves only if its invariants need the new kinds
exercised.

### Docs

- `AGENTS.md`: Signals to Callboard, and the Layout line for the new
  `src/message.ts`.
- `docs/design-m1.md`: a section, "Messages between tasks".
- `docs/guide/attention.md`: the `[message]` item.

### Files

- `src/message.ts` (new): send validation, ingest, deliver, decline,
  settle, list, and the attention item.
- `src/core/prompts.ts`: the message prompt and the outcome prompt.
- `src/engine.ts`: ingest dispatch, `deliveryEvidence`'s marker-only rule for the two kinds, `OWN_TASK_SIGNALS`, the
  `ownWorkspaceOnly` check of `to`, the settle step in the pass, the
  delivery step before the delivery flag, and the skip in
  `deliverPending`.
- `src/db.ts`: the table.
- `src/cli.ts`: the command, its lanes, and the refusal text.
- `src/speakers.ts`: `unsignalledStop` passes over message prompts when
  choosing the obligation, and `sayRefusal`'s marker checks are factored
  out.
- `src/view.ts`: the item.
- `src/console.ts`, `src/console.html`: the action and the dialog.

## Evidence

Tests first. Each file below was run on the code before its change, and
failed for the reason the change addresses; then on the change, and passed.

- `npm test -- test/cli-message.test.ts` (five tests): before,
  `callboard: unknown command "message"`, and the `say` refusal read
  `say: this is the developer's action; raise it with callboard ask --task
  demo.1 ... instead` with no relay named. After: all five pass.
- `npm test -- test/message.test.ts` (delivery, waiting, delivery off,
  park, crash recovery): before, `no such table: messages`. After: pass.
  The recovery test claims a message's handoff, then gives the target an
  unrelated submission: the handoff stays `uncertain`, with no outcome,
  until the marker shows; then exactly one outcome.
- `npm test -- test/speakers.test.ts`: the `[stopped]` test failed before
  with "after Callboard's prompt H21 (message), ... since it", meaning the
  message hid the briefing that was owed. The briefing test failed with
  the briefing's `MESSAGE_LINE` removed. After: both pass.
- `npm test -- test/e2e-message.test.ts`: before, `no such table:
  messages`. After: Deliver types the message into demo.2's author's
  session, the sender is told, and Decline's reason reaches the sender.
- `npm test -- test/console-page.test.ts test/cli-console.test.ts`, with
  the console's three files back at main: `the console does not run
  "message"`, and the pane showed no sender or text. After: pass.

Review round 4 found four faults in c1c72fa, each first reproduced by a
test in `test/cli-message.test.ts` that failed on c1c72fa:
`plan demo.2 --template fakesolo` exited with `FOREIGN KEY constraint
failed` once demo.2's planned author had a message; an interrupted decline
left `['declined', null]` (no outcome) where `['open', null]` was expected;
one spool entry read twice recorded 2 messages, not 1; and a session
holding a delegation without `say` was refused with no `message send`
named. All four pass on the fix.

Review round 8, after the merge of main, found that messages skipped the
answer-first order #135 added. Two tests in `test/message.test.ts` failed
on 8801873: with an answer and a message queued for a busy session, the
message went first; and an uncertain answer held nothing (`null` where
`'the answer to Q3 (H1) goes first'` was expected). Both pass on the fix,
cb576e2.
Round 10 found the immediate path still missed an answer the developer
gave before the pass that makes its handoff. A third test failed on
58e92ea (`null` where `'the answer to Q3 goes first'` was expected); it
passes once `answerFirst` also holds for such an answer, by
`ensureAnswerHandoffs`' rule.

## Outcome

Shipped: the branch `relay` merges it, in PR #137. The plan converged at
review round 3 (ba8a109). The implementation converged at round 6
(c95e977), after round 4's four findings, each fixed with a test that
failed first (see Evidence). Merging main for #137's conflict brought
round 8's finding, fixed the same way. `callboard check --task callboard.153` passed
on a clean tree of c95e977 (24m 46s).

Against the decision criteria:

1. Met. `callboard message send --task T --to <task>.<role>`, inline or
   `--file`, records sender, target, and text in `messages`
   (test/cli-message.test.ts, the first test).
2. Met. Another workspace's session reads as no session. Its own task,
   another `--task`, and the developer's shell are refused. A lane's or
   the spool's entry naming another workspace is rejected at ingest
   (the second test).
3. Met. `[message]` under "Questions for you" with the whole text. The
   console's dialog delivers, edited or not, or declines with a reason
   (test/console-page.test.ts, test/cli-console.test.ts).
4. Met. Delivery is a handoff of kind `message` through `sendHandoff`,
   behind `deliverable()`'s checks, with delivery on or off. The prompt
   names the sender's agent, role, and task (test/message.test.ts,
   test/e2e-message.test.ts).
5. Met. A `message-outcome` handoff tells the sender whether the message
   was delivered, declined (with the reason), or not delivered. A decline
   and its outcome are one transaction.
6. Met. Both refusal paths of an agent's `say` name `message send`.
7. Met. Every briefing has `MESSAGE_LINE`, and `AGENTS.md`'s "Signals to
   Callboard" has the command.
8. Met. Nothing is delivered without `deliver`. `decided_by` records who
   approved each one.

## Deferred or Reopen Items

- Approval by a delegate, and delivery without approval: out of scope.
  `decided_by` leaves room for the first.
- A discarded sender task: not handled, because no session that never
  started can send a message (`message send` needs the launch's
  `CALLBOARD_PARTICIPANT`). If it happens, `tellSender` logs instead of
  failing.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: "Report validation at its actual strength" led the
  body to state the limit that no test drives a real Claude or Codex
  session, beside the passing full check.

## Appendix: Skills Invoked

The record is incomplete: this session's context was compacted during
the implementation.

- `superpowers:test-driven-development`: each test failed before its
  fix.
- `pr-guide` (beta): PR #137's body.
- `engineering-journal`: this entry's close.
