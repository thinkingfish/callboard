---
status: shipped
opened: 2026-12-30
updated: 2026-12-30
prs: [229]
---

# Attention lists only what asks something of its reader

Callboard task `callboard.254`. Single-PR lifecycle: the branch
`quiet-alarms` merges it. The plan was reviewed first and converged; all six
parts are in. I272 was fixed before this work.

## Goal

Attention listed sessions, refusals, and prompts that asked nothing of the
developer, or that a delegate or the session itself should have been told
of. Give each kind of news one reader who can act on it, and list nothing
that clears by itself within its own limit.

## Decision criteria

Set before the work. Each has a test that fails on the code before its fix.

1. No item for a session that owes nothing, for a refused read of its own workspace,
   or for a launch still within its timeout.
2. Every case that was rightly listed still is. Each fix has a test of the
   nearest case that must stay.
3. When Callboard cannot tell, it keeps today's answer: the hold, or the
   item.
4. A delegate gains no command it could not run before.

## The rule

| News | Reader |
| --- | --- |
| A session stopped, on a task under an `own-holds` delegation | that delegate, until it goes stale |
| A session stopped, on any other task | the developer |
| A session has nothing left to do | nobody |
| A refused signal | the session that sent it; the developer if that session is gone, or repeats it |
| Repeated refusals of commands that would change something, or of reads that name another workspace's work | the developer |
| Any other refused read | the session, in the refusal's own text; `callboard log` keeps it |
| A message from another Claude session | nobody; `callboard log` keeps it |
| A launch, or a prompt waiting on it, within the launch timeout | nobody |

## Evidence

Read in the code at `2751a14`, with the events Callboard recorded for the
cases in the brief.

- **I272, a task parked on purpose: already fixed** by #140 (`f57c328`).
  `parkedItem` returns nothing for one with no news, and
  `test/cli-park-attention.test.ts` covers it and the cases that stay.
  Left out.
- **I462, nothing left to do.** `owesSignal` (`src/speakers.ts`) says an
  `answer` owes a signal unless work was sent since the question. It never
  asks whether the task is at rest.
- **I462, the delegate.** `coverOf` (`src/delegate.ts`) has no case for
  `stopped`, so no delegation covers it.
- **I466, refused reads.** `ingestRefused` (`src/engine.ts`) counts every
  refusal and raises the item at the second one. Reads and changes count
  alike. One of the recorded items came from `status` twice, `ci`, and
  `initiative`. `pref show --for <own task>` was allowed all along, but the
  authors typed `pref list` and `pref`, whose refusal does not name it.
- **I387.** `TOLD_ROLES` (`src/rejected.ts`) leaves out the advisor and the
  writer.
- **I423.** The hook got a prompt that is one `<cross-session-message ...>`
  block. The session's transcript, which Claude Code writes, records the
  same text with `origin.kind: "peer"`. It records typed prompts with
  `origin.kind: "human"`. In the one case seen, the record was written just
  after the hook ran. That message arrived in mid-turn. How one arrives at
  an idle session has not been seen.
- **I478, ages.** `turnBegan` (`src/engine.ts`) gives when a pass first saw
  the turn, which can be before the park. The handoff item uses the
  handoff's `created_at`. The pattern of holds that raise no item has
  `working` and `idle`, not `launching`. `quietTurns` (`src/view.ts`) calls
  every session that is not running external.

## Plan

One commit each, in this order, so that any can be left out.

### 1. Nothing owed after an answer (I462)

An `answer` owes no signal while the task is at rest, which means all of:

- the review converged, and the branch's head is the commit the convergence
  stands on, a journal close Callboard checked included;
- the PR is open with a title and body the developer approved;
- no journal entry of the branch is open (`journalState` with the PR's
  number, as `ensureFollowUps` asks);
- the PR has no failing check and no conflict that the author was, or is to
  be, told of.

A comment on a PR body always owes a new ask, whatever the PR carries: a PR
opened by hand, or one with an approved text, is otherwise at rest. The
advisor's briefing found this case.

Anything Callboard cannot read counts as not at rest. A turn the provider
ended with an error is judged before this, so it is still listed.

Tests: at rest, no item. Listed: the journal still open, a commit past the
converged one, a turn of its own, a provider error.

### 2. [stopped] goes to the delegate (I462, decided by the developer)

- **The kind is `own-holds`**, since its `say` is how a delegate answers a
  session. A delegate without it cannot answer, so the item stays the
  developer's.
