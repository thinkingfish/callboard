---
id: "first-pair"
kind: "workflow"
requires: ["accounts"]
teaches: ["initiative add", "task add", "plan", "start", "attention", "answer", "briefing show", "ack", "close"]
for: ["newcomer", "lead"]
---

# Run a first pair task through merge

Use a small change in a repository you control. Run the developer commands in the checkout where you installed the bridge. These examples assume a fresh initiative and a remote base branch named main. Substitute the actual task and question IDs that Callboard prints.

## Steps

1. Start `callboard watch` in a second terminal with the same PATH and Callboard home. Leave it running through merge. In the repository terminal, create the initiative and queue one task.

   ```sh
   callboard initiative add harvest --workspace orchard --name "Harvest" --goal "Improve the setup notes" --repo .
   callboard task add harvest --template pair --title "Add a version check" --brief "Add a short note to README.md showing how to check the installed version of Git. Commit it and submit for review."
   callboard plan harvest.1
   ```

2. Inspect the branch, worktrees, profiles and roles. Start with `callboard start harvest.1`. With the built-in pair, Claude Code authors and Codex reviews. The author edits its own checkout. The reviewer receives the submitted revision and explicitly named inputs. If the harness displays a trust dialog, inspect the path and answer in that session. Use `callboard status` to follow **Next**.
3. Open `callboard attention`. If a participant asks a question, run `callboard answer Q1 "Use git --version."` with the actual question number and your answer. The watcher relays it. For an initiative with delivery off, run `callboard relay show harvest.1`, paste the prompt into its named session and acknowledge the trigger shown in Attention with `callboard relay done`. Follow [Review exchange](review.md) if findings arrive. At convergence, read the change and `callboard ack harvest.1`.
4. If the advisor is enabled, read `callboard briefing show harvest.1` when ready. Open the author’s PR-body question in Attention and compare the proposed public text with the reviewed diff. Request a rewrite with `callboard answer Q2 --comment "Name the command readers can try."` or authorize publication with `callboard answer Q2 --approve`. Callboard pushes the reviewed commit and opens the PR.
5. Find the PR in `callboard status`. Check the PR’s live head and base, its checks and any review feedback. Follow the **Check** line where present. When ready, open the PR link and use GitHub’s merge control under your repository’s policy. Confirm that the PR shows **Merged**. Leave the watcher running. After it sees the merge and the sessions finish, inspect Attention for any remaining close condition. [Merged tasks and conflicts](publication.md) explains those conditions.

Source evidence · [callboard@17ba149:src/cli.ts:103](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L103) · [callboard@17ba149:src/cli.ts:205](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L205) · [callboard@17ba149:src/publish.ts:1](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/publish.ts#L1) · [callboard@17ba149:src/prwatch.ts:357](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/prwatch.ts#L357)
