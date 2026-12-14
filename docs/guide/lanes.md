---
id: "lanes"
kind: "extension"
requires: ["accounts"]
teaches: ["lanes show", "lanes run", "pref set", "private-check", "advisor reply"]
for: ["operator", "lead"]
---

# Inspect a workspace filesystem lane

## Steps

1. On a Linux host with bubblewrap, inspect `callboard lanes show orchard`. Read each bound path and its read/write mode. A shared profile can expose other work in that profile. Bind dedicated accounts before putting separate workspaces in lanes.
2. Run `callboard pref set --workspace orchard lanes.enabled on`. Preview the result with `callboard lanes show orchard` and try `callboard lanes run orchard -- pwd`. Check the repository, profile, shared tools and private temporary directory. The lane is fixed at launch. Existing sessions retain their original filesystem access.
3. For an advisor, enabling lanes removes ordinary idle standby as it can retire. A typed hold can keep a session present. A new briefing needs a lane with the case’s checkout and can take longer to start. Follow-ups on an existing case can reach the same advisor. Read the case file named in the assignment if supplied. If the prompt gives `advisor item` and the session cannot access that view, write the blocked read in the named answer file and send it with `callboard advisor reply C4 --file PATH` using the actual consult ID and path. To have a fresh session answer, the developer can restart the workspace advisor and ask again if the consult already has a reply.
4. For a PR body, have the author provide the task ID, commit, checkout and draft path. For branch `feature/results`, the draft is `../pr-bodies/feature-results.md` relative to the author worktree root. In the developer’s shell there, check `git rev-parse HEAD` and run `callboard private-check --task harvest.1 --file ../pr-bodies/feature-results.md`. Return findings to the author and inspect the submitted copy before approving. Private-name checking needs the database outside the lane.

Source evidence · [callboard@17ba149:src/core/prompts.ts:269](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/prompts.ts#L269) · [callboard@17ba149:src/followup.ts:95](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/followup.ts#L95) · [callboard@17ba149:src/cli.ts:1312](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L1312) · [callboard@17ba149:src/lanes.ts:763](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/lanes.ts#L763)
