# Reproducing the M1 demo

Use [Install](guide/install.md) for the local tools and review bridge, and [Accounts, step 1](guide/accounts.md#steps) for the harness logins. Wait to run `callboard workspace set` until you have exported `CALLBOARD_HOME` in [One-time setup](#one-time-setup).

There are two ways to run each demo:

- **Automated, fake harness.** `npm test` runs each demo against a scripted
  stand-in TUI (`test/fake-agent.ts`) in real tmux sessions. It exercises
  launches, hook events, delivery, interruptions, and the thread exactly as
  live sessions do, but no model answers. The table at the end maps tests
  to demos.
- **Live.** The steps below use real Claude Code and Codex sessions under
  your workspace profiles. Demo 1 creates the initiative with `--delivery off`
  because new initiatives receive automatic delivery by default. You turn delivery
  on in Demo 2, answer the decision in Demo 3, and give the advisor a correction
  in Demo 5.

Run the live demo on branches of this repository, where the briefs live under `docs/demo/`. Claude Code asks you to trust
a worktree of a repo it has never trusted, and Callboard will not answer
that dialog. Answer any trust dialog in the session after inspecting the path.

## One-time setup

Use a dedicated `CALLBOARD_HOME` for the live advisor walkthrough. Demo 5
changes the demo workspace's lane and advisor preferences and writes notes
that future advisors for that workspace will receive. Before configuring
workspaces, run `export CALLBOARD_HOME="$HOME/.local/share/callboard-demo"`
in the developer's shell and in the terminal that will run the watcher.

```sh
callboard workspace set orchard   --claude ~/.claude --codex ~/.codex
# Stand-in workspace bound to a profile that does not exist (demo 1, last step).
callboard workspace set ghost --claude ~/.claude-ghost --codex ~/.codex
callboard config set launch-timeout 60
```

Keep `callboard watch` running in a spare terminal from demo 2 on, or run
`callboard tick` by hand between steps.

For Demo 5, configure the demo's `orchard` workspace from the developer's shell.
A workspace lane isolates each launch and keeps zero standby sessions. This
walkthrough needs a standby, so the first command turns lanes off. Leave
enough free memory for the pool’s sessions and for the memory-maker, which runs alongside it and
does not count toward `advisor.max-sessions`. For both fresh pairs use `every` here. It costs extra reads compared with the normal selective `on`. With `on` check the routing reason in `callboard advisor briefings --workspace orchard` before waiting. Ask for a skipped read with `callboard briefing ask demo-a.1` or `callboard briefing ask demo-a.2`.

```sh
callboard pref set --workspace orchard lanes.enabled off
callboard pref set --workspace orchard advisor every
callboard pref set --workspace orchard advisor.max-sessions 3
callboard pref set --workspace orchard advisor.standby 1
```

## Demo 1: preview, Start, reversed roles, missing profile

```sh
callboard initiative add demo-a --workspace orchard --name "Demo A" \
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
callboard initiative add demo-b --workspace orchard --name "Demo B" --goal "Same pair, reversed" --repo .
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

Use [Find the participant who can act](guide/attention.md) to match the next turn to a session, including two sessions that share a display name.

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

Use the built-in pair in a workspace without [lanes](guide/lanes.md).
The invalid sandbox mode below should make Codex exit at launch.
In a lane, Callboard overrides that mode.

```sh
callboard initiative add demo-d --workspace orchard --name "Demo D" --goal "Launch failure" --repo .
callboard task add demo-d --repo . --branch demo/d --brief-file docs/demo/brief-a.md
callboard plan demo-d.1 --reviewer-permission bogus
callboard start demo-d.1
callboard status demo-d.1
```

Give the watcher time to see the exit. If the reviewer still shows
`launching`, check status after another pass (run `callboard tick` if
you’re stepping through by hand). Look for `failed` on the reviewer’s
line, the error about `bogus`, and
`starts again by itself at … (try 2 of 4), or now with: callboard retry demo-d.1.reviewer`.
A quiet Attention is expected. The reviewer failed before taking a prompt,
so Callboard has scheduled another try. In `callboard log demo-d.1`, look
for `launch-failed` with the error, then `launch-again` with the next try.

Check that the author is running and note its launch number, such as `L4`. During the
pause, clear the bad setting and retry only the reviewer.

```sh
callboard plan demo-d.1 --role reviewer --reviewer-permission ''
callboard retry demo-d.1.reviewer
callboard status demo-d.1
```

Check status again as the watcher runs. Look for `running` and a new
`confirmed` launch for the reviewer. The author should still have the
same launch number. If the reviewer has to wait for resources, follow
[Waiting, step 4](guide/waiting.md#steps).

The [automated test](../test/e2e-launch.test.ts#L54) simulates an
unavailable model. It removes that failure before retrying and checks
that the author launched only once. It doesn’t exercise Codex’s sandbox
setting.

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
For demo-a.1, after implementation convergence and any CI hold the watcher can queue a briefing alongside the request for PR text. Either can finish first. Keep the task open through Demo 5. Save any text you need before close, since retention depends on what you’ve read.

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
callboard advisor status --workspace orchard
```

**If the first briefing doesn’t arrive**, check `callboard status demo-a.1` for a review or CI hold. After convergence and CI, read the state in `callboard briefing show demo-a.1`. For a skipped or failed read, run `callboard briefing ask demo-a.1`.

**If either briefing stalls**, use the **attach** command in advisor status for the assigned session. Check for a permission prompt or a refused submission. If no session starts or the advisor is stuck, follow [Advisor startup](guide/advisor.md#advisor-startup). Restarting ends the whole pool, including your standby.

### Give one advisor the correction

**Developer’s shell** — check `callboard advisor status --workspace orchard`.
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
codex-advisor (advisor-orchard.advisor): L21 confirmed, …; serving the briefing on demo-a.1; …
codex-advisor-2 (advisor-orchard-2.advisor): L22 confirmed, …; on standby: its notes loaded, no case; …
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
callboard release advisor-orchard.advisor
```

### Trace the proposal into shared memory

**Developer's shell** — return to your own terminal for both inspections.
Match the proposal by its quote and advisor, then follow its P number.
The first excerpt is from status, the second from the memory log.
A fast watcher and memory-maker may already have
passed the waiting stage by the time you look.

```sh
callboard advisor status --workspace orchard
callboard advisor memory --workspace orchard --log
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

N4 belongs to the notes shared by all of orchard's advisors. In the log,
`(demo-a.1)` identifies the task the proposal came from. The words
`writing briefing B1` identify the briefing L21 held when it proposed. For an advisor serving that
briefing through a consult, the log says `the briefing on demo-a.1`.

### If something goes wrong

**Developer’s shell** — match the line in `callboard advisor status --workspace orchard`
or `callboard advisor memory --workspace orchard --log`. When a row says *start again*,
return to **Give one advisor the correction**. Record the serving advisor and
standby, then give a fresh correction, such as “I also know how jitter works.
Explain which errors are retried.” If P7 is still queued, leave it with the maker. The maker settles P7
before or alongside the new proposal. For the fresh trace, follow the new
P number to the N number cited by its change.

| What you see | What it means | What to do |
| --- | --- | --- |
| P7 under `Declined proposals`, with a `declined:` reason | The maker declined P7. That decision is final. | Read the reason, then start again. |
| Maker line ends with `settling 1 proposal; attach: …` | P7 still awaits settlement. | Wait. The next row’s added text is the signal to act. |
| Maker says `it ended its turn without settling it` and P7 is under `proposals waiting (1)` | The maker stopped with P7 pending. The next proposal can bring P7 back to the maker. | For this walkthrough, run the displayed `callboard advisor restart --workspace orchard`. It ends all orchard advisor sessions, including L21, L22 and the maker. Only briefings still being written restart. B1 was already written, so no advisor now serves demo-a.1. P7 stays queued for the next maker. L22 is gone, so start again. |
| `codex-advisor-2: no session (last: L22 ended, on standby; ended to free memory (…))` | The watcher shed L22. L21 still serves demo-a.1. | Once memory recovers and a replacement standby is confirmed, start again. |
| Pool says `standby refills on the next pass` or `(now: another launch is starting)` | The watcher is preparing to refill standby. | Wait for a confirmed standby. |
| Pool says `standby refills when it may (now: memory is below resources.min-available)` | Memory is too low for standby. | Free memory and leave the watcher running. Once a standby is confirmed, continue where you were. If L22 was shed, follow the shed row. Check the memory log separately for P7. |
| Pool says `standby was ended to free memory …` | Memory has recovered, but the watcher waits ten minutes after shedding before it refills standby. | Wait for the watcher to refill standby after the pause. Then check L22’s status against the shed row. |
| Maker says `its launch waits for memory` | The maker needs memory to start. | Free memory or wait for it to recover. The watcher retries. |
| `memory-maker: starts on the next pass` | The maker is due to start. | Let the watcher run or run `callboard tick`. |
| `memory-maker:` followed by a launch problem | The maker shares the [advisor’s retry schedule](guide/advisor.md#advisor-startup). | Check status for the next try after 5 minutes, then 30 minutes, then 2 hours. After four failures in a row, fix the cause and run `callboard advisor restart --workspace orchard`. This ends all orchard advisor sessions. |
| `1 proposal waits` | The displayed reason tells you what holds it. | Follow [Advisor step 5](guide/advisor.md#steps). Check uncertain handoffs before restarting or sending anything again. |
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
`advisor-orchard-2.advisor`. Its task ID is that name without `.advisor`.
Match the later refilled standby by its own launch in place of L24.

The advisor serving demo-a.1 keeps serving it after release, whether that is
L21 or its replacement after a restart. A question goes to the advisor
serving its item, then to a standby if the item has no advisor. Once N4 appears under
`Changes` in the memory log, create a fresh idea so L22 takes the question. **Developer's shell** — use the idea
ID printed by the first command in the remaining commands.

```sh
callboard idea add "Explain retry accounting with an example" --workspace orchard
callboard advisor consult idea:I8 "What did I ask you to emphasize when explaining retries?"
callboard advisor status --workspace orchard
callboard advisor consults idea:I8
```

After assignment, look for `advisor-orchard-2.advisor`, **L22**, now
`serving idea:I8`. Read the answer with `consults` once it arrives and
compare it with N4. To inspect what L22 received, use
`callboard handoff list advisor-orchard-2` in the developer's shell. The task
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
standby's participant and launch, here `advisor-orchard-3.advisor`, L24.
This standby started after P7 was applied, so its initial notes include N4.
Start the independent pair you reserved in Demo 3 (or use a new pair with
no advisor serving its task).

```sh
callboard advisor status --workspace orchard
callboard plan demo-a.2 && callboard start demo-a.2
```

If review stops advancing, check **Next** in `callboard status demo-a.2` and resolve any hold in `callboard attention`. If the reviewer has findings, [follow the next round](guide/review.md). The advisor waits for implementation review to converge. For other causes, see [Waiting](guide/waiting.md).

After convergence and any CI wait, compare advisor status with `callboard status demo-a.2`. Look for the author’s draft request while the advisor reads. L24 is one possible assignment. Follow the launch that actually takes the case.

```text
codex-advisor-3 (advisor-orchard-3.advisor): L24 confirmed, …; on standby: its notes loaded, no case; …
codex-advisor-3 (advisor-orchard-3.advisor): L24 confirmed, …; serving the briefing on demo-a.2; …
```

**Assigned advisor** — follow your case prompt. N4 lets you skip backoff basics. Write only what the developer needs beyond the PR and review. Use `## Where I disagree` or `## The bigger picture` or both, once each as warranted, with no preamble or placeholders. Under `## Where I disagree`, write one list item per point, starting each with a dash and a space. Stay within 250 words including headings. Use PR-safe wording. For example, if the two examples share a budget, write this to the briefing path.

```md
## The bigger picture

Both examples draw on the same retry budget.
```

Substitute the path from the handoff for PATH.

```sh
callboard briefing submit --task demo-a.2 --file PATH
```

If neither section is warranted, use `callboard briefing submit --task demo-a.2 --nothing` instead, without a file. Fix a direct refusal in your session. For a queued refusal check [Other alerts](guide/attention.md#other-alerts).

**Decide separately whether the docs need work.** Only for a gap, after submission write a brief at the handoff’s docs path, starting with `# ` and a title followed by the requested sections. From the writing session run `callboard briefing docs --task demo-a.2 --file PATH` with that second path. Skip this command entirely if there’s no gap.

**Developer’s shell** — after watcher processing run `callboard advisor briefings --workspace orchard`. Compare these alternative examples (selected columns). Even `--nothing` counts as written. **Says** can also be `disagrees` or `both`.

| Task | Round | Words | Says | For the docs |
| --- | --- | --- | --- | --- |
| demo-a.2 | 2 | 11 | bigger picture | at close |
| demo-a.2 | 2 | 0 | nothing | - |

Read `callboard briefing show demo-a.2` for the docs title when supplied and the [author’s responses](guide/advisor.md#what-the-question-waits-for) to any points. Follow **[converged]** through fixes and approval. Demo 6 explains what approval does to the PR on GitHub. For the first row, once work is finished, run `callboard close demo-a.2` and repeat the briefings command.
Where it said `at close`, you now see a proposed idea's ID. Use that ID
in `callboard idea show I9` to see the proposal labeled `docs`.
Abandoning a task drops its docs note.



## Demo 6: park the retry-policy task during PR review

Return to the first task from Demo 5, `demo-a.1`. Keep it open.
In the developer’s shell, run `callboard attention`. If **[converged]**
still shows a wait, follow its instructions. Find the PR-body question
for **demo-a.1**. Compare the title and the file named after
**The body to approve** with the diff. Callboard publishes with the GitHub
login of the shell running `callboard watch`. Run `gh auth status` in a
shell with that same environment.

By default, the first approval opens the PR ready for review or replaces
a draft’s placeholder text and marks it ready for review. To open or keep
a draft, add `--draft` to the command below. See
[Publication, step 1](guide/publication.md#steps) for other cases.

To publish the text, run `callboard answer Q2 --approve`, replacing Q2
with that question’s number. Check the title and body on GitHub.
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
callboard pref set --workspace orchard advisor off
```

```sh
callboard launch abandon L<id>     # for each live launch; stops its tmux session
git worktree list                  # remove .callboard-worktrees/* entries when done
```

Stop the demo watcher. Once you have finished with the demo's notes and
briefings, you can remove the dedicated demo home.

## Follow a docs request

The independent port-correction walkthrough is now in [Follow a docs request from writer to editor](guide/writer.md).

## Automated coverage

Numbers in Demo refer to the demos above. Numbers in Walkthrough refer to steps in the [acceptance walkthrough](requirements-m1.md#acceptance-walkthrough). A dash means the test has no corresponding step in that column.

`limits` refers to the kickoff letter’s [Limits on acting for me](kickoff-m1.md#limits-on-acting-for-me). In Demo, `shadow` marks tests of the shadow mode that the [kickoff letter](kickoff-m1.md) requests under “Shadow first”. Before automatic delivery, Callboard predicts whose turn it is while the developer relays the exchange by hand. In Walkthrough, `rollout test` refers to the requirements’ [suggested rollout test](requirements-m1.md#reliability-of-the-local-observer).

| Test (`npm test`) | Demo | Walkthrough |
| --- | --- | --- |
| `preview starts nothing, roles can be reversed, a missing profile blocks without fallback` | 1 | 1, 15 |
| `exchange runs to convergence without a relay, forwarding only explicit context` | 2, 5 | 2, 5, 20 |
| `a question pauses only its task; the answer resumes the pending exchange` | 3 | 3 |
| `a reviewer that failed to start is said to start again by itself while the author works; retry fills only the reviewer` | 4 | 23 |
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
| `test/advisor.test.ts`, “a standby session is handed its case” | The prompt supplies changed notes without repeating the role. |
| `test/e2e-advisor-pool.test.ts`, “your question about a briefing goes to the session that wrote it” | A question on an idea reaches another session and its answer is readable on the item. |
| `test/advisor-depth.test.ts`, “a briefing is stored with what it says”, “the note for the docs comes after the briefing”, “at close, the note for the docs” and “the evidence per workspace” | Content, words and the separate docs proposal can be traced through close. |

Operator decisions · [callboard@fe26427:src/core/advisor.ts:160](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/core/advisor.ts#L160) · [callboard@fe26427:src/core/advisor.ts:258](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/core/advisor.ts#L258) · [callboard@fe26427:src/advisor.ts:1829](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/advisor.ts#L1829) · [callboard@fe26427:src/advisor.ts:2869](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/advisor.ts#L2869) · [callboard@fe26427:src/advisor.ts:2620](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/advisor.ts#L2620) · [callboard@fe26427:src/route.ts:44](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/route.ts#L44) · [callboard@fe26427:src/engine.ts:72](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/engine.ts#L72) · [callboard@fe26427:test/advisor-depth.test.ts:11](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/test/advisor-depth.test.ts#L11)

[callboard@fe26427:src/core/advisor.ts:182](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/core/advisor.ts#L182)
