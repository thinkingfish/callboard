# Runtime adapter evaluation

Evaluated November 28, 2026 on this machine with Claude Code 2.1.332 and
codex-cli 0.164.0, under the company profiles `~/.claude` and `~/.codex`
only.

**Decision for M1: tmux.** Paseo can meet the four requirements for both
harnesses, but only through its SDK or WebSocket protocol, not its CLI. The
letter asks me to check with you before importing the SDK. Paseo also loses
in-flight turns when its daemon restarts and offers no attach to the native
TUI. Callboard keeps workflow state independent of the adapter (see
`src/adapters/types.ts`), so switching later is local to `src/adapters/`.

## Paseo

Tested `@getpaseo/cli` 0.18.1 with `@getpaseo/server`, `client`,
`protocol`, `relay`, and `plugin` at 0.18.1. It was installed into a
scratch directory, never globally, with the daemon's home also in scratch.
A subagent ran the evaluation and reported these results; I did not repeat
them myself.

**License.** The letter says AGPL-3.0. Version 0.18.1 declares Apache-2.0
in every package and in the repo's LICENSE file. The LICENSE history
shows MIT on 2026-02-05, AGPLv3 from 2026-02-25, and Apache-2.0 since
2026-08-27 (commit "Update project licensing (#3944)"). Older releases
were AGPL. No Paseo code was copied into Callboard.

| Requirement | Claude Code | Codex |
| --- | --- | --- |
| Session identity survives restarts | Pass | Pass |
| Launch under a named profile, confirmed by the harness | Pass (missing profile fails at the first turn, not at launch) | Pass |
| Delivery result that prevents double sends | Pass through the SDK; partial through the CLI | Pass through the SDK; partial through the CLI |
| Idle, working, or waiting on a permission | Pass | Pass |

- **Identity.** Agent IDs stayed stable across `paseo daemon stop` /
  `start` and across worker restarts. The agent record stores the
  harness's own session or thread ID, and resuming reattached to the same
  conversation. The CLI's `ls` and `inspect` do not show the harness ID;
  only the SDK and the record file do.
- **Profile.** `paseo run --env CLAUDE_CONFIG_DIR=…` or
  `--env CODEX_HOME=…` is stored per agent and reapplied on resume. Claude
  wrote its transcript under the given directory, which confirms it.
  Neither harness fell back to the default account when the profile was
  missing:
  - Codex refused to create the agent: `CODEX_HOME points to "<dir>", but
    that path does not exist`.
  - Claude created an empty directory there and failed at the first turn
    with "Not logged in". The CLI still exited 0, so scripts must parse its
    JSON.
- **Delivery.** The SDK's `send(text, { messageId })` keeps receipts on
  disk. Re-sending the same ID was a no-op before and after a daemon
  restart. The same ID with different text is rejected. `paseo send` on
  the CLI generates a fresh ID each time, so a CLI retry delivers twice.
- **State.** `paseo wait` and the SDK report idle, running, and
  permission. A pending permission shows in `PendingPermissions`; `status`
  alone stays `running`.

**Gaps**

1. A daemon restart kills every harness process. In-flight turns and
   pending permissions are lost. With tmux, harnesses keep running when
   Callboard restarts.
2. There is no attach to the native TUI. A person answers with
   `paseo send` and `paseo permit`, or through Paseo's web or desktop UI.
   `paseo attach` only streams output.
3. Idempotent delivery exists only in the SDK, which needs your approval
   to import.
4. A message from a person interrupts a busy agent by default.
5. On first start the daemon downloads a ~631 MB speech model.

**Side effects to clean up.** These are under your company profiles.

- Codex added `[projects."…/scratchpad/paseo-eval/repo"] trust_level =
  "trusted"` to `~/.codex/config.toml`.
- Archiving the test agents moved two rollouts into
  `~/.codex/archived_sessions/`.

## tmux (chosen)

Observed live with both harnesses, launched by Callboard into tmux:

| Requirement | Claude Code 2.1.332 | Codex 0.164.0 |
| --- | --- | --- |
| Session identity | Callboard assigns `--session-id <uuid>`. The `SessionStart` hook reports it with the transcript path. The tmux session carries `@callboard_launch`, and its creation stamp detects a reused name. | Notify `agent-turn-complete` reports the thread ID. The rollout `<CODEX_HOME>/sessions/…/rollout-…-<thread>.jsonl` holds the briefing's launch nonce. |
| Profile confirmed by the harness | The transcript path from the hook must lie under the bound profile. | The rollout for the reported thread must exist under the bound `CODEX_HOME`. |
| Delivery result | `tmux paste-buffer -p` (bracketed paste), then Enter. `UserPromptSubmit` echoes the prompt, and each prompt carries `[callboard handoff H<n>]`. | Same paste path. The notify `input-messages` echo the prompt with its nonce. |
| Idle, working, or permission | Hooks: `Stop` means idle, `UserPromptSubmit`/`PreToolUse` mean working, `PermissionRequest` and `Notification(permission_prompt)` mean permission. Screen checks catch "esc to interrupt", numbered dialogs, and unsent text in the input box. | Notify reports turn completion. The approval dialog did not fire notify in this test. Screen checks catch "Working (… esc to interrupt)", the "Would you like to run…" dialog, and unsent text in the input box. |

Findings that shaped the implementation:

- **Claude's default profile.** Setting `CLAUDE_CONFIG_DIR=~/.claude`
  explicitly made Claude read `~/.claude/.claude.json` instead of
  `~/.claude.json` and start as a fresh install with a theme picker.
  Callboard selects the default profile by leaving the variable unset. My
  first experiment created `~/.claude/.claude.json` (onboarding state only:
  first-start time and machine ID). The auto-mode classifier blocked me
  from deleting it. It is unused while `CLAUDE_CONFIG_DIR` is unset; delete
  it if you prefer.
- **Claude trust dialogs.** Claude asks for trust on worktrees of a repo
  it has never trusted, and on any `--add-dir` path. Callboard does not
  answer either. It reports the launch as unconfirmed and points to the
  tmux session. Callboard no longer passes `--add-dir` to Claude.
- **Codex trust dialog.** Codex asks for trust on every new worktree's
  repo root. An inline-table override,
  `-c 'projects={"<repo root>"={trust_level="trusted"}}'`, suppresses it
  for that launch only, without writing `config.toml`. It appears in the
  plan preview. The dotted form `-c projects."<path>".trust_level=…` did
  not work.
- **Codex's hidden title thread.** Codex runs a title-generation thread
  whose input repeats the first prompt. Its notify carries the launch
  nonce, but it has no rollout. Callboard confirms only a thread whose
  rollout exists.
- **Unsent input.** Fast keystrokes into Codex stayed in its input box as
  a draft: paste-burst handling turned Enter into a newline. A probe that
  checked only for busy markers called that session idle. Callboard now
  treats any non-placeholder text in the input box as not idle. The Codex
  placeholder renders dim, which is how it is told apart from typed text.
  After delivery, Callboard checks that its prompt did not stay unsent.
- **Exit causes.** With `remain-on-exit`, a harness that exits at launch
  leaves its status and last output. Callboard captures the pane history
  for the failure cause.

**Gaps**

1. The Codex permission state depends on the screen check, because the
   approval dialog did not fire notify in this test.
2. Screen markers depend on harness versions. Recheck them when either
   harness updates.
