# M1 report

Status as of November 29, 2026. The shadow test on this repo has passed,
and you turned delivery on for the `callboard` initiative. `agrippa`
stays in shadow mode.

## What runs

- **Shadow prediction.** `callboard watch` reads every tracked thread with
  `--peek` and records a prediction whenever the answer to "whose turn is
  it" changes. `callboard shadow review` walks you through the unmarked
  predictions one at a time and asks `[y/n/s/q]` for each; in an agent
  session, `callboard shadow review --next` prints one prediction and the
  `callboard shadow mark` commands that answer it. A prediction is asked
  about only once the step after it has happened.
  `callboard shadow prompt` prints the text Callboard would send, for your
  manual relay.
- **Launch.** `callboard plan` previews the roles of a template and
  starts nothing. `callboard start` launches every planned role in tmux under the client's bound
  profiles. Startup is confirmed from each harness's own records, and
  `callboard retry` relaunches one failed role.
- **Delivery.** Off until you turn it on per initiative. Callboard then
  sends a handoff only to a verified, idle session with an empty input
  box. It holds for questions, missing verdicts, mismatched signatures,
  and the five-round cap, and it stops at a `--verdict converged` round.
- **Views.** `callboard status` covers every initiative and participant,
  and `callboard attention` gathers what needs you, including each prompt
  due for your relay in shadow mode, followed by turns that have been idle
  longer than `idle-after` minutes. A task that converged is listed last
  as a `[converged]` item (it was `[done]`, which overstated it: you
  still read, ack, open a PR, merge, and close), with who converged, the
  round count, and whether you had any input, until you run
  `callboard ack <task>`.
  `callboard config set notify-command '<command>'` pushes each new item
  once, across watcher restarts, without pushing the backlog.
  `callboard handoff show` prints the exact prompt sent.
- **Solo tasks.** `callboard plan <task> --template solo` plans one
  worker and no reviewer, for a chore with nothing to review, such as
  rebuilding and installing skills-mcp. It needs no bridge and creates no
  thread. The worker signals `callboard done --task <task> --note-file
  <report>`, or `callboard ask` first; attention then lists a
  `[finished]` item that summarizes the report, and `callboard report
  show <task>` prints it. `callboard template list` shows each template's
  roles. The briefing forbids pull requests, unapproved pushes and
  publishing, editing your other checkouts, and stopping processes the
  task did not start.
- **Close.** `callboard close <task>` (or `--abandon --reason` for a
  task that has neither converged nor finished) records the outcome, has each session Callboard
  launched exit through `/exit`, and removes the worktrees it created when
  they are clean and pushed or merged. External sessions are left alone.
  A closed task stops ticking until `callboard reopen`.

`npm run check` passes: typecheck plus 78 tests. The 39 end-to-end tests
drive the real CLI and tmux with a scripted stand-in harness.
[demo-m1.md](demo-m1.md) gives the reproduction commands and maps tests
to demos and walkthroughs.

## Shadow test

**Passed on this repo.** The bar was two complete exchanges, one with a
decision pause, with no prediction naming the wrong role or account and
no missed pause. You relayed every prompt by hand and marked every
prediction.

