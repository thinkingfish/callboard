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
  your company profiles. Demo 1 creates the initiative with `--delivery off`
  because new initiatives receive automatic delivery by default. You turn delivery
  on in Demo 2, answer the decision in Demo 3, and give the advisor a correction
  in Demo 5.

Use branches of this repo for the live demo. Claude Code asks you to trust
a worktree of a repo it has never trusted, and Callboard will not answer
that dialog. Worktrees of this repo do not trigger it.

## One-time setup

Use a dedicated `CALLBOARD_HOME` for the live advisor walkthrough. Demo 5
changes the demo workspace's lane and advisor preferences and writes notes
that future advisors for that workspace will receive. Before configuring
workspaces, run `export CALLBOARD_HOME="$HOME/.local/share/callboard-demo"`
in the developer's shell and in the terminal that will run the watcher.

```sh
callboard workspace set iop   --claude ~/.claude --codex ~/.codex
# Stand-in workspace bound to a profile that does not exist (demo 1, last step).
callboard workspace set ghost --claude ~/.claude-ghost --codex ~/.codex
callboard config set launch-timeout 60
```

Keep `callboard watch` running in a spare terminal from demo 2 on, or run
`callboard tick` by hand between steps.

For Demo 5, configure the demo's `iop` workspace from the developer's shell.
A workspace lane isolates each launch and keeps zero standby sessions. This
walkthrough needs a standby, so the first command turns lanes off. Leave
enough free memory for the pool’s sessions and for the memory-maker, which runs alongside it and
does not count toward `advisor.max-sessions`.

```sh
callboard pref set --workspace iop lanes.enabled off
callboard pref set --workspace iop advisor on
callboard pref set --workspace iop advisor.max-sessions 3
callboard pref set --workspace iop advisor.standby 1
callboard pref set --workspace iop briefing.depth normal
```

## Demo 1: preview, Start, reversed roles, missing profile

```sh
callboard initiative add demo-a --workspace iop --name "Demo A" \
  --goal "Agree on a retry policy note" --repo . --delivery off
callboard task add demo-a --repo . --branch demo/a --title "Retry policy note" \
  --brief-file docs/demo/brief-a.md
callboard plan demo-a.1 --reviewer-context docs/demo/spec.md
tmux ls | grep '^cb' || echo "no sessions: the preview started nothing"
```

