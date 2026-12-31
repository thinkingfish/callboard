---
status: shipped
opened: 2026-12-30
updated: 2026-12-30
prs: [226]
---

# Get the memory-maker past agy's survey, and say when proposals wait

Callboard task `callboard.227`. Single-PR lifecycle: the branch
`memory-maker` carries it.

## Goal

The memory-maker takes its proposals again. When it does not, the developer
is told within hours rather than finding out days later.

## Evidence

**agy's survey held it.** After a turn, agy can show "How's the CLI
experience so far?" with four keys to choose from, in place of its input box.
Callboard types only into an empty input box it can see, so its check
answered `no input prompt visible` on every pass, and no batch of proposals
was made. Seen on the live session on 2026-12-30, by running that check on
its screen:

| Session | Last turn ended | Then |
| --- | --- | --- |
| L1166 | 2026-12-27 09:20Z | No batch until 2026-12-29 20:13Z, when it took H3093 |
| L1308 | 2026-12-29 20:22Z, 34 proposals settled | The survey on its screen; 95 proposals waiting by 2026-12-31 00:38Z |

L1166's screen is known only from the report. What ended its wait was not
recorded.

**The "background work" was a separate fault, and held nothing.** Callboard
took the pane's process for the harness. In a lane that process is a shell or
bwrap, so `bwrap ... agy` was listed as work the session waits on, and so was
the keyring proxy. For the same reason, a command the harness really ran in a
lane was never listed.

**Nothing said so.** `advisor status` read "idle ... settling 33 proposals",
and no attention item covers proposals.

## Design and Implementation

- **Launch agy with the survey off** (`showFeedbackSurvey: false` in
  `--settings`). agy 1.6.6 accepts the key and refuses a misspelled one.
- **Skip one that shows anyway**, as in a session started before this change.
  Each pass looks at the workspace's idle sessions on agy and presses `0`,
  which the survey labels Skip. It does so only when the screen ends with
  exactly the known survey, the turn is over, and nobody typed into the
  session, and at most once in ten minutes. This covers the advisors too.
  Only advisors and the memory-maker run on agy, so no author needs it.
- **Find the harness inside the lane** (`harnessIn` in `src/background.ts`):
  below the shell and both bwrap processes. What a command left behind in the
  lane is not taken for the harness, as the harness started first.
- **Tell the developer.** `advisor status` says why an idle memory-maker is
  not given its proposals. After two hours, an `[advisor-waiting]` item gives
  the oldest proposal's wait, the reason, and what to do. It covers a covered
  input box, a session typed into, a turn that settled nothing, and a
  memory-maker that does not run. One at work gets no item. A batch that may
  not have arrived is said to be that, with the handoff to resolve: while
  that is uncertain, no other batch is made (found in review, round 1).
- **Do not trust "working" or a live launch alone** (found by the advisor,
  after round 5). Three cases gave no item: a batch that was typed and never
  arrived, since Callboard's own record of typing it puts the session at work;
  a launch that fails and is tried again at once, or is ambiguous, since it
  never has an idle state; and a session that exited with no way to start
  another, since its launch stays confirmed. `stalled` in `src/advisor.ts`
  tells the first two from a session at work: only a hook since the batch was
  typed shows a turn. The earlier test missed the first case because it wrote
  the batch's row by hand, without the record a real send leaves.
- **Say when the next try comes** (found in review, round 6). For ten minutes
  after a launch that did not start, `advisor status` dropped the cause and
  promised a start on the next pass. Status and attention now share one
  reason (`notRunning`), with the time until the next try.

Rejected: pasting over the survey. agy's release notes say a paste closes it
and lands in the input box, but Callboard could not first see whether a
draft was there. Also rejected: counting the survey as an empty input box,
for the same reason.

## Outcome

Merged by the branch `memory-maker`. Tests that fail on the source before the
change (`8177199`) and pass after it:

- `test/harness.test.ts`: the launch setting, and the survey told from a quote
  of it.
- `test/agents.test.ts`: background work in a lane.
- `test/advisor-memory.test.ts`: the survey skipped (no key was pressed), and
  the attention item (there was none). The case of a batch that may not have
  arrived also fails on `62b3c1a`, which said that the turn settled nothing.
  The lost batch, the launch that does not start, and the session that cannot
  be replaced fail on `25146a3`: no attention item. The lost batch goes
  through the real `sendHandoff`. The wait between two tries fails on
  `173883a`.
- `test/e2e-agy.test.ts`: a fake agy that shows the survey in a real lane.

Not verified: that `0` closes the survey in a real agy, and that the setting
keeps it away. agy shows the survey only at times, and the one live survey
was in the developer's own session, so no key was pressed there. If either
fails, the attention item says so after two hours.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging`: the cause, before any fix.
- `engineering-journal`: this entry.
- `superpowers:receiving-code-review`, `review-exchange`: the answers to
  rounds 1, 3, and 6 and to the advisor.
