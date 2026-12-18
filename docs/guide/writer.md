---
id: "writer"
kind: "extension"
requires: ["first-pair", "ideas"]
teaches: ["pref set", "writer ask", "writer status", "writer track", "idea list", "idea show", "docs show", "docs helped", "digest helped", "verdict", "task add", "ask", "plan", "start", "log", "writer restart", "writer retry", "probe", "agents", "release"]
for: ["operator"]
---

# Follow a docs request from writer to editor

## Steps

1. For a single edit, queue a task directly with `callboard task add harvest --template docs --title "Fix setup port" --brief "Correct the setup example." --reader "A local installer who wants to connect to the service on the first try" --track .`. Each `--reader` gives one reader and their goal in a single string. A docs task needs at least one to start. For this manually queued task, run `callboard plan TASK` and `callboard start TASK` with the printed ID.

   Use `--track .` when the docs live beside the code. At the first plan, Callboard gives the task a separate, read-only checkout of this repository at the tip of its default branch. That fixes the code version the docs describe. To document another repository, replace the dot with its path. The author edits the task branch and the editor reviews it.
2. For ongoing docs work, enable the standing writer with `callboard pref set --workspace orchard writer on`. Run `callboard writer ask --workspace orchard "The setup guide still says 8080. Local installers now need port 3000."`. Save its W number. The writer takes requests, docs ideas and drift from tracked repositories. Its drift check uses locally known default-branch changes and files the docs cite. Add a repository with `callboard writer track . --workspace orchard`.
3. Inspect `callboard writer status --workspace orchard`. If W7 needs an answer, look for the question on the writer task in Attention. If the guide already has the right port, the writer can close W7 with a reason. If the request needs an edit, the writer files a docs idea and plans and starts a docs task itself. The W7 row names that task. Answer its questions by their Q numbers.

   **If [writer-waiting] says “ended its turn without deciding,”** W7 is still in progress and later inputs wait. The same item also appears once W7 has been in progress for more than 30 minutes. While the writer has a question open for you, Attention shows that question instead of this item.

   Run `callboard writer status --workspace orchard` and use the session’s **attach** command to read the last turn. Attention alone can’t tell you whether approval was denied.

   **For Codex**, run `callboard probe writer-orchard.writer`. The ID after **session** is the thread ID. Run `callboard agents --task writer-orchard` and read the profile directory at the end of the writer’s **type** line. That directory is the writer’s `CODEX_HOME`. Under it, find the rollout file `sessions/YYYY/MM/DD/rollout-<ts>-<thread>.jsonl` whose name ends in that thread ID followed by `.jsonl`. Look for a rejected call and check its output for the command and [approval reason](../agent-harnesses.md#9-sandbox-and-protected-paths).

   Prompt the attached writer to decide W7, then [release it](attention.md) with `callboard release writer-orchard.writer` once it is idle. Or run `callboard writer restart --workspace orchard` to end the session and start the input over in a fresh one. Reserve `callboard writer retry W7` for **[writer-failed]**.

   If the task has yet to launch, check `callboard log TASK`. If planning failed, correct the reported problem and plan and start the task yourself. If the task was planned but could not start, check its status before acting.
4. To trace a request that led to an edit, find **from W7** in `callboard idea list --workspace orchard --label docs --all`. Open the matching idea with `callboard idea show I9` and read its tasks. Its brief is the writer’s account of the need. Writer status shows a shortened request (up to 70 characters) among the last ten decided inputs. Closing W7 without an edit creates no such idea.

   Put reader goals and acceptance criteria first in an attached brief. The writer receives at most the first 64 KiB. If it reports a read error or the excerpt ends too early, supply the deciding facts.

5. Run `callboard docs show harvest.3 --full` for readers and checks. Look in Attention for these items.

   - **[behavior-change]** flags code or configuration. Inspect `git show COMMIT` in the repository. To keep the change, run `callboard verdict harvest.3 behavior-change accept`. To have the author revert it, run `callboard verdict harvest.3 behavior-change reject` once the editor converges.
   - **[skills]** flags a missing required skill. Allow the omission with `callboard verdict harvest.3 skills accept` or send it back with `callboard verdict harvest.3 skills return` once the editor converges.
   - **[docs-scope]** flags a changed tracked checkout. Match the warning’s role and path to **Tracked** in `callboard docs show harvest.3 --full`. The built-in docs template labels the session pane **editor**, but the participant ID ends in `.reviewer`. Run `callboard probe harvest.3.reviewer` and use its **open it** command to attach. For the author, use `callboard probe harvest.3.author`.

     Ask the participant to preserve its work on the task branch, return the tracked checkout to the pinned revision with no changed or untracked files, and submit again. Typing a prompt holds delivery, so [release the session](attention.md) when you’re done. This warning alone allows convergence and PR drafting.

   You can accept a skill omission or behavior change as soon as it appears. Acceptance covers all listed items of that kind. Undecided behavior or skill checks that apply to the converged round hold **[converged]** and the PR-body question until you decide.

6. Read the converged edit against the reader’s goal and acknowledge it. If you like, record whether it helped with `callboard docs helped harvest.3 yes`, `partly` or `no`, now or later from the day's digest (`callboard digest helped D1 harvest.3=yes`). Close does not wait for it. Approve the docs author’s public PR body and follow the task to merge. The writer input follows its task to merge or close.

```mermaid
flowchart TD
  W[Request W7] -->|Needs clarification| Q[Answer on the writer task]
  Q --> W
  W -->|Already covered| X[Close with a reason]
  W -->|Needs an edit| I[Docs idea I9] --> T[Docs task] --> E[Author and editor review] --> P[Approve PR body]
```

**Figure 1. Where a writer request goes.** The writer can pause for your answer, close the request with a reason or file an idea and start a docs task. Follow that task through editing and review to your PR-body decision.

### If you are the author or editor

Read the readers and goals in your launch prompt. Outside a lane, `callboard docs show harvest.3` identifies the readers and `callboard writer status` shows whether a writer input currently names the task. For a writer request, follow its W number through the source on a docs idea and confirm the task ID. A docs task can also start directly from an initiative. The author receives the task brief. If the editor needs a missing decision, ask with `callboard ask --task harvest.3 "Does this guide cover container installs?"`. In a lane, use the supplied brief and reader list, since the database views are unavailable there.

Source evidence · [callboard@0c4e016:src/cli.ts:368](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L368) · [callboard@0c4e016:src/writer.ts:979](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/writer.ts#L979) · [callboard@0c4e016:src/writer.ts:1299](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/writer.ts#L1299) · [callboard@0c4e016:src/core/writer.ts:323](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/writer.ts#L323) · [callboard@0c4e016:src/cli.ts:409](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L409) · [callboard@0c4e016:src/cli.ts:414](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L414) · [callboard@0c4e016:src/docs.ts:637](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/docs.ts#L637) · [callboard@0c4e016:src/docs.ts:773](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/docs.ts#L773) · [callboard@0c4e016:src/core/predict.ts:346](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/predict.ts#L346) · [callboard@0c4e016:src/cli.ts:571](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L571) · [callboard@0c4e016:src/view.ts:985](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/view.ts#L985) · [callboard@0c4e016:src/cli.ts:130](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L130) · [callboard@0c4e016:src/writer.ts:994](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/writer.ts#L994) · [callboard@0c4e016:src/writer.ts:1035](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/writer.ts#L1035) · [callboard@0c4e016:src/cli.ts:127](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L127) · [callboard@0c4e016:src/writer.ts:632](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/writer.ts#L632) · [callboard@0c4e016:src/writer.ts:1281](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/writer.ts#L1281) · [callboard@0c4e016:src/writer.ts:1351](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/writer.ts#L1351) · [callboard@0c4e016:src/writer.ts:1413](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/writer.ts#L1413) · [callboard@0c4e016:src/docs.ts:368](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/docs.ts#L368) · [callboard@0c4e016:src/docs.ts:824](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/docs.ts#L824) · [callboard@0c4e016:src/adapters/harness.ts:436](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/adapters/harness.ts#L436) · [callboard@0c4e016:src/writer.ts:102](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/writer.ts#L102) · [callboard@0c4e016:src/cli.ts:4330](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L4330) · [callboard@0c4e016:src/agents.ts:1078](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/agents.ts#L1078) · [callboard@0c4e016:src/launch.ts:85](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/launch.ts#L85) · [callboard@0c4e016:src/docs.ts:358](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/docs.ts#L358) · [callboard@0c4e016:src/engine.ts:358](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/engine.ts#L358)
