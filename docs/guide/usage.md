---
id: "usage"
kind: "extension"
requires: ["first-pair"]
teaches: ["agents", "usage", "usage export", "task skills-off", "task add"]
for: ["operator"]
---

# Read usage, quotas and skill comparisons

## Steps

1. Run `callboard agents --workspace orchard`. Read each profile’s reported quota windows, percentage used and reset time where available. Callboard’s observed use is only part of an account that also runs sessions elsewhere. An absent reading is unknown.
2. Run `callboard usage --workspace orchard --since 7d --rows task --cols role --top 3`. The headline and profile line cover the entire filtered selection. The table groups smaller rows under **other**. With a column dimension, read the totals row for each column. For example, a $4 estimate with 2,000 unpriced tokens and profiles at $3 and $1 means 75% and 25% of priced spend. The estimate excludes those 2,000 tokens.
3. To compare skill use, queue two tasks with the same brief, base revision, template, roles and profiles on distinct branches. Pin the same base with `--base` and the same commit ID on both `task add` commands. Before starting the off task, run `callboard task skills-off harvest.4 exact-skill-name` with the name shown by the harness. Confirm the switch in the plan, status and launch log. Run both. Inspect `callboard usage --workspace orchard --rows task --cols skill --measure coverage`. A denied attempt in the transcript shows that the restriction mattered. If the on task never invoked the skill, the pair compares availability only.
4. For one skill, if one profile has 3 hits in 4 turns and the other 1 in 6, overall coverage is 4 in 10 (40%). Compare hit and turn counts. For token or cost breakdowns, one turn can count under each skill it used.
5. Run `callboard usage export --workspace orchard --csv` for call and token-class rows, or add `--turns` for turn records. To combine exports across the workspace rename, read the CSV header or JSON key. For example, old `{"client":"client"}` and current `{"workspace":"client"}` both name the workspace **client**. Select the current key when present and preserve the value.

Source evidence · [callboard@17ba149:src/cli.ts:479](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L479) · [callboard@17ba149:src/usage.ts:321](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/usage.ts#L321) · [callboard@17ba149:src/usage.ts:384](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/usage.ts#L384) · [callboard@17ba149:src/usage.ts:486](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/usage.ts#L486) · [callboard@17ba149:src/cli.ts:483](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L483)
