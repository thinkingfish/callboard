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

For the live advisor walkthrough, choose a dedicated `CALLBOARD_HOME`
before configuring clients. For example, run
`export CALLBOARD_HOME="$HOME/.local/share/callboard-demo"` in the
developer's shell and the terminal where you run the watcher.

```sh
callboard client set iop   --claude ~/.claude --codex ~/.codex
# Stand-in client bound to a profile that does not exist (demo 1, last step).
callboard client set ghost --claude ~/.claude-ghost --codex ~/.codex
callboard config set launch-timeout 60
```

Keep `callboard watch` running in a spare terminal from demo 2 on, or run
`callboard tick` by hand between steps.

For Demo 5, configure the demo's `iop` client from the developer's shell.
A client in a lane keeps zero standby sessions. Leave room on the machine
for the advisor pool and its memory-maker.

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

If following the advisor walkthrough, create the independent task here and
save its plan and start commands for the last step of Demo 5. Answer the
decision on the first task as usual.

```sh
callboard task add demo-a --repo . --branch demo/a2 --title "Independent example" \
  --brief "Add docs/demo/example.md with one retry example, commit, and submit it."
callboard plan demo-a.2 && callboard start demo-a.2
```

`brief-a.md` tells the author to ask before finalizing:
`callboard ask --task demo-a.1 "Should the retry budget apply per request or per operation?"`.

```sh
callboard attention              # [decision] with the question, the task, and where to answer
callboard status                 # demo-a.1 paused; demo-a.2 keeps moving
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
briefing before the author drafts the PR body. Keep the task open.

**Developer's shell** — check convergence, then read the first briefing
once the advisor has written it.

```sh
callboard status      # "review converged at round N"; the initiative stays listed
callboard attention
callboard briefing show demo-a.1
callboard advisor status --client iop
```

### Give one advisor the correction

Wait for status to show both a serving advisor and a confirmed standby.
Copy their participant names and launch numbers. All IDs below are examples.
The ellipses in output excerpts omit fields such as the tmux session name.

```text
codex-advisor (advisor-iop.advisor): L21 confirmed, …; serving the briefing on demo-a.1; …
codex-advisor-2 (advisor-iop-2.advisor): L22 confirmed, …; on standby: its notes loaded, no case; …
```

**Developer** — use the `attach:` command on L21's line. Type this directly
into that advisor's session, leaving L22 available for the next question.

> I know how backoff works. Explain what counts against the retry budget.

**Receiving advisor (L21)** — propose a note about the developer's preference.
Put the distilled note last and copy the developer's words into `--developer`.

```sh
callboard advisor propose --task demo-a.1 --kind asks --topic "retry budget" \
  --because "The developer corrected the emphasis of the retry briefing" \
  --developer "I know how backoff works. Explain what counts against the retry budget." \
  "Explain what consumes the retry budget."
```

An untagged message typed here comes from the developer. A console question
forwarded by Callboard also carries their words. A coordinating agent cannot
speak for them. For your own inference, omit `--developer`. Changing or
removing a note grounded in the developer's words requires a proposal
grounded in their words. (`callboard@bacb8c3:src/core/advisor.ts:312`,
`callboard@bacb8c3:test/advisor-memory.test.ts:114`)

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
2026-12-03 10:03  N4 add (demo-a.1): asks [retry budget] Explain what consumes the retry budget.
    proposal P7, from the developer's own words, "I know how backoff works. Explain what counts against the retry budget.", via codex-advisor, writing briefing B1 on demo-a.1: add asks [retry budget] Explain what consumes the retry budget. Because: The developer corrected the emphasis of the retry briefing
```

N4 is now shared by the client. If P7 disappeared from the queue, check
both outcomes in the log. A decline lists P7 under `Declined proposals`
with the maker's `declined:` reason. (`callboard@bacb8c3:src/advisor.ts:1890`,
`callboard@bacb8c3:src/core/advisor.ts:702`)

**If P7 still waits**, look at the maker line in advisor status. This
combination means the maker ended its turn with P7 outstanding.

