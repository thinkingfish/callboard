---
id: "solo"
kind: "workflow"
requires: ["first-pair"]
teaches: ["task add", "done", "report show", "ack", "close", "plan", "start"]
for: ["operator"]
---

# Run a chore with one worker

## Steps

1. For an inventory that ends in a report, run `callboard task add harvest --template solo --title "Inventory setup examples" --brief "List the setup examples and report any missing prerequisite."`. Use its printed task ID in place of harvest.2 below. Solo work needs no review bridge.
2. Run `callboard plan harvest.2`, then `callboard start harvest.2`. Without a plan, `start` refuses and names the `plan` command. Answer any question in Attention. The worker writes its report and runs `callboard done --task harvest.2 --note-file report.md` from its checkout. If it cannot complete the chore, it adds `--outcome no-go` and explains why in the report.
3. At **[finished]** or **[no-go]**, read `callboard report show harvest.2`. Acknowledge it with `callboard ack harvest.2` if you want to keep the task open. When finished, run `callboard close harvest.2`.

Source evidence · [callboard@17ba149:src/cli.ts:406](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L406) · [callboard@17ba149:src/cli.ts:526](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L526) · [callboard@17ba149:src/cli.ts:250](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L250) · [callboard@17ba149:src/cli.ts:413](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L413)
