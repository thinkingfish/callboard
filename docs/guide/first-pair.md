---
id: "first-pair"
kind: "workflow"
requires: ["accounts"]
teaches: ["initiative add", "task add", "plan", "start", "attention", "answer", "briefing show", "ack", "watch", "status", "probe", "agents", "briefing skip", "pref set"]
for: ["newcomer"]
---

# Run a first pair task through merge

Use a small change in a repository you control. Run the developer commands in the checkout where you installed the bridge. These examples assume a fresh initiative and a remote base branch named main. Substitute the actual task and question IDs that Callboard prints.

## Steps

1. The advisor starts its own Codex sessions by default. To try one pair without it, run `callboard pref set --workspace orchard advisor off` before starting the watcher. Start `callboard watch` in a second terminal with the same PATH and Callboard home. Leave it running through merge. In the repository terminal, create the initiative and queue one task.

   ```sh
   callboard initiative add harvest --workspace orchard --name "Harvest" --goal "Improve the setup notes" --repo .
   callboard task add harvest --template pair --title "Add a version check" --brief "Add a short note to README.md showing how to check the installed version of Git. Commit it and submit for review."
   callboard plan harvest.1
   ```

2. Read the plan. Check the branch, worktrees and each role’s harness and profile. The built-in pair uses Claude Code to write and Codex to review. If a workspace profile says **BLOCKED**, check for a missing directory. Correct the binding with [workspace set](accounts.md) and plan again. When ready, run `callboard start harvest.1`.
3. Check the profiles in `callboard agents --workspace orchard`. Run `callboard probe harvest.1.author` and use the command on its **open it:** line to verify the account inside the session. Repeat for `harvest.1.reviewer`. If you see a trust or permission dialog, check the path and answer there. Callboard leaves these decisions to you.
4. Follow **Next** in `callboard status`. The author works in its own checkout and sends a commit and named inputs to the reviewer. The watcher delivers prompts as they trade [review rounds](review.md). Look for questions in `callboard attention`. Answer with the number shown, for example `callboard answer Q1 "Use git --version."`.
5. When the reviewer reports no remaining findings or questions, the review has **converged**. In your checkout run `git diff main...BRANCH`, substituting the branch shown in status. Once you have read the change, run `callboard ack harvest.1`.
6. In parallel, the author waits for the advisor’s briefing before drafting the PR body. Read it with `callboard briefing show harvest.1` or skip it with `callboard briefing skip harvest.1`. With the advisor off, the author can draft immediately.
7. Find the PR-body question in `callboard attention`. Read the title and open the file named after **the body to approve**. Compare both with the diff. Request a rewrite with `callboard answer Q2 --comment "Name the command readers can try."` or approve with `callboard answer Q2 --approve`. Callboard pushes the reviewed commit and opens the PR.
8. Open the PR link from status. Check the live branch and target, feedback and checks. If status has a **Check** line, see [Decide whether a passing check covers this PR](checks.md). Merge on GitHub under your repository’s rules and confirm **Merged**.
9. Keep the watcher running. Once it sees the merge and your acknowledgment, it closes the task when all sessions can exit and no one is pausing the task to collect handoff notes. If **[merged]** remains in Attention, see [Resolve a PR alert or a task left after merge](publication.md).

```mermaid
flowchart TD
  A[Add task] --> P[Check plan and start] --> R[Review rounds] --> C[Review converges]
  C --> K[Read and acknowledge]
  C --> B[Advisor briefing if enabled] --> Q[Approve PR body]
  Q --> O[Callboard publishes] --> M[Merge on GitHub]
  M --> X[Watcher closes when sessions are ready]
  K --> X
```

**Figure 1. A first pair task with default delivery.** After you add, plan and start the task, the pair reviews it. At convergence you can read and acknowledge while the advisor briefs you and the author prepares the PR body. Approval allows publication. The watcher needs both acknowledgment and merge to close.

Source evidence · [callboard@17ba149:src/cli.ts:94](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L94) · [callboard@17ba149:src/cli.ts:106](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L106) · [callboard@17ba149:src/cli.ts:203](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L203) · [callboard@17ba149:src/launch.ts:424](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/launch.ts#L424) · [callboard@17ba149:src/cli.ts:3873](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L3873) · [callboard@17ba149:src/engine.ts:1597](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/engine.ts#L1597) · [callboard@17ba149:src/view.ts:224](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/view.ts#L224) · [callboard@17ba149:src/close.ts:151](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/close.ts#L151) · [callboard@17ba149:src/publish.ts:287](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/publish.ts#L287) · [callboard@17ba149:src/view.ts:758](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/view.ts#L758)
