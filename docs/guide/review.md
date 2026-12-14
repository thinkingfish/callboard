---
id: "review"
kind: "workflow"
requires: ["accounts"]
teaches: ["submit", "check", "git review-feedback", "git review-note", "verdict", "cap"]
for: ["operator", "lead"]
---

# Read a review round and its verdict

## Steps

1. In status, match **Next** to the participant and its role. Each session uses the assigned `--as` name from its launch prompt. The author commits and runs `callboard submit --task harvest.1 --revision HEAD` with any explicit `--input` paths and review note. The reviewer reads the request in its detached checkout.
2. The reviewer follows the request’s exact bridge command, including `--branch` and, on format 4, `--commit`. Use `git review-feedback --as NAME --branch BRANCH --peek` for inspection without advancing a participant’s read position. A round with an open question or a finding takes `--verdict findings`. A clean review takes `--verdict converged`. An author reply names the round with `--replies-to`.
3. When a newer commit arrives during a check, read the request’s reviewed commit and the branch tip recorded beside it. Finish the requested round. Callboard requests a catch-up for the later commits. A check belongs to the revision it ran on.
4. For a missing verdict, inspect the round and use `callboard verdict harvest.1 1 findings` or `converged` as warranted. At a round-cap hold, inspect `callboard cap harvest.1` before raising it. The default cap counts ten reviewer rounds.
5. For a format mismatch, check the VERSION file from [Install](install.md). Format 3 supports verdicts and omits the commit flag. Finish an already prepared request as written and use the installed format for fresh requests. For an unreadable review store, inspect the submit error. A listing failure stops submission immediately. An unreadable branch thread can lead to a queued signal rejected on the watcher pass. Read Attention and the task log, restore read access to the named path and submit again.

```mermaid
flowchart TD
  A(Author submits commit) --> R(Reviewer reads revision)
  R --> T[Signed round in Git review thread]
  T -->|findings| F(Author replies and submits fixes)
  F --> R
  T -->|converged at current tip| P(Prepare PR body)
```

**Figure 1.** The signed round determines who acts on the reviewed revision. In text, findings send the change back to the author for another review. Convergence at the current tip lets the task proceed toward PR approval.

Source evidence · [callboard@17ba149:bridge/install.sh:16](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/bridge/install.sh#L16) · [callboard@17ba149:src/core/prompts.ts:149](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/prompts.ts#L149) · [callboard@17ba149:src/cli.ts:398](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L398)
