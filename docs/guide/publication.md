---
id: "publication"
kind: "troubleshooting"
requires: ["attention"]
teaches: ["pr seen", "pr retry", "pr keep", "pr restore", "docs helped", "digest helped", "log", "ack", "close", "briefing show", "advisor briefings"]
for: ["operator"]
---

# Resolve a PR alert or a task left after merge

## Steps

1. **If a PR body awaits approval**, open its Q item under **PR bodies to approve** in the [console](attention.md). Focus starts on the briefing, which scrolls separately from the body. Without a briefing, the preview receives focus and the advisor pane gives the reason. A later briefing can appear on refresh. For a short briefing, see [advisor step 2](advisor.md) to find the validation evidence before approval.
2. **If the briefing comment is missing from the PR**, delegates can check **On PR** in `callboard advisor briefings --workspace orchard`. If it says `not posted`, ask the developer. While the task is open, the developer can run `callboard briefing show harvest.1` to see the latest briefing’s status and reason. [Figure 1](#which-briefing-reaches-the-pr) traces the [approval rules](advisor.md) and posting checks. After close, use [Attention](attention.md) step 9 to check the posting record.

   Posting can start on the pass that opens the PR once its head includes the briefing’s commit. A PR merged before the next poll can still get its comment. The comment carries the whole briefing, validation addendum included; a briefing written in the old structure leaves out the advisor’s input for the PR body. Later rounds add no comment unless you approve a newer body that shows their briefing.

   **If a private name holds the comment**, `briefing show` gives its location in the header (including advisor name and depth) or briefing text. The hold uses no attempt and never expires. If the name must stay private, leave it listed. **On PR** shows `not posted` while the hold lasts. While the task is open, Callboard can post on the next pass after the name leaves both the global and workspace `privacy.names` lists.

   **If the task is open and the post failed**, `briefing show` gives the error and retry time. Callboard retries 5 minutes after the first failure, 30 minutes after the second and 2 hours after the third. After a fourth failure, only the developer can request another attempt with `callboard pr retry harvest.1`.
3. **If the draft returns after more review**, press `d` to inspect the diff. Check that the draft describes the latest reviewed change. Press `i` to edit or comment for a replacement.

   **If the author asks again (Q9 replaces Q7)**, the open Q7 dialog names Q9 even while Q9 awaits review. Copy needed body edits before leaving Q7. They don’t move to Q9. Choose **Open Q9** once available. If Q9 has no comment of its own, your draft comment from Q7 moves to Q9, marked as from Q7 and still unsent. Review Q9’s diff and reapply only relevant edits. If you tried to answer Q7 and the send failed or was superseded, the edits can also appear in a **[not recorded]** pane in [Attention](attention.md).

   **If you approve an edit**, the advisor may check its claims first. The advisor checks for unsupported or overstated claims and omitted behavior changes. To flag omitted judgment calls, the advisor gets **Action Items** (**Judgment calls** in older briefings).

   **Which briefing supplies those items?** Callboard records a briefing when it processes a round’s convergence, before the advisor starts writing. It selects the latest round recorded by the time the server received your check request, even if your browser still showed an older round. A round recorded while you wait doesn’t count. If the selected briefing was unfinished, failed or skipped at request time, or its text is unavailable, the check gets no briefing context. Callboard won’t substitute an earlier round. The other checks still apply.

   When a clean check sends the approval, Callboard uses the same request time to select the round for posting. No earlier briefing posts in its place. If the selected briefing was unfinished, it can still post once written, subject to [the posting rules](#which-briefing-reaches-the-pr).

   A comment you type during the check stays in the open dialog if approval goes through. Copy it before closing.
4. **If [pr-body-edited] appears** under **PR bodies to approve**, use `callboard pr keep harvest.1` for the GitHub copy or `callboard pr restore harvest.1` for the approved copy.
5. **If [publish] appears** under **Something looks wrong**, fix the named push or PR problem and run `callboard pr retry harvest.1`. After opening a PR, Callboard can push later reviewed commits under the existing approval even with an ordinary question open. Newer commits still need review.
6. **If [pr-review] appears** under **Questions for you**, inspect the linked PR. Pass actionable feedback to the author and run `callboard pr seen harvest.1` once read. This also clears an older unread preview from a deployment bot after an upgrade. New bot comments alone stay quiet. New feedback from a person raises the item again.
7. **If PR status looks stale**, read `callboard log harvest.1`. A poll that reads the PR but fails to identify comment authors leaves feedback and the displayed base at their last successful values.
8. **If the PR conflicts**, check its current target. For a PR retargeted to release, Callboard normally asks the author to merge release into the task branch, resolve and resubmit. Inspect the resolution on the task branch with `git show --remerge-diff HEAD`.
9. **If the target requires linear history**, Callboard asks for a rebase and range-diff when it detects that rule. Unreadable protection settings leave the default merge path. Callboard pushes only fast-forwards. If published history must change, inspect both histories and the displayed lease command before deciding whether to push yourself.
10. **If [merged] remains** under **Finished work to read**, check which acknowledgment is missing. Run `callboard ack harvest.1` for the latest convergence. Close does not wait for a read of the briefing or for `docs helped`. To record whether docs helped, run `callboard docs helped harvest.3 yes` now or answer for several tasks at once from the day's digest with `callboard digest helped D1 harvest.3=yes`, substituting `partly` or `no` as appropriate. The watcher waits for any park to finish collecting notes and each live session to be ready for exit. A busy author or a session you took over may need attention.
11. **If automatic prompt delivery is off**, run `callboard close harvest.1` yourself. For [scheduled work](schedules.md), close manually under `--pr review`. Automatic policies handle merge and close when their conditions hold.
12. **If [close-left] appears**, inspect the named session. If it received the exit request but stayed alive beyond the time allowed for shutdown, attach and exit once safe. The watcher can finish cleanup when every participant exits. An unreadable pane or a reused session name prevents it from confirming exit.
13. **If a worktree remains**, read the task log. A recorded exit code describes that participant. A dead pane without a code or a vanished session gives no evidence of a particular exit code.

## Which briefing reaches the PR?

```mermaid
flowchart TD
  A{"Written under the upgraded instructions for PR comments?"} -->|No| K[kept here]
  A -->|Yes| B{"Latest round’s briefing at your last body approval?"}
  B -->|No| K
  B -->|Yes| C{"Was the PR’s first body approval after that upgrade?"}
  C -->|No| K
  C -->|Yes| D{"PR head contains the commit?"}
  D -->|No| W["not posted · waiting for commit"]
  D -->|Yes| E{"Private name in header or text?"}
  E -->|Yes| H["not posted · privacy hold"]
  E -->|No| F{"Comment found or posted?"}
  F -->|Yes| P[posted]
  F -->|No| R["not posted · retry schedule in step 2"]
```

**Figure 1. Which briefing reaches the PR.** Follow a written briefing for a PR Callboard opened. Each end label starts with the **On PR** value. Text after “·” summarizes the reason. As developer, use `briefing show` for details.

The upgrade that added PR comments changed the advisor’s instructions. Briefings written under the old instructions and PRs first approved before that upgrade are ineligible. Only the latest round’s briefing at approval can go on the PR. If the advisor failed to write it or you skipped it, no earlier round takes its place. The selected briefing waits for its commit and a clear privacy check. Callboard looks for an existing comment before posting. After three automatic retries, the developer controls the next attempt.

Source evidence · [callboard@0c4e016:src/publish.ts:1](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/publish.ts#L1) · [callboard@0c4e016:src/prwatch.ts:274](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/prwatch.ts#L274) · [callboard@0c4e016:src/prwatch.ts:385](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/prwatch.ts#L385) · [callboard@0c4e016:src/core/attention.ts:15](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/attention.ts#L15) · [callboard@0c4e016:src/close.ts:151](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/close.ts#L151) · [callboard@0c4e016:src/console.html:3383](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/console.html#L3383) · [callboard@0c4e016:src/console.html:4074](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/console.html#L4074) · [callboard@0c4e016:src/console.html:4128](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/console.html#L4128) · [callboard@0c4e016:src/briefingpost.ts:39](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/briefingpost.ts#L39) · [callboard@0c4e016:src/engine.ts:1967](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/engine.ts#L1967) · [callboard@0c4e016:src/briefingpost.ts:57](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/briefingpost.ts#L57) · [callboard@0c4e016:src/briefingpost.ts:115](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/briefingpost.ts#L115) · [callboard@0c4e016:test/cli-publish-briefing.test.ts:119](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/test/cli-publish-briefing.test.ts#L119) · [callboard@0c4e016:src/privacy.ts:157](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/privacy.ts#L157) · [callboard@0c4e016:src/briefingpost.ts:145](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/briefingpost.ts#L145) · [callboard@0c4e016:src/delegate.ts:17](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/delegate.ts#L17) · [callboard@0c4e016:src/advisor.ts:2221](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/advisor.ts#L2221) · [callboard@0c4e016:src/advisor.ts:785](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/advisor.ts#L785) · [callboard@0c4e016:src/db.ts:1439](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/db.ts#L1439) · [callboard@0c4e016:src/briefingpost.ts:135](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/briefingpost.ts#L135) · [callboard@df89c64:src/core/advisor.ts:266](https://github.com/thinkingfish/callboard/blob/df89c64c8fe62c8d218f1272d33491c80cb119b9/src/core/advisor.ts#L266) · [callboard@df89c64:src/advisor.ts:2547](https://github.com/thinkingfish/callboard/blob/df89c64c8fe62c8d218f1272d33491c80cb119b9/src/advisor.ts#L2547) · [callboard@df89c64:src/core/advisor.ts:784](https://github.com/thinkingfish/callboard/blob/df89c64c8fe62c8d218f1272d33491c80cb119b9/src/core/advisor.ts#L784) · [callboard@df89c64:src/briefingpost.ts:39](https://github.com/thinkingfish/callboard/blob/df89c64c8fe62c8d218f1272d33491c80cb119b9/src/briefingpost.ts#L39) · [callboard@df89c64:src/advisor.ts:469](https://github.com/thinkingfish/callboard/blob/df89c64c8fe62c8d218f1272d33491c80cb119b9/src/advisor.ts#L469) · [callboard@df89c64:src/briefingpost.ts:122](https://github.com/thinkingfish/callboard/blob/df89c64c8fe62c8d218f1272d33491c80cb119b9/src/briefingpost.ts#L122)
