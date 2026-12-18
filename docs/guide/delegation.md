---
id: "delegation"
kind: "extension"
requires: ["first-pair"]
teaches: ["delegate add", "delegate list", "delegated", "note", "delegated take", "delegate rm", "ready", "converged", "own-holds", "park", "cleanup", "tests", "plan", "start", "retry", "launch abandon", "ack", "close", "say", "typing", "release", "resume", "cleanup temp", "tests first", "status", "attention"]
for: ["operator"]
---

# Grant specific actions to a lead

## Steps

1. Choose an agent session you run yourself, for example Claude Code in a separate terminal with Callboard on PATH and the same Callboard home. A grant starts no session. In the developer’s shell, grant a named agent the actions it needs. For example, `callboard delegate add orchard-lead --what ready,converged --initiative harvest`. Inspect grants with `callboard delegate list --workspace orchard`. A grant can cover one workspace, initiative or repository. Specify the workspace for a repository shared by several.
2. As the delegate, read `callboard delegated --workspace orchard`. For a ready task in scope, use its displayed plan and start commands with `--as orchard-lead`. Post progress with `callboard note harvest.1 "Waiting for review" --as orchard-lead`. Sessions share a Unix user. Use the same suffix for other granted actions, for example `callboard ack harvest.1 --as orchard-lead` and `callboard close harvest.1 --as orchard-lead` after merge. The name records responsibility. Any session with the same access can supply that name.

   **To find a parked task**, suppose the developer also ran `callboard delegate add orchard-lead --what park --initiative harvest`. Once the sessions end after either of you parks harvest.1, look in **Workstreams** or on the **Parked** line of `callboard status`. With no news, there’s no **[parked]** in `callboard attention`, `callboard delegated` or the console’s **Delegated** view.

   An unseen review or comment on the open PR, or an advisor question still waiting on the author, brings **[parked]** back to the delegate holding the park grant. A merged PR has its own item. See [Attention](attention.md) step 7.

   **If a task nobody parked loses a session unexpectedly**, the same delegate gets **[session-ended]** while another session still runs. If none remain, the delegate gets **[parked]** once Callboard parks the task as lost. Use either item’s resume command to restart the lost sessions, for example `callboard resume harvest.2 --as orchard-lead`. The stale and takeover rules in step 4 apply to both items.
3. As developer, open Attention for a PR-body approval or other question. Answering returns follow-up work to the delegate. When the item says it **waits on your merge of PR #N**, the PR is open at the reviewed commit with no conflict, failing check, read error or unread review. If checks are pending, the item mentions them first. This wait suppresses stale reminders. New feedback or failures can require another delegate update.
4. An actionable item without a status returns to your list after `delegate-stale` (default 30 minutes). To take it back now, use `callboard delegated take harvest.1`. A later delegate status can reclaim it. Revoke the grant with `callboard delegate rm orchard-lead --initiative harvest`.

| Grant | What the delegate can do |
| --- | --- |
| ready | `plan` and `start` a **[ready]** task if free memory allows. Use `retry` for a failed launch the delegate started or `launch abandon L12` to give up its launch. No `--force`. |
| converged | `ack` a converged pair and `close` it after merge. For docs, neither waits for your `docs helped` response. You approve the PR body and decide who may merge on GitHub. |
| own-holds | Use `say` to send a tagged message or `typing` before typing by hand. Use `release` to lift the delivery hold the delegate caused, as soon as it is done typing. |
| park | `park` or `resume` a covered task without `--force`. For example, `callboard resume harvest.1 --as orchard-lead` restarts a parked task’s sessions. |
| cleanup | `close` an ended task’s idle sessions. Only a workspace-wide grant allows `cleanup temp PATH` for listed session files in that workspace. |
| tests | Move a covered task’s waiting or next run to the front with `tests first` or undo the request with `--undo` (see [Waiting](waiting.md)). |

Workspace bindings, preference changes, answers, verdicts and grants require the developer.

Source evidence · [callboard@17ba149:src/delegate.ts:18](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/delegate.ts#L18) · [callboard@17ba149:src/view.ts:547](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/view.ts#L547) · [callboard@17ba149:src/cli.ts:433](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L433) · [callboard@8fc4cb6:src/delegate.ts:335](https://github.com/thinkingfish/callboard/blob/8fc4cb69a70dc765aba5eb6a32d2d10c00faf151/src/delegate.ts#L335) · [callboard@17ba149:src/delegate.ts:655](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/delegate.ts#L655) · [callboard@8fc4cb6:src/delegate.ts:563](https://github.com/thinkingfish/callboard/blob/8fc4cb69a70dc765aba5eb6a32d2d10c00faf151/src/delegate.ts#L563) · [callboard@0c4e016:src/park.ts:654](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/park.ts#L654) · [callboard@0c4e016:src/delegate.ts:428](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/delegate.ts#L428) · [callboard@0c4e016:src/view.ts:1195](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/view.ts#L1195) · [callboard@0c4e016:src/board.ts:1212](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/board.ts#L1212) · [callboard@0c4e016:test/cli-delegation.test.ts:288](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/test/cli-delegation.test.ts#L288) · [callboard@0c4e016:src/park.ts:332](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/park.ts#L332) · [callboard@0c4e016:src/park.ts:687](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/park.ts#L687) · [callboard@0c4e016:src/delegate.ts:406](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/delegate.ts#L406) · [callboard@0c4e016:src/park.ts:386](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/park.ts#L386)
