---
id: "ideas"
kind: "core"
requires: ["first-pair"]
teaches: ["idea add", "idea list", "idea show", "idea accept", "idea queue", "idea answer", "idea done", "idea drop", "task move", "task after", "task later", "task hold", "task unhold", "status"]
for: ["newcomer", "operator"]
---

# Turn an idea into scheduled work

## Steps

1. With a workspace and initiative configured as in [First pair](first-pair.md), save an unscheduled request with `callboard idea add "Document the backup interval" --workspace orchard`. Read it with `callboard idea show I1`, replacing I1 with the ID returned. Use `callboard idea list --workspace orchard --all` to include completed and dropped ideas.
2. For a separate agent proposal, inspect `callboard idea show I2`. Accept it with `callboard idea accept I2` or decline with `callboard idea drop I2 --reason "Already covered by the operations guide."`. Only if an open idea needs a decision, record it with `callboard idea answer I2 "Use the daily interval."`.
3. Schedule the work with `callboard idea queue I1 --initiative harvest`. Its title and brief become defaults for the task. Inspect the printed task and plan it. Queue another task from the same idea if more work remains.

   A new task goes to the end of its initiative’s queue. `callboard status` shows the order and names the next task to start. To change it, run `callboard task move harvest.3 first`, or `last`, `before harvest.2` or `behind harvest.2`. In the console, use `:move harvest.3 first` or replace `first` with any of those positions. Read **next to start** for the eligible choice. A held, started or blocked task can be passed over. A session waiting for launch has a separate line. Moving the task changes initiative order alone. Callboard refuses to move a started or closed task. For `before` or `behind`, choose another queued task in the same initiative, outside the stack you’re moving.

   If a task needs another task’s work, link them with `callboard task after harvest.3 harvest.2`. A chain in the initiative appears as a stack, which merges from the bottom up and moves in the queue as one. In **Workstreams**, read the state beside each task and follow the vertical line down to the task that merges first.

   If harvest.3 and harvest.4 both depend on harvest.2 and you linked harvest.3 first, harvest.3 stands above harvest.2. On harvest.4, look for **Needs** `harvest.2, in another stack` in `callboard status`. The upper task can start [before the lower one merges](#build-on-a-task-that-has-not-merged). If you only prefer a later place in the queue, move the task and leave out the link.

   To wait for another task in the same repository without building on its branch, hold the queued task with `callboard task hold harvest.3`. Using `task after` would create a stack. When the other task finishes, release the hold yourself with `callboard task unhold harvest.3`. Callboard refuses to hold or release a started or closed task. If you decide you only want a later place in the queue, move the task before releasing it. It can start as soon as you release it.

   **After an upgrade**, list old waits with `callboard task later`. Keep real dependencies. Hold the task **before** removing any wait if it mustn’t start yet (`callboard task hold harvest.3`). For example, to turn only its wait for harvest.2 into queue order, run `callboard task later harvest.3 --for harvest.2`. Without `--for` you select all its open waits. A place alone can let it start even before harvest.2.

   A mixed list also shows links outside the initiative. There’s no shared queue for these. Including one refuses the whole conversion. Only if you want to drop even the order, use the listed command such as `callboard task after harvest.3 --clear orchard.1`. List again without `--workspace` for hidden names.
4. Read the linked tasks in `callboard idea show I1`. When their results satisfy the idea, mark it done with `callboard idea done I1`. A merged task alone leaves the idea open.

Source evidence · [callboard@17ba149:src/cli.ts:263](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L263) · [callboard@17ba149:src/cli.ts:1490](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L1490) · [callboard@17ba149:src/ideas.ts:318](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/ideas.ts#L318) · [callboard@17ba149:src/ideas.ts:393](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/ideas.ts#L393)

## Build on a task that has not merged

Say harvest.3 depends on harvest.2 in the same workspace, repository and base. Check **builds on** in `callboard status harvest.3`. An unheld upper pair can be **[ready]** at the lower author’s last converged implementation. With [early drafts](workspace.md#steps) enabled it also needs the lower PR open. An open PR alone won’t do. A solo upper task waits for completion, even before planning if its template is solo. With several dependencies one eligible branch must cover the others still needed.

**Read a fork in Workstreams.** If .2 builds on .1 and .3 on .2, follow that stack up from .1 in status or the console. If .4 also depends directly on .1, look for .1 as a separate need of .4. Don’t infer that .4 waits for .3.

`harvest.3` starts from the branch of `harvest.2`, at its standing converged implementation. Its PR goes into that branch, so it shows only its own changes. A task that waits for a solo task, a task in another repository or a task with another base still waits for the merge and starts from its own base.

**When `harvest.2` changes**, Callboard waits until that change converges. Then it asks the author of `harvest.3` for a rebase, with the commands to run. If the rebase is clean and leaves the task’s own changes the same, its review still counts and only the tests run again. Otherwise the reviewer checks it. Callboard then pushes the rebased branch over the commit it had pushed before.

**Merge from the bottom up.** An upper PR stays a draft, even if you approve it as ready, and the **Check** line says which PR it waits for. When the lower PR merges, Callboard sets the upper one to merge into the base branch and asks its author for one more rebase. After that is pushed, the PR is marked ready if you had approved it as ready. A text you approved still stands. If the task’s own changes differ since then, **[converged]** names the files.

**Keep the lower branch** on GitHub until Callboard has moved the upper PR off it, usually a pass or two after the merge. Merge without `--delete-branch`. GitHub closes a PR when its base branch is deleted that way or by a push, and can’t reopen it while the branch is gone. The **Check** line of the lower PR reminds you. If it happens, **[pr-closed]** gives the commands that bring the PR back. The repository setting that deletes branches after a merge is safe: GitHub then moves the upper PR itself.

- **If a [publish] item says the branch on GitHub is at a commit Callboard did not push**, look at that commit first. To let the rebased branch replace it, run the `callboard pr retry harvest.3 --over COMMIT` it gives. This lets that push replace that one commit. If the branch is rebased again first, you are asked again.
- **If it says the branch is the default branch, or that origin also pushes to a path on this machine**, Callboard won’t rewrite the branch. Correct the setting it names, then run `callboard pr retry harvest.3`.
- **If it says the PR is ready for review**, someone marked an upper PR ready before it could go into the lower branch, where anyone could then merge it. Run the `gh pr ready --undo` command it gives, then `callboard pr retry harvest.3`.
- **If you see [stack]**, a lower task was parked, closed without a merge or sent back to a new plan, or its PR was closed. The upper author has been told and keeps working. To go on without the lower task, run `callboard task after harvest.3 --clear harvest.2`. To keep it, resume or reopen the lower task.
- **If you close the lower task right after its PR merges**, nothing is lost. Callboard reads the PR as it closes the task, and goes on reading it while an open task builds on its branch. The upper author is asked to rebase once the merge is seen. If GitHub can’t be reached, the close still goes through, and **[github]** names the PR until it can be read.
- **If [stack] says a PR was merged into another branch than the base**, the tasks that wait for it keep waiting. Bring its work into the base with a merge commit and fetch the base, or clear the link with the command it gives. Once Callboard finds the work in the base, the item goes away and the waiting tasks go on.
- **To link a task that is already running**, use the same `callboard task after` command. Its author is asked to rebase onto the lower branch. If its PR is already marked ready, Callboard refuses the link and gives the `gh pr ready --undo` command to run first.
- **To test an upper PR on the base branch as it is now**, run `callboard ci run harvest.3 --after harvest.2`. The result is for information. You can’t merge on it. Where CI runs the full check, Callboard also tests a PR again by itself when the base branch moves, but an upper one only once its PR goes into that branch and its author has rebased it.

**To see what the whole stack is for**, run `callboard stack show harvest.3`, or press `s` on the task in the console. The advisor keeps [one overview for the stack](advisor.md#read-a-stacks-overview).

Keep the tasks of a stack to different files where you can. If a lower task edits code that an upper one moves, every rebase needs a review.

Operator decisions · [callboard@fe26427:src/queue.ts:222](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/queue.ts#L222) · [callboard@fe26427:src/queue.ts:311](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/queue.ts#L311) · [callboard@fe26427:src/queue.ts:198](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/queue.ts#L198) · [callboard@fe26427:src/stackwork.ts:83](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/stackwork.ts#L83) · [callboard@fe26427:src/core/stackwork.ts:37](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/core/stackwork.ts#L37) · [callboard@fe26427:src/console.html:1080](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/console.html#L1080)

Guide sources · [callboard@0080f65:src/console.html:1074](https://github.com/thinkingfish/callboard/blob/0080f65c28c480255234ab854f72825b3347ed9e/src/console.html#L1074) · [callboard@0080f65:src/console.html:7451](https://github.com/thinkingfish/callboard/blob/0080f65c28c480255234ab854f72825b3347ed9e/src/console.html#L7451) · [callboard@0080f65:src/core/stacks.ts:33](https://github.com/thinkingfish/callboard/blob/0080f65c28c480255234ab854f72825b3347ed9e/src/core/stacks.ts#L33) · [callboard@0080f65:src/queue.ts:222](https://github.com/thinkingfish/callboard/blob/0080f65c28c480255234ab854f72825b3347ed9e/src/queue.ts#L222)
