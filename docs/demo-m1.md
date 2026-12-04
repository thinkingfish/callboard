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
  live sessions do, but no model answers. The [Automated coverage](#automated-coverage) table maps tests to demos.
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

Use an existing client with an active initiative and repository. Replace
`C` with your client and the example IDs with the ones you receive. The
writer uses Codex by default. To use Claude, run
`callboard pref set --client C writer.harness claude`. If the client has
no profile for the selected harness, `callboard writer status
--client C` says `cannot start` and why, whether the writer is on or off.
For a missing Codex profile, run `callboard client set C --codex DIR`
with the account's `CODEX_HOME` directory (default `~/.codex`).
For Claude's default profile, run `callboard client set C --claude ~/.claude`.
Callboard leaves `CLAUDE_CONFIG_DIR` unset for that profile. For a custom
Claude profile, pass its `CLAUDE_CONFIG_DIR` directory to `--claude`.
See [Profiles](design-m1.md#profiles). Keep `callboard watch` running.
For the console, open the URL printed by `callboard console --client C`.

**File the request.** In this fictional example, a service changed its
default port in `src/defaults.ts` from 8080 to 3000. The *Local setup*
guide gives the port but mentions neither the path nor the name
`defaults.ts`. The writer's citation-based drift check can therefore miss
the guide when that file changes. You can ask directly without tracking
the repository for drift. The writer locates the guide in the client's
repositories and selects its repository for the edit.

```sh
callboard pref set --client C writer on
callboard writer ask --client C "Local setup says 8080. New installers need the default port, 3000."
```

Save the returned request number, say `W7`. In **Ideas**, find **writer · C**
below the ideas. Match `W7 your request` and the request text. While queued,
it says `waiting`. When the writer takes it, it says `the writer is on it`. This pane
and `callboard writer status --client C` show the queue and recent decisions
even after the writer session ends. Longer request text is shortened to
70 characters, including the ellipsis.

*Diagram of the possible paths for request W7.*

```text
W7 your request (callboard writer ask)
 ├─ If the writer asks → Q12 on writer-C → answer before it decides
 ├─ Guide already current → W7 closed with reason
 └─ Guide needs an edit → I9 docs idea → setup.4 docs task
                                         └─ Q13 on setup.4 → PR
```

The writer can ask for clarification before
closing W7 or filing I9. On the edit path, the docs task carries the change
through editorial review and asks for approval to open the PR.

**Answer if asked.** In **Attention** (or `callboard attention`), look for a
question on `writer-C`, listed as a decision. Suppose `Q12` asks whether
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
limits allow it. Memory pressure or the client's session limit can also
delay launch. If the task is held or queued, its stage gives the unhold
or plan command. If it waits on another task, the stage names that task.
If a missing profile prevents the author or editor from launching, open
the `[profile]` item in **Attention**. It shows how to bind the client's
profile with `callboard client set`, then plan and start the task.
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
  It names the role and path of a changed worktree
  that the task only reads. In **Workstreams**, press Enter on the
  workstream, then Enter on `setup.4`. Move to that role's running session
  with `h` or `l` and press `i` to type to it. Tell it to move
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
**Approve** to authorize the author to open the PR with that body. The
terminal equivalents are `callboard answer Q13 --comment "Describe the local install"`
and `callboard answer Q13 --approve`.

Once the author records the PR, the `W7` line shows its number.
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
your task's client automatically:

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
