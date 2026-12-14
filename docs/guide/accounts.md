---
id: "accounts"
kind: "account"
requires: ["install"]
teaches: ["workspace set", "workspace list", "plan show", "agents"]
for: ["newcomer", "operator", "lead"]
---

# Sign in and bind workspace profiles

A profile is the directory a harness uses for its login and settings. Binding a path tells Callboard where to launch a session. Authentication happens in the harness.

## Steps

1. For the default pair, run `env -u CLAUDE_CONFIG_DIR claude`, complete the sign-in flow and check the account in the harness. Run `codex login` with `CODEX_HOME` unset and check `codex login status`. Return to the developer’s shell.
2. Run `callboard workspace set orchard --claude "$HOME/.claude" --codex "$HOME/.codex"`, then `callboard workspace list`. Look for **orchard** and the two directories. Callboard selects default Claude by leaving its variable unset.
3. For a second account, use distinct directories. For example, create them with `mkdir -p "$HOME/.claude-grove" "$HOME/.codex-grove"`. Open `CLAUDE_CONFIG_DIR="$HOME/.claude-grove" claude` and sign in to the intended account. Run `CODEX_HOME="$HOME/.codex-grove" codex login` and check `CODEX_HOME="$HOME/.codex-grove" codex login status`. Confirm which account you authorized during sign-in. Bind those paths with `callboard workspace set grove --claude "$HOME/.claude-grove" --codex "$HOME/.codex-grove"`.
4. Use the [first pair](first-pair.md) in the intended workspace. For grove, choose a fresh initiative ID and substitute `--workspace grove` when creating it. Before Start, read each role’s profile in the plan. After Start, check `callboard agents --workspace orchard` (or `grove`) for the running roles and profiles. To check the live harness identity, use the attach command from `callboard probe harvest.1.author` (or the reviewer’s participant ID) and inspect the account in that session. If a role shows **[profile]**, correct the binding and plan again. A missing directory blocks that role.

Source evidence · [callboard@17ba149:src/adapters/harness.ts:122](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/adapters/harness.ts#L122) · [callboard@17ba149:src/adapters/harness.ts:343](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/adapters/harness.ts#L343) · [callboard@17ba149:src/launch.ts:422](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/launch.ts#L422)