The preview shows each role's harness, model, permission mode, worktree,
agent name, workspace profile, explicit context, and the launch command.
The default Claude profile appears as `CLAUDE_CONFIG_DIR unset`; see
[design choices](design-m1.md#profiles).

```sh
callboard initiative add demo-b --workspace iop --name "Demo B" --goal "Same pair, reversed" --repo .
callboard task add demo-b --repo . --branch demo/b --title "Reversed roles"
callboard plan demo-b.1 --swap                    # Codex authors, Claude reviews

callboard initiative add demo-c --workspace ghost --name "Demo C" --goal "Missing profile" --repo .
callboard task add demo-c --repo . --branch demo/c
callboard plan demo-c.1                           # workspace profile: BLOCKED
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
callboard status
callboard handoff list demo-a.1
callboard handoff show H1        # the exact prompt text sent
callboard log demo-a.1           # sent, read, and acted-on events per handoff
```

After the author submits, find `demo-a.1` in status. Here is an excerpt
from a simulated run just after Callboard sent the first review request:

```text
Next    codex-reviewer's turn: author submitted 29318181c0 (HEAD) for review
...
author   claude-author · claude · running/idle, ...
         waiting for the reviewer
reviewer codex-reviewer · codex · running/working, ...
         working on H1 (first-review)
```

Match `codex-reviewer` in `Next` to the row labeled `reviewer`. That
session owes the review. The line underneath names the handoff (`H1`
here), which you can inspect with `callboard handoff show`. A row shows
the agent name, harness, model (when set), and session state. For the
workspace profile, see Demo 1's launch preview. A row can say `running/idle`
even when that session owes the next action. Read `Next` for whose turn it is.

If round 1 has findings, `Next` says
`claude-author's turn: reviewer round 1 has findings`. Follow the
`author` row. When no session owes an action, `Next` begins with
`nobody` and gives the reason, such as `nobody, the review has converged`.
When a question pauses the task, as in Demo 3, look for
`nobody, waiting on Yao (question): question Q1 is open` followed by the
question you need to answer.

Even with a custom template, `plan` names each session after its harness
and role. You can choose an external session's name with `callboard assign`.
Two tasks can each have a `helper` and show that name alone. Names need a
role in parentheses only when two participants on the same task share one.

> **Shared-name example.** On a fresh run of Demo 1, you could record an
> external Claude author before starting the planned pair:
>
> ```sh
> callboard assign demo-a.1 --role author --agent codex-reviewer \
>   --harness claude --profile ~/.claude
> callboard start demo-a.1
> ```
>
> Callboard starts only the reviewer. Both rows show the bare name
> `codex-reviewer`. The headings on the left, `author` and `reviewer`,
> tell them apart. After submission, `codex-reviewer (reviewer)'s turn`
> points to the reviewer row. If you park this task with
> `callboard park demo-a.1`, Callboard asks launched sessions for handoff
> notes before ending those sessions. The `Parked` line in status and the
> single `[parked]` item in Attention both include
> `waiting for handoff notes from codex-reviewer (reviewer)`. Only the
> launched reviewer owes a note. The external author still shares its name.

After a shared name, the parentheses in `Next` hold the role (`author` or
`reviewer`). In `Parked` and Attention they hold the label heading the row.
A pair template you make with `callboard template set` uses `author` and
`reviewer` as both roles and labels. You can use `callboard assign` for
either role before launch, as in the example above. The built-in `docs`
template keeps the `author` label and calls the reviewer `editor`, so
`(reviewer)` in `Next` points to the `editor` row. That same session gets
`(editor)` in `Parked` and Attention when its name is shared.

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
callboard initiative add demo-d --workspace iop --name "Demo D" --goal "Launch failure" --repo .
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

Each workspace has an advisor *pool*. A *standby* is an advisor that started
with the workspace's notes and has no assignment yet. Its *case* prompt gives
it a briefing or question and names any files it needs. The workspace's
*memory-maker* turns proposals (P numbers) into shared notes (N numbers).
L numbers identify launches, H handoffs, B briefings and I ideas.

**Developer's shell** — check convergence, then read the first briefing
once the advisor has written it. While the briefing is in progress,
`callboard briefing show demo-a.1` prints its current state.

```sh
callboard status      # "review converged at round N"; the initiative stays listed
callboard attention
callboard briefing show demo-a.1
callboard advisor status --workspace iop
```

### Give one advisor the correction

**Developer’s shell** — check `callboard advisor status --workspace iop`.
If no advisor serves demo-a.1, as after a restart, wait for a confirmed
standby and give it the open briefing to discuss:

```sh
callboard advisor consult briefing:demo-a.1 "What does the retry budget cover?"
callboard advisor consults briefing:demo-a.1
```

Once the answer appears, that advisor serves demo-a.1. Before giving the
correction, wait for status to show both the serving advisor and a confirmed
standby. If standby stays empty, look up the pool line’s text in **If something goes
wrong** below. Record each participant (the name in parentheses) and its
launch number. All IDs are examples. Ellipses omit fields such as the
tmux session name and the final `attach:` command.

```text
codex-advisor (advisor-iop.advisor): L21 confirmed, …; serving the briefing on demo-a.1; …
codex-advisor-2 (advisor-iop-2.advisor): L22 confirmed, …; on standby: its notes loaded, no case; …
```

**Developer** — use the `attach:` command on L21's line. Type this directly
into that advisor's session, leaving L22 available for the next question.

> I know how backoff works. Explain what counts against the retry budget.

**Receiving advisor (the advisor serving demo-a.1, here L21)** — propose the correction as soon as you receive
it, then answer the developer in your session. B1 is already written. Leave it as it is and use the
correction in your answer and proposal. Follow the propose command from the
latest Callboard prompt that gives instructions for your current assignment.
A case prompt supersedes your standby instructions. Use its `--task` when
shown and omit it when the command has none, as on standby or for an idea. A question
about demo-a.1’s briefing shows `--task demo-a.1`.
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

For another correction, choose a topic that names its subject, such as
`retried errors`, and distill that correction in the note.

A message with no tag at the start comes from the developer typing in
your session. If a `[callboard …]` message forwards a console question,
the quoted words are the developer’s. When those words correct you, propose
the correction and copy them into `--developer`. A message tagged with another agent's
name, such as `[lead]`, cannot speak for the developer. For your own
inference, omit `--developer`. Your start prompt lists the note kinds and
the `--replaces N<n>` and `--forget N<n>` forms. Changing or removing a
note grounded in the developer's words requires another proposal grounded
in their words. (`callboard@bacb8c3:src/core/advisor.ts:312`,
`callboard@bacb8c3:test/advisor-memory.test.ts:114`)

**Developer's shell** — once L21 has run `callboard advisor propose` and
answered you in its session, hand the session back. If it answers without
proposing, ask it in the session to propose the correction. Wait until
you see it run the command, then release it. Typing into it holds delivery,
including questions about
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
callboard advisor status --workspace iop
callboard advisor memory --workspace iop --log
```

```text
  proposals waiting (1):
    P7, from the developer's own words, "I know how backoff works. Explain what counts against the retry budget.", via codex-advisor, …

Waiting for the memory-maker (1):
2026-12-03 10:02  P7, from the developer's own words, "I know how backoff works. Explain what counts against the retry budget.", via codex-advisor, …
```

Run the memory log command again. If P7 is under `Declined proposals`,
look up the decline row below. While P7 is under `proposals waiting` in
status, find the maker line in **If something goes wrong**. Each maker
row says whether to wait or act. Once P7 is
applied, read the note number and its indented proposal together under
`Changes`.

```text
Changes (1):
2026-12-03 10:03  N4 add (demo-a.1): asks [retry budget] Knows backoff. Explain what consumes the retry budget.
    proposal P7, from the developer's own words, "I know how backoff works. Explain what counts against the retry budget.", via codex-advisor, writing briefing B1 on demo-a.1: add asks [retry budget] Knows backoff. Explain what consumes the retry budget. Because: The developer corrected the emphasis of the retry briefing
```

N4 belongs to the notes shared by all of iop's advisors. In the log,
`(demo-a.1)` identifies the task the proposal came from. The words
`writing briefing B1` identify the briefing L21 held when it proposed. For an advisor serving that
briefing through a consult, the log says `the briefing on demo-a.1`.

### If something goes wrong

**Developer’s shell** — match the line in `callboard advisor status --workspace iop`
or `callboard advisor memory --workspace iop --log`. When a row says *start again*,
return to **Give one advisor the correction**. Record the serving advisor and
standby, then give a fresh correction, such as “I also know how jitter works.
Explain which errors are retried.” If P7 is still queued, leave it with the maker. The maker settles P7
before or alongside the new proposal. For the fresh trace, follow the new
P number to the N number cited by its change.

| What you see | What it means | What to do |
| --- | --- | --- |
| P7 under `Declined proposals`, with a `declined:` reason | The maker declined P7. That decision is final. | Read the reason, then start again. |
| Maker line ends with `settling 1 proposal; attach: …` | P7 still awaits settlement. | Wait. The next row’s added text is the signal to act. |
| Maker says `it ended its turn without settling it` and P7 is under `proposals waiting (1)` | The maker stopped with P7 pending. The next proposal can bring P7 back to the maker. | For this walkthrough, run the displayed `callboard advisor restart --workspace iop`. It ends all iop advisor sessions, including L21, L22 and the maker. Only briefings still being written restart. B1 was already written, so no advisor now serves demo-a.1. P7 stays queued for the next maker. L22 is gone, so start again. |
| `codex-advisor-2: no session (last: L22 ended, on standby; ended to free memory (…))` | The watcher shed L22. L21 still serves demo-a.1. | Once memory recovers and a replacement standby is confirmed, start again. |
| Pool says `standby refills on the next pass` or `(now: another launch is starting)` | The watcher is preparing to refill standby. | Wait for a confirmed standby. |
| Pool says `standby refills when it may (now: memory is below resources.min-available)` | Memory is too low for standby. | Free memory and leave the watcher running. Once a standby is confirmed, continue where you were. If L22 was shed, follow the shed row. Check the memory log separately for P7. |
| Pool says `standby was ended to free memory …` | Memory has recovered, but the watcher waits ten minutes after shedding before it refills standby. | Wait for the watcher to refill standby after the pause. Then check L22’s status against the shed row. |
| Maker says `its launch waits for memory` | The maker needs memory to start. | Free memory or wait for it to recover. The watcher retries. |
| `memory-maker: starts on the next pass` | The maker is due to start. | Let the watcher run or run `callboard tick`. |
| `memory-maker:` followed by a launch problem | The maker could not start. | Resolve the named problem, such as a missing workspace profile. Leave the watcher running. It retries the launch on its next pass. |
| Question says `waiting for a free advisor session: all … are busy` | Every pool session is busy. | Wait, or release a session you typed into when you finish. |
| Session says `you typed into it at …; release it to hand it back` | Callboard holds deliveries to this participant. | Run the displayed `callboard release` with the participant name. |

(`callboard@bacb8c3:src/advisor.ts:781`, `callboard@bacb8c3:src/advisor.ts:1890`,
`callboard@bacb8c3:src/advisor.ts:2033`, `callboard@bacb8c3:src/advisor.ts:2103`,
`callboard@bacb8c3:src/advisor.ts:2255`, `callboard@bacb8c3:src/core/advisor.ts:702`)

### Ask the advisor that was already waiting

If you started again, use your serving advisor and standby in place of L21
and L22, and your proposal, note and subject in place of P7, N4 and the
original correction. This applies to the figure and the developer’s steps
through the next briefing. Use your standby’s participant in place of
`advisor-iop-2.advisor`. Its task ID is that name without `.advisor`.
Match the later refilled standby by its own launch in place of L24.

The advisor serving demo-a.1 keeps serving it after release, whether that is
L21 or its replacement after a restart. A question goes to the advisor
serving its item, then to a standby if the item has no advisor. Once N4 appears under
`Changes` in the memory log, create a fresh idea so L22 takes the question. **Developer's shell** — use the idea
ID printed by the first command in the remaining commands.

```sh
callboard idea add "Explain retry accounting with an example" --workspace iop
callboard advisor consult idea:I8 "What did I ask you to emphasize when explaining retries?"
callboard advisor status --workspace iop
callboard advisor consults idea:I8
```

After assignment, look for `advisor-iop-2.advisor`, **L22**, now
`serving idea:I8`. Read the answer with `consults` once it arrives and
compare it with N4. To inspect what L22 received, use
`callboard handoff list advisor-iop-2` in the developer's shell. The task
ID is the participant name without `.advisor`. Run
`callboard handoff show H17` with the ID of the last `advisor-case` handoff in the list.
Look for “Your notes changed since you started” and N4. If the case lacks
that text, compare the launch on the serving participant’s status line with
the standby launch you recorded. If they differ, a replacement that started
after N4 was applied received N4 in its first prompt. Its answer can show whether it
used N4. If the launches match, the standby took the case before N4 was applied.
That happens only if you asked before N4 appeared under `Changes`.
Either way, to see the note arrive in a case prompt, start again with a
fresh correction. Ask about a new idea only after the new note appears
under `Changes`.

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
callboard advisor status --workspace iop
callboard plan demo-a.2 && callboard start demo-a.2
```

Once the reviewer converges, run advisor status again. Match the launch
across the two snapshots.

```text
codex-advisor-3 (advisor-iop-3.advisor): L24 confirmed, …; on standby: its notes loaded, no case; …
codex-advisor-3 (advisor-iop-3.advisor): L24 confirmed, …; serving the briefing on demo-a.2; …
```

**Assigned advisor (L24)** — follow the case prompt in your session. Its opening
instruction reads “Work for you, from standby.” Check the change in the case files named by the handoff, including
`diff.patch`. The handoff gives the required
briefing headings, its draft path, and the configured default depth (here,
`normal`). Choose `short`, `normal` or `deep` using your notes and `case.md`,
whose path the handoff gives. Choose `short` when little of the change is
new to the developer. It covers that material in a few lines per section.
Choose a deeper level as more of the change needs explaining. Pass the
chosen depth with `--depth`. Here demo-a.2 adds one retry example, and N4
says the developer knows backoff. A short briefing can spend its lines on
what consumes the budget.

Write the briefing to the handoff’s draft path. Either docs option is valid
for demo-a.2. Choose one based on what you read in the case. If readers
would benefit from more documentation, write a future docs-task brief to
the docs-note path. Start the docs note with `# <title>` and use the docs-note
sections listed in the handoff. The example commands use `$CALLBOARD_HOME`, which Callboard sets in
your session. Use the paths and task kind from your handoff. The pair
template gives demo-a.2 kind `code` even though it adds Markdown.
Callboard rejects a `--kind` that differs from the task’s kind.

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
`callboard advisor briefings --workspace iop`. Find the task and round and
compare these columns (example values from one row).

| Task | Round | Depth | For the docs |
| --- | --- | --- | --- |
| demo-a.2 | 2 | short | at close |

In this example row, the advisor chose `short` and supplied a docs note. While the task is
open, `callboard briefing show demo-a.2` gives the docs note's title, or
the reason if the row says `none`. When you are ready to close the finished
task, run `callboard close demo-a.2`, then run the briefings command again.
Where it said `at close`, you now see a proposed idea's ID. Use that ID
in `callboard idea show I9` to see the proposal labeled `docs`.
Abandoning a task drops its docs note.

(`callboard@bacb8c3:src/advisor.ts:2009`,
`callboard@bacb8c3:src/advisor.ts:2167`,
`callboard@bacb8c3:src/advisor.ts:2370`)

## Demo 6: park the retry-policy task during PR review

Return to the first task from Demo 5, `demo-a.1`. Keep it open.
After you approve its PR body, Callboard opens the retry-policy PR.
Start this exercise once the watcher is polling that PR.
Keep `callboard watch` running. PR #54, the notes, and the feedback below
are examples.

If the pair has no work until someone reviews the PR, you can free its
sessions. Parking ends both conversations. On resume, the fresh sessions
pick up from the worktrees, review thread, and handoff notes.

```sh
callboard park demo-a.1 --reason "Awaiting review of the retry policy PR"
```

Callboard asks each session where it stopped and what to check first.
While it collects notes, `callboard attention` shows whose note is missing.
The sessions end when both notes arrive or `park-timeout` expires. The
task, branch, and both worktrees remain. The `[parked]` line shows your
reason and whose notes arrived. Run `callboard status` for each note's first line. The author's
might say "Check the budget paragraph in `docs/demo/retry-policy.md`
first." Run `callboard park show demo-a.1` for the full notes.

| Where to look | What to look for |
| --- | --- |
| `callboard attention` → `demo-a.1` → `[parked]` | `PR #54: changes are requested` and the link to the PR on GitHub. For push alerts, set `callboard config set notify-command '<command>'`. |
| `callboard console` → open the URL it prints → **Repositories** (`:repos`) → **To review** | Other people's open PRs in that repository that request your signed-in GitHub account's review or that you already reviewed. An entry alone doesn't mean you owe another review. |

If the advisor briefing you on the task still needs the author's answer,
the parked line gives the question ID and a command. For example, if A1
asks which budget you chose, run
`callboard advisor answer --task demo-a.1 --question A1 "Per operation."`
The running advisor receives your answer while the task stays parked.
Callboard cancels any pending copy of A1 for the author.

Follow the link for #54 and read the feedback on GitHub. Suppose the PR
reviewer asks for an example of two requests sharing one operation's
retry budget. Leave the task parked if that work can wait. To continue:

1. Run `callboard resume demo-a.1` to start fresh author and reviewer sessions.
2. In the console's Workstreams view (`:streams`), open the task and focus
   the author's session pane. After the briefing, wait for the `state` row
   to show `idle`. Press `i`, type "For PR #54, show how two requests in
   one operation share the retry budget," and press Enter.
3. When the pane says "You typed into this session" and shows a **release**
   button, click it or run `callboard release demo-a.1.author`. Callboard
   can now send the author prompts again. Run `callboard pr seen demo-a.1`
   to mark the review activity seen.

**On returning as the author**, read the resume briefing. It quotes your
predecessor's note and gives the latest submission, review thread, and
PR state and URL. In your first turn, check the budget paragraph in
`docs/demo/retry-policy.md` as the note asks. Then follow the briefing's
last paragraph:

- If it says to stop and wait, end your turn. Callboard sends each waiting
  prompt when you are idle. If the developer types into your session,
  delivery waits until the developer releases it. The briefing names any
  handoff your predecessor received and left unfinished. Callboard sends
  it again only if it still applies. Act on each prompt as it arrives.
- If it says to go on where you left off, continue from the note.

The briefing's PR link lets you read the comments on GitHub. The
developer's message tells you which request to address. Act on that
message when it arrives. Neither the alert nor `pr seen` delivers the
comments as instructions.

For timing, recovery, and command variants, see
[Parking and resuming a task](design-m1.md#parking-and-resuming-a-task-callboard68-requested-by-yao-on-2026-12-02).

## Clean up

**Developer's shell** — when you finish the demos, turn off the demo workspace's advisor
before abandoning launches so the watcher stops refilling standby.

```sh
callboard pref set --workspace iop advisor off
```

```sh
callboard launch abandon L<id>     # for each live launch; stops its tmux session
git worktree list                  # remove .callboard-worktrees/* entries when done
```

Stop the demo watcher. Once you have finished with the demo's notes and
briefings, you can remove the dedicated demo home.

## Follow a docs request

For this independent walkthrough, choose an existing workspace that has an
active initiative and repository. Replace
`W` with your workspace and the example IDs with the ones you receive. The
writer uses Codex by default. To use Claude, run
`callboard pref set --workspace W writer.harness claude`. If the workspace has
no profile for the selected harness, `callboard writer status
--workspace W` says `cannot start` and why, whether the writer is on or off.
For a missing Codex profile, run `callboard workspace set W --codex DIR`
with the account's `CODEX_HOME` directory (default `~/.codex`).
For Claude's default profile, run `callboard workspace set W --claude ~/.claude`.
Callboard leaves `CLAUDE_CONFIG_DIR` unset for that profile. For a custom
Claude profile, pass its `CLAUDE_CONFIG_DIR` directory to `--claude`.
See [Profiles](design-m1.md#profiles). Keep `callboard watch` running.
For the console, open the URL printed by `callboard console --workspace W`.

**File the request.** In this fictional example, a service changed its
default port in `src/defaults.ts` from 8080 to 3000. The *Local setup*
guide gives the port but mentions neither the path nor the name
`defaults.ts`. The writer's citation-based drift check can therefore miss
the guide when that file changes. You can ask directly without tracking
the repository for drift. The writer locates the guide in the workspace's
repositories and selects its repository for the edit.

```sh
callboard pref set --workspace W writer on
callboard writer ask --workspace W "Local setup says 8080. New installers need the default port, 3000."
```

Save the returned request number, say `W7`. In **Ideas**, find **writer · W**
below the ideas. Match `W7 your request` and the request text. While queued,
it says `waiting`. When the writer takes it, it says `the writer is on it`. This pane
and `callboard writer status --workspace W` show the queue and recent decisions
even after the writer session ends. Longer request text is shortened to
70 characters, including the ellipsis.

*Diagram of the possible paths for request W7.*

```text
W7 your request (callboard writer ask)
 ├─ If the writer asks → Q12 on writer-W → answer before it decides
 ├─ Guide already current → W7 closed with reason
 └─ Guide needs an edit → I9 docs idea → setup.4 docs task
                                         └─ Q13 on setup.4 → PR
```

The writer can ask for clarification before
closing W7 or filing I9. On the edit path, the docs task carries the change
through editorial review and asks for approval to open the PR.

**Answer if asked.** In **Attention** (or `callboard attention`), look for a
question on `writer-W`, listed as a decision. Suppose `Q12` asks whether
the guide serves local installers or container users. Select it, press
`a`, type your reply and choose **Send answer**, or use the terminal:

```sh
callboard answer Q12 "Local installers connecting to the service for the first time."
```

**If the guide is current**, look under `decided` in writer status for
`W7` and the writer's reason, for example, `closed: Local setup already
tells local installers to connect on port 3000.` The request ends there.

**If the guide needs an edit**, the writer files an open idea labeled
`docs` and creates its docs task in the same transaction. Under `queue`,
the `W7` line names the task after `started`, say `setup.4`. It stays
there until the task closes or its PR merges. Then it moves to `decided`,
which shows the last ten finished inputs. In **Ideas**, match the source
`filed by codex-writer (writer, from W7: your request)` to the idea, here
`I9` (your writer's name can differ).

**Follow the task to its PR.** The stage in parentheses after
`started setup.4` tells you whether work has begun. For example,
`waiting to start` can mean available memory is below the launch
threshold. The watcher starts waiting launches oldest first once the
limits allow it. Memory pressure or the workspace's session limit can also
delay launch. If the task is held or queued, its stage gives the unhold
or plan command. If it waits on another task, the stage names that task.
If a missing profile prevents the author or editor from launching, open
the `[profile]` item in **Attention**. It shows how to bind the workspace's
profile with `callboard workspace set`, then plan and start the task.
Look for `running` while the author and editor work.

When the author or editor asks for your judgment, **Attention** lists the
question on `setup.4`. Answer by its Q number.
Read each docs check in **Attention** to see what needs a decision or a fix.
The editor can sign a converged round while a check is open. If a
`[behavior-change]` or `[skills]` item is still open when the editor signs,
Callboard holds that round. The `[converged]` item and the PR-body question
wait until you settle the check.

- **[behavior-change]** The item names the commit and the changes flagged as
  code or configuration. Run `git show <commit>` in the local checkout Callboard
  uses for the repository named beside `setup.4` in `callboard status`.
  To keep the changes, you can immediately run `callboard verdict setup.4 behavior-change accept`.
  Once the editor converges, `callboard verdict setup.4 behavior-change reject`
  asks the author to revert them.
- **[skills]** The item names the session and the required skill missing
  from its submission or round. Run `callboard verdict setup.4 skills accept`
  to allow the omission. Only after the editor converges can you run
  `callboard verdict setup.4 skills return` to have the session use the
  skill and answer again.
- **[docs-scope]** The editor can converge and you can approve the PR body
  while this item is open.
  It names the role and path of a changed worktree that the task only reads.
  In **Workstreams**, press Enter on the workstream, then Enter on `setup.4`.
  If the item names `reviewer`, use the `editor` session pane. For `author`,
  use the `author` pane. Move to that pane with `h` or `l` and press `i`
  to type to the running session. Tell it to move
  the docs change to the task branch and restore the tracked worktree.
  The next submission clears the item if all tracked worktrees are clean
  and at their pinned revisions.

The `[converged]` item names the readers. Find the repository and branch
beside `setup.4` in `callboard status`. Review the edit on that branch
or in the PR-body dialog below. Could a first-time local installer
use the revised guide to connect on port 3000? Record your assessment
with `callboard docs helped setup.4 yes` (or `partly` or `no`).
Run `callboard ack setup.4` to clear the item. You can review the PR
body independently of both steps.

Open the docs author's PR-body question on `setup.4`, say `Q13`, in
**Attention** with `a`. If the advisor briefs you, its briefing appears
above the proposed body. Press `d` to inspect the change. To request a
revision, type what to change and choose **Send comment**. The author
revises the body and asks again. Choose
**Approve** to authorize Callboard to push the reviewed commit and open the PR
with that body. The
terminal equivalents are `callboard answer Q13 --comment "Describe the local install"`
and `callboard answer Q13 --approve`.

Once Callboard records the PR, the `W7` line shows its number.
Open the PR URL under `setup.4` in `callboard status` to review and
merge on GitHub.

[The writer](design-m1.md#the-writer-callboard66) explains what the writer
tracks for drift, how it decides, and when to use its retry and restart
commands.

### For the docs task's author or editor

If your launch prompt includes **Your lane**, use the readers and goals in
that prompt. The views below are unavailable inside the lane. As the author,
first read the brief under `Task:` in your launch prompt. For a writer-started
task, it gives the writer's account of the need. The editor's launch prompt
omits the `Task:` section. Either role can ask the developer for the original
request with
`callboard ask --task setup.4 "What request led to this edit?"`.
Callboard types the developer's answer into your session.

Outside a lane, start with your task ID. Callboard scopes these reads to
your task's workspace automatically:

```sh
callboard docs show setup.4             # task title, Readers and their goals
callboard writer status                 # look for "started setup.4"
callboard idea list --label docs --all  # each idea's source follows "from"
```

The line with `started setup.4` identifies the input. For this example,
`W7 your request` shows the developer's words, up to 70 characters.
Find the idea whose source names `W7`, then run `callboard idea show I9`
with its ID. Confirm that `tasks` includes `setup.4` and read the brief for
the writer's account of the need. If the request ends in `…` and the brief
leaves the need unclear, ask the developer for the rest.
An `idea I<n>` input gives you the idea
ID directly. For `drift in <repo>`, match the W number to the filed idea's
source as you would for a request.

While a writer-started task is open and its PR has yet to merge, its input
stays under `queue`. If your task is at that stage and no line names it,
it started independently of the writer. Look among the docs ideas marked
`in progress` for an open idea linked to your task. Use
`callboard idea show I9` with each candidate's ID and check for `setup.4`
under `tasks`. If you find no linked idea, the author can read the
brief under `Task:` in the launch prompt. As the editor, ask the developer
for the originating request with the `callboard ask` command above.

Check the edit against each goal under `Readers`. Here the reader needs to
connect on port 3000 on a first local install. If the writer asked a
question like `Q12`, the brief is where it passes on what it learned.
Your docs task cannot read that answer. If the brief leaves the audience
unclear, use `callboard ask --task setup.4 "Should the guide cover container installs too?"`.
The developer handles the `answer`, `verdict`, `docs helped`, and `ack`
commands described above.

## Automated coverage

Numbers in Demo refer to the demos above. Numbers in Walkthrough refer to steps in the [acceptance walkthrough](requirements-m1.md#acceptance-walkthrough). A dash means the test has no corresponding step in that column.

`limits` refers to the kickoff letter’s [Limits on acting for me](kickoff-m1.md#limits-on-acting-for-me). In Demo, `shadow` marks tests of the shadow mode that the [kickoff letter](kickoff-m1.md) requests under “Shadow first”. Before automatic delivery, Callboard predicts whose turn it is while the developer relays the exchange by hand. In Walkthrough, `rollout test` refers to the requirements’ [suggested rollout test](requirements-m1.md#reliability-of-the-local-observer).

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
| `template on two workspaces, reversed, partial second launch reuses its author` | 1 | 22 |
| `one role alone: an external author is never launched; the reviewer starts by itself` | 1 | — |
| `a handoff to an in-scope repo starts a new task; outside the scope it waits for approval` | — | — |
| `signature mismatch and missing verdict are held for the developer` | — | limits |
| [`a task without its own cap stops after review.max-rounds reviewer rounds, 10 by default; callboard cap overrides it`](../test/cli-restart.test.ts) — By default, nine reviewer rounds without convergence are below the cap. After the tenth, `callboard attention` shows `[hold-round-cap]`. Author replies between reviewer rounds do not count. The [default cap](design-m1.md#pauses-caps-and-signatures) rose from the kickoff letter’s five to 10 on 2026-12-01. | — | limits |
| `shadow mode predicts without delivering, and the review commands are gone` | shadow | rollout test |
| `a question names its own task: an asker from another task is rejected` | — | limits |
| `a submission after an author round reaches the reviewer with the submitted commit` | — | — |
| `a turn with no new round for longer than idle-after is listed under idle turns` | — | — |
| `in shadow mode, attention lists each due relay until it is relayed or the round is read` | shadow | rollout test |
| `a relay acknowledgement covers only the turn it names, even between watcher passes` | shadow | rollout test |
| `a converged round stamped with a newer submission than the one first handed asks for a catch-up` | — | limits |
| `a submission during a re-review does not hide the author round that started it` | — | limits |
| `a converged task shows [converged] until acked, and again after it reopens and converges` | 5 | — |
| `park asks each session for a handoff note, ends the sessions, and keeps the worktrees; attention shows one line; resume starts from the notes and the unfinished prompt` | 6 | — |
| `the advisor's question to a parked author, delivered before the park: the parked line names it, the developer may answer it, and the answer reaches the advisor while the task stays parked` | 6 | — |
| `the advisor's question to a parked author, asked after it, which waits for the resume: the parked line names it, the developer may answer it, and the answer reaches the advisor while the task stays parked` | 6 | — |
| `the repositories view shows your pull requests and those you review, in two sections, and asks GitHub for no others` | 6 | — |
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
| `test/e2e-advisor-standby.test.ts`, “standby is kept per workspace within its pool” | Low memory sheds standby sessions. The pool reports the block and refills after recovery and the pause. |
| `test/advisor.test.ts`, “a standby session is handed its case” | The briefing handoff includes changed notes when supplied and names the depth and docs options. |
| `test/e2e-advisor-pool.test.ts`, “your question about a briefing goes to the session that wrote it” | A question on an idea reaches another session and its answer is readable on the item. |
| `test/advisor-depth.test.ts`, “a briefing is stored with the depth”, “at close, the note for the docs” and “the evidence per workspace” | Submission records depth and docs disposition. Ordinary close proposes the note once. The briefings view reports depth and docs outcome. |
