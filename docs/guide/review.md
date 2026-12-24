---
id: "review"
kind: "workflow"
requires: ["first-pair"]
teaches: ["submit", "git review-feedback", "git review-note", "verdict", "cap"]
for: ["operator"]
---

# Read a review round and its verdict

## Steps

1. In `callboard status harvest.1`, match **Next** to the participant and role. Each session uses the assigned `--as` name from its launch prompt. Before submitting a committed revision, the author runs the check that the repository’s `AGENTS.md` or `CLAUDE.md` asks of an author round and reports which tests ran. For an implementation, the author runs `callboard submit --task harvest.1 --revision HEAD` with any `--input` paths and a `--note` for the reviewer.

   **Optional plan first.** As author, commit `plan.md` on the task branch so the reviewer can read it. Run the author-round check before submitting the plan. The harness’s private plan view stays in the author’s session. The `--plan` flag marks the submission as a plan.

   ```sh
   callboard submit --task harvest.1 --revision HEAD --plan --input plan.md
   ```

   As author, look for `as a plan queued for harvest.1` in the command’s output. That confirms the queue only. The operator checks the outcome. The author’s session cannot run `callboard log`.

   As operator, allow the watcher a pass to validate the submission, then look for `, as a plan` in `callboard log harvest.1` or `submitted a plan at` followed by the short commit ID in the console thread.

   **If the log or thread shows the submission without the plan marker**, the author omitted `--plan`. For example, the thread says `submitted f4ac05e194` for commit `f4ac05e194`. Ask the author to resubmit the same commit with `--plan`. Type the request in the author’s session or, as a delegate with `own-holds`, [send it with `callboard say` and release the hold](delegation.md#release-your-own-prompt). This also works after the reviewer signs. The reviewer then reviews the commit again as a plan, and Callboard withdraws any `[converged]` item and pending PR-body prompt.

   **If the submission doesn’t appear at all**, delegates should ask the developer to check for a rejection. As developer, run `callboard attention` **without** `--workspace`. Look for **[signal-rejected]** under **Something looks wrong**. A rejected submission has no task ID in the item’s task field. Match the task, commit or input path in the reason to the author’s submission. For example, `submit inputs not found: missing.md (not in commit c5219c1412b4)` identifies both the path and the commit. Once you find a match, have the author correct the problem and submit again. Then clear the item with the `callboard signal dismiss` command it shows.
2. As reviewer, check the submitted change in your detached checkout. Every review request for a plan says `This revision is a plan`. **Review the design** when you see that line. Code and tests the plan proposes are still to come. Without that line, review the implementation. If the line is missing and the submission contains only a plan, sign findings asking the author to resubmit it with `--plan`. Use `git review-feedback --as NAME --branch BRANCH --peek` to inspect the thread without advancing a participant’s read position.

   Sign with the request’s exact `git review-note` command, including `--branch` and, on format 4, `--commit`. Use `--verdict findings` for any open question or finding.

   As author, if the finding asks you to correct the flag, resubmit the same commit with `--plan`. For other findings, commit any fixes, run the repository’s check and reply with the exact `git review-note` command in the findings prompt. It includes `--replies-to` with the round number and `-F` with the path to your reply file. A reply to plan findings keeps the plan in design review unless you’ve already submitted the implementation (step 3).

   As reviewer, use `--verdict converged` for a clean review. If the branch has moved, follow step 3. Otherwise, once any questions and docs or skills holds are clear, check what converged. **Implementation convergence** then puts `[converged]` in Attention and starts the briefing if enabled.

   **Plan convergence** sends the author an `implement` handoff. Status shows `plan converged at round N (commit …); implementation`, the author “implementing the reviewed plan” and the reviewer waiting for the author to submit. There’s no developer plan approval to wait for. The `[converged]` item, briefing, PR-body prompt and push all wait for implementation review to converge.

   As author, implement the plan, commit the change and run the author-round check again. Submit without `--plan`. For example, include the reviewed plan for reference.

   ```sh
   callboard submit --task harvest.1 --revision HEAD --input plan.md --note "Compare the implementation with plan.md."
   ```

   The reviewer gets a `first-review` request for the implementation with its inputs and note. After accepted convergence on either a plan or an implementation, use `callboard submit`. An author `git review-note` pauses the exchange instead, until the author submits. If the design needs another review before implementation, commit the revised plan and repeat step 1 with `--plan`.
3. **If the branch moves during any review**, sign for the commit you reviewed. Format 4 records it and the branch tip at signing. Findings still go to the author. Convergence behind that tip sends the reviewer a **catch-up**, subject to the round limit in step 5. In the catch-up, review the commits up to the tip recorded at signing. A recorded check covers only the commit it ran on.

   If the latest submission during review names a different commit from the one reviewed, the catch-up includes that submission’s commit, named inputs and note. If the branch moves without a new submission, the request adds none of these. In that case, the reviewer checks the new commits and a plan stays in design review, with the `This revision is a plan` line in the request.

   Suppose the author submits the implementation before the reviewer signs off on the plan. With the implementation at the tip, the reviewer checks it in the catch-up, which has no plan line, and can converge directly on the change. The earlier plan verdict neither sends the author back to implement nor resets the reviewer count.

   If the reviewer signs findings on the plan instead, the author answers them with `git review-note`. The next `re-review` request covers the implementation at the author’s reply commit. It omits the submission’s note and inputs, and the only sign of the switch is the missing `This revision is a plan` line. As author, say in the reply that the implementation is ready for review and repeat the note and input paths as plain text.
4. Only the developer can record a missing verdict or change the round limit. As a delegate, ask the developer to handle either. As developer, if the verdict is missing, inspect the round and record `callboard verdict harvest.1 1 findings` or substitute `converged`. The number identifies the reviewer round. [Docs checks](writer.md) use a check name instead.
5. By default the exchange pauses after ten reviewer rounds without accepted convergence (`review.max-rounds`). Accepted convergence, including on a plan, resets the reviewer count to zero. Round numbers continue and the configured limit stays the same. Inspect `callboard cap harvest.1` before raising it with, for example, `callboard cap harvest.1 12`. After you resolve a hold, check **Next** to see whose turn resumes.
6. If the bridge format changed, check VERSION as in [Install](install.md). If the store reverted to format 3, omit `--commit` from a prepared command. Format 4 accepts a command without it.
7. If the review store is unreadable, a listing failure stops submission immediately. An unreadable branch thread can cause the watcher to reject a queued submission. Read Attention and the task log, restore read access to the named path and submit again.

```mermaid
flowchart TD
  A[Author submits or replies] --> R[Reviewer signs round]
  R --> T{Next action}
  T -->|Findings| A
  T -->|Converged behind tip| C[Reviewer checks tip at signing] --> R
  T -->|Hold| D[Resolve hold and follow Next]
  T -->|Converged at tip and clear| S{What converged?}
  S -->|Plan| I[Author implements and commits] -->|Submit without --plan| A
  S -->|Implementation| G[Review complete]
  G --> B[Briefing if enabled] --> P[Author drafts PR body for approval]
  G --> K[Read and acknowledge]
```

**Figure 1. Who acts after review.** Findings return to the author. Convergence behind the tip sends the reviewer back for a catch-up. A missing verdict, round limit, open question or unresolved docs or skills check can pause the exchange. Once clear, a plan accepted at the tip goes to the author to implement and submit for review. Only implementation convergence completes review. You can read and acknowledge the change while the author waits for any briefing and drafts the PR body. Automatic close after merge requires acknowledgment.

Suppose implementation review converges while the author’s Q3 on harvest.1 is open. With automatic delivery, your answer goes to that author before the same task’s PR-body prompt. The prompt waits while the author works. If a new submission supersedes that convergence, Callboard cancels the old prompt. [Trace a held prompt to its answer](attention.md) in step 6.

Source evidence · [callboard@17ba149:bridge/install.sh:16](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/bridge/install.sh#L16) · [callboard@17ba149:src/core/prompts.ts:366](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/prompts.ts#L366) · [callboard@17ba149:src/cli.ts:394](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L394) · [callboard@17ba149:src/core/predict.ts:282](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/predict.ts#L282) · [callboard@17ba149:src/core/predict.ts:322](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/predict.ts#L322) · [callboard@17ba149:src/core/predict.ts:366](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/predict.ts#L366) · [callboard@17ba149:src/engine.ts:1597](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/engine.ts#L1597) · [callboard@17ba149:src/core/predict.ts:346](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/predict.ts#L346) · [callboard@0c4e016:src/engine.ts:1865](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/engine.ts#L1865) · [callboard@0c4e016:test/e2e-followup.test.ts:221](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/test/e2e-followup.test.ts#L221)

Plan and catch-up evidence · [callboard@045e1ae:src/core/predict.ts:316](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/core/predict.ts#L316) · [callboard@045e1ae:src/cli.ts:245](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/cli.ts#L245) · [callboard@045e1ae:src/core/prompts.ts:350](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/core/prompts.ts#L350) · [callboard@045e1ae:src/engine.ts:509](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/engine.ts#L509) · [callboard@045e1ae:src/board.ts:593](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/board.ts#L593) · [callboard@045e1ae:test/predict.test.ts:275](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/test/predict.test.ts#L275) · [callboard@045e1ae:src/view.ts:75](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/view.ts#L75) · [callboard@045e1ae:src/view.ts:117](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/view.ts#L117) · [callboard@045e1ae:src/core/predict.ts:354](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/core/predict.ts#L354) · [callboard@045e1ae:src/core/prompts.ts:489](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/core/prompts.ts#L489) · [callboard@045e1ae:src/core/predict.ts:419](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/core/predict.ts#L419) · [callboard@045e1ae:src/engine.ts:1435](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/engine.ts#L1435) · [callboard@045e1ae:src/core/predict.ts:215](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/core/predict.ts#L215) · [callboard@045e1ae:src/engine.ts:1428](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/engine.ts#L1428) · [callboard@045e1ae:src/core/prompts.ts:447](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/core/prompts.ts#L447) · [callboard@045e1ae:test/cli-plan.test.ts:43](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/test/cli-plan.test.ts#L43)

Roles and replies · [callboard@045e1ae:src/engine.ts:490](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/engine.ts#L490) · [callboard@045e1ae:src/cli.ts:2729](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/cli.ts#L2729) · [callboard@045e1ae:src/cli.ts:1159](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/cli.ts#L1159) · [callboard@045e1ae:src/core/prompts.ts:478](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/core/prompts.ts#L478) · [callboard@045e1ae:src/engine.ts:1425](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/engine.ts#L1425) · [callboard@045e1ae:src/engine.ts:1443](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/engine.ts#L1443) · [callboard@045e1ae:src/delegate.ts:25](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/delegate.ts#L25) · [callboard@045e1ae:src/delegate.ts:45](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/delegate.ts#L45) · [callboard@045e1ae:src/cli.ts:1143](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/cli.ts#L1143) · [callboard@045e1ae:src/engine.ts:199](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/engine.ts#L199) · [callboard@045e1ae:src/view.ts:969](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/view.ts#L969) · [callboard@045e1ae:src/engine.ts:1888](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/engine.ts#L1888) · [callboard@045e1ae:src/cli.ts:1152](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/cli.ts#L1152) · [callboard@045e1ae:src/core/prompts.ts:381](https://github.com/thinkingfish/callboard/blob/045e1ae93499de12fb7b00a34619274cb66e2a9a/src/core/prompts.ts#L381)
