---
id: "writer"
kind: "extension"
requires: ["first-pair", "ideas"]
teaches: ["pref set", "writer ask", "writer status", "writer track", "idea list", "idea show", "docs show", "docs helped", "digest helped", "verdict", "task add", "ask", "plan", "start", "log"]
for: ["operator"]
---

# Follow a docs request from writer to editor

## Steps

1. For a single edit, queue a task directly with `callboard task add harvest --template docs --title "Fix setup port" --brief "Correct the setup example." --reader "A local installer who wants to connect to the service on the first try" --track .`. Each `--reader` gives one reader and their goal in a single string. A docs task needs at least one to start. For this manually queued task, run `callboard plan TASK` and `callboard start TASK` with the printed ID.

   Use `--track .` when the docs live beside the code. At the first plan, Callboard gives the task a separate, read-only checkout of this repository at the tip of its default branch. That fixes the code version the docs describe. To document another repository, replace the dot with its path. The author edits the task branch and the editor reviews it.
2. For ongoing docs work, enable the standing writer with `callboard pref set --workspace orchard writer on`. Run `callboard writer ask --workspace orchard "The setup guide still says 8080. Local installers now need port 3000."`. Save its W number. The writer takes requests, docs ideas and drift from tracked repositories. Its drift check uses locally known default-branch changes and files the docs cite. Add a repository with `callboard writer track . --workspace orchard`.
3. Inspect `callboard writer status --workspace orchard`. If W7 needs an answer, look for the question on the writer task in Attention. If the guide already has the right port, the writer can close W7 with a reason. If the request needs an edit, the writer files a docs idea and plans and starts a docs task itself. The W7 row names that task. Answer its questions by their Q numbers.

   If the task has yet to launch, check `callboard log TASK`. If planning failed, correct the reported problem and plan and start the task yourself. If the task was planned but could not start, check its status before acting.
4. To trace a request that led to an edit, find **from W7** in `callboard idea list --workspace orchard --label docs --all`. Open the matching idea with `callboard idea show I9` and read its tasks. Its brief is the writer’s account of the need. Writer status shows a shortened request (up to 70 characters) among the last ten decided inputs. Closing W7 without an edit creates no such idea.

   Put reader goals and acceptance criteria first in an attached brief. The writer receives at most the first 64 KiB. If it reports a read error or the excerpt ends too early, supply the deciding facts.

5. Run `callboard docs show harvest.3 --full` for readers and checks. Look in Attention for these items.

   - **[behavior-change]** flags code or configuration. Inspect `git show COMMIT` in the repository. To keep the change, run `callboard verdict harvest.3 behavior-change accept`. To have the author revert it, run `callboard verdict harvest.3 behavior-change reject` once the editor converges.
   - **[skills]** flags a missing required skill. Allow the omission with `callboard verdict harvest.3 skills accept` or send it back with `callboard verdict harvest.3 skills return` once the editor converges.
   - **[docs-scope]** flags a changed tracked checkout. Ask the participant to preserve its work on the task branch, restore the checkout and submit again. This warning alone allows convergence and PR drafting.

   You can accept a skill omission or behavior change as soon as it appears. Acceptance covers all listed items of that kind. Undecided behavior or skill checks that apply to the converged round hold **[converged]** and the PR-body question until you decide.

6. Read the converged edit against the reader’s goal and acknowledge it. If you like, record whether it helped with `callboard docs helped harvest.3 yes`, `partly` or `no`, now or later. Close does not wait for feedback. Approve the docs author’s public PR body and follow the task to merge. The writer input follows its task to merge or close.

   In the digest dialog ([Attention](attention.md) step 9), choose **yes**, **partly** or **no** for any docs tasks and press **Record** before closing it. Opening the digest marks it read and removes it from Attention. Once you close the dialog, use the terminal to record feedback.

   If harvest.3 and harvest.4 are both docs tasks in D1, run `callboard digest helped D1 harvest.3=yes harvest.4=partly`. One invalid answer prevents the whole batch from being saved.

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

Source evidence · [callboard@17ba149:src/cli.ts:354](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L354) · [callboard@17ba149:src/writer.ts:979](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/writer.ts#L979) · [callboard@17ba149:src/writer.ts:1299](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/writer.ts#L1299) · [callboard@17ba149:src/core/writer.ts:320](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/writer.ts#L320) · [callboard@17ba149:src/cli.ts:395](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L395) · [callboard@17ba149:src/cli.ts:400](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L400) · [callboard@17ba149:src/docs.ts:637](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/docs.ts#L637) · [callboard@17ba149:src/docs.ts:773](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/docs.ts#L773) · [callboard@17ba149:src/core/predict.ts:346](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/predict.ts#L346) · [callboard@17ba149:src/cli.ts:530](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L530) · [callboard@17ba149:src/view.ts:957](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/view.ts#L957) · [callboard@17ba149:src/cli.ts:122](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L122) · [callboard@17ba149:src/writer.ts:994](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/writer.ts#L994) · [callboard@17ba149:src/writer.ts:1035](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/writer.ts#L1035) · [callboard@17ba149:src/cli.ts:119](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L119) · [callboard@0c4e016:src/console.html:3696](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/console.html#L3696) · [callboard@0c4e016:src/digest.ts:217](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/digest.ts#L217) · [callboard@0c4e016:test/cli-digest.test.ts:82](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/test/cli-digest.test.ts#L82) · [callboard@0c4e016:src/digest.ts:273](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/digest.ts#L273) · [callboard@0c4e016:src/console.html:5408](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/console.html#L5408)
