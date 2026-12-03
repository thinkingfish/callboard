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

## Follow a docs request

Start with an existing client, an active initiative, and its repository.
Keep `callboard watch` running. To follow along in the web console, run
`callboard console --client C` and open the URL it prints. Replace `C` with
your client and use the IDs Callboard gives you throughout.

**File the request.** In this fictional example, a service changed its
default port from 8080 to 3000. The *Local setup* guide describes the
port without naming either `src/defaults.ts` or `defaults.ts`. A change
to that file alone can escape the writer's drift check, which looks for
file names in docs. Ask directly about the guide:

```sh
callboard pref set --client C writer on
callboard writer ask --client C "Local setup still says port 8080. New installers need the current default, 3000, to connect."
```

Save the returned request number, say `W7`. In **Ideas**, below the ideas,
find **writer · C**. Its queue and recent decisions show `W7 your request`
and the beginning of your text. You can return to that record after the
writer session ends with `callboard writer status --client C`.

**Answer if asked.** In **Attention** (or `callboard attention`), look for a
decision on `writer-C`. Suppose `Q12` asks whether the port example serves
local installers or container users. Answer the question by its Q number:

```sh
callboard answer Q12 "Local installers connecting to the service for the first time."
```

**If the guide is current**, the writer can close the request. In
`callboard writer status --client C`, look under `decided` for `W7` and
its reason, for example, `closed: Local setup already tells local installers
to connect on port 3000.` The request ends there.

**If the guide needs an edit**, the writer files an open idea labeled
`docs` and creates the docs task from it in the same transaction. Find
`W7` in writer status and read the task ID after `started`, say `setup.4`.
In **Ideas**, match the idea's source to your request, for example,
`filed by codex-writer (writer, from W7: your request)`. Use that idea's
ID, here `I9`, to recover the need:

```sh
callboard idea show I9       # source, brief explaining the need, and linked task setup.4
callboard docs show setup.4  # Readers lists who the edit must help and what they need to do
```

The docs author and editor can now check the edit against the task's
reader goal: can a first-time local installer use the revised guide to
connect on port 3000?

**Follow the task to its PR.** On the `W7` line, the stage after
`started setup.4` can say `waiting to start` if available memory is below
the launch threshold. Once enough memory is free, the watcher starts
waiting launches oldest first. The stage changes to `running` as the
author and editor work on the task.

After editorial review converges, look in **Attention** for the docs
author's PR-body question on `setup.4`, say `Q13`. Select it and press
`a` to read the proposed body. Press `d` to inspect the change. Choose
**Send comment** to ask for a revision or **Approve** to authorize the
author to open the PR with that body. Once the author records the PR,
writer status shows its number on the `W7` line. Find the PR URL under
`setup.4` in `callboard status` and open it to review and merge on GitHub.

See [The writer](design-m1.md#the-writer-callboard66) for the full list of
states and commands.
