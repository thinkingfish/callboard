---
id: "publication"
kind: "troubleshooting"
requires: ["attention"]
teaches: ["pr seen", "pr retry", "pr keep", "pr restore", "docs helped", "digest helped", "log", "ack", "close", "briefing show"]
for: ["operator"]
---

# Resolve a PR alert or a task left after merge

## Steps

1. **If a PR body awaits approval**, open its Q item under **PR bodies to approve** in the [console](attention.md). Focus starts on the briefing, which scrolls separately from the body. Without a briefing, the preview receives focus and the advisor pane gives the reason. A later briefing can appear on refresh.

   **If the comment is missing**, check `callboard briefing show harvest.1` for the [briefing selected at approval](advisor.md). Callboard omits its input for the PR body. Posting can start on the pass that opens the PR once its head includes the briefing’s commit. A merge before the next poll still allows posting.

   For a privacy hold, look for the location of the private name in the generated header (including the advisor’s name and depth) or the included briefing text. This hold costs no attempt. Callboard posts once the check passes.

   For a failed post, `briefing show` gives the error and retry time. Callboard retries 5 minutes after the first failure, 30 minutes after the second and 2 hours after the third. A fourth failure holds the post until you run `callboard pr retry harvest.1`, which tries once more.
2. **If the draft returns after more review**, press `d` to inspect the diff. Check that the draft describes the latest reviewed change. Press `i` to edit or comment for a replacement. A new request supersedes the old Q number. Approving an edit can first send it to the advisor to check its claims.
3. **If [pr-body-edited] appears** under **PR bodies to approve**, use `callboard pr keep harvest.1` for the GitHub copy or `callboard pr restore harvest.1` for the approved copy.
4. **If [publish] appears** under **Something looks wrong**, fix the named push or PR problem and run `callboard pr retry harvest.1`. After opening a PR, Callboard can push later reviewed commits under the existing approval even with an ordinary question open. Newer commits still need review.
5. **If [pr-review] appears** under **Questions for you**, inspect the linked PR. Pass actionable feedback to the author and run `callboard pr seen harvest.1` once read. This also clears an older unread preview from a deployment bot after an upgrade. New bot comments alone stay quiet. New feedback from a person raises the item again.
6. **If PR status looks stale**, read `callboard log harvest.1`. A poll that reads the PR but fails to identify comment authors leaves feedback and the displayed base at their last successful values.
7. **If the PR conflicts**, check its current target. For a PR retargeted to release, Callboard normally asks the author to merge release into the task branch, resolve and resubmit. Inspect the resolution on the task branch with `git show --remerge-diff HEAD`.
8. **If the target requires linear history**, Callboard asks for a rebase and range-diff when it detects that rule. Unreadable protection settings leave the default merge path. Callboard pushes only fast-forwards. If published history must change, inspect both histories and the displayed lease command before deciding whether to push yourself.
9. **If [merged] remains** under **Finished work to read**, check which acknowledgment is missing. Run `callboard ack harvest.1` for the latest convergence. Close does not wait for a read of the briefing or for `docs helped`. To record whether docs helped, run `callboard docs helped harvest.3 yes` now or answer for several tasks at once from the day's digest with `callboard digest helped D1 harvest.3=yes`, substituting `partly` or `no` as appropriate. The watcher waits for any park to finish collecting notes and each live session to be ready for exit. A busy author or a session you took over may need attention.
10. **If automatic prompt delivery is off**, run `callboard close harvest.1` yourself. For [scheduled work](schedules.md), close manually under `--pr review`. Automatic policies handle merge and close when their conditions hold.
11. **If [close-left] appears**, inspect the named session. If it received the exit request but stayed alive beyond the time allowed for shutdown, attach and exit once safe. The watcher can finish cleanup when every participant exits. An unreadable pane or a reused session name prevents it from confirming exit.
12. **If a worktree remains**, read the task log. A recorded exit code describes that participant. A dead pane without a code or a vanished session gives no evidence of a particular exit code.

Source evidence · [callboard@17ba149:src/publish.ts:1](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/publish.ts#L1) · [callboard@17ba149:src/prwatch.ts:246](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/prwatch.ts#L246) · [callboard@17ba149:src/prwatch.ts:357](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/prwatch.ts#L357) · [callboard@17ba149:src/core/attention.ts:15](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/attention.ts#L15) · [callboard@8fc4cb6:src/close.ts:151](https://github.com/thinkingfish/callboard/blob/8fc4cb69a70dc765aba5eb6a32d2d10c00faf151/src/close.ts#L151) · [callboard@0c4e016:src/engine.ts:1967](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/engine.ts#L1967) · [callboard@0c4e016:src/briefingpost.ts:57](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/briefingpost.ts#L57) · [callboard@0c4e016:src/briefingpost.ts:115](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/briefingpost.ts#L115) · [callboard@0c4e016:test/cli-publish-briefing.test.ts:119](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/test/cli-publish-briefing.test.ts#L119)
