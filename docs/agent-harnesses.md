# Agent harnesses: what Callboard needs to know

Reference for the harnesses Callboard runs or could run. Each question has
one row per harness. Evidence is a file and line in `src/` for what
Callboard already does, or a command that was run and what it showed.

Checked 2026-12-06 on Linux 7.0, tmux 3.6:

| Harness | Version checked | Callboard's code observed |
| --- | --- | --- |
| Claude Code | 2.1.337 (`claude --version`) | 2.1.332 and 2.1.333 |
| Codex | codex-cli 0.173.0 (`codex --version`) | 0.164.0, 0.172, 0.173.0 |
| Antigravity CLI (`agy`) | 1.5.25 (`agy --version`) | none: no harness yet |

How agy was checked: six `agy -p` runs and one TUI session in tmux, all
in a scratch git repository under `/tmp` with hooks of its own, plus
`agy usage`, `agy models`, and an `agy acp` handshake with no prompt.
agy's own documentation was read from its changelog
(`~/.gemini/antigravity-cli/cache/CHANGELOG.md`) and the hooks guide
embedded in its binary (`strings ~/.local/bin/agy`). Codex was not run;
one question was settled with `codex sandbox`, which calls no model.
Unverified answers say so.

## 1. Launch

| Harness | Answer | Evidence |
| --- | --- | --- |
| Claude Code | `claude --settings <json> [--session-id <uuid>] [--model M] [--permission-mode P] <briefing>`. The JSON carries hooks, the status line, `Read`/`Edit` allow rules for added directories (not `--add-dir`, which asks for trust), `sandbox.enabled=false` in a lane, and the task's skills and plugins turned off (section 8). Effort comes from the profile (`effortLevel`). Profile: `CLAUDE_CONFIG_DIR`, left unset for `~/.claude`. | `src/adapters/harness.ts:158-189`; `:100` (default profile); `src/agents.ts:614` |
| Codex | `codex -c projects={<repo>={trust_level="trusted"}} -c notify=[…] --add-dir <spool> [--add-dir D]… [-m M] [-s S -a A] <briefing>`. In a lane, `-s danger-full-access`. Effort comes from the profile (`model_reasoning_effort`). Profile: `CODEX_HOME`. | `src/adapters/harness.ts:191-235`; `src/agents.ts:614` |
| agy | Would be `agy --settings <json> --model <id> [--effort E] [--mode auto] [--add-dir D]… -i <briefing>`. `-i` starts the TUI with a first prompt. `--model` takes a variant id such as `gemini-4-carbon-low` (`agy models`); the run's hooks reported `"modelName":"gemini-4-carbon-low"`. `--settings` takes settings.json keys for this session only: `trustedWorkspaces` skipped the trust dialog, `permissions.allow` and `statusLine` worked; `hooks` is refused (`Error: --settings: unknown setting "hooks"`). Profile: always `$HOME/.gemini`. The TUI has no flag or variable for another directory (`agy --gemini-dir …` → `flags provided but not defined`); only `agy acp` takes `--gemini-dir` and `--app-data-dir` (`agy help acp`). | runs in the scratch repo |

## 2. Account and quota

| Harness | Answer | Evidence |
| --- | --- | --- |
| Claude Code | The login lives in `<profile>/.credentials.json`. Quota: the status line command receives `rate_limits` (five-hour, weekly, per-model weekly; used percent and reset), which `callboard statusline` keeps per launch. | login: `ls ~/.claude/.credentials.json` (exists, mode 600; not opened); quota: `src/agents.ts:15-21`, `:510`, `:552` |
| Codex | The login lives in `<CODEX_HOME>/auth.json`. Quota: each rollout's `token_count` events carry `rate_limits` (primary and secondary windows, used percent, reset); Callboard reads the profile's newest rollout. | login: `ls ~/.codex/auth.json` (exists, mode 600; not opened); quota: `src/agents.ts:188`, `:205`, `:836` |
| agy | The login lives in the OS keyring. With `HOME` set to an empty directory, `agy usage --json` still answered for the same account, and its log said `ChainedAuth: authenticated via keyring`. A file fallback exists (`Failed to load stored token from keyring, falling back to file` in the binary); `~/.gemini/oauth_creds.json` and `~/.gemini/google_accounts.json` exist and were not opened. So one OS user has one agy account: a separate profile directory does not give a separate login. Quota: `agy usage --json` gives buckets `gemini-5h`, `gemini-weekly`, `3p-5h`, `3p-weekly`, each with `remaining_fraction` and `reset_time`. The status line command receives the same buckets under `quota`, plus `context_window`, `session_id`, `model`, and `agent_state`. | `agy usage --json`; status line input captured from the TUI run |

