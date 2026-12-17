---
id: "delegate-handoff"
kind: "extension"
requires: ["delegation"]
teaches: ["instruction add", "instruction change", "instruction use", "instruction list", "instruction end", "delegate handoff", "worknote add", "worknote change", "worknote list", "worknote done", "ask", "answer", "answered"]
for: ["operator"]
---

# Resume a lead’s work and audit instructions

Continue with `orchard-lead` from [Grant specific actions to a lead](delegation.md). The fixed delegation authorizes commands such as `start`. A standing instruction (G) records the developer’s direction as a `grant`, `rule`, `preference` or `setup` fact. Adding or ending a G instruction leaves the delegation kinds unchanged.

Use the same Callboard home in every terminal. Keep `--workspace orchard` when the lead serves several workspaces. Substitute the IDs you get for G1, F1 and Q1.

## Steps

1. **Developer.** Check `callboard delegate list --workspace orchard`. If you removed the example delegation, restore it with `callboard delegate add orchard-lead --what ready,converged --initiative harvest`. Give the lead permission to draft a follow-up. Use the G number printed by `add` in `change`.

   ```sh
   callboard instruction add --agent orchard-lead --workspace orchard --kind grant --topic Drafts "Draft follow-up briefs."
   callboard instruction change G1 --text "Draft setup briefs and ask before queuing them."
   ```

   Leave G1 unlimited. On add or change, choose at most one limit. With `--until 2d` the instruction expires in two days. With `--tasks harvest.1,harvest.2` it applies only to those existing workspace tasks and ends when both close.

2. **Delegate.** Record a baseline. Find G1 under **Standing instructions** with the revised text. On the first recording for this name and workspace, you get all previous answers and no notices about instructions that already stopped.

   ```sh
   callboard delegate handoff --as orchard-lead --workspace orchard
   ```

   In the developer’s shell, draft a brief and report your use of G1. Save a promise with `worknote add`, then use its F number to clarify it.

   ```sh
   draft=$(mktemp -d)/brief.md
   printf '# Setup check\n\nDocument how to check the Node version.\n' > "$draft"
   callboard instruction use G1 --as orchard-lead --workspace orchard --note "Drafted the Node setup check."
   callboard worknote add --as orchard-lead --workspace orchard --kind promise "Review the setup draft."
   callboard worknote change F1 --as orchard-lead --workspace orchard "Check the Node draft against the developer’s answer."
   ```

   Look for `1 use`. You can omit `--note` and optionally name a task with `--task harvest.1`. For a task-limited instruction, you must name one of its tasks.

   Only the delegate writes working notes. Choose `waiting`, `promise`, `check` or `note` and optionally add `--task harvest.1` when creating one. To update a delegated item’s status, use [`callboard note`](delegation.md) separately.

3. **Delegate, in the same shell.** Ask before a task exists. Repeat `--file` for up to five files. Check the paths in the queue confirmation. Callboard keeps read-only copies as of this request.

   ```sh
   callboard ask --as orchard-lead --workspace orchard --file "$draft" "Should we queue the Node setup check?"
   ```

4. **Developer.** After the next watcher pass (or `callboard tick`), find **Questions for you** in Attention. Open the URL from `callboard console --workspace orchard` if needed. Focus the question and press `a` to read the rendered draft. Enter “Keep it as a draft.” and click **Send answer**. Alternatively, answer in another terminal using the Q number from `callboard attention --workspace orchard`.

   ```sh
   callboard answer Q1 "Keep it as a draft."
   ```

   Callboard records your answer for the handoff without sending it to any session. Use `callboard answered Q1` only if you already replied elsewhere.

5. **Developer.** In **Delegated** (`:6`), find the lead’s standing instructions below any held items. Check G1’s use count and last use, the open note count and the handoff preview command. Read the revised promise and audit the instruction.

   ```sh
   callboard worknote list --agent orchard-lead --workspace orchard
   callboard instruction list --agent orchard-lead --workspace orchard --all --log
   ```

   Only reported uses count toward the total and last use. Recurring grants can suggest future delegation kinds. Callboard never promotes them automatically.

   To withdraw G1, use `:instruction end G1 Drafting is finished` in the console. The reason is optional. On the instructions pane, `a` fills in the **first** instruction’s ID, so check it before pressing Enter. You can also withdraw G1 from the shell. Choose one method.

   ```sh
   callboard instruction end G1 --because "Drafting is finished"
   ```

   Repeat the instruction list. By default it shows instructions in force. `--all` includes G1 as ended and `--log` shows who added, changed and ended it and why.

6. **Developer.** Preview with `callboard delegate handoff orchard-lead --workspace orchard`. Look for the answer to Q1, the instruction to stop following G1 and the open promise F1.

7. **Delegate.** Start a fresh session in any harness with the same home, workspace and delegate name. Preview, then record twice. Read each result before continuing.

   ```sh
   callboard delegate handoff --as orchard-lead --workspace orchard --peek
   callboard delegate handoff --as orchard-lead --workspace orchard
   callboard delegate handoff --as orchard-lead --workspace orchard
   ```

   Both previews leave the updates for the first normal run. That run shows Q1’s answer and G1’s withdrawal. The second repeats neither. Callboard compares the answered question IDs and stopped instruction IDs it gathered with those in the last recording for this workspace and agent. A change after gathering still appears next time.

   F1 stays under **Working notes** across both runs. Check that the brief is still a draft, then close the promise and verify it leaves the open list.

   ```sh
   callboard worknote done F1 --as orchard-lead --workspace orchard --note "Kept as a draft."
   callboard worknote list --as orchard-lead --workspace orchard
   ```

## Read the rest of the handoff

- **Delegations** gives the kinds and scope. Check **Standing instructions** for current directions and **Questions to the developer** for open questions.
- **Items you hold** gives commands for your work. Skip anything under **Back with the developer**. Those items went stale or the developer took them back.
- **Tasks you follow** gives each task’s stage and why you follow it (an open working note, a held item or a status you posted on an open task in the past seven days). **To resume** gives workspace-specific commands to refresh instructions, notes and held items.

## Who can write the record?

**Delegate.** For your own add, change or end, use `--as` and quote the developer’s actual words in `--because`. Here the developer asked for short drafts.

```sh
callboard instruction add --as orchard-lead --workspace orchard --kind preference --topic Length "Use short drafts." --because "Keep drafts short"
```

**Participant launched by Callboard.** If you hold a delegation in your workspace, Callboard supplies your identity and workspace for instructions, working notes and handoff. Omit `--as` and `--workspace`. Ask on your own task with `callboard ask --task "$CALLBOARD_TASK" "Should I revise the draft?"`. Only the developer’s shell can ask without a task.

Source evidence · [callboard@0c4e016:src/delegate.ts:17](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/delegate.ts#L17) · [callboard@0c4e016:src/cli.ts:1500](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L1500) · [callboard@0c4e016:src/cli.ts:1619](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L1619) · [callboard@0c4e016:src/core/standing.ts:76](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/standing.ts#L76) · [callboard@0c4e016:src/cli.ts:1718](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L1718) · [callboard@0c4e016:src/cli.ts:1811](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L1811) · [callboard@0c4e016:src/console.html:1026](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/console.html#L1026) · [callboard@0c4e016:src/cli.ts:3850](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L3850) · [callboard@0c4e016:src/standing.ts:342](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/standing.ts#L342) · [callboard@0c4e016:src/core/standing.ts:167](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/standing.ts#L167)