```text
  memory-maker codex-memory-maker (advisor-iop-memory.advisor): L23 confirmed, …; settling 1 proposal; it ended its turn without settling it, so it goes to it again with the next proposal, or to a fresh one: callboard advisor restart --client iop; attach: …
  proposals waiting (1):
    P7, from the developer's own words, …
```

A subsequent proposal can bring P7 back to the maker. If you choose the
displayed restart from the **developer's shell**, it ends the client's
advisor sessions, including the maker, and restarts briefings in progress.
A restart ends L22 as well. To demonstrate delivery to a standby that
predates a change, wait for its replacement and use a new correction.

**If standby is empty**, read the pool line for the reason.

```text
  pool: 1 serving, 0 on standby, of 3; standby refills when it may (now: memory is below resources.min-available)
```

Leave the watcher running. It can refill once memory recovers and the pause
after shedding standby has elapsed. The standby count tells you nothing
about P7's disposition. (`callboard@bacb8c3:src/advisor.ts:2024`,
`callboard@bacb8c3:src/advisor.ts:2255`,
`callboard@bacb8c3:test/e2e-advisor-standby.test.ts:125`)

### Ask the advisor that was already waiting

Continue the uninterrupted example with L22 still on standby. Use a fresh
idea so no advisor already serves it. **Developer's shell** — use the idea
ID printed by the first command in the remaining commands.

```sh
callboard idea add "Explain retry accounting with an example" --client iop
callboard advisor consult idea:I8 "What did I ask you to emphasize when explaining retries?"
callboard advisor status --client iop
callboard advisor consults idea:I8
```

After assignment, look for `advisor-iop-2.advisor`, **L22**, now
`serving idea:I8`. Read the answer with `consults` once it arrives and
compare it with N4. For direct evidence of what L22 received, run
`callboard handoff list advisor-iop-2` in the developer's shell, then
`callboard handoff show H17` with the ID of its `advisor-case` handoff.
Look for “Your notes changed since you started” and N4.

```text
P7 (quoted correction) ──maker applies it──▶ N4 (shared note)
                                                 │
                                    L22 receives a case for I8
                                                 ▼
                                      L22 reads current notes
```

*When L22 receives N4.* Applying P7 updates shared memory. L22 started
before that change, with notes and no case. Assignment delivers the
current notes in its case prompt. The change alone sends no message to
idle or serving sessions. (`callboard@bacb8c3:src/advisor.ts:744`,
`callboard@bacb8c3:src/advisor.ts:953`,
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
session. That handoff names the task, case files, required headings and
output paths. Check the change against the case. Choose `short`, `normal`
or `deep` using what the developer already knows and the default printed
there (here, `normal`). For example, you might choose `short` and focus on
what consumes the budget. Submit with the case's `callboard briefing submit`
command, your chosen `--depth`, and `--docs <file>` for a docs-task brief.
If nothing warrants documentation, use `--no-docs "<reason>"`. A durable
lesson about the developer belongs in a separate `advisor propose` command.
(`callboard@bacb8c3:src/core/advisor.ts:358`)

**Developer's shell** — after submission, run
`callboard advisor briefings --client iop`. Find the task and round and
compare these columns (example values from one row).

| Task | Round | Depth | For the docs |
| --- | --- | --- | --- |
| demo-a.2 | 2 | short | at close |

Here the advisor chose `short` and supplied a docs note. After ordinary
close, run the same command again. `For the docs` now names the proposed
idea. Inspect it with `callboard idea show I9` using the displayed ID.
It carries the `docs` label. If the advisor used `--no-docs`, the row says
`none`.
While the task is open, `callboard briefing show demo-a.2` gives the docs
note's title or the advisor's reason for omitting it.
(`callboard@bacb8c3:src/advisor.ts:2009`,
`callboard@bacb8c3:src/advisor.ts:2167`,
`callboard@bacb8c3:src/advisor.ts:2370`)

## Clean up

```sh
callboard launch abandon L<id>     # for each live launch; stops its tmux session
git worktree list                  # remove .callboard-worktrees/* entries when done
```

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