- **Which delegate.** While a delegate's typing holds the session, only that
  delegate can `say` into it or release it. So the item is theirs if their
  `own-holds` still covers the task, and otherwise the developer's until
  the hold is released, never another delegate's. The developer's text then
  names the release. With no hold, it goes to the covering delegate whose
  message was last, or else to the first.
- **What the delegate runs:** the item's `tmux capture-pane` command to read
  the reply, then `callboard say`, or `callboard note` when the session
  waits on purpose. It can run all three today.
- **Back to the developer** as any delegated item: no covering delegation,
  no status for `delegate-stale`, or `delegated take`.
- **A question only the developer can answer** goes up as a question:
  `callboard ask --as <delegate>`, which exists, or, for a delegate in a
  session Callboard launched, `callboard ask --task <its own task>`. The
  developer then gets the question itself, not a hint that there may be one.
- **A session told to wait: the existing note is enough.** With the item on
  the delegate's list, `callboard note <task> "waits for #221 to merge"
  --until 2h` records who, why, and until when, shows on the item and in
  `status`, and goes stale as any note. A stop after the note is news it
  does not cover. So there is no new command or table.
- The text names what each reader can do: the delegate's line gives
  `say` and `note`, the developer's gives typing into the session.

Tests, besides the plain case: A says something, the session stops, and the
developer removes A's grant while B keeps `own-holds`. The item is the
developer's while the hold stands, and B's once it is released.

`src/launchwaits.ts` reads whose the item is, so a stopped session of a
delegate no longer counts as waiting on the developer. That matches its rule
for other delegated items, and gets a test.

### 3. Refused reads (I466)

- The CLI's lane table marks which developer commands only read: `log`,
  `config` with no change, the `show` and `list` forms, and a bare command
  that prints its usage. They stay refused. The mark goes with the refusal.
- A refused read of the session's own workspace, or a general one, is
  logged under an event of its own, and is not counted toward the item. Two
  refused changes still raise it, and so do two refused reads that name
  another workspace, or an initiative, task, or session of one. The lane
  table says what each read's arguments name, and a test lists the reads
  whose arguments name none of these, so a new read has to say.
  The check that refuses passes on every name it judged, so the record
  cannot read the arguments differently.
- `pref list` becomes another name for `pref show`, and `initiative` alone
  for `initiative list`. Both already have a scope for a session: its own
  workspace. A refusal of `pref` names `pref show --for <task>`.
- `AGENTS.md` says that this command shows `check.full`.

The plan that converged counted no refused read at all. The lead then asked
for the exception: another workspace is a boundary the developer set, and
repeated tries at it are news to them even though each fails.

### 4. A resumed task starts afresh (I478)

- An open turn, and the items made from it, count from the task's latest
  resume at the earliest. So does a handoff item's age.
- A handoff held because its session is launching is no item. Past the
  launch timeout the launch is `unconfirmed` or `failed`, and both the
  launch's item and the handoff's are listed as now.
- An idle turn is called external only for an external session. One whose
  session is launching is not listed as idle.

Test: parked for longer than `idle-after` with a review request pending,
then resumed. Nothing is listed within the launch limit, and the launch is
listed after it.

### 5. Messages between Claude sessions (I423)

- The hook marks a prompt that is nothing but such blocks, with the
  sender's name and a hash of the text, never the text. It still reports it
  as typed.
- Ingest places no hold when the session's transcript has that text, at
  that time, with `origin.kind: "peer"`. The text alone never decides, so a
  person who types or pastes the wrapper keeps their hold.
- With no record yet, the hold is placed as today, and a later pass lifts
  it once the record is there. What held before is put back, so a hold of
  the developer's from earlier typing is never lost.
- `callboard log` records the message and the sender's name, and the session
  counts as working.
- **A peer message is activity, not a speaker.** `[stopped]` keeps two facts
  apart. Who spoke last, for the developer's exception, and what is owed are
  read as if the message had not come. Only the time of the stop counts from
  it. So it neither creates an obligation, nor ends one, nor brings back one
  that the developer's typing had set aside.
- Tests: the author owes a submission, the developer types and releases, a
  peer message comes, and the session goes idle: no item. The same without
  the developer's typing: the item, dated from the stop after the message.
  Evidence that comes late, with the developer typing or releasing between
  the message and the pass that finds it: their hold, or their release,
  stands.
- First a probe: a throwaway session with a logging hook, sent a message
  while idle. If its shape differs, that shape is added with the evidence
  in `docs/agent-harnesses.md`. If it cannot be told apart, it holds.
- Codex and agy: nothing seen in the records here, so they keep the hold,
  and the same document says so.

### 6. Refusals told to the advisor and the writer (I387)

The refused signal's notice goes to them as to an author, tied to the launch
that sent the signal. It is typed only while that launch is the session's
latest. Otherwise it is cancelled, and the refusal is the developer's item
as today. Their signals carry the launch where they do not yet. A test covers
an advisor whose turn ends while its notice is still pending.

This one may prove larger: an advisor's session is judged finished, or given
its next work, by its turns ending, and a notice adds a turn. If keeping
those right needs more than a check that a notice is pending, this part goes
back to the ideas and the rest ships without it.

### Also

The guide (`attention.md`, `waiting.md`, `delegation.md`), the design notes,
and the `own-holds` help text change with the behavior they describe. The
simulator's `stopped-item` invariant must hold unchanged. No change to the
database schema is expected.

## Results

One commit for each part. Each test failed on the code before its fix.

| Part | Test | Before the fix |
| --- | --- | --- |
| I462, nothing owed | `test/speakers.test.ts` | a `[stopped]` item after the answer |
| I462, the delegate | `test/speakers.test.ts`, `test/launch-waits.test.ts` | the item is the developer's, and counts as a session waiting on them |
| I466 | `test/cli-lanes.test.ts` | "was refused 14 commands"; `pref list` refused |
| I478 | `test/cli-park-attention.test.ts` | blocked, idle, and "external", all "5h ago", right after the resume |
| I423 | `test/speakers.test.ts` | the message holds the session |
| I387 | `test/engine-refusals.test.ts` | the developer's item, and nothing typed |

**The idle probe (I423).** An idle session writes its record of the message
9 ms before the prompt hook runs. In mid-turn the record is dated when the
message was queued, and the queue lines came after the hook. Each message
runs the hook by itself. The same block pasted by hand is recorded as
`human`. `docs/agent-harnesses.md` has the shapes.

**I387 stayed small.** A briefing never fails because its session's turn
ended, only because the session did. So the advisor needed one more reason
to be busy, a notice that waits. The writer also needed one for a notice it
is still working on, since it starts its next input as soon as it is idle.

**Merged with #228.** There a writer's request for a docs task waits up to
ten minutes for origin, and is then refused. With this change the refusal is
told to the writer, whose input stays in progress until it has answered.
`test/writer.test.ts` covers the two together.

## Decisions

- **A session's own views never count its tries at another workspace.** The
  implementation's review found that the item told a session whether a name
  existed elsewhere. The developer's item counts those reads, and a second
  one, made without them, is what a session sees.
- **A message's record must be of that very prompt.** The review found that
  an old record nothing had used could vouch for a later paste. The time the
  session took the message now has to match the hook, and a person's record
  beside it keeps the hold.
- **What another session's message quotes is text.** A Callboard marker in it
  made the message Callboard's own prompt. Claude Code's record keeps the
  message twice, in its block and in `origin.body`, so the whole record is
  left out when Callboard looks for a receipt in the transcript.
- **A dismissal's time is kept beside the item** (a `refusals_dismissed:`
  setting). The item's row lost it once it was raised again, and older
  refusals counted anew. When the developer dismisses an item that a session's
  views never had, the session's count goes on: starting it over would show
  the session that the name it tried exists.
- **The CLI sends what a refused read's arguments name, and the pass decides
  whose they are.** A session in a lane has no database to look them up in. A name
  nobody has counts for nothing, and neither does a bare record number, such
  as `handoff show 3`: it names no task, initiative, or workspace.
- **One record vouches for one prompt**, by its message ID. Without that, a
  person who pastes a message the session already got would lose their hold.
- **Callboard looks for a late record for five minutes.** After that the hold
  is the developer's to release, as before.
- **A refusal from a session Callboard does not know still raises the item at
  once**, a read included. Nobody else would hear of it.
- **A refused signal with no launch named stays the developer's.** It came
  from a shell, not from a session that can act on it.
- **A session still `launching` is told as well.** Codex can send a signal in
  its first turn, before Callboard has confirmed the launch.
- **An old test changed its expectation**: `[stopped]` under `own-holds` was
  asserted to be the developer's. The developer decided otherwise.

## Appendix: Skills Invoked

- `superpowers:using-superpowers`: loaded at the session's start.
- `superpowers:systematic-debugging`: root cause of each case before a fix.
- `engineering-journal`: this entry.
- `review-exchange` and `superpowers:receiving-code-review`: the review rounds.
- `superpowers:test-driven-development`: a failing test before each fix.
  Taking each guard out again also found a test of I387 that passed without
  its guard.
