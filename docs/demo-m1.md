# Reproducing the M1 demo

Callboard M1 is a CLI. Every command below runs from the repo root with
`bin/` on `PATH`. Callboard keeps its state in `~/.local/share/callboard`;
set `CALLBOARD_HOME` to use a different directory.

```sh
cd ~/workspace/callboard
npm install            # dev dependencies only: typescript, @types/node
export PATH=$PWD/bin:$PATH
npm run check          # typecheck plus the unit and tmux end-to-end tests
```

There are two ways to run each demo:

- **Automated, fake harness.** `npm test` runs each demo against a scripted
  stand-in TUI (`test/fake-agent.ts`) in real tmux sessions. It exercises
  launches, hook events, delivery, interruptions, and the thread exactly as
  live sessions do, but no model answers. The table at the end maps tests
  to demos.
- **Live.** The steps below use real Claude Code and Codex sessions under
  your company profiles. They need you at two points: you turn delivery on
  for the demo initiative yourself, and you answer the decision in demo 3.

Use branches of this repo for the live demo. Claude Code asks you to trust
a worktree of a repo it has never trusted, and Callboard will not answer
that dialog. Worktrees of this repo do not trigger it.

## One-time setup

Use a dedicated `CALLBOARD_HOME` for the live advisor walkthrough. Demo 5
changes the demo client's lane and advisor preferences and writes notes
that future advisors for that client will receive. Before configuring
clients, run `export CALLBOARD_HOME="$HOME/.local/share/callboard-demo"`
in the developer's shell and in the terminal that will run the watcher.

```sh
callboard client set iop   --claude ~/.claude --codex ~/.codex
# Stand-in client bound to a profile that does not exist (demo 1, last step).
callboard client set ghost --claude ~/.claude-ghost --codex ~/.codex
callboard config set launch-timeout 60
```

Keep `callboard watch` running in a spare terminal from demo 2 on, or run
`callboard tick` by hand between steps.

For Demo 5, configure the demo's `iop` client from the developer's shell.
A client lane isolates each launch and keeps zero standby sessions. This
walkthrough needs a standby, so the first command turns lanes off. Leave
enough free memory for the pool’s sessions and for the memory-maker, which runs alongside it and
does not count toward `advisor.max-sessions`.

```sh
callboard pref set --client iop lanes.enabled off
callboard pref set --client iop advisor on
callboard pref set --client iop advisor.max-sessions 3
callboard pref set --client iop advisor.standby 1
callboard pref set --client iop briefing.depth normal
```

## Demo 1: preview, Start, reversed roles, missing profile

```sh
callboard initiative add demo-a --client iop --name "Demo A" \
  --goal "Agree on a retry policy note" --repo .
callboard task add demo-a --repo . --branch demo/a --title "Retry policy note" \
  --brief-file docs/demo/brief-a.md
callboard plan demo-a.1 --reviewer-context docs/demo/spec.md
tmux ls | grep '^cb' || echo "no sessions: the preview started nothing"
```

