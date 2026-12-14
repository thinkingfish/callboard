---
id: "ideas"
kind: "core"
requires: ["workspace"]
teaches: ["idea add", "idea list", "idea show", "idea accept", "idea queue", "idea answer", "idea done", "idea drop"]
for: ["newcomer", "operator", "lead"]
---

# Turn an idea into scheduled work

## Steps

1. With a workspace and initiative configured as in [First pair](first-pair.md), save an unscheduled request with `callboard idea add "Document the backup interval" --workspace orchard`. Read it with `callboard idea show I1`, replacing I1 with the ID returned. Use `callboard idea list --workspace orchard --all` to include completed and dropped ideas.
2. Read a proposal’s source, brief and blocker. For an agent’s proposal you want to own, run `callboard idea accept I1`. To decline, run `callboard idea drop I1 --reason "Already covered by the operations guide."`. For an open idea waiting on a decision, record it with `callboard idea answer I1 "Use the daily interval."`.
3. Schedule the work with `callboard idea queue I1 --initiative harvest`. Its title and brief become defaults for the task. Inspect the printed task and plan it. Queue another task from the same idea if more work remains.
4. Read the linked tasks in `callboard idea show I1`. When their results satisfy the idea, mark it done with `callboard idea done I1`. A merged task alone leaves the idea open.

Source evidence · [callboard@17ba149:src/cli.ts:270](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L270) · [callboard@17ba149:src/cli.ts:1490](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L1490)
