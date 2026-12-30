---
id: "ideas"
kind: "core"
requires: ["first-pair"]
teaches: ["idea add", "idea list", "idea show", "idea accept", "idea queue", "idea answer", "idea done", "idea drop", "task move", "task after", "task later"]
for: ["newcomer", "operator"]
---

# Turn an idea into scheduled work

## Steps

1. With a workspace and initiative configured as in [First pair](first-pair.md), save an unscheduled request with `callboard idea add "Document the backup interval" --workspace orchard`. Read it with `callboard idea show I1`, replacing I1 with the ID returned. Use `callboard idea list --workspace orchard --all` to include completed and dropped ideas.
2. For a separate agent proposal, inspect `callboard idea show I2`. Accept it with `callboard idea accept I2` or decline with `callboard idea drop I2 --reason "Already covered by the operations guide."`. Only if an open idea needs a decision, record it with `callboard idea answer I2 "Use the daily interval."`.
3. Schedule the work with `callboard idea queue I1 --initiative harvest`. Its title and brief become defaults for the task. Inspect the printed task and plan it. Queue another task from the same idea if more work remains.

   A new task goes to the end of its initiative’s queue. `callboard status` shows the order and names the next task to start. To change it, run `callboard task move harvest.3 first`, or `last`, `before harvest.2` or `behind harvest.2`.

   If a task needs another task’s work, link them with `callboard task after harvest.3 harvest.2`. Linked tasks are drawn as a stack, which merges from the bottom up and moves in the queue as one. If you only want a task done later, move it and leave out the link. To replace an existing link with a place in the queue, run `callboard task later` for the list, then the `callboard task later` command it gives for that task. A link to a task in another initiative has no place to become. For it the list gives `callboard task after harvest.3 --clear orchard.1`, which removes the link and keeps no order between the two. After either command, a task that waits for nothing else can start at once, even before the other. To keep it back, run `callboard task hold harvest.3`.
4. Read the linked tasks in `callboard idea show I1`. When their results satisfy the idea, mark it done with `callboard idea done I1`. A merged task alone leaves the idea open.

Source evidence · [callboard@17ba149:src/cli.ts:263](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L263) · [callboard@17ba149:src/cli.ts:1490](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L1490) · [callboard@17ba149:src/ideas.ts:318](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/ideas.ts#L318) · [callboard@17ba149:src/ideas.ts:393](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/ideas.ts#L393)