| Exchange | Repo and branch | Rounds | Predictions | Result |
| --- | --- | --- | --- | --- |
| 1, `callboard.1` | callboard, `m1-core` | 9: five reviewer rounds, four author rounds | 11, all right | Converged at round 9 on `87e8ba3` |
| 2, `callboard.2` | skills-mcp, `yao/review-verdict` (#96) | 1 reviewer round | 5, all right, 1 pause | Converged at round 1 on `fb4c578` |

- **Accounts.** Every prediction named `claude-author` under `~/.claude`
  or `codex-reviewer` under `~/.codex`, matching the sessions that acted.
- **Decision pause.** In exchange 2, I raised Q1 with `callboard ask`
  (format 3 as the bridge minimum or not). Callboard predicted "waiting on
  you" (P5) and held the task until `callboard answered Q1`.
- **What the review changed.** Codex's rounds in exchange 1 found
  nine defects across four reviewer rounds: a question routed across
  tasks and clients, two ways around the round cap, a held handoff never
  replaced by a newer submission, a test that ran the real Codex CLI,
  three ways a converged verdict could cover an unreviewed commit, and a
  relay acknowledgement applied to the wrong turn. All are fixed with
  regression tests that fail on the code before each fix.
- **What the test changed.** Running it added `callboard shadow review`,
  `[relay]` items in `attention`, and the idle-turns list, because the
  manual relay was easy to lose track of.
- **Exchange 2's launch.** Callboard launched the reviewer for exchange 2
  under `~/.codex` (L1), and its startup was confirmed from the Codex
  rollout. The authors in both exchanges were this session, recorded
  with `callboard assign`.

`callboard shadow report --client iop` prints the tally.

**Agrippa** is not registered yet: I need the branch and agent names from
you (see below). It stays in shadow mode either way.

## Paseo

Paseo 0.18.1 meets all four requirements for both harnesses, but only
through its SDK. It loses in-flight turns when its daemon restarts and has
no native-TUI attach. M1 is built on tmux. Paseo is now Apache-2.0, not
AGPL. Details: [adapter-evaluation.md](adapter-evaluation.md).

## Observed live and simulated

**Observed live with Claude Code 2.1.332 and Codex 0.164.0 under
`~/.claude` and `~/.codex`:**

- **Launch.** Callboard launched Claude and Codex, in both role
  assignments, and confirmed each from the harness's own transcript or
  rollout under the bound profile.
- **Profiles.** The default Claude profile must be selected by leaving
  `CLAUDE_CONFIG_DIR` unset.
- **Dialogs.**
  - Claude's trust dialogs (a never-trusted repo, and `--add-dir`) showed
    as unconfirmed launches, and Callboard did not answer them.
  - The Codex trust dialog is suppressed per launch by an inline-table
    override.
- **Codex title thread.** The hidden title thread was excluded from
  startup confirmation.
- **Probes.**
  - Probes reported idle when sessions were at an empty prompt.
  - Probes reported working while Claude, then Codex, ran a command.
  - Probes reported not idle when either input box held unsent text.
- **Delivery mechanism.** Before Callboard existed, I tested by hand that
  bracketed paste plus Enter submits a multi-line prompt to both TUIs.
  Each harness echoed the nonce back: Claude through `UserPromptSubmit`,
  Codex through notify `input-messages`.
- **Permission prompts.** Claude raised `PermissionRequest` and
  `Notification(permission_prompt)`. The Codex approval dialog appeared on
  screen and did not fire notify.
- **Launch rejection.** Codex exited with status 2 on an invalid CLI
  value, and `remain-on-exit` kept the message.
- **Shadow mode.** Sixteen predictions across two real exchanges, all
  marked right, including one decision pause.

**Simulated with the fake harness in tmux:** automatic handoffs end to
end, convergence stop, question pause and resume with an independent
task, reviewer launch failure and single-role retry, lost startup
acknowledgment, interrupted launch and interrupted send, ambiguous
evidence, the partial second pair, the missing-profile client, and the
second customer and personal account in walkthroughs 8 and 22. There is
one real customer and no personal account, so those contexts use fake
profiles.

**Automatic delivery, observed live on November 29.** You turned delivery
on for the `callboard` initiative, and Callboard ran task `callboard.3`
(the typed-prompt hold) with a Claude author and a Codex reviewer it
launched under `~/.claude` and `~/.codex`. Nobody relayed a prompt:

| Handoff | To | Sent after the triggering event | Result |
| --- | --- | --- | --- |
| H1 first review | codex-reviewer | 2.5 s after `callboard submit` | Round 1, findings |
| H2 findings | claude-author | 1.3 s after round 1 | Round 2 at `4f773f1` |
| H3 re-review | codex-reviewer | 1.3 s after round 2 | Round 3, converged on `4f773f1` |

Each prompt's nonce appeared in the recipient's transcript or rollout.
The review found a real defect (a typed prompt hidden in a Codex
notification that also carried a launch nonce), fixed in round 2. The
branch is merged into `m1-core`.

**Closing, observed live on November 29.** With your approval I closed
`callboard.3` and `callboard.2`, both converged, using this branch's code
against the live state. Times run from the paste of `/exit`, so they
include the 0.4 s pause before Enter that delivery also uses.

| Task | Session | Harness | Exit path | Time to exit | Worktree |
| --- | --- | --- | --- | --- | --- |
| callboard.3 | author L2 | Claude Code 2.1.332 | pane dead, exit status 0 | 1.1 s | removed: clean, `4f773f1` merged into `m1-core` |
| callboard.3 | reviewer L3 | Codex 0.172.0 | pane dead, exit status 0 | 1.1 s | removed: clean, `4f773f1` merged into `m1-core` |
| callboard.2 | reviewer L1 | Codex 0.172.0 | pane dead, exit status 0 | 0.9 s | removed: clean, `fb4c578` in `origin/yao/review-verdict` |

- `callboard.2`'s author is external. The close named it as yours to
  close and left its session and the worktree
  `skills-mcp/.callboard-worktrees/yao-review-verdict-author` alone.
- No session reported a hook event for `/exit`: Claude raises no
  `UserPromptSubmit` for it, and Codex no notify. So the watcher still
  running the old code set no typed-prompt hold.
- None of the three exited through `SessionEnd`. L2 was launched before
  Claude launches carried that hook, and Codex runs hooks only once
  trusted (see design-m1.md). In a separate throwaway Claude 2.1.332
  session I checked that a pasted `/exit` fires a `SessionEnd` hook given
  through `--settings`, then exits 0 about a second later.
- The branches `typed-prompt-hold` and `yao/review-verdict` remain.
- The grace timeout, `--force`, and every refusal ran only with the fake
  harness.

## Choices to know about

See [design-m1.md](design-m1.md). The ones that bear on your limits:

1. **Bridge format 3** adds `--verdict` (approved). A round without a
   verdict is held for `callboard verdict`.
2. **Codex trust.** Codex launches carry a per-launch trust override for
   the repo root, shown in the preview. Claude has no equivalent flag, so
   its trust dialog is yours to answer.
3. **External sessions.** Sessions recorded with `callboard assign`, for
   shadow mode, are never delivered to.
4. **Restarts.** Callboard never relaunches or resends on its own. An
   unresolved launch or delivery waits in `attention` for you.

## Decisions for you

Settled:

- The format 3 bridge merged upstream as iopsystems/skills-mcp#96, with
  format 3 as the minimum (Q1 of exchange 2). Agrippa's clone is on
  format 3. The installed `skills-mcp` binaries predate the merge, so until
  you rebuild them, ask reviewers for `--verdict` in the prompts you relay
  to Agrippa.
- The `callboard` initiative's scope is github.com/thinkingfish,
  github.com/iopsystems, and github.com/pelikan-io.

Open: **Agrippa registration.** Give me the Agrippa branch and the `--as`
names its agents use, or run the commands below yourself. I have not read
Agrippa's threads.

```sh
callboard initiative add agrippa --client agrippa --name "Agrippa" --goal "<goal>" --repo ~/workspace/agrippa/agrippa-core
callboard task add agrippa --repo ~/workspace/agrippa/agrippa-core --branch <branch>
callboard assign agrippa.1 --role author   --agent <author name>   --harness claude --profile ~/.claude-agrippa
callboard assign agrippa.1 --role reviewer --agent <reviewer name> --harness codex  --profile ~/.codex-agrippa
```

## Side effects outside this repo

- `~/.claude/.claude.json`: onboarding state created by my first launch
  experiment, when I set `CLAUDE_CONFIG_DIR=~/.claude`. The auto-mode
  classifier blocked me from deleting it. It is unused while the variable
  is unset.
- `~/.codex/config.toml`: a trust entry for the Paseo scratch repo, and
  `~/.codex/archived_sessions/`, both from the Paseo evaluation.
- `.callboard-worktrees/live-sandbox/` in this clone: a throwaway repo
  from the live launch check, ignored by git.
- `~/.local/share/callboard/`: Callboard's state. It holds the `iop` and
  `agrippa` client bindings and the shadow initiative for this repo.
- tmux session `callboard-watch` runs `callboard watch` for the shadow
  test. It still runs the code from before `close`, so it does not yet
  skip closed tasks. They are converged, so it has nothing to send them.
  Restart it after this branch merges.
- The live database gained the close columns the first time this branch's
  code opened it. `callboard.2` and `callboard.3` are closed, their three
  launched sessions ended, and their three worktrees removed, as listed
  above.