## 3. Hooks

| Harness | Answer | Evidence |
| --- | --- | --- |
| Claude Code | Callboard registers `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PermissionRequest`, `Notification`, `Stop`, `SessionEnd` through `--settings`. `SessionStart` gives the session id and transcript path, which confirm startup and profile. `UserPromptSubmit` carries the prompt, from which only nonces are kept, the receipt evidence. It runs when the session takes the prompt: one typed while a turn runs waits in a queue, and the transcript's `queue-operation` lines (`enqueue` with the text, then `dequeue` or `remove`) say when it was queued. Of 240 typed prompts queued in this project's transcripts (2.1.332 to 2.1.351), 231 were taken as queued and 9 joined to others with a line break. The hook ran about 0.4 s after a `dequeue`, and just before a `remove` (callboard.168). | `src/adapters/harness.ts:160`, `:241-270`, `:377`; `hookCommand` in `src/cli/talking.ts`; `src/engine.ts:974` |
| Codex | Callboard configures `notify` for two events, `agent-turn-complete` with `thread-id` and every user message of the thread so far, and `approval-requested`. If a confirmed session’s turn ends without a report, the watcher can recover it after a minute. It checks that the latest completed or aborted turn in the main session log still matches the end it recorded, then records `agent-turn-complete` and logs `turn-end-read`. This fallback can reveal a typing hold ([Attention step 4](guide/attention.md#steps)). Startup is confirmed by the nonce in a turn's messages and a rollout under `CODEX_HOME`. `notify` comes only at the turn's end; the rollout's user messages (`response_item`) are stamped when the session takes them, and their texts are those `notify` reports, beside some Codex adds itself: the hashes agreed for all 114 of this project's threads checked (0.172, 0.173, 0.177.4; callboard.168). Codex 0.173 also lists `hooks` as `stable true` (`codex features list`), and its binary names `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PermissionRequest`, `SubagentStart`, `Stop`. Not exercised; whether they could replace `notify` is open. | `src/adapters/harness.ts:197`, `:271-293`, `:464`; `src/engine.ts:990`, `callboard@eda5656:src/engine.ts:1611`, `callboard@eda5656:src/adapters/harness.ts:706`, constructed logs in `callboard@eda5656:test/typed-hold.test.ts:452` |
| agy | Events: `SessionStart`, `PreInvocation` (before each model call), `PostInvocation`, `PreToolUse`, `PostToolUse`, `Stop`. No `SessionEnd`, no permission event. Hooks load only from files: `~/.gemini/config/hooks.json` (user), `<workspace>/.agents/hooks.json` (workspace), or a plugin. Every payload has `conversationId`, `rootConversationId`, `transcriptPath`, `cwd`, `modelName`, `lastUserInput`, `hookEventName`; `Stop` adds `terminationReason` and `fullyIdle`. The hook process inherits the session's environment (`CALLBOARD_LAUNCH=4242` reached it). Stand-ins: `SessionStart` for startup confirmation (conversation id and a transcript under `~/.gemini/antigravity-cli/brain/`); `PreInvocation` with `invocationNum` 0 for prompt receipt (`lastUserInput` held the pasted handoff nonce). A `PreToolUse` hook that prints `{}` **denied every tool call** (`tool call denied by pre-tool hook:`), although agy's guide says such errors fail open. **A session can run no hook at all** (1.6.4 and 1.5.25; callboard.201): when its first message goes out before agy has its experiments (its log says `Timed out waiting for experiments to refresh`, then `Sending user message` before the first `Experiments refreshed after login`), none of its hooks ever runs, though the log says they loaded. Of 90 advisor launches, the 3 where the message went first ran no hook, and the 87 others ran theirs. The transcript is written as usual, so Callboard confirms such a session, and reads its prompts and turn ends, from there. One of the 3 had no model list either: agy showed `⚠ failed to construct executor: plan model not specified; you must specify a valid model`, wrote no transcript, and stayed open. | `.agents/hooks.json` in the scratch repo; hook log of the runs; `~/.gemini/antigravity-cli/log/` against Callboard's hook events; `src/engine.ts` (`readUnhookedAgy`), `src/adapters/harness.ts` (`agyTurns`, `agyStartupError`) |

**Messages between sessions.** Claude Code 2.1.358 lets one session message
another on the machine (`SendMessage`). A throwaway session with a logging
hook, on 2026-12-31 UTC, showed three cases:

- **Idle.** `UserPromptSubmit` carries the message alone, in a
  `<cross-session-message from="…" from-name="…" from-mode="…">` block. The
  transcript already has a `user` record, dated 9 ms before the hook, with
  `isMeta`, `promptSource: "system"`, and `origin` (`kind: "peer"`, `msg_id`,
  `name`, `body`). Its text has a line of Claude Code's before the block and a
  paragraph after it.
- **In mid-turn.** Each of two messages ran the hook by itself. Each has an
  `attachment` record (`queued_command`, the same `origin`), dated when the
  message was queued, 20 s before. The queue's `remove` lines came 12 to 34 ms
  after the hooks, so the record can be missing when the hook runs.
- **The same block pasted by hand.** Its record has `origin.kind: "human"` and
  `promptSource: "typed"`, and Claude Code wraps the paste in
  `<pasted_content>`.

No such message has been seen in Codex (0.179.0) or agy, so a prompt like it
there holds as typing does.

## 4. Working or idle

| Harness | Answer | Evidence |
| --- | --- | --- |
| Claude Code | Hooks set the state (`Stop` idle; prompt and tool events working; `PermissionRequest` and `Notification(permission_prompt)` permission). The screen check: `esc to interrupt` from the input box down is busy (2.1.358 shows it in the mode line below the box, and leaves it out while the box holds a draft; its spinner line above has none; at 40 columns it is cut, `· esc to interru…`, at 26 to `· …`, and at 22 it is left out with no mark), and so is a line at column 0 with it in parentheses, should a version draw it above the box; replies and prompts that quote either are indented; a numbered menu or a known question is a dialog, unless it is above the input box, where it is text the transcript quotes (all three harnesses draw a dialog in place of the input box, which starts at column 0); idle needs an empty `❯` input box on an unchanged screen. After a turn the box can show a dim prompt suggestion, which is not typed text. Where the terminal's own cursor is used, all of it is dim; where Claude Code draws the cursor (a fresh profile, 2.1.358), its first letter is in reverse video and not dim: `❯ ESC[7mo ESC[0;2mpen it`, without the spaces. Typed text with the cursor on its first letter is not dim after it. A suggestion too long for the window is cut with `…`. Text pasted over one replaces it, and Enter on one sends nothing. The exit confirmation ("Background work is running … Enter to confirm · Esc to cancel") is matched exactly and answered with `1`. | `src/engine.ts:974-1000`; `src/adapters/tmux.ts:67-104`, `:331-353`; `src/adapters/harness.ts:506-544` |
| Claude Code, a turn that ends on an error | No `Stop` hook is counted on: the transcript gets an assistant line with `isApiErrorMessage: true`, `model` `<synthetic>`, and the class in `error` (observed in 2.1.358: `server_error`, with `apiError` `connection_failed` or `no_response`). A usage limit is `rate_limit` by its documentation, with text such as `You've hit your session limit · resets 3:45pm`; none was observed. Callboard reads these two classes as idle, asks the session to go on after a `server_error`, and waits for the reset after a `rate_limit` (`claudeFailedTurn` in `src/agents.ts`, `src/turnerrors.ts`). |
| Codex | `agent-turn-complete` is idle, `approval-requested` permission. Screen: `• Working (… esc to interrupt)` at column 0 above the input box, with text after it when a background terminal runs and queued messages below it (0.179.0; a reply that quotes it is indented; cut under 33 columns, down to `• Working (…` at 12), the `Would you like to run…` dialog, `›` input box whose dim text is a placeholder (all of it dim, 0.179.0). A question's options can have a notes box under them (`› Add notes`, dim), indented by two spaces, which is not the input box (0.179.0). No exit confirmation is known. A turn the provider ends with an error (a content restriction, a refused request) runs **no notify**: the screen shows the error as a red `■ <provider's message>` line above an empty input box, and the rollout gets a `task_complete` with `error.message` and `last_agent_message` null. Callboard reads that line as idle (a `turn-failed` event). Codex passes the notify its payload as one argument, with every user message of the thread, and Linux starts no program with an argument of 128 KiB or more: past that, a turn end runs **no notify** either, and nothing says so (0.179.0, a batch of 161,087 bytes; one of 112,209 was reported). An interrupted turn has none counted on. Callboard takes both from the rollout (`task_complete`, `turn_aborted`) once a minute has passed (`readUnnotifiedCodex` in `src/engine.ts`). A provider it cannot reach is not this case: Codex shows `Reconnecting... waiting for network` with `esc to interrupt` and keeps the turn open. | Codex 0.177.4 in tmux against a local server answering 400 (callboard.157): no notify for the failed turn, and `agent-turn-complete` for a turn the same server answered; `src/engine.ts:1007`; `src/agents.ts` (`codexFailedTurn`); `src/adapters/tmux.ts:65-104` |
| Codex, a command its approval review rejects | No notify and no event says so, and the turn can then end well. The rollout has it in the script's output, a `custom_tool_call_output` or, when the review outlasted the script's first wait, the `function_call_output` of a later `wait` on the script's cell (`{"cell_id":"28"}`; the first output starts `Script running with cell ID 28`). Its first text starts `Script failed\n`, its second `Script error:\nexec_command failed: CreateProcess { message: "Rejected(`, with a quoted string inside a quoted string: `This action was rejected due to unacceptable risk.`, a `Reason: …` line, and instructions to the model; or `The automatic permission approval review did not finish before its deadline. …`, with no reason. The command is in the `custom_tool_call` of the same `call_id`, named `exec`, whose `input` is a script: `tools.exec_command({cmd:"…", …})`, the string in any JavaScript quotes, or a helper of the model's own. Undocumented; seen alike in 46 outputs of 0.172.0, 0.173.0, 0.177.4, and 0.179.0 (9 judged, 37 out of time). `codexDenialLine` in `src/denials.ts` reads it from the start of the text, since a file a session reads may quote one. |
| agy, at its quota limit | No hook reports it. A recovery menu titled `Quota limit reached` takes the place of the input box, with an option `Wait until quota resets Jan 4 at 5:50 PM` (local time, no year). The words were seen; the exact layout was not kept, so `agyQuotaLimit` in `src/adapters/tmux.ts` takes the title at the left edge, the option below it, and no input box after them. |
| agy | Files: the status line input has `"agent_state":"idle"`; the `Stop` hook has `fullyIdle` (background tasks done). Screen, observed: working shows a braille spinner and a phase (`⣾  Generating...`, `⢿  Running command...`, `⣷  Loading...`) at column 0 above the input box, with no `esc to interrupt`; 1.6.4 adds a timer (`⣟ Running command... 2s`) and a tip below it, and indents a reply that quotes it; idle is an empty `>` input line between two rules. The permission dialog ends `Run this command?`, `> 1. Yes, run command` … `4. No, cancel`, `↑/↓ Navigate · tab Amend …`; the trust dialog says `Do you trust the contents of this project?`. Callboard's `composerDraft` takes a `>` line as the input box only when a rule is right above it, since submitted prompts and quotes start with `>` too. No exit confirmation appeared on `/exit` with no background work; with background work, not checked. **A survey can take the input box's place after a turn** (1.6.4; callboard.227): `How's the CLI experience so far? Help us improve:` over `[1] Good  [2] Fine  [3] Bad  [0] Skip`, and it stays until someone answers it. The session setting `showFeedbackSurvey` turns it off: 1.6.6 takes `--settings '{"showFeedbackSurvey":false}'` and refuses a misspelled key or a value that is no boolean. Callboard launches agy with it, and presses `0` on a survey that shows anyway. That `0` closes it is read from its own label, not tried on a real one. agy's release notes, embedded in both binaries, say a bracketed paste closes it too, without a rating. | tmux captures of the TUI run; the survey from a capture of a stuck memory-maker (`test/fixtures/agy-survey.txt`), `src/adapters/tmux.ts` (`agySurvey`) |

## 5. Transcript

| Harness | Answer | Evidence |
| --- | --- | --- |
| Claude Code | `<profile>/projects/<path slug>/<session>.jsonl`, named by `SessionStart`'s `transcript_path`. Each assistant line has `usage`: input, cache read, cache write (5-minute and 1-hour), output. Subagents write `<session>/subagents/agent-<id>.jsonl`, or sidechain lines in older versions. | `src/agents.ts:143`, `:308`; `src/core/usage.ts:37`; `src/inharness.ts:9-27` |
| Codex | `<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<ts>-<thread>.jsonl`, found by thread id (`findCodexRollout`). Cumulative `token_count`: input, cached input, cache write, output, reasoning. Each subagent writes its own rollout; the first line, `session_meta`, says whether it is one. | `src/adapters/harness.ts:306`, `:343`; `src/core/usage.ts:62`; `src/inharness.ts:29-42` |
| agy | `~/.gemini/antigravity-cli/brain/<conversation>/.system_generated/logs/transcript.jsonl` (and `transcript_full.jsonl`), one JSON line per step; the conversation id comes from the `SessionStart` hook. Each `PLANNER_RESPONSE` line has `model`, `input_tokens`, `cache_read_tokens`, `output_tokens` (thinking is counted in output: 9239 + 310 = 9549 total, with 221 thinking in the stream-json event). No cache-write class. State is also kept in `~/.gemini/antigravity-cli/conversations/<conversation>.db` (SQLite). The status line's `transcript_path` named `~/.gemini/antigravity/brain/…`, a directory that does not exist; the hook's path is the right one. Subagents carry `rootConversationId` (changelog 1.5.22); how their transcripts are laid out was not checked. | transcript of the scratch runs; `ls` of the profile |

## 6. Prompt delivery

| Harness | Answer | Evidence |
| --- | --- | --- |
| Claude Code | `tmux paste-buffer -p` (bracketed paste), then Enter after 400 ms; the screen must be unchanged for 800 ms before typing. | `src/adapters/tmux.ts:15`, `:355-368` |
| Codex | The same. An Enter sent too soon after typed text became a newline (paste-burst), so delivery checks the input box afterwards. | `src/adapters/tmux.ts:9-15`; `docs/adapter-evaluation.md` |
| agy | A three-line bracketed paste stayed in the input box as one draft, and Enter 400 ms later submitted it; the `PreInvocation` hook's `lastUserInput` held all three lines with the nonce. The default pace worked. | tmux run: `paste-buffer -p`, `sleep 0.4`, `send-keys Enter` |

## 7. Exit

| Harness | Answer | Evidence |
| --- | --- | --- |
| Claude Code | `/exit` typed; `SessionEnd` hook; answers the background-work confirmation with `1`. Leaves `$TMPDIR/claude-<uid>/<slug>/<session>/`, which close removes. | `src/close.ts:212-283`; `src/adapters/harness.ts:120` |
| Codex | `/exit` typed; no end hook, so close waits for the pane to die. Leaves its rollout under `CODEX_HOME/sessions`. | `src/close.ts:226-283` |
| agy | `/exit` typed: the pane was dead within 1 s, status 0, printing `Resume with -c … agy --conversation=<id>`. No end hook fires. Leaves, per conversation: `conversations/<id>.db`, `brain/<id>/`, `presence/<id>.lock`, `annotations/<id>.pbtxt`, a log in `log/`, and the prompt in `history.jsonl`, all under `~/.gemini/antigravity-cli/`. Nothing in `TMPDIR`. | tmux run; `find ~/.gemini -newer …` |

## 8. Skills, plugins, and MCP servers

| Harness | Answer | Evidence |
| --- | --- | --- |
| Claude Code | Configured in the profile (settings, plugins, MCP servers). Use is seen through the `PostToolUse` hook: the `Skill` tool or an `mcp__skills-mcp__*` tool gives the skill's name. | `hookCommand` in `src/cli/talking.ts`; `src/core/docs.ts:121` |
| Codex | Configured in `config.toml` (`codex mcp`, `codex plugin`). Use is seen in the rollout: an `McpToolCall` of a skills server, or a `CommandExecution` that names a `SKILL.md` and whose `aggregated_output` shows one: its complete front matter with the skill’s name, then at least five nonblank lines of text, a heading among them (0.179.0: the whole output is kept; `parsed_cmd` says `read`, `list_files`, or `search` for a simple command only, so it is not used). The model calls tools from a script (`custom_tool_call` named `exec`), whose text may name a skill's tool without calling it: each call it makes has a record of its own. | `codexSkillUses` in `src/core/docs.ts` |
| agy | MCP servers in `~/.gemini/config/mcp_config.json` (`agy mcp add\|list\|…`); plugins with `agy plugin`, which can import Claude Code plugins; skills from `~/.gemini`, `~/.agents/skills`, and a workspace's `.agents/skills.json` (changelog 1.5.16, 1.5.2). Use could be seen in the `PostToolUse` hook (`toolCall.name`, `call_mcp_tool`) or the transcript's `tool_calls`; not checked for a skill. | `agy help mcp`; `agy help plugin`; changelog |

### Turning a skill or plugin off for one session

Checked 2026-12-07 for `task add --skills-off`/`--plugins-off`
(`src/core/switches.ts`), with Claude Code 2.1.337 and codex-cli 0.173.0,
in scratch directories under the session's temp directory. No settings
file was written: every switch went on the command line.

| Harness | Answer | Evidence |
| --- | --- | --- |
| Claude Code | `--settings '{"enabledPlugins":{"<name>@<marketplace>":false}}'` drops the plugin: its skills, commands, and entry in the session's plugin list are gone. `skillOverrides: {"<skill>": "off"}` hides a project's or the user's skill from the session's skill listing, but a marketplace plugin's skill stays listed whatever key is used (`superpowers:systematic-debugging` or `systematic-debugging`): in the binary's minified source, a plugin's skill seems to be looked up in `skillOverrides` only when the plugin follows synced skill state (read, not tested further). `permissions.deny: ["Skill(<plugin>:<skill>)"]` refuses the call (`Skill execution blocked by permission rules`) while the skill stays listed; a refused call fires no `PostToolUse`, so the usage pivot counts no use. Callboard sets both for each skill. A skill a skills server serves as a tool (`mcp__skills-mcp__technical-prose`) is a different route: `permissions.deny: ["mcp__*__technical-prose"]` takes that one tool out of the session's tools on any server (33 `mcp__skills-mcp__*` tools to 32; `mcp__skills-mcp__technical-prose` alone did the same), and Callboard adds it for each kebab-case skill name. | `claude -p --output-format stream-json --verbose` runs: the init message's `skills` and `plugins`, and the transcript's `skill_listing` attachment `names` (a probe skill in `.claude/skills/` listed, then absent with the override; `superpowers:systematic-debugging` listed in both); one run asked to call the denied skill |
| Codex | `-c 'skills.config=[{name="<skill>",enabled=false}]'` removes a native skill from the session's skill listing. The table also takes a `path` selector. Measured by the reviewer of callboard.142 with the app-server's `skills/list`: a skill the profile's `config.toml` disables stays disabled when this override is added, and only the named skill changes. A skills server's tool is a different route: `-c 'mcp_servers.<server>.disabled_tools=["technical-prose"]'` takes it out of the session (asked to call it if it had it, the session replied `NO_TOOL` and made no `McpToolCall`; without the flag it called it). That `-c` list **replaces** the list every config layer gave the server (`codex mcp get skills --json` showed only the task's tool), and a trusted project's `.codex/config.toml` already replaces the profile's (before any flag, `project-off` alone). So Callboard asks Codex for each server's effective list, with `codex -c projects={<repo>=trusted} mcp list --json` and `mcp get <server> --json` under the session's profile and in its worktree, and keeps that list. Asked this way, a single-quoted list, a trusted project's list, and a quoted header (`[mcp_servers."skills"]`, the server `skills`) each came out with their own tool and `technical-prose` disabled, checked against Codex's effective configuration (review round 3 of callboard.142). A server whose name is not a TOML bare key (`[mcp_servers."a.skills"]`) cannot be named by `-c` (`invalid transport`), so a launch that would leave the skill on there is refused, as is one where Codex did not answer. A server `mcp list --json` reports `"enabled": false` serves no tools and is left out, whatever its name (review round 5). Callboard counts a server whose name says skill, as its usage attribution does. No Codex plugin was installed to check a plugin switch, so Callboard refuses `--plugins-off` for a Codex session. | `codex exec` in a scratch git repository with a probe skill in `.agents/skills/`: the rollout named the probe twice without the flag, and not at all with it; `codex exec` asked to call `technical-prose`, with and without `disabled_tools`, and its rollouts; `CODEX_HOME=<scratch> codex -c … mcp get skills --json` against scratch profiles and a trusted scratch repository |

## 9. Sandbox and protected paths

| Harness | Answer | Evidence |
| --- | --- | --- |
| Claude Code | Profile default here: `permissions.defaultMode` `auto`, no `sandbox` key. Shell commands are judged by the auto-mode classifier, not confined to the worktree, so `git review-note` writes the common git directory. In a lane the sandbox is turned off and the lane binds `review-feedback` and git's write directories read-write. | `~/.claude/settings.json`; `src/adapters/harness.ts:182`; `src/lanes.ts:420-437` |
| Codex | `workspace-write` (no `sandbox_mode` in the profile). From a linked worktree, with `/tmp` excluded, `codex sandbox` wrote the worktree but not the common git directory: `mkdir <common>/review-feedback/x` → `Read-only file system`, and `git add` → `Unable to create '<common>/worktrees/wt/index.lock': Read-only file system`. So outside a lane, `git review-note` and commits need the approval policy to escalate. Callboard adds only the spool and the checks directory (`--add-dir`). In a lane: `danger-full-access`. | `codex sandbox -c sandbox_mode=workspace-write -c sandbox_workspace_write.exclude_slash_tmp=true -c sandbox_workspace_write.exclude_tmpdir_env_var=true`; `src/launch.ts:613-614`; `src/check.ts:299` |
| agy | `--mode auto` is **not available on this machine**: `warning: --mode auto is not available: AppArmor restricts unprivileged user namespaces (kernel.apparmor_restrict_unprivileged_userns = 1 …); continuing in the default mode.` In default mode every shell command not allowed by a rule asks; headless, it is denied (`a tool required the "command" permission that headless mode cannot prompt for`). Allow rules match by prefix: `command(git rev-parse)` allowed `git rev-parse --short HEAD`, `command(mkdir)` allowed `mkdir -p .git/review-feedback`; `printf hello > .git/review-feedback/probe.txt` was still refused under `command(printf)`. In the TUI, writes to `notes.txt` and to `.git/review-feedback/probe.txt` each asked, and each ran once approved. `--mode accept-edits` is available here (no warning): headless, its file tool wrote a new file in an `--add-dir` directory without asking, while `git log -1 --format=%h` was still denied. The profile's own `settings.json` allows `command(git log)`, so a `permissions` key in `--settings` seems to replace the profile's rules rather than add to them; not checked further. agy protects `.env`, `.git`, `.vscode`, and `~/.gemini` even in auto mode for its own file tools (changelog 1.5.24); not checked for shell commands in auto mode. | `agy -p` runs 2, 3, and 6; TUI run |

**Writing a Codex briefing.** The filesystem sandbox limits where a command can write. Automatic approval review is a separate check that can deny a command based on the instructions in the briefing. Spell out each prohibited task command in full and state overlapping permissions in the same rule. For example, the writer’s prompt includes this rule.

> Never run these task commands: `callboard answer`, `callboard verdict`, `callboard docs helped`, `callboard plan`, `callboard start`, and `callboard close` (it closes a task). Callboard refuses them to you. This rule does not cover `callboard writer close` or `callboard writer task`: they are your own commands, and you are allowed to run them to decide your input. `callboard writer close W<n>` closes a writer input, never a task.

Before PR #144 gave the rule this form, Codex 0.177.4’s approval review read the ban on `close` as covering `callboard writer close` and rejected it in [two writer sessions, W20 and W69](journal/2026-12-16-writer-close-rule.md#evidence). In W69 the writer’s notes already included the developer’s permission to close inputs. That permission outside the rule was insufficient. Both denials appear in the rejected calls’ output in the sessions’ [rollouts](#5-transcript).

A writable spool alone doesn’t tell you whether Codex will review a command. Callboard adds the spool with `--add-dir` (`callboard@0080f65c:src/adapters/harness.ts:238`). In a separate Codex 0.179.0 filesystem test, `codex sandbox` in `workspace-write` mode allowed `touch` in a scratch spool listed in `sandbox_workspace_write.writable_roots`. That test didn’t exercise automatic approval review. What triggered review in the two writer sessions remains unknown.

The [wording test](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/test/writer.test.ts#L833) checks the [rule](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/writer.ts#L204) across prompt forms. It cannot guarantee approval.

## 10. Headless

| Harness | Answer | Evidence |
| --- | --- | --- |
| Claude Code | `claude -p` with `--output-format json\|stream-json` and `--input-format stream-json`. Callboard does not use it. | `claude --help` |
| Codex | `codex exec [--json]`, `codex review`, and `codex app-server` (experimental). Callboard does not use them. | `codex --help` |
| agy | `agy -p` with `--output-format text\|json\|stream-json`, `--input-format stream-json` (one turn per stdin line), `--json-schema`, `--print-timeout`. stream-json emits `init` (conversation id, tools), `step_update` per step with usage (`input_tokens`, `output_tokens`, `thinking_tokens`, `cache_read_tokens`), and `result` with `denied_actions`. A denied command's `step_update` can still say `DONE` (runs 3 and 6) while the transcript says `CANCELED`; `denied_actions` and the transcript are the reliable record. Headless cannot ask: a command needing permission is denied, and `-p` does not start the status line. `agy acp` answered `initialize` with `loadSession`, sessions that resume, close, list, fork, take added directories, and `_meta.antigravity.systemPrompt.append`. Prompting over ACP was not tried. | `agy -p` runs 1-6; `agy acp` handshake |

## 11. Review bridge

| Harness | Answer | Evidence |
| --- | --- | --- |
| Claude Code | Yes. Its sessions run `git review-note` and the `callboard` signals unprompted in auto mode; this session does. | `AGENTS.md` (Review exchange) |
| Codex | Inside a lane, yes (`danger-full-access`, the lane binds the store). Outside one, under `workspace-write`, the bridge store and the worktree's git directory are read-only (question 9), so it needs an approved escalation. `callboard` signals write the spool, which is added. | question 9; `src/adapters/harness.ts:198` |
| agy | Not unprompted on this machine: without auto mode each shell command asks unless a per-session rule allows it (`accept-edits` covers file edits, not commands), and a write into `.git` asks again. A launch could pass `permissions.allow` with `command(git review-note)` and `command(callboard)` in `--settings`; that prefix form worked for other commands but was not tried with these. | question 9 |

## agy as a Callboard harness

**Decision: go for the advisor role only; no-go for author and reviewer
for now.**

What the advisor does (`src/core/advisor.ts`): it is a standing session
that takes pasted briefings and questions, which agy accepted as
multi-line pastes. It writes files in its advisor home and case
directories, which its launch adds (`advisorDirs`, `src/advisor.ts:1334`):
the briefing draft (`src/core/advisor.ts:379-385`), consult answers
(`:644-645`), and check findings (`:668`). It runs `callboard …` commands
to send them. And it is told to check claims against the code and the
tests (`:298`, `:367`), so
it reads code and may run tests and `git log` or `git show`. It never
writes the review bridge, which agy guards. The author and reviewer roles
need `git review-note` and commits without asking, which agy gives only in
auto mode.

**Modes on this machine.** Auto mode needs unprivileged user namespaces,
which AppArmor refuses here; allowing them is a system change (a sysctl or
an AppArmor profile for agy) and the developer's decision. Without it:

- `--mode accept-edits` works here and covers the advisor's file writes in
  its added directories (run 6).
- Its commands need a per-session allow list: `command(callboard)`, the
  read-only git commands, and the repository's test commands. Any other
  command it chooses to run stops at a dialog until the developer answers.
  That allow list has not been tried with these commands.

So the advisor can run today in `accept-edits` with an allow list, and
will sometimes stop for the developer; auto mode, once allowed, removes
those stops.

**What building it takes** (roughly 700–1,000 lines with tests):

1. `HarnessName` `agy` and its launch: `--settings` with `statusLine`,
   `permissions.allow`, and `trustedWorkspaces`; `--model`, `--effort`,
   `--mode auto` (or `accept-edits` while auto is unavailable), `--add-dir`
   for the advisor home and case directories; `-i` for the
   briefing. The profile is fixed at `~/.gemini`: a binding to any other
   directory is refused, since the login does not follow it. (~80)
2. Hooks: a user-level entry in `~/.gemini/config/hooks.json`, since
   `--settings` refuses hooks and a workspace `.agents/hooks.json` would
   sit untracked in every worktree. The hook acts only when
   `CALLBOARD_LAUNCH` is set and does nothing otherwise. No `PreToolUse`
   hook, which denies tools unless it returns a decision. `callboard
   hook agy` reads the camelCase payload. (~150)
3. Startup confirmation from `SessionStart` (conversation id, transcript
   under the profile) and prompt receipt from `PreInvocation` with
   `invocationNum` 0; states from `PreInvocation` and `PostToolUse`
   (working) and `Stop` (idle). (~60)
4. Screen markers: the braille spinner, `Run this command?`, the trust
   question, and a `>` input box in `composerDraft`. (~60)
5. Usage and quota: a transcript line reader for `PLANNER_RESPONSE`, and
   `quota` from the status line (`remaining_fraction` to used percent).
   (~120)
6. Close: `/exit`, ending on the pane's death. (~10)
7. A fake-agent mode that draws agy's screens, and end-to-end tests of
   launch, delivery, idle, and close. (~300)
8. Lanes: bind `~/.gemini` and the keyring's D-Bus socket; untested. (~50
   and a measurement)

**Risks.**

- One account per OS user: Callboard's profile binding means nothing for
  agy, and every agy session bills the same Google account.
- agy updates itself often (109 releases, 1.0.0 to 1.5.25, in its changelog), and the
  screen markers, hook payloads, and transcript format are not a stable
  interface.
- Hooks live in a file shared by every agy session of the user; a broken
  or slow hook blocks the agent loop (hooks run synchronously).
- The status line's `transcript_path` is wrong today; only the hook's can
  be trusted.
- In a lane, agy's own sandbox cannot nest, as with the other two, and the
  keyring must be reachable from inside.

**Can agy serve as the advisor?** Yes. It keeps a standing session,
takes pasted briefings, reports idle through its status line and `Stop`
hook, and its transcript and status line give tokens and quota. With auto
mode it can work unattended. Without it, in `accept-edits` with an allow
list, its file writes go through but any command outside the list waits
for the developer, so it is not unattended.

## Ideas proposed from this investigation

Proposed with `callboard idea propose --task callboard.137`:

- Run the workspace's advisor on agy (the section above).
- Confirm Codex sessions' startup and prompts from Codex's own hooks, not
  only `notify` (question 3).
- Let Codex authors and reviewers record review rounds and commit without
  asking, outside a lane: add the bridge store and the worktree's git
  directory to `--add-dir` (questions 9 and 11).
