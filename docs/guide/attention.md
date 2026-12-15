---
id: "attention"
kind: "workflow"
requires: ["first-pair"]
teaches: ["attention", "console", "status", "probe", "release", "park", "park show", "resume", "handoff show", "handoff resolve", "relay show", "relay done", "message", "assign"]
for: ["operator", "newcomer"]
---

# Find the participant who can act

If **[profile]** appears under **Something looks wrong** for a planned or failed role, correct the [binding](accounts.md), then plan and start again.

## Steps

1. Run `callboard attention --workspace orchard` or open the local URL printed by `callboard console --workspace orchard`. Use **Workstreams** for a task and **Attention** for the decisions that need you. In `callboard status` match **Next** to the role.

   Names usually combine harness and role, such as **claude-author**. With `callboard assign` you supply a name. If two roles share it, status adds the role, as in **helper (reviewer)**. A docs reviewer’s row is labeled **editor**. Run `callboard probe harvest.1.reviewer` and use the printed **open it** command to attach to that launch.
2. For standing sessions, open **Agents**, select a row and press Enter. An idle advisor may still serve a case (a task or item) or be on standby (ready for new work). A typed hold means someone took over the session and automatic delivery paused. Use the displayed attach command for the terminal, `a` to open an available task, `b` for its reading dialog, and Esc to return. An ended slot directs you to pool status.
3. **Delivery** means the watcher types prompts into sessions. New initiatives have it on by default. With delivery off, run `callboard relay show harvest.1`. Paste its prompt into the named session and then run the exact `callboard relay done harvest.1 TRIGGER` command it prints.
4. An unsent draft in an attached or detached session can hold delivery. Return to the terminal and clear or submit it. Submitting your own message creates a **[typed]** hold. When finished, run the displayed `callboard release` for that participant. The next automatic handoff still needs an idle, confirmed session.
5. A **[message]** item is news one task's agent asks you to pass to another task's session, such as "rebase onto my new head". Press `a` in the console to read it, edit it if you like, and **Deliver** or **Decline** it. From a terminal, run `callboard message deliver X1` (add `--file` with your edited copy) or `callboard message decline X1 --reason "why"`. Callboard types a delivered message into that session as soon as it is idle, and tells the sender either way.
6. For uncertain delivery inspect the session and `callboard handoff show H1`. If the session received it, run `callboard handoff resolve H1 --delivered`. If it did not, use `--resend`.
7. While an open PR waits for review, use `callboard park harvest.1 --reason "Awaiting PR feedback"`. Read `callboard park show harvest.1` for each participant’s note. If only **helper (reviewer)** remains, that is the outstanding note. Parking keeps the worktrees. You can answer an advisor’s question to a parked author or resume for the author to answer.
8. On requested changes, resume with `callboard resume harvest.1`. The fresh session reads its note, or checks the worktree and thread if none exists. The final briefing tells it to continue now or wait for delivery.
9. For a slow console action, distinguish the command result from the board refresh. A successful rename followed by a 503 fetching the board calls for a refresh.
10. For a delayed approval, open Console health and compare click, receipt, earlier queued actions and any lock holder. Check the question number and task log for an answer. Keep your draft on an unknown outcome. Retry only once the question is still open and the original action has settled. Cancellation can arrive after execution.

Source evidence · [callboard@17ba149:src/view.ts:221](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/view.ts#L221) · [callboard@17ba149:src/cli.ts:214](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L214) · [callboard@17ba149:src/consolelog.ts:1](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/consolelog.ts#L1) · [callboard@17ba149:src/cli.ts:524](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L524) · [callboard@17ba149:src/view.ts:789](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/view.ts#L789) · [callboard@17ba149:src/cli.ts:422](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L422) · [callboard@17ba149:src/cli.ts:4020](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L4020) · [callboard@17ba149:src/launch.ts:370](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/launch.ts#L370) · [callboard@17ba149:src/cli.ts:221](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L221) · [callboard@17ba149:src/console.ts:1106](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/console.ts#L1106)
