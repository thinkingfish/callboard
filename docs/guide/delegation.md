---
id: "delegation"
kind: "extension"
requires: ["first-pair"]
teaches: ["delegate add", "delegate list", "delegated", "note", "delegated take", "delegate rm", "ready", "converged", "own-holds", "park", "cleanup", "tests"]
for: ["operator", "lead"]
---

# Grant specific actions to a lead

## Steps

1. In the developer’s shell, grant a named agent the actions it needs. For example, `callboard delegate add orchard-lead --what ready,converged --initiative harvest`. Inspect grants with `callboard delegate list --workspace orchard`. A grant can cover one workspace, initiative or repository. Specify the workspace for a repository shared by several.
2. As the delegate, read `callboard delegated --workspace orchard`. For a ready task in scope, use its displayed plan and start commands with `--as orchard-lead`. Post progress with `callboard note harvest.1 "Waiting for review" --as orchard-lead`. The name records responsibility. Sessions share a Unix user.
3. As developer, open Attention for a PR-body approval or other question. Answering returns follow-up work to the delegate. An open, current PR labeled **your merge** waits for the developer’s merge decision even while its item belongs to the lead. That wait suppresses stale reminders. A conflict, failed check or new review can require a delegate update again.
4. An actionable item without a status returns to your list after `delegate-stale` (default 30 minutes). To take it back now, use `callboard delegated take harvest.1`. A later delegate status can reclaim it. Revoke the grant with `callboard delegate rm orchard-lead --initiative harvest`.

| Grant | What the delegate can do |
| --- | --- |
| ready | Plan and start ready work, retry a failed role it started. The memory gate still applies. |
| converged | Follow a converged pair through publication and close under your merge policy. PR-body approval remains yours. |
| own-holds | Send a tagged message with `say` and release a typing hold it caused. |
| park | Park or resume a covered task. |
| cleanup | Close eligible idle sessions or remove eligible session temporary files. |
| tests | Move a covered task’s waiting or next check to the front. |

Workspace bindings, preference changes, answers, verdicts and grants require the developer.

Source evidence · [callboard@17ba149:src/delegate.ts:18](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/delegate.ts#L18) · [callboard@17ba149:src/view.ts:547](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/view.ts#L547) · [callboard@17ba149:src/cli.ts:450](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L450)