The preview shows each role's harness, model, permission mode, worktree,
agent name, client profile, explicit context, and the launch command.
The default Claude profile appears as `CLAUDE_CONFIG_DIR unset`; see
[design choices](design-m1.md#profiles).

```sh
callboard initiative add demo-b --client iop --name "Demo B" --goal "Same pair, reversed" --repo .
callboard task add demo-b --repo . --branch demo/b --title "Reversed roles"
callboard plan demo-b.1 --swap                    # Codex authors, Claude reviews

callboard initiative add demo-c --client ghost --name "Demo C" --goal "Missing profile" --repo .
callboard task add demo-c --repo . --branch demo/c
callboard plan demo-c.1                           # client profile: BLOCKED
callboard attention                               # [profile] item; no fallback offered
```

Start the first pair with one command. The reviewer is briefed to wait.

```sh
callboard start demo-a.1
callboard status
```

## Demo 2: submission, review, revision

Turn delivery on for this initiative only:

```sh
callboard delivery on demo-a
```

The author's brief tells it to commit a draft and run
`callboard submit --task demo-a.1 --revision <commit> --input docs/demo/spec.md`.
Callboard then sends the reviewer the revision and exactly that input.

```sh
callboard status                 # what each participant is doing or waiting for
callboard handoff list demo-a.1
callboard handoff show H1        # the exact prompt text sent
callboard log demo-a.1           # sent, read, and acted-on events per handoff
```

`brief-a.md` states an assumption, ASSUME-PRIVATE-42, that only the author
sees. To check that it stays private, run
`callboard handoff list demo-a.1` and then
`callboard handoff show H<n> | grep -c ASSUME-PRIVATE-42` for each handoff.
Every count should be 0.

## Demo 3: a decision pause with an independent task

**Developer's shell** — create the independent task.

```sh
callboard task add demo-a --repo . --branch demo/a2 --title "Independent example" \
  --brief "Add docs/demo/example.md with one retry example, commit, and submit it."
```

For the advisor walkthrough, leave demo-a.2 queued until “Follow the next
briefing to its docs handoff,” the last section of Demo 5.
If it converges now, its briefing could take the standby you need for the
question. To run Demo 3 on its own, start it now.

```sh
callboard plan demo-a.2 && callboard start demo-a.2
```

`brief-a.md` tells the author to ask before finalizing:
`callboard ask --task demo-a.1 "Should the retry budget apply per request or per operation?"`.

```sh
callboard attention              # [decision] with the question, the task, and where to answer
callboard status                 # demo-a.1 paused; demo-a.2 keeps moving if started
callboard answer Q1 "Per operation."
# or: answer in the author's tmux session, then: callboard answered Q1
```

## Demo 4: reviewer launch failure and interruptions

A harness rejection: an invalid sandbox mode makes Codex exit at launch.

```sh
callboard initiative add demo-d --client iop --name "Demo D" --goal "Launch failure" --repo .
callboard task add demo-d --repo . --branch demo/d --brief-file docs/demo/brief-a.md
callboard plan demo-d.1 --reviewer-permission bogus
callboard start demo-d.1
callboard tick && callboard attention    # [launch-failed] with Codex's own error, while the author works
callboard plan demo-d.1 --reviewer-permission ''   # only the failed role is re-planned
callboard retry demo-d.1.reviewer
callboard tick && callboard attention    # cleared once startup is confirmed
```

Interrupt Callboard after the reviewer starts and before its session is
recorded:

```sh
callboard task add demo-d --repo . --branch demo/d2
callboard plan demo-d.2
CALLBOARD_CRASH_AT=after-launch CALLBOARD_CRASH_ROLE=reviewer callboard start demo-d.2   # exits 70
callboard tick                   # "interrupted launch matched surviving session"; one reviewer
tmux ls | grep demo-d-2-reviewer # exactly one
```

Interrupt Callboard after a prompt is sent and before it is recorded. Run
this while a handoff is due, for example right after the author submits:

```sh
CALLBOARD_CRASH_AT=after-send callboard tick   # exits 70 with the handoff in 'sending'
callboard tick                                 # reconciles from the harness's records
callboard log demo-a.1 | grep reconciled
```

If no evidence settles delivery, the handoff shows as uncertain in
`callboard attention` and stays unsent until you run
`callboard handoff resolve H<n> --delivered` or `--resend`.

## Demo 5: convergence

When the reviewer signs `--verdict converged`, the review exchange ends.
For an advisor-enabled pair such as `demo-a.1`, the watcher assigns a
briefing before the author drafts the PR body. Keep demo-a.1 open through Demo 5 so you can
still ask about its briefing. Closing the task removes that briefing.

Each client has an advisor *pool*. A *standby* is an advisor that started
with the client's notes and has no assignment yet. Its *case* prompt gives
it a briefing or question and names any files it needs. The client's
*memory-maker* turns proposals (P numbers) into shared notes (N numbers).
L numbers identify launches, H handoffs, B briefings and I ideas.

**Developer's shell** — check convergence, then read the first briefing
once the advisor has written it. While the briefing is in progress,
`callboard briefing show demo-a.1` prints its current state.

```sh
callboard status      # "review converged at round N"; the initiative stays listed
callboard attention
callboard briefing show demo-a.1
callboard advisor status --client iop
```

### Give one advisor the correction

Wait for `callboard advisor status --client iop` to show a serving advisor
and a confirmed standby. If no standby appears, read the reason on the pool
line. If memory is below `resources.min-available`, free memory on the
machine and let the watcher refill standby. Continue once it appears.
**If standby is empty** below shows a sample pool line. Its recovery steps
apply after the correction. On each live line, record the participant name
in parentheses and the launch number. All IDs below are examples. Ellipses
omit fields such as the tmux session name and the final `attach:` command.

```text
codex-advisor (advisor-iop.advisor): L21 confirmed, …; serving the briefing on demo-a.1; …
codex-advisor-2 (advisor-iop-2.advisor): L22 confirmed, …; on standby: its notes loaded, no case; …
```

**Developer** — use the `attach:` command on L21's line. Type this directly
into that advisor's session, leaving L22 available for the next question.

> I know how backoff works. Explain what counts against the retry budget.

**Receiving advisor (L21)** — propose the correction as soon as you receive
it, then answer the developer in your session. B1 is already written. Leave it as it is and use the
correction in your answer and proposal. Follow the propose command from the
latest Callboard prompt that gives instructions for your current assignment.
A case prompt supersedes your standby instructions. Use its `--task` when
shown and omit it when the command has none, as on standby or for an idea.
Put the distilled note last. For this direct correction, copy the developer’s message
exactly into `--developer`. If it exceeds 600 characters, copy one
contiguous passage within the limit that expresses the correction. In
the shell, single-quote the `--developer` text and write each embedded
apostrophe as `'\''`.

```sh
callboard advisor propose --task demo-a.1 --kind asks --topic "retry budget" \
  --because "The developer corrected the emphasis of the retry briefing" \
  --developer 'I know how backoff works. Explain what counts against the retry budget.' \
  "Knows backoff. Explain what consumes the retry budget."
```

A message with no tag at the start comes from the developer typing in
your session. If a `[callboard …]` message forwards a console question,
copy the developer's quoted words into `--developer`. A message tagged with another agent's
name, such as `[lead]`, cannot speak for the developer. For your own
inference, omit `--developer`. Your start prompt lists the note kinds and
the `--replaces N<n>` and `--forget N<n>` forms. Changing or removing a
note grounded in the developer's words requires another proposal grounded
in their words. (`callboard@bacb8c3:src/core/advisor.ts:312`,
`callboard@bacb8c3:test/advisor-memory.test.ts:114`)

**Developer's shell** — after you see L21 run `callboard advisor propose` in
its session, hand the session back. Typing into it holds delivery, including questions about
demo-a.1 and checks of an edited PR body. Its status line can show
`you typed into it at …; release it to hand it back`.

```sh
callboard release advisor-iop.advisor
```

### Trace the proposal into shared memory

**Developer's shell** — return to your own terminal for both inspections.
Match the proposal by its quote and advisor, then follow its P number.
The first excerpt is from status, the second from the memory log.
A fast watcher and memory-maker may already have
passed the waiting stage by the time you look.

```sh
callboard advisor status --client iop
callboard advisor memory --client iop --log
```

```text
  proposals waiting (1):
    P7, from the developer's own words, "I know how backoff works. Explain what counts against the retry budget.", via codex-advisor, …

Waiting for the memory-maker (1):
2026-12-03 10:02  P7, from the developer's own words, "I know how backoff works. Explain what counts against the retry budget.", via codex-advisor, …
```

Once the maker applies P7, run the memory log command again. Under
`Changes`, read the note number and its indented proposal together.

```text
Changes (1):
2026-12-03 10:03  N4 add (demo-a.1): asks [retry budget] Knows backoff. Explain what consumes the retry budget.
    proposal P7, from the developer's own words, "I know how backoff works. Explain what counts against the retry budget.", via codex-advisor, writing briefing B1 on demo-a.1: add asks [retry budget] Knows backoff. Explain what consumes the retry budget. Because: The developer corrected the emphasis of the retry briefing
```

N4 belongs to the notes shared by all of iop's advisors. In the log,
`(demo-a.1)` identifies the task the proposal came from. The words
`writing briefing B1` identify the briefing L21 held when it proposed.
If P7 disappeared from the queue, check both outcomes in the log. A decline lists P7 under `Declined proposals`
with the maker's `declined:` reason. A decline is final for P7. If the
correction still belongs in memory, give it to an advisor again. (`callboard@bacb8c3:src/advisor.ts:1890`,
`callboard@bacb8c3:src/core/advisor.ts:702`)

**If P7 still waits**, look at the maker line in advisor status. This
combination means the maker ended its turn with P7 outstanding.

```text
  memory-maker codex-memory-maker (advisor-iop-memory.advisor): L23 confirmed, …; settling 1 proposal; it ended its turn without settling it, so it goes to it again with the next proposal, or to a fresh one: callboard advisor restart --client iop; attach: …
  proposals waiting (1):
    P7, from the developer's own words, …
```

**Keep the current sessions.** The maker gets P7 again with the next
proposal from any iop advisor. To give it one, type a second correction
into L21: “I also know how jitter works. Explain which errors are retried.”
**Receiving advisor (L21)** — quote the correction in `--developer`,
give its occasion in `--because` and propose it as a new note, for example
with `--kind asks --topic "retried errors"`.

**Developer’s shell** — release L21 again after it proposes. In
`callboard advisor memory --client iop --log`, find the jitter proposal
by its quote and record its number (P8 here). Check both P7 and P8.
A decline is final for that proposal. If P7 still waits after P8 settles,
use the restart below. If L22 was shed, return to **If standby is empty** and record its
replacement. With L22 still on standby and a correction applied, use the
table under **Ask the advisor that was already waiting** to follow the note. If
neither was applied, the logged reasons explain why there is no new note
to trace.

**Restart the sessions.** To retry without a second correction, run the displayed
restart from the **developer's shell**. It ends the client's advisor sessions,
including the maker, and restarts only briefings still being written.
You have already read the briefing on `demo-a.1`. In this example the restart reports
`no briefing is in progress` and starts a standby. P7 stays queued for the
fresh maker. Run `callboard advisor memory --client iop --log` again until
you see P7 cited under `Changes` or listed under `Declined proposals`.

Once P7 has an outcome, set up a new delivery to observe. The restart
ended L21 and L22. If P7 was applied, a standby launched after the change
already has its note. To watch a case deliver a later correction, first
give the new standby a case. Wait for it to appear in advisor status, then
ask about the open briefing from the **developer's shell**.

```sh
callboard advisor consult briefing:demo-a.1 "What does the retry budget cover?"
```

No session currently serves demo-a.1, so the standby takes the question.
Once `callboard advisor consults briefing:demo-a.1` in the developer's shell
shows its answer, wait for advisor status to show another standby
beside it. Record the standby’s participant and launch. Also record the
participant serving demo-a.1, which you will attach to and release. Type a
correction you have not given yet into that serving advisor. For example:

> I also know how jitter works. Explain which errors are retried.

If you already gave the jitter correction, use a different one: “I know
what idempotency keys are. Explain which requests are safe to retry.”

**Receiving advisor** — the instruction about B1 was for L21, which wrote
it. For this consult, propose the new preference and answer the developer.
Use `--developer` for the exact words and `--because` for the occasion.

**Developer** — once it proposes, release the serving participant from the developer's
shell. Follow the new P number in the memory log and record the N number
of the applied correction.

**If standby is empty**, read the pool line for the reason.

```text
  pool: 1 serving, 0 on standby, of 3; standby refills when it may (now: memory is below resources.min-available)
```

Leave the watcher running. If it shed L22, advisor status shows
`codex-advisor-2: no session (last: L22 ended, on standby; ended to free memory (…))`.
Once resources recover, the pool line can show
`standby was ended to free memory …` for the rest of the ten-minute pause
after the last shed. The watcher can then refill standby. Shedding ends
only standby sessions, so L21 still serves demo-a.1.

Check P7 in the memory log. If it still waits, follow **If P7 still
waits** first. If you restart, finish on the restart path. Otherwise,
record the replacement standby’s participant and launch. Now type a
correction into L21 that you have not given yet. Use the jitter correction
if it is new, or “I know what idempotency keys are. Explain which requests
are safe to retry.” **Receiving advisor (L21)** — propose a new `asks`
note with the topic `retried errors` or `safe requests`, quoting the
correction you received.

**Developer’s shell** — release L21 again after it proposes and follow
this proposal to its note in the log. The replacement standby started
before this correction. Once applied, its note will arrive with the
standby’s next case regardless of when P7 settled. Zero standby alone
tells you nothing about P7’s disposition.

(`callboard@bacb8c3:src/advisor.ts:781`,
`callboard@bacb8c3:test/e2e-advisor-standby.test.ts:125`)

**Developer's shell** — for other waits, read
`callboard advisor status --client iop` and act on the line that names
the waiting work.

| Status text (excerpts) | What to do |
| --- | --- |
| Maker says `settling 1 proposal` | Give the maker time. If it also says `it ended its turn without settling it`, use the choices above. |
| Maker says `its launch waits for memory` | Wait for memory to recover, or free memory. The watcher retries. |
| `memory-maker: starts on the next pass` | Let the watcher run, or run `callboard tick`. |
| `memory-maker:` followed by a launch problem | Resolve the problem it names, such as a missing client profile. |
| `standby refills when it may (now: …)` | Read the reason. For memory pressure and the pause after shedding, use the pool example above. |
| Question says `waiting for a free advisor session: all … are busy` | Wait for a session to become free. If you hold one by typing into it, release it when you finish. |
| Session says `release it to hand it back` | Run the displayed `callboard release` with that participant's name. |

(`callboard@bacb8c3:src/advisor.ts:2024`,
`callboard@bacb8c3:src/advisor.ts:2103`,
`callboard@bacb8c3:src/advisor.ts:2255`)

### Ask the advisor that was already waiting

Use the row for the path you took. The last column identifies the applied
proposal and note to look for in the next case.

| Your path | Standby taking the question (L22) | Advisor serving demo-a.1 (L21) | Proposal and note (P7 and N4) |
| --- | --- | --- | --- |
| Uninterrupted | L22 | L21 | P7 and N4 |
| Kept the sessions while P7 waited | L22 | L21 | P7 and its note if applied, otherwise P8 and its note if applied |
| Restarted | Standby recorded after the consult | Advisor that took the consult | Proposal and note for the correction given after restart |
| Standby was shed | Replacement standby you recorded | L21 | Proposal and note for the fresh correction given after recording the replacement |

In the developer’s steps here and in the next section, use your standby’s
participant in place of `advisor-iop-2.advisor`. Its task ID is that name
without `.advisor`. Ask about the subject of the note in your row. Match
the later refilled standby by its own launch in place of L24.

The advisor serving demo-a.1 keeps serving it after release, whether that is
L21 or its replacement after a restart. A question goes to the advisor
serving its item, then to a standby if the item has no advisor. Create a
fresh idea so L22 takes the question. **Developer's shell** — use the idea
ID printed by the first command in the remaining commands.

```sh
callboard idea add "Explain retry accounting with an example" --client iop
callboard advisor consult idea:I8 "What did I ask you to emphasize when explaining retries?"
callboard advisor status --client iop
callboard advisor consults idea:I8
```

After assignment, look for `advisor-iop-2.advisor`, **L22**, now
`serving idea:I8`. Read the answer with `consults` once it arrives and
compare it with N4. To inspect what L22 received, use
`callboard handoff list advisor-iop-2` in the developer's shell. The task
ID is the participant name without `.advisor`. Run
`callboard handoff show H17` with the ID of its `advisor-case` handoff.
Look for “Your notes changed since you started” and N4.

```text
L21 proposes the developer's correction → P7 waits → the maker applies P7 → N4
                                                                           │
    ┌──────────────────────────────────────────────────────────────────────┘
    ├─ L22 started before N4. Its case prompt for idea:I8 includes N4.
    ├─ L24, the next standby, starts after N4. Its standby prompt includes N4.
    └─ L21 already serves demo-a.1. Applying P7 sends it no prompt.
```

*How the correction reaches each session.* Callboard includes current notes
in a new standby's first prompt. For an existing standby it includes them
in the case prompt if memory changed since launch. A shared-memory update
alone sends nothing to a serving session.
(`callboard@bacb8c3:src/advisor.ts:744`,
`callboard@bacb8c3:src/core/advisor.ts:397`,
`callboard@bacb8c3:src/core/advisor.ts:437`)

### Follow the next briefing to its docs handoff

**Developer's shell** — wait for the pool to refill. Record the next ready
standby's participant and launch, here `advisor-iop-3.advisor`, L24.
This standby started after P7 was applied, so its initial notes include N4.
Start the independent pair you reserved in Demo 3 (or use a new pair with
no advisor serving its task).

```sh
callboard advisor status --client iop
callboard plan demo-a.2 && callboard start demo-a.2
```

Once the reviewer converges, run advisor status again. Match the launch
across the two snapshots.

```text
codex-advisor-3 (advisor-iop-3.advisor): L24 confirmed, …; on standby: its notes loaded, no case; …
codex-advisor-3 (advisor-iop-3.advisor): L24 confirmed, …; serving the briefing on demo-a.2; …
```

**Assigned advisor (L24)** — follow “Work for you, from standby” in your
session. Check the change in the case files named by the handoff, including
`diff.patch`. The handoff gives the required
briefing headings, its draft path, and the configured default depth (here,
`normal`). Choose `short`, `normal` or `deep` using your notes and `case.md`,
whose path the handoff gives. The handoff describes each depth. Go shorter
for familiar ground and deeper for material the developer has yet to see.
Pass your choice with `--depth`.
In the uninterrupted example, demo-a.2 adds one retry example, and N4
says the developer knows backoff. A short briefing spends its few lines
per section on what is new to the developer, such as what consumes the
budget. The commands below show that choice.

Write the briefing to the draft path in the handoff, then submit it with
exactly one docs option. If readers would benefit from more
documentation, write the brief for a future docs task to the path the
handoff names for the docs note. Start with `# <title>` and use the sections
it lists. The commands below use the example demo home and task. Use the
paths from your own handoff and the task kind it gives for `--kind`
(`code` or `docs`). The ordinary pair template used for demo-a.2 gives it
kind `code` even though its change adds a Markdown file. Callboard rejects
a `--kind` that differs from the task’s kind.

```sh
callboard briefing submit --task demo-a.2 \
  --file "$CALLBOARD_HOME/advisors/iop/cases/demo-a.2/briefing.md" \
  --depth short --docs "$CALLBOARD_HOME/advisors/iop/cases/demo-a.2/for-docs.md" --kind code
```

If existing docs cover everything worth keeping, submit this form instead,
giving your own reason.

```sh
callboard briefing submit --task demo-a.2 \
  --file "$CALLBOARD_HOME/advisors/iop/cases/demo-a.2/briefing.md" \
  --depth short --no-docs "docs/demo/example.md, which this change adds, covers it." --kind code
```

Propose a lasting lesson about the developer separately with
`callboard advisor propose`. (`callboard@bacb8c3:src/core/advisor.ts:358`)

**Developer's shell** — after submission, run
`callboard advisor briefings --client iop`. Find the task and round and
compare these columns (example values from one row).

| Task | Round | Depth | For the docs |
| --- | --- | --- | --- |
| demo-a.2 | 2 | short | at close |

Here the advisor chose `short` and supplied a docs note. While the task is
open, `callboard briefing show demo-a.2` gives the docs note's title, or
the reason if the row says `none`. When you are ready to close the finished
task, run `callboard close demo-a.2`, then run the briefings command again.
Where it said `at close`, you now see a proposed idea's ID. Use that ID
in `callboard idea show I9` to see the proposal labeled `docs`.
Abandoning a task drops its docs note.

(`callboard@bacb8c3:src/advisor.ts:2009`,
`callboard@bacb8c3:src/advisor.ts:2167`,
`callboard@bacb8c3:src/advisor.ts:2370`)

## Clean up

**Developer's shell** — after Demo 5, turn off the demo client's advisor
before abandoning launches so the watcher stops refilling standby.

```sh
callboard pref set --client iop advisor off
```

```sh
callboard launch abandon L<id>     # for each live launch; stops its tmux session
git worktree list                  # remove .callboard-worktrees/* entries when done
```

Stop the demo watcher. Once you have finished with the demo's notes and
briefings, you can remove the dedicated demo home.

## Automated coverage

| Test (`npm test`) | Demo | Walkthrough |
| --- | --- | --- |
| `preview starts nothing, roles can be reversed, a missing profile blocks without fallback` | 1 | 1, 15 |
| `exchange runs to convergence without a relay, forwarding only explicit context` | 2, 5 | 2, 5, 20 |
| `a question pauses only its task; the answer resumes the pending exchange` | 3 | 3 |
| `reviewer launch failure surfaces while the author works; retry fills only the reviewer` | 4 | 23 |
| `lost startup acknowledgment: unconfirmed, then reconciled without a duplicate` | 4 | 23 |
| `interrupted after the reviewer starts: restart reconciles one reviewer; ambiguous evidence holds` | 4 | 21 |
| `interrupted after a prompt is sent: restart finds the evidence and never resends` | 4 | 17 (restart) |
| `no evidence after an interrupted send: shown as uncertain, not resent` | 4 | 17 (restart) |
| `template on two clients, reversed, partial second launch reuses its author` | 1 | 22 |
| `one role alone: an external author is never launched; the reviewer starts by itself` | 1 | — |
| `a handoff to an in-scope repo starts a new task; outside the scope it waits for approval` | — | — |
| `signature mismatch and missing verdict are held for the developer` | — | limits |
| `fifth reviewer round without convergence stops and asks` | — | limits |
| `shadow mode predicts without delivering, and the review commands are gone` | shadow | rollout test |
| `a question names its own task: an asker from another task is rejected` | — | limits |
| `a submission after an author round reaches the reviewer with the submitted commit` | — | — |
| `a turn with no new round for longer than idle-after is listed under idle turns` | — | — |
| `in shadow mode, attention lists each due relay until it is relayed or the round is read` | shadow | rollout test |
| `a relay acknowledgement covers only the turn it names, even between watcher passes` | shadow | rollout test |
| `a converged round stamped with a newer submission than the one first handed asks for a catch-up` | — | limits |
| `a submission during a re-review does not hide the author round that started it` | — | limits |
| `a converged task shows [converged] until acked, and again after it reopens and converges` | 5 | — |
| `notify-command pushes each new item once across restarts, never the backlog, and survives a bad command` | — | — |
| `the notify timeout also stops processes the command left running after its shell exited` | — | — |
| `template list shows pair and solo with their roles; template set takes one shape` | — | — |
| `a solo task needs no bridge: the worker signals done without --outcome, the developer reads the report, and close ends it` | — | — |
| `a solo worker asks, gets the answer, then finishes; ack clears the item` | — | — |
| `a worker that could not do the chore reports a no-go: attention shows [no-go] with the first line, and close records no-go` | — | — |
| `done is refused unless the task's worker sends a report; submit is refused for a solo task; the shape is fixed once a session starts` | — | — |
| `a worker never launches into a path that is not its own worktree; a retry reuses its own` | — | — |

The advisor checks cover these observations in Demo 5:

| Test | Observation |
| --- | --- |
| `test/advisor-memory.test.ts`, “the developer's correction wins over an advisor's inference” | The log quotes the developer and names the proposing advisor. Later inference alone cannot change or remove that note. Declines retain their reasons. |
| `test/e2e-advisor-standby.test.ts`, “a standby session takes the next briefing at once” | The second task gets its case in the recorded standby launch. Another session starts on standby. |
| `test/e2e-advisor-standby.test.ts`, “standby is kept per client within its pool” | Low memory sheds standby sessions. The pool reports the block and refills after recovery and the pause. |
| `test/advisor.test.ts`, “a standby session is handed its case” | The briefing handoff includes changed notes when supplied and names the depth and docs options. |
| `test/e2e-advisor-pool.test.ts`, “your question about a briefing goes to the session that wrote it” | A question on an idea reaches another session and its answer is readable on the item. |
| `test/advisor-depth.test.ts`, “a briefing is stored with the depth”, “at close, the note for the docs” and “the evidence per client” | Submission records depth and docs disposition. Ordinary close proposes the note once. The briefings view reports depth and docs outcome. |
