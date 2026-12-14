---
id: "lanes"
kind: "extension"
requires: ["first-pair"]
teaches: ["lanes show", "lanes run", "pref set", "private-check"]
for: ["operator"]
---

# Inspect a workspace filesystem lane

## Steps

1. On a Linux host with bubblewrap, inspect `callboard lanes show orchard`. Read each bound path and its read/write mode. A shared profile can expose other work in that profile. Bind dedicated accounts before putting separate workspaces in lanes.
2. Run `callboard pref set --workspace orchard lanes.enabled on`. Inspect `callboard lanes show orchard` again. From your developer shell, try `callboard lanes run orchard --cwd PATH -- pwd` with the absolute path of the initiative repository. Check the repository, profile, shared tools and private temporary directory. A lane is fixed at launch. Existing sessions keep their previous access.
3. For separation in both directions, repeat for grove. Each workspace has its own advisor pool and memory. Callboard stores memory by workspace in its database and keeps advisor working files under `advisors/<workspace>/` in the Callboard home. In each preview read **Absent**, inspect warnings and check that no bound path contains the other workspace’s repository or profiles. Separate overlapping directories before launching. An [agy advisor](advisor.md) still reaches the desktop’s unlocked secret service across workspaces. See [Advisors in a lane](advisor.md#advisors-in-a-lane) for existing sessions and follow-up questions.
4. As developer, outside the lane, have the author provide the task ID, commit, checkout and draft path. For branch `feature/results`, the draft is `../pr-bodies/feature-results.md` relative to the author worktree root. In the developer’s shell there, check `git rev-parse HEAD` and run `callboard private-check --task harvest.1 --file ../pr-bodies/feature-results.md`. Return findings to the author and inspect the submitted copy before approving. Private-name checking needs the database outside the lane.

Source evidence · [callboard@17ba149:src/core/prompts.ts:269](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/prompts.ts#L269) · [callboard@17ba149:src/followup.ts:95](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/followup.ts#L95) · [callboard@17ba149:src/cli.ts:1312](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L1312) · [callboard@17ba149:src/lanes.ts:763](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/lanes.ts#L763) · [callboard@17ba149:src/lanes.ts:706](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/lanes.ts#L706) · [callboard@17ba149:src/lanes.ts:824](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/lanes.ts#L824) · [callboard@17ba149:src/cli.ts:3056](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L3056) · [callboard@17ba149:src/advisor.ts:236](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/advisor.ts#L236) · [callboard@17ba149:src/advisor.ts:1898](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/advisor.ts#L1898)
