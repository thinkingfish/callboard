---
id: "attention"
kind: "workflow"
requires: ["accounts"]
teaches: ["attention", "console", "status", "probe", "release", "park", "park show", "resume", "handoff show"]
for: ["operator", "newcomer", "lead"]
---

# Find the participant who can act

## Steps

1. Run `callboard attention --workspace orchard` or open the local URL printed by `callboard console --workspace orchard`. Use **Workstreams** for a task and **Attention** for the decisions that need you. In `callboard status` match **Next** to the role. If two participants on one task are both named helper, **helper (reviewer)** owes the review. A docs reviewer’s row is labeled **editor**. Run `callboard probe harvest.1.reviewer` and use the printed **open it** command to attach to that launch.
2. For standing sessions, open **Agents**, select a row and press Enter. An idle advisor may retain a case. Check the case, standby or typed-hold line. Use the displayed attach command for the terminal, `a` to open an available task, `b` for its reading dialog, and Esc to return. An ended slot directs you to pool status.
3. An unsent draft in an attached or detached session can hold delivery. Return to the terminal and clear or submit it. Submitting your own message creates a **[typed]** hold. When finished, run the displayed `callboard release` for that participant. The next automatic handoff still needs an idle, confirmed session. For uncertain delivery inspect the session and `callboard handoff show H1`. If the session received it, run `callboard handoff resolve H1 --delivered`. If it did not, use `--resend`.
4. While an open PR waits for review, use `callboard park harvest.1 --reason "Awaiting PR feedback"`. Read `callboard park show harvest.1` for each participant’s note. If only **helper (reviewer)** remains, that is the outstanding note. Parking keeps the worktrees. You can answer an advisor’s question to a parked author or resume for the author to answer. On requested changes, resume with `callboard resume harvest.1`. The fresh session reads its note, or checks the worktree and thread if none exists. The final briefing tells it to continue now or wait for delivery.
5. For a slow console action, distinguish the command result from the board refresh. A successful rename followed by a 503 fetching the board calls for a refresh. For a delayed approval, open Console health and compare click, receipt, earlier queued actions and any lock holder. Check the question number and task log for an answer. Keep your draft on an unknown outcome. Retry only once the question is still open and the original action has settled. Cancellation can arrive after execution.

Source evidence · [callboard@17ba149:src/view.ts:250](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/view.ts#L250) · [callboard@17ba149:src/cli.ts:210](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L210) · [callboard@17ba149:src/consolelog.ts:1](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/consolelog.ts#L1) · [callboard@17ba149:src/cli.ts:524](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L524)
