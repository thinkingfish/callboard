---
id: "writer"
kind: "extension"
requires: ["first-pair", "ideas"]
teaches: ["pref set", "writer ask", "writer status", "writer track", "idea list", "idea show", "docs show", "docs readers", "docs helped", "verdict"]
for: ["operator", "lead"]
---

# Follow a docs request from writer to editor

## Steps

1. For a single edit, queue a task directly with `callboard task add harvest --template docs --title "Fix setup port" --brief "Correct the setup example." --reader "A local installer connecting for the first time" --track .`. The task needs a reader and goal to start. A tracked checkout pins what the docs describe. The author edits the task branch and the editor reviews it.
2. For ongoing docs work, enable the standing writer with `callboard pref set --workspace orchard writer on`. Run `callboard writer ask --workspace orchard "The setup guide still says 8080. Local installers now need port 3000."`. Save its W number. The writer takes requests, docs ideas and drift from tracked repositories. Its drift check uses locally known default-branch changes and files the docs cite. Add a repository with `callboard writer track . --workspace orchard`.
3. Inspect `callboard writer status --workspace orchard`. If W7 needs an answer, look for the question on the writer task in Attention. If the guide already has the right port, the writer can close W7 with a reason. Otherwise the W7 row names the docs task it started. Follow that task’s profile, launch or review state, and answer its own questions by their Q numbers.
4. To recover the original request, look for W7 in the source lines of `callboard idea list --workspace orchard --label docs --all`. Open the matching I number and read the linked task and brief. Writer status shows the last ten decided inputs. A request closed without an edit has no filed idea to recover this way. Put reader goals and acceptance criteria near the beginning of an attached brief. The writer receives at most the first 64 KiB. If it receives a read error or the excerpt ends too early, supply the deciding facts to the writer.
5. Read `callboard docs show harvest.3 --full` for the actual task. **[docs-scope]** names a changed tracked checkout. Have the named participant restore it and submit again. **[behavior-change]** names a change to code or configuration. Inspect the commit before accepting it. **[skills]** identifies a required skill missed by a participant. Accept an omission if warranted, or, after editor convergence, return it with `callboard verdict harvest.3 skills return`. For an unwanted behavior change use `callboard verdict harvest.3 behavior-change reject` after convergence.
6. Read the converged edit against the reader’s goal. Record `callboard docs helped harvest.3 yes`, `partly` or `no`, then acknowledge it. Approve the docs author’s public PR body and follow the task to merge. The writer input follows its task to merge or close.

### If you are the author or editor

Read the readers and goals in your launch prompt. Outside a lane, `callboard docs show harvest.3` identifies the readers and `callboard writer status` shows whether a writer input currently names the task. For a writer request, follow its W number through the source on a docs idea and confirm the task ID. A docs task can also start directly from an initiative. The author receives the task brief. If the editor needs a missing decision, ask with `callboard ask --task harvest.3 "Does this guide cover container installs?"`. In a lane, use the supplied brief and reader list, since the database views are unavailable there.

Source evidence · [callboard@17ba149:src/cli.ts:350](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L350) · [callboard@17ba149:src/writer.ts:943](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/writer.ts#L943) · [callboard@17ba149:src/writer.ts:1218](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/writer.ts#L1218) · [callboard@17ba149:src/cli.ts:389](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L389)
