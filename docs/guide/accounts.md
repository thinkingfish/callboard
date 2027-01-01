---
id: "accounts"
kind: "account"
requires: ["install"]
teaches: ["workspace set", "workspace list", "pref set", "lanes show"]
for: ["newcomer", "operator"]
---

# Sign in and bind workspace profiles

A profile is the directory a harness uses for its login and settings. Binding a path tells Callboard where to launch a session. Authentication happens in the harness.

## Steps

1. For the default pair, run `env -u CLAUDE_CONFIG_DIR claude`, complete the sign-in flow and check the account in the harness. Run `env -u CODEX_HOME codex login` and check `env -u CODEX_HOME codex login status`. Return to the developer’s shell.
2. Run `callboard workspace list`. Check the current name before the colon and the paths after `claude=` and `codex=`. A new name takes 1–64 ASCII letters, digits, dots, underscores or hyphens and must start with a letter or digit. It also determines the workspace’s private advisor and writer folders.

   **For a new workspace**, if `orchard` is available, run `callboard workspace set orchard --claude "$HOME/.claude" --codex "$HOME/.codex"`, then `callboard workspace list`. Look for **orchard** and the two directories. Callboard selects default Claude by leaving its variable unset. `workspace set` saves the paths without checking that they exist. When you run `callboard plan`, a missing directory blocks the role. An empty directory passes. Verify the login in the running session in [First pair](first-pair.md), step 3.

   **To update an existing workspace**, use its exact listed name. If Callboard refuses `callboard workspace set orchard` because it **would share** a folder with `./orchard`, nothing was saved. `./orchard` is an existing workspace name from an older version. Both names lead to the same advisor and writer folders. Changing profile paths won’t help. To give that workspace your default Codex profile, run `callboard workspace set ./orchard --codex "$HOME/.codex"`. Omitted profiles stay put. Check `callboard workspace list` again. For separate work, choose another valid unused name with distinct folders.

   **If orchard was renamed to meadow**, Callboard refuses `callboard workspace set orchard` and saves nothing. Use the current name it gives, here `meadow`. The former name is reserved. See [Rename a workspace](workspace.md#rename-a-workspace) before changing a name or freeing a former one. Substitute your chosen name for `orchard` below.
3. For a second account, use separate profiles for a workspace called grove. **If orchard’s sessions must not see grove’s login**, isolate orchard before you sign in to grove. Run `callboard pref set --workspace orchard lanes.enabled on`. Check `callboard lanes show orchard` for **lane on** and make sure no bound path includes grove’s profile directories. Resolve any **BLOCKED** message. Existing sessions keep their original access. End or relaunch all orchard sessions that could read those directories, including [advisors](advisor.md#advisors-in-a-lane). For a running pair, [park and resume](attention.md) the task.

   Create grove’s profile directories with `mkdir -p "$HOME/.claude-grove" "$HOME/.codex-grove"`. Open `CLAUDE_CONFIG_DIR="$HOME/.claude-grove" claude` and sign in to the intended account. Run `CODEX_HOME="$HOME/.codex-grove" codex login` and check `CODEX_HOME="$HOME/.codex-grove" codex login status`. Confirm which account you authorized during sign-in. Bind those paths with `callboard workspace set grove --claude "$HOME/.claude-grove" --codex "$HOME/.codex-grove"`.

4. **If workspaces need filesystem isolation**, enable [lanes](lanes.md) before the first session starts. For grove, run `callboard pref set --workspace grove lanes.enabled on` and check `callboard lanes show grove` for **lane on**, blocked prerequisites and shared paths. Resolve any **BLOCKED** message before starting a session. Check that no bound path includes orchard’s profiles. If grove already has sessions, apply the same restart procedure as in step 3.

## Tell workspaces apart

**Check the workspace name in the banner or dialog before you act.** With automatic colors, the first eight workspaces get different colors. An override can give even two workspaces the same color. Each workspace keeps its automatic color across restarts and when you add workspaces.

Run `callboard pref show --workspace orchard` and look for **workspace.color**. To choose another, run `callboard pref set --workspace orchard workspace.color teal`. You can use `blue`, `orange`, `green`, `pink`, `teal`, `brown`, `purple` or `olive`. If another workspace shows that color, Callboard warns you and accepts the change. The console updates on its next refresh. `callboard pref unset --workspace orchard workspace.color` returns to the automatic color.

## What a binding covers

Workspace profiles separate harness logins. When Callboard publishes a pair’s PR, it uses the GitHub CLI login of the shell running `callboard watch` for every workspace. Check `gh auth status` in that shell. Binding grove to another harness account does not switch the publisher. Git uses the repository’s push credentials.

In each new repository where a task will have a reviewer or editor, [install the review bridge](install.md) as in step 4. Worktrees of the same repository share the bridge.

To try grove in [First pair](first-pair.md), use a fresh initiative ID and substitute `--workspace grove` for `--workspace orchard`. If you enabled a lane, check its paths again after planning and before Start.

Source evidence · [callboard@17ba149:src/adapters/harness.ts:130](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/adapters/harness.ts#L130) · [callboard@17ba149:src/adapters/harness.ts:343](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/adapters/harness.ts#L343) · [callboard@17ba149:src/launch.ts:424](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/launch.ts#L424) · [callboard@17ba149:src/cli.ts:2481](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L2481) · [callboard@17ba149:src/cli.ts:3004](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L3004) · [callboard@17ba149:src/publish.ts:88](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/publish.ts#L88) · [callboard@17ba149:src/publish.ts:334](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/publish.ts#L334) · [callboard@17ba149:src/privacy.ts:18](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/privacy.ts#L18) · [callboard@17ba149:src/lanes.ts:834](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/lanes.ts#L834) · [callboard@17ba149:src/launch.ts:810](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/launch.ts#L810) · [callboard@9a268e0:src/core/colors.ts:23](https://github.com/thinkingfish/callboard/blob/9a268e0aa3259a4b5927d74b21e7d5b448a06d47/src/core/colors.ts#L23) · [callboard@9a268e0:src/colors.ts:14](https://github.com/thinkingfish/callboard/blob/9a268e0aa3259a4b5927d74b21e7d5b448a06d47/src/colors.ts#L14) · [callboard@9a268e0:src/cli.ts:3266](https://github.com/thinkingfish/callboard/blob/9a268e0aa3259a4b5927d74b21e7d5b448a06d47/src/cli.ts#L3266) · [callboard@9a268e0:src/console.html:176](https://github.com/thinkingfish/callboard/blob/9a268e0aa3259a4b5927d74b21e7d5b448a06d47/src/console.html#L176) · [callboard@9a268e0:src/console.html:210](https://github.com/thinkingfish/callboard/blob/9a268e0aa3259a4b5927d74b21e7d5b448a06d47/src/console.html#L210) · [callboard@9a268e0:test/cli-workspace-color.test.ts:25](https://github.com/thinkingfish/callboard/blob/9a268e0aa3259a4b5927d74b21e7d5b448a06d47/test/cli-workspace-color.test.ts#L25)

Workspace names · [callboard@eda5656:src/core/rename.ts:111](https://github.com/thinkingfish/callboard/blob/eda5656444b728d3f3c609608ffea4efb236c7eb/src/core/rename.ts#L111) · [callboard@eda5656:src/rename.ts:99](https://github.com/thinkingfish/callboard/blob/eda5656444b728d3f3c609608ffea4efb236c7eb/src/rename.ts#L99) · [callboard@eda5656:src/cli.ts:3429](https://github.com/thinkingfish/callboard/blob/eda5656444b728d3f3c609608ffea4efb236c7eb/src/cli.ts#L3429) · [callboard@eda5656:src/cli.ts:3461](https://github.com/thinkingfish/callboard/blob/eda5656444b728d3f3c609608ffea4efb236c7eb/src/cli.ts#L3461) · [callboard@eda5656:test/cli-workspace.test.ts:153](https://github.com/thinkingfish/callboard/blob/eda5656444b728d3f3c609608ffea4efb236c7eb/test/cli-workspace.test.ts#L153) · [callboard@eda5656:test/cli-workspace-rename.test.ts:366](https://github.com/thinkingfish/callboard/blob/eda5656444b728d3f3c609608ffea4efb236c7eb/test/cli-workspace-rename.test.ts#L366)
