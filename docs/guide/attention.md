---
id: "attention"
kind: "workflow"
requires: ["first-pair"]
teaches: ["attention", "console", "status", "probe", "release", "park", "park show", "resume", "handoff show", "handoff resolve", "relay show", "relay done", "message", "message send", "message deliver", "message decline", "message list", "ask", "handoff list", "start", "retry", "assign", "digest show", "digest skip"]
for: ["operator", "newcomer"]
---

# Find the participant who can act

If **[profile]** appears under **Something looks wrong** for a planned or failed role, correct the [binding](accounts.md), then plan and start again.

## Steps

1. Run `callboard attention --workspace orchard` or open the local URL printed by `callboard console --workspace orchard`. Use **Workstreams** for a task and **Attention** for the decisions that need you. In `callboard status` match **Next** to the role.

   Names usually combine harness and role, such as **claude-author**. With `callboard assign` you supply a name. If two roles share it, status adds the role, as in **helper (reviewer)**. A docs reviewer’s row is labeled **editor**. Run `callboard probe harvest.1.reviewer` and use the printed **open it** command to attach to that launch.
2. For standing sessions, open **Agents**, select a row and press Enter. An idle advisor may still serve a case (a task or item) or be on standby (ready for new work). A typed hold means someone took over the session and automatic delivery paused. Use the displayed attach command for the terminal, `a` to open an available task, `b` for its reading dialog, and Esc to return. An ended slot directs you to pool status.
3. **Delivery** means the watcher types prompts into sessions. New initiatives have it on by default. With delivery off, a **[relay]** under **Housekeeping** needs a manual paste. Run `callboard relay show harvest.1`. Paste its prompt into the named session and then run the exact `callboard relay done harvest.1 TRIGGER` command it prints. A **[message]** never needs a paste. Even with delivery off, Callboard types the approved message once the session is idle and ready, then tells the sender the outcome. Pasting it yourself would send it twice.
4. An unsent draft in an attached or detached session can hold delivery. Return to the terminal and clear or submit it. Submitting your own message creates a **[typed]** hold. When finished, run the displayed `callboard release` for that participant. The next automatic handoff still needs an idle, confirmed session.
5. **Pass news to another task.** Suppose the author on `harvest.1` rewrote the branch that `harvest.2` builds on. The author runs this command in the session Callboard launched on `harvest.1`.

   ```sh
   callboard message send --task harvest.1 --to harvest.2.author "I rewrote the base branch. Please rebase."
   ```

   You can replace the quoted text with `--file PATH` or `--file -` for standard input. Keep working. When a message is delivered, declined or marked undelivered, Callboard types the outcome into your session with the message number. You’ll see any edits the developer delivered, any reason given for declining, or why delivery failed. Neither the message nor its outcome advances review or calls for a signal.

   In a filesystem lane, a queued request can still be rejected without an outcome. If you hear nothing and the news still matters, raise it with `callboard ask`. Use `ask` for the developer’s judgment or permission too. For your own task’s sessions, use the [review exchange](review.md). See [which sessions can receive messages](lanes.md#messages-in-a-workspace).

   **As developer**, find **[message]** under **Questions for you** on the sender’s task, `harvest.1`. The item gives the message number, here X1. If the sender’s task closes, look on `harvest.2`. You can still deliver the request, but the closed sender gets no outcome.

   Press `a` in the console to read the message. Edit it if needed and choose **Deliver**, or choose **Decline** with an optional reason.

   In a terminal, read the text with `callboard message list`. Run `callboard message deliver X1` to approve it. Add `--file PATH` or `--file -` (standard input) to replace the entire text with your copy. To decline, run `callboard message decline X1` and optionally add `--reason "Already rebased"`.

   Approval queues a handoff, the prompt Callboard types into the other session. If Callboard types it at once, the command prints the handoff’s H number. Otherwise it says why X1 waits, and `callboard handoff list harvest.2` shows the waiting handoff with its H number. [Track or withdraw the message](#track-or-withdraw-a-message).
6. Under **Something looks wrong**, **[handoff-uncertain]** means Callboard stopped during a send. **[handoff-unconfirmed]** means it typed the prompt but has yet to see evidence of receipt. Attach to the recipient’s session and compare it with `callboard handoff show H1`, using the alert’s H number.

   - If the complete prompt is still unsent in the input box, press Enter there.
   - If the session received it and the alert remains, run `callboard handoff resolve H1 --delivered`.
   - If the prompt was lost, run `callboard handoff resolve H1 --resend`.

   For a message or the outcome sent back to its sender, look for the prompt’s first line, such as `[callboard handoff H1]`. Callboard confirms receipt automatically only when the harness reports that marker through a hook or it appears in the session transcript. Later review rounds, reads and signals can belong to other work.
7. While an open PR waits for review, use `callboard park harvest.1 --reason "Awaiting PR feedback"`. Read `callboard park show harvest.1` for each participant’s note. If only **helper (reviewer)** remains, that is the outstanding note. Parking keeps the worktrees, and stops any background work the sessions left running, such as a test run waiting in the queue. Once the sessions have ended, a task you or a delegate parked leaves **Attention**: find it in **Workstreams** or on the **Parked** line of `callboard status`. It returns under **Housekeeping** as **[parked]** when something new needs you: a review on its PR, or an advisor’s question to the author. You can answer that question yourself or resume for the author to answer. A task whose sessions ended unexpectedly stays listed as **[parked]** until you resume it.
8. On requested changes, resume with `callboard resume harvest.1`. The fresh session reads its note, or checks the worktree and thread if none exists. The final briefing tells it to continue now or wait for delivery.
9. Once a day, at the workspace's `digest.at` (18:00 by default), after the [writer](writer.md) works through the day's inputs, **[digest]** appears under **Finished work to read**. Read it with `callboard digest show D1` or press `a` on the item in the console. It lists what merged or closed, each with its PR and briefing in brief, what briefings left for you, docs proposals and the writer's drift. Reading it, or `callboard digest skip D1`, clears the item. Nothing waits on it. Set the time with `callboard pref set --workspace orchard digest.at "17:30 Europe/Berlin"`, or set `off`.
10. For a slow console action, distinguish the command result from the board refresh. A successful rename followed by a 503 fetching the board calls for a refresh.
11. For a delayed approval, open Console health and compare click, receipt, earlier queued actions and any lock holder. Check the question number and task log for an answer. Keep your draft on an unknown outcome. Retry only once the question is still open and the original action has settled. Cancellation can arrive after execution.

## Track or withdraw a message

Run `callboard message list --workspace orchard` in your developer shell. Omit `--workspace orchard` to see all workspaces. The default list shows **waits for you** and **delivering**. Add `--all` to include **delivered**, **declined** and **undelivered**.

```mermaid
stateDiagram-v2
  state "waits for you" as open
  open --> delivering: Deliver
  open --> declined: Decline
  open --> undelivered: recipient removed
  delivering --> declined: Decline while pending
  delivering --> delivered: handoff sent
  delivering --> undelivered: closed or removed before send
```

**Figure 1. How a message ends.** An open request waits for you to deliver or decline it. Approval moves it to **delivering**. You can still decline while the handoff is pending. Sending the handoff marks the message **delivered**. Removing the planned recipient or closing the target task during a pending send leaves it **undelivered**. Delivered, declined and undelivered are final.

**To withdraw X1** after approval, run `callboard message decline X1` in a terminal. The console item disappears on approval. You can still add `--reason "Already rebased"`. As with any decline, Callboard tells the sender if its task is still open.

Withdrawal works only while `callboard handoff list harvest.2` shows the handoff as `pending`. If it is `sending` or `uncertain`, X1 can still say **delivering**, but the command refuses the decline and says the message is already being typed.

**To check a delay**, run `callboard handoff list harvest.2`. Find a `message` row and use its H number in `callboard handoff show H1` to match the prompt to X1. If delivery is uncertain or unconfirmed, follow step 6. A pending message has no timeout. Look below the row for the reason it waits.

| If you see | What to do |
| --- | --- |
| `is working` | Wait for the session to become idle. |
| `the answer to Q3` … `goes first` | Let Callboard send that session’s answer first. Check the answer’s H number if shown. |
| `was typed into` | Follow step 4 and use the displayed release command, such as `callboard release harvest.2.author`. The message itself creates no typing hold. |
| `the task is parked`, `is ended` or `is offline` | Run `callboard resume harvest.2` to resume a parked task or relaunch its ended sessions. |
| `is planned` | Run `callboard start harvest.2 --role author` to launch just the recipient. |
| `is failed` | Under **Something looks wrong**, check that role’s **[launch-failed]** item. If **[profile]** also appears for that role, follow the binding, plan and start instructions at the top of this page. Otherwise fix the reported cause and run `callboard retry harvest.2.author`. |

**If the target closes** before approval, Callboard refuses delivery. Decline X1. If it closes while the handoff is pending, X1 becomes **undelivered**. If you remove a planned recipient by changing the plan or discarding its task, both open and pending messages become **undelivered**.

**To verify receipt**, check `received` in `callboard handoff show H1`. A **delivered** message can still lack that confirmation. If the sender remains on an open task, Callboard queues the outcome there. Find the `message-outcome` row in `callboard handoff list harvest.1` and use its own H number to check what the sender received.

Source evidence · [callboard@0c4e016:src/park.ts:431](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/park.ts#L431) · [callboard@0c4e016:src/view.ts:858](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/view.ts#L858) · [callboard@0c4e016:src/core/prompts.ts:127](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/prompts.ts#L127) · [callboard@0c4e016:src/cli.ts:2754](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L2754) · [callboard@0c4e016:src/message.ts:354](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/message.ts#L354) · [callboard@0c4e016:src/console.html:1220](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/console.html#L1220) · [callboard@0c4e016:src/cli.ts:4620](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L4620) · [callboard@0c4e016:src/message.ts:322](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/message.ts#L322) · [callboard@0c4e016:src/message.ts:184](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/message.ts#L184) · [callboard@0c4e016:src/message.ts:214](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/message.ts#L214) · [callboard@0c4e016:src/message.ts:310](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/message.ts#L310) · [callboard@0c4e016:src/message.ts:165](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/message.ts#L165) · [callboard@0c4e016:src/engine.ts:1161](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/engine.ts#L1161) · [callboard@0c4e016:src/engine.ts:1935](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/engine.ts#L1935) · [callboard@0c4e016:src/engine.ts:348](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/engine.ts#L348) · [callboard@0c4e016:src/message.ts:259](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/message.ts#L259) · [callboard@0c4e016:src/message.ts:274](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/message.ts#L274) · [callboard@0c4e016:src/message.ts:236](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/message.ts#L236) · [callboard@0c4e016:src/core/prompts.ts:498](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/prompts.ts#L498) · [callboard@0c4e016:src/core/prompts.ts:523](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/prompts.ts#L523) · [callboard@0c4e016:src/cli.ts:4130](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L4130) · [callboard@0c4e016:src/engine.ts:1705](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/engine.ts#L1705) · [callboard@0c4e016:test/cli-message.test.ts:51](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/test/cli-message.test.ts#L51) · [callboard@0c4e016:src/core/attention.ts:14](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/attention.ts#L14) · [callboard@0c4e016:src/delegate.ts:313](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/delegate.ts#L313) · [callboard@0c4e016:src/message.ts:145](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/message.ts#L145) · [callboard@0c4e016:src/park.ts:44](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/park.ts#L44) · [callboard@0c4e016:src/cli.ts:218](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L218) · [callboard@0c4e016:src/view.ts:840](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/view.ts#L840) · [callboard@0c4e016:src/view.ts:287](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/view.ts#L287) · [callboard@0c4e016:src/message.ts:107](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/message.ts#L107) · [callboard@0c4e016:src/view.ts:806](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/view.ts#L806)

Source evidence · [callboard@17ba149:src/view.ts:221](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/view.ts#L221) · [callboard@17ba149:src/cli.ts:214](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L214) · [callboard@17ba149:src/consolelog.ts:1](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/consolelog.ts#L1) · [callboard@17ba149:src/cli.ts:524](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L524) · [callboard@17ba149:src/view.ts:789](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/view.ts#L789) · [callboard@17ba149:src/cli.ts:422](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L422) · [callboard@17ba149:src/cli.ts:4020](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L4020) · [callboard@17ba149:src/launch.ts:370](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/launch.ts#L370) · [callboard@17ba149:src/cli.ts:221](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L221) · [callboard@17ba149:src/console.ts:1106](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/console.ts#L1106)
