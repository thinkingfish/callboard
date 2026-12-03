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

```sh
callboard client set iop   --claude ~/.claude --codex ~/.codex
# Stand-in client bound to a profile that does not exist (demo 1, last step).
callboard client set ghost --claude ~/.claude-ghost --codex ~/.codex
callboard config set launch-timeout 60
```

Keep `callboard watch` running in a spare terminal from demo 2 on, or run
`callboard tick` by hand between steps.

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
client profile, see Demo 1's launch preview. A row can say `running/idle`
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

When the reviewer signs `--verdict converged`, Callboard sends nothing
further:

```sh
callboard status      # "review converged at round N"; the initiative stays listed
callboard attention
```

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
