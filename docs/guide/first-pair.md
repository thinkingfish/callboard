---
id: "first-pair"
kind: "workflow"
requires: ["accounts"]
teaches: ["initiative add", "task add", "plan", "start", "attention", "answer", "briefing show", "ack", "watch", "status", "probe", "agents", "briefing skip", "pref set", "release", "lanes show"]
for: ["newcomer"]
---

# Run a first pair task through merge

Use a small change in a repository you control. Run the developer commands in the checkout where you installed the bridge. These examples assume a fresh initiative and a remote base branch named main. For another base, such as `release`, add `--base release` to `callboard task add` and use `origin/release` in the diff below. Substitute the actual task and question IDs that Callboard prints.

## Steps

1. If you need filesystem isolation, [enable the workspace lane](accounts.md) before starting the watcher. The advisor starts its own Codex sessions by default. To try one pair without it, run `callboard pref set --workspace orchard advisor off` before starting the watcher. Start `callboard watch` in a second terminal with the same PATH and Callboard home. Leave it running through merge. In the repository terminal, create the initiative and queue one task.

   ```sh
   callboard initiative add harvest --workspace orchard --name "Harvest" --goal "Improve the setup notes" --repo .
   callboard task add harvest --template pair --title "Add a version check" --brief "Add a short note to README.md showing how to check the installed version of Git. Commit it and submit for review."
   callboard plan harvest.1
   ```

2. Read the plan. Check the branch, worktrees and each role’s harness and profile. The built-in pair uses Claude Code to write and Codex to review. If a workspace profile says **BLOCKED**, check for a missing directory. Correct the binding with [workspace set](accounts.md) and plan again. If using a lane, recheck `callboard lanes show orchard` now that the repository is registered. Resolve unexpected shared paths before proceeding. When ready, run `callboard start harvest.1`.
3. Check the profiles in `callboard agents --workspace orchard`. Run `callboard probe harvest.1.author` and use the command on its **open it:** line to verify the account inside the session. Repeat for `harvest.1.reviewer`. If you see a trust or permission dialog, check the path and answer there. Callboard leaves these decisions to you.

   Sending a prompt yourself pauses automatic delivery to that session. If it runs Codex, wait for the answer to your last message, then [check for idle](attention.md) with `callboard probe` for that participant. Codex reports your message at the end of the turn. Check `callboard attention` for **[typed]** and clear the hold with `callboard release harvest.1.author` or `callboard release harvest.1.reviewer`, as appropriate. If you released before the turn ended, check for a new hold and release again.
4. Follow **Next** in `callboard status`. The author works in its own checkout and sends a commit and named inputs to the reviewer. The watcher delivers prompts as they trade [review rounds](review.md). Look for questions in `callboard attention`. Answer with the number shown, for example `callboard answer Q1 "Use git --version."`.
5. When the reviewer reports no remaining findings or questions, the review has **converged**. If the author [submitted a plan first](review.md), this step applies once the implementation converges. Look for **review converged** in `callboard status` and **[converged]** under **Finished work to read** in `callboard attention`. In your checkout run `git diff origin/main...BRANCH`, replacing `BRANCH` with the task branch shown in status. Once you have read the change, run `callboard ack harvest.1`.
6. In parallel, the author waits for the advisor’s briefing before drafting the PR body. Read it with `callboard briefing show harvest.1` or skip it with `callboard briefing skip harvest.1`. With the advisor off, the author can draft immediately. Only the briefing your PR-body approval showed can appear as a comment on the PR Callboard opens (see [Advisor](advisor.md) step 2). Nothing waits for you to read it.
7. Find the PR-body question in `callboard attention`. Read the title and open the file named after **the body to approve**. Compare both with the diff. Check `gh auth status` before approving because Callboard publishes with your GitHub CLI login. Request a rewrite with `callboard answer Q2 --comment "Name the command readers can try."` or approve with `callboard answer Q2 --approve`. Callboard pushes the reviewed commit and opens the PR.
8. Open the PR link from status. Check the live branch and target, feedback and checks. Callboard recognizes a `check` script in `package.json` or a `check` target in the Makefile. With no declared or recorded check, you may see no **Check** line. If one appears, see [Decide whether a passing check covers this PR](checks.md). Merge on GitHub under your repository’s rules and confirm **Merged**.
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

Source evidence · [callboard@0c4e016:src/cli.ts:102](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L102) · [callboard@0c4e016:src/cli.ts:114](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L114) · [callboard@0c4e016:src/cli.ts:211](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L211) · [callboard@0c4e016:src/launch.ts:427](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/launch.ts#L427) · [callboard@0c4e016:src/cli.ts:4332](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L4332) · [callboard@0c4e016:src/engine.ts:1671](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/engine.ts#L1671) · [callboard@0c4e016:src/view.ts:228](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/view.ts#L228) · [callboard@0c4e016:src/close.ts:151](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/close.ts#L151) · [callboard@0c4e016:src/publish.ts:287](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/publish.ts#L287) · [callboard@0c4e016:src/view.ts:766](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/view.ts#L766) · [callboard@0c4e016:src/engine.ts:351](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/engine.ts#L351) · [callboard@0c4e016:src/cli.ts:231](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L231) · [callboard@0c4e016:src/launch.ts:230](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/launch.ts#L230) · [callboard@0c4e016:src/view.ts:73](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/view.ts#L73) · [callboard@0c4e016:src/core/attention.ts:17](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/attention.ts#L17) · [callboard@0c4e016:src/core/check.ts:83](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/check.ts#L83) · [callboard@0c4e016:src/scope.ts:228](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/scope.ts#L228) · [callboard@0c4e016:src/engine.ts:358](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/engine.ts#L358) · [callboard@0c4e016:src/cli.ts:3748](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L3748) · [callboard@0c4e016:src/cli.ts:4330](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L4330) · [callboard@0c4e016:src/briefingpost.ts:39](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/briefingpost.ts#L39)
