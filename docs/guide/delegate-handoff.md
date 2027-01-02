---
id: "delegate-handoff"
kind: "extension"
requires: ["delegation"]
teaches: ["instruction add", "instruction change", "instruction use", "instruction list", "instruction end", "delegate handoff", "worknote add", "worknote change", "worknote list", "worknote done", "ask", "answer", "answered", "log", "delegate list", "initiative list"]
for: ["operator"]
---

# Resume a lead’s work and audit instructions

In [Grant specific actions to a lead](delegation.md), you gave `orchard-lead` a **delegation** with `delegate add`. That guide calls it a grant. Callboard checks this delegation before letting the lead run commands such as `start`.

A **standing instruction** (G1, G2, …) records what you told the lead. Use `grant` for permission beyond those commands, `rule` for a requirement, `preference` for what you prefer and `setup` for a fact about your environment. The lead follows these directions. Adding or ending a `grant` instruction leaves the lead’s command authority unchanged.

Use the same [Callboard home](install.md) in every terminal, including a fresh session. Export the same `CALLBOARD_HOME` path in each or leave it unset throughout to use the default. Run **Delegate** steps in the lead’s own session, which you started yourself. Callboard treats that terminal as the developer’s shell, so name the lead with `--as orchard-lead`. [Participants launched by Callboard](#who-can-write-the-record) use their assigned identity.

Each workspace keeps separate instructions, notes and handoffs. Run a handoff in each. G, F and Q IDs are unique across this home. Substitute your IDs for G1, F1 and Q1.

As developer, run `callboard delegate list` without `--workspace` to see delegations across all workspaces. Look for `orchard-lead`. Workspace and repository rows name the workspace directly. A row like `orchard-lead  initiative harvest` gives the initiative ID. Run `callboard initiative list` to match each active initiative to its workspace, here `harvest` to `orchard`.

Callboard can infer the workspace if the lead holds delegations in only one. If it serves several, follow these rules.

- **Delegate, in a terminal you started yourself.** Include `--workspace orchard` on every Callboard command in your steps, even with a G or F ID. Omitting it lists the workspaces and stops the command. Callboard also refuses an ID from a different workspace.
- **Developer.** Include `--workspace orchard` on `instruction add --agent orchard-lead` and your `delegate handoff orchard-lead` preview. For your commands that name a G or Q ID, leave off `--workspace`. The ID alone selects the record. `instruction change` and `instruction end` ignore the flag, `answered Q1` rejects it and `answer Q1` saves it as part of your reply. Without the flag, `instruction list` and `worknote list` span workspaces. Each group’s heading names the lead and workspace.

## Steps

1. **Developer.** Check `callboard delegate list --workspace orchard`. If you removed the example delegation, [audit the retained record in step 4](delegation.md) before you restore it with `callboard delegate add orchard-lead --what ready,converged --initiative harvest`. Give the lead permission to draft a follow-up. Use the G number printed by `add` in `change`.

   ```sh
   callboard instruction add --agent orchard-lead --workspace orchard --kind grant --topic Drafts "Draft follow-up briefs."
   callboard instruction change G1 --text "Draft setup briefs and ask before queuing them."
   ```

   Leave G1 unlimited. On add or change, choose at most one limit. With `--until 2d` the instruction expires in two days. With `--tasks harvest.1,harvest.2` it applies only to those existing workspace tasks and ends when every task it names has closed.

2. **Delegate.** Record a baseline. Find G1 under **Standing instructions** with the revised text. On the first recording for this name and workspace, you get all previous answers and no notices about instructions that already stopped.

   ```sh
   callboard delegate handoff --as orchard-lead --workspace orchard
   ```

   In the lead’s terminal, draft a brief and report your use of G1. Save a promise with `worknote add`, then use its F number to clarify it.

   ```sh
   draft=$(mktemp -d)/brief.md
   printf '# Setup check\n\nDocument how to check the Node version.\n' > "$draft"
   callboard instruction use G1 --as orchard-lead --workspace orchard --note "Drafted the Node setup check."
   callboard worknote add --as orchard-lead --workspace orchard --kind promise "Review the setup draft."
   callboard worknote change F1 --as orchard-lead --workspace orchard "Check the Node draft against the developer’s answer."
   ```

   The `instruction use` output ends with `(1 use)`. You can omit `--note` and optionally name a task with `--task harvest.1`. For a task-limited instruction, you must name one of its tasks.

   Only the delegate writes working notes. Choose `waiting`, `promise`, `check` or `note` and optionally add `--task harvest.1` when creating one. The kind determines which heading the note appears under in the handoff. To update a delegated item’s status, use [`callboard note`](delegation.md) separately.

3. **Delegate, in the same shell.** Ask before a task exists. Repeat `--file` for up to five files. The output starts with “question queued for the developer” and names the files Callboard copied. Each read-only copy preserves the file as it was when you asked.

   ```sh
   callboard ask --as orchard-lead --workspace orchard --file "$draft" "Should we queue the Node setup check?"
   ```

4. **Developer.** After the next watcher pass (or `callboard tick`), open the URL from `callboard console --workspace orchard` or use `callboard console` for all workspaces. When you omit `--workspace`, each **Standing instructions** pane names its workspace.

   Type `:2` and press Enter for **Attention**. Under **Questions for you**, look for an item beginning `Q1 from orchard-lead, delegate in orchard`. The question, `Should we queue the Node setup check?`, stands apart below it, followed by the attachment path. Use `h` and `l` for the previous and next panes or `j` and `k` to move down and up.

   With the question selected, press `a` to read the rendered draft in the answer dialog. The cursor starts in the answer box, so type “Keep it as a draft.” there. Enter adds a line. Press Tab until **Send answer** has focus. If a question has an advisor box beside it, Tab goes through that box too. Press Enter to send, or click **Send answer**. If you pressed Esc to leave the box, press `i` or `c` to return to it.

   Alternatively, answer in another terminal using the Q number from `callboard attention --workspace orchard`.

   ```sh
   callboard answer Q1 "Keep it as a draft."
   ```

   If you already replied in the lead’s conversation, record that reply instead. Run `callboard answered Q1 --note "Keep it as a draft."` in the shell or type `:answered Q1 Keep it as a draft.` in the console and press Enter. Attention shows this command too. Without the note, a fresh session sees only “(answered in the terminal)”.

   Callboard saves the reply for the handoff without sending it to any session. To alert a running lead, tell it in its conversation to check its handoff. For this walkthrough, ask it to run `callboard delegate handoff --as orchard-lead --workspace orchard --peek` so the notices remain for step 7.

5. **Developer.** Type `:6` and press Enter for **Delegated**. Below any held items, find the **Standing instructions** pane for `orchard-lead` in `orchard`. Check G1’s use count and last use date, the open note count and the handoff preview command. In the shell, read the revised promise and audit usage before ending G1. Once an instruction stops applying, even `--all` omits its usage figures.

   ```sh
   callboard worknote list --agent orchard-lead --workspace orchard
   callboard instruction list --agent orchard-lead --workspace orchard --all --log
   ```

   As developer, use `--agent orchard-lead` to select the lead’s records. The lead uses `--as orchard-lead` for both lists, for example `callboard instruction list --as orchard-lead --workspace orchard`.

   The list and console show how many uses the lead reported and the date of the last one, along with the task named in that last report, if any. For a use with `--task harvest.1`, read its `--note` in `callboard log harvest.1`. The example use names no task, so no Callboard command shows its note. Look for frequently used `grant` instructions when proposing new delegation kinds. Callboard never turns an instruction into a delegation automatically.

   To withdraw G1 in the console, type `:instruction end G1 Drafting is finished`. The reason after the ID is optional. For a shortcut, move to the lead’s **Standing instructions** pane with the keys from step 4 and press `a`. Navigation selects the whole pane. The shortcut fills the command line with `:instruction end` and the **first** instruction’s ID. Check the ID, edit it if needed and press Enter. Alternatively, withdraw G1 in the shell.

   ```sh
   callboard instruction end G1 --because "Drafting is finished"
   ```

   Repeat the instruction list. By default it shows instructions in force. With `--all`, look for G1 marked as ended. This view also identifies expired instructions and those whose tasks have all closed.

   With or without `--all`, `--log` shows every add, change and manual end, including who acted and why. Expiry and task closure add no log entry. The log also omits uses and their notes. You can give a reason with `--because` on add or change. Otherwise the log says “set by the developer” or “changed by the developer”.

   Ending G1 sends no alert either. For this walkthrough, ask the lead in its conversation to preview again and check the withdrawal and your reason.

6. **Developer.** Preview with `callboard delegate handoff orchard-lead --workspace orchard`. In **Questions to the developer**, find Q1’s reply under **Answered since the last handoff**. Look for G1 under **Ended since the last handoff** and F1 under **Working notes**.

7. **Delegate.** Start a fresh session in any harness with the same home, workspace and delegate name. Check at startup and whenever the developer mentions news. Preview with `--peek` as often as you like. **Record once per check** after reading the notices and saving anything you’ll need later with `worknote add`. The final command here repeats the recording just to show which updates disappear. To read an answer again after that, run `callboard delegate handoff --as orchard-lead --workspace orchard --answers`. It lists every answer and records nothing.

   ```sh
   callboard delegate handoff --as orchard-lead --workspace orchard --peek
   callboard delegate handoff --as orchard-lead --workspace orchard
   callboard delegate handoff --as orchard-lead --workspace orchard
   ```

   The table shows what each handoff in steps 6 and 7 displays.

   | Run | Q1’s answer | G1’s withdrawal | Promise F1 |
   | --- | --- | --- | --- |
   | Developer preview | Shown | Shown | Shown |
   | Delegate `--peek` | Shown | Shown | Shown |
   | First recording after the changes | Shown | Shown | Shown |
   | Second recording after the changes | Gone | Gone | Shown until marked done |

   Both previews leave the notices for the next recording. Any session recording as `orchard-lead` in `orchard` can consume them. After that recording, no delegate command can retrieve Q1’s answer. Save it with `worknote add` before recording if you’ll need it again. Callboard compares the IDs of answered questions and stopped instructions it reads with those in the last recording for that name and workspace. Changes made after that read appear next time.

   If an earlier session recorded Q1’s answer, Q1 appears in neither the open nor the answered list. If that session didn’t save the reply, or if you see only “(answered in the terminal)”, ask again with `callboard ask --as orchard-lead --workspace orchard "Should we queue the Node setup check?"`. Check the new question’s answer with `--peek` before acting.

   Check that the brief is still a draft, then close F1 and verify it leaves the open list.

   ```sh
   callboard worknote done F1 --as orchard-lead --workspace orchard --note "Kept as a draft."
   callboard worknote list --as orchard-lead --workspace orchard
   ```

## Find your work in the handoff

- **Delegations** gives the kinds and scope. **Standing instructions** lists current directions. Under **Ended since the last handoff**, check which instructions the developer or lead ended, which expired and which stopped because all their tasks closed.
- **Working notes** groups open notes by kind. **Questions to the developer** lists open questions, then new replies under **Answered since the last handoff**.
- **Items you hold** lists the Attention items your delegation covers and the commands to run. Skip anything under **Back with the developer**. Those items went stale or the developer took them back.
- **Tasks you follow** gives each task’s stage and why you follow it (an open working note, a held item or a status you posted on an open task in the past seven days). **To resume** gives workspace-specific commands to refresh instructions, notes and held items.

## Who can write the record?

**Delegate.** You can add any kind of instruction for yourself and change or end any active instruction for you, including one the developer added. Use `--as` and quote the developer’s actual words in `--because` each time. The developer can see your changes with `instruction list --log`. Recording a `preference` or `grant` instruction leaves Callboard settings and delegations unchanged. Here the developer asked for short drafts.

```sh
callboard instruction add --as orchard-lead --workspace orchard --kind preference --topic Length "Use short drafts." --because "Keep drafts short"
```

**Participant launched by Callboard.** Check with `printenv CALLBOARD_PARTICIPANT CALLBOARD_TASK`. A launched session has a participant ID and a task ID. For your assigned agent name, look for `--as` in your task briefing. If that name holds a delegation in the task’s workspace, Callboard supplies both name and workspace for `instruction`, `worknote` and `delegate handoff`. Without that delegation, Callboard refuses these commands.

You can omit `--as` and `--workspace`. Callboard accepts only your own name and your task’s workspace. `instruction use` never infers the task. Pass `--task "$CALLBOARD_TASK"` to report a use on your task, checking that any task limit includes it.

Ask on your own task with `callboard ask --task "$CALLBOARD_TASK" "Should I revise the draft?"`. Quote only the question. Put what it rests on in `--context "TEXT"` or `--context-file PATH`, and it shows below the question. Only a terminal Callboard didn’t launch, such as the lead’s own, can ask without a task.

A launched session cannot reach another workspace. Ask the developer on your task for help. If `orchard-lead` also serves `grove`, the developer can preview that handoff with `callboard delegate handoff orchard-lead --workspace grove`. To record it, the developer can start the lead in a separate terminal outside Callboard and have it run `callboard delegate handoff --as orchard-lead --workspace grove`.

Source evidence · [callboard@0c4e016:src/delegate.ts:17](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/delegate.ts#L17) · [callboard@0c4e016:src/cli.ts:1500](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L1500) · [callboard@0c4e016:src/cli.ts:1619](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L1619) · [callboard@0c4e016:src/core/standing.ts:76](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/standing.ts#L76) · [callboard@0c4e016:src/cli.ts:1718](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L1718) · [callboard@0c4e016:src/cli.ts:1811](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L1811) · [callboard@0c4e016:src/console.html:1026](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/console.html#L1026) · [callboard@0c4e016:src/cli.ts:3850](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L3850) · [callboard@0c4e016:src/standing.ts:342](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/standing.ts#L342) · [callboard@0c4e016:src/core/standing.ts:167](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/standing.ts#L167) · [callboard@0c4e016:src/cli.ts:1249](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L1249) · [callboard@0c4e016:src/standing.ts:40](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/standing.ts#L40) · [callboard@0c4e016:src/console.html:3602](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/console.html#L3602) · [callboard@0c4e016:src/standing.ts:166](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/standing.ts#L166) · [callboard@0c4e016:src/standing.ts:149](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/standing.ts#L149) · [callboard@0c4e016:src/cli.ts:4409](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L4409) · [callboard@0c4e016:src/console.html:296](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/console.html#L296) · [callboard@0c4e016:src/core/prompts.ts:307](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/prompts.ts#L307) · [callboard@0c4e016:src/cli.ts:1548](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L1548) · [callboard@0c4e016:src/console.html:5507](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/console.html#L5507) · [callboard@0c4e016:src/cli.ts:1783](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L1783) · [callboard@0c4e016:src/delegate.ts:113](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/delegate.ts#L113) · [callboard@0c4e016:src/cli.ts:2900](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L2900) · [callboard@0c4e016:src/standing.ts:432](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/standing.ts#L432) · [callboard@0c4e016:src/core/standing.ts:121](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/standing.ts#L121) · [callboard@0c4e016:src/view.ts:931](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/view.ts#L931) · [callboard@0c4e016:src/cli.ts:3765](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L3765) · [callboard@0c4e016:src/standing.ts:201](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/standing.ts#L201) · [callboard@df89c64:src/standing.ts:342](https://github.com/thinkingfish/callboard/blob/df89c64c8fe62c8d218f1272d33491c80cb119b9/src/standing.ts#L342) · [callboard@df89c64:src/console.html:3175](https://github.com/thinkingfish/callboard/blob/df89c64c8fe62c8d218f1272d33491c80cb119b9/src/console.html#L3175) · [callboard@df89c64:src/console.html:3261](https://github.com/thinkingfish/callboard/blob/df89c64c8fe62c8d218f1272d33491c80cb119b9/src/console.html#L3261) · [callboard@df89c64:src/console.html:3884](https://github.com/thinkingfish/callboard/blob/df89c64c8fe62c8d218f1272d33491c80cb119b9/src/console.html#L3884) · [callboard@df89c64:src/console.html:293](https://github.com/thinkingfish/callboard/blob/df89c64c8fe62c8d218f1272d33491c80cb119b9/src/console.html#L293) · [callboard@df89c64:src/console.html:3249](https://github.com/thinkingfish/callboard/blob/df89c64c8fe62c8d218f1272d33491c80cb119b9/src/console.html#L3249) · [callboard@df89c64:src/console.html:4733](https://github.com/thinkingfish/callboard/blob/df89c64c8fe62c8d218f1272d33491c80cb119b9/src/console.html#L4733)

Guide sources · [callboard@0080f65:src/console.html:752](https://github.com/thinkingfish/callboard/blob/0080f65c28c480255234ab854f72825b3347ed9e/src/console.html#L752) · [callboard@0080f65:src/console.html:4053](https://github.com/thinkingfish/callboard/blob/0080f65c28c480255234ab854f72825b3347ed9e/src/console.html#L4053) · [callboard@0080f65:src/console.html:4128](https://github.com/thinkingfish/callboard/blob/0080f65c28c480255234ab854f72825b3347ed9e/src/console.html#L4128)
