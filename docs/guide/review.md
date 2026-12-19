---
id: "review"
kind: "workflow"
requires: ["first-pair"]
teaches: ["submit", "git review-feedback", "git review-note", "verdict", "cap"]
for: ["operator"]
---

# Read a review round and its verdict

## Steps

1. In status, match **Next** to the participant and its role. Each session uses the assigned `--as` name from its launch prompt. The author commits and runs `callboard submit --task harvest.1 --revision HEAD` with any explicit `--input` paths and review note. The reviewer reads the request in its detached checkout.
2. The reviewer follows the request’s exact `git review-note` command, including `--branch` and, on format 4, `--commit`. Use `git review-feedback --as NAME --branch BRANCH --peek` for inspection without advancing a participant’s read position. A round with an open question or a finding takes `--verdict findings`. A clean review takes `--verdict converged`. An author reply names the round with `--replies-to`.
3. If the branch moves, the reviewer still signs for the commit reviewed. Format 4 records it and the branch tip in the round header. A converged round on an older commit sends the newer commits back to the reviewer for a **catch-up**. Findings go to the author as usual. A recorded check belongs to the commit it ran on.
4. If the verdict is missing, inspect the round and record `callboard verdict harvest.1 1 findings` or substitute `converged`. The number identifies the reviewer round. [Docs checks](writer.md) use a check name instead.
5. By default the exchange pauses after ten reviewer rounds without convergence (`review.max-rounds`). Inspect `callboard cap harvest.1` before raising it with, for example, `callboard cap harvest.1 12`. After you resolve a hold, check **Next** to see whose turn resumes.
6. If the bridge format changed, check VERSION as in [Install](install.md). If the store reverted to format 3, omit `--commit` from a prepared command. Format 4 accepts a command without it.
7. If the review store is unreadable, a listing failure stops submission immediately. An unreadable branch thread can cause the watcher to reject a queued submission. Read Attention and the task log, restore read access to the named path and submit again.

```mermaid
flowchart TD
  A[Author submits or replies] --> R[Reviewer signs round]
  R --> T{Next action}
  T -->|Findings| A
  T -->|Converged behind tip| C[Reviewer checks newer commits]
  T -->|Hold| D[Answer question, set verdict or cap, or decide docs check]
  D --> N[Follow Next for the resumed turn]
  T -->|Converged at tip and clear| G[Review complete]
  G --> B[Briefing if enabled] --> P[Author drafts PR body for approval]
  G --> K[Read and acknowledge]
```

**Figure 1. Who acts after review.** Findings return to the author. Convergence behind the branch tip requires further review. A missing verdict, round limit, open question or unresolved docs check can pause the exchange. Your answer goes to the asker. Other decisions can resume either role or allow convergence. Once clear, the author can draft after the briefing while you read the change. Acknowledgment is needed for automatic close after merge.

Suppose review converges while the author’s Q3 on harvest.1 is open. With automatic delivery, your answer goes to that author before the same task’s PR-body prompt. The prompt waits while the author works. If a new submission supersedes that convergence, Callboard cancels the old prompt. [Trace a held prompt to its answer](attention.md) in step 6.

Source evidence · [callboard@17ba149:bridge/install.sh:16](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/bridge/install.sh#L16) · [callboard@17ba149:src/core/prompts.ts:366](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/prompts.ts#L366) · [callboard@17ba149:src/cli.ts:394](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L394) · [callboard@17ba149:src/core/predict.ts:282](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/predict.ts#L282) · [callboard@17ba149:src/core/predict.ts:322](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/predict.ts#L322) · [callboard@17ba149:src/core/predict.ts:366](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/predict.ts#L366) · [callboard@17ba149:src/engine.ts:1597](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/engine.ts#L1597) · [callboard@17ba149:src/core/predict.ts:346](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/predict.ts#L346) · [callboard@0c4e016:src/engine.ts:1865](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/engine.ts#L1865) · [callboard@0c4e016:test/e2e-followup.test.ts:221](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/test/e2e-followup.test.ts#L221)
