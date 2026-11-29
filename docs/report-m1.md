# M1 report

Status as of November 28, 2026. The shadow test is in progress, so this
report is not final.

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
- **Launch.** `callboard plan` previews a pair and starts nothing.
  `callboard start` launches both roles in tmux under the client's bound
  profiles. Startup is confirmed from each harness's own records, and
  `callboard retry` relaunches one failed role.
- **Delivery.** Off until you turn it on per initiative. Callboard then
  sends a handoff only to a verified, idle session with an empty input
  box. It holds for questions, missing verdicts, mismatched signatures,
  and the five-round cap, and it stops at a `--verdict converged` round.
- **Views.** `callboard status` covers every initiative and participant,
  and `callboard attention` gathers what needs you, including each prompt
  due for your relay in shadow mode, followed by turns that have been idle
  longer than `idle-after` minutes.
  `callboard handoff show` prints the exact prompt sent.

`npm run check` passes: typecheck plus 44 tests. The 21 end-to-end tests
drive the real CLI and tmux with a scripted stand-in harness.
[demo-m1.md](demo-m1.md) gives the reproduction commands and maps tests
to demos and walkthroughs.

## Shadow test

**In progress.** The bar is two complete exchanges, one with a decision
pause, with no prediction naming the wrong role or account and no missed
pause.

| Exchange | Repo | Branch | Status |
| --- | --- | --- | --- |
| 1 | callboard (company profiles) | `m1-core` | Submitted at `e4bb96c`; Codex's round 1 had five findings, all fixed in my round 2. Next: your relay back to Codex. |
| 2 | skills-mcp (company profiles) | `yao/review-verdict` (#96) | Decision pause Q1 raised, then settled when you merged #96. Submitted `fb4c578` for a post-merge review; P7 predicts `codex-reviewer` under `~/.codex`. Findings go to a follow-up PR. |
| Agrippa | agrippa-core (Agrippa profiles) | — | Not registered: I need the branch and agent names from you (see below). |

`callboard shadow report --client iop` prints the current tally for this
repo's exchanges; leave out `--client` to include every client.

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
- **Shadow mode.** Shadow predictions on this repo's real exchange (P1,
  P2).

**Simulated with the fake harness in tmux:** automatic handoffs end to
end, convergence stop, question pause and resume with an independent
task, reviewer launch failure and single-role retry, lost startup
acknowledgment, interrupted launch and interrupted send, ambiguous
evidence, the partial second pair, the missing-profile client, and the
second customer and personal account in walkthroughs 8 and 22. There is
one real customer and no personal account, so those contexts use fake
profiles.

**Not yet observed:** Callboard's automatic delivery to a live Claude or
Codex session. The mechanism was observed live, but delivery is off until
you turn it on. demo-m1.md has the live steps.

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
  test.
