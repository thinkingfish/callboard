---
id: "delegation"
kind: "extension"
requires: ["first-pair"]
teaches: ["delegate add", "delegate list", "delegated", "note", "delegated take", "delegate rm", "ready", "converged", "own-holds", "park", "cleanup", "tests", "plan", "start", "retry", "launch abandon", "ack", "close", "say", "typing", "release", "resume", "cleanup temp", "tests first", "status", "agents", "probe", "log"]
for: ["operator"]
---

# Grant specific actions to a lead

## Steps

1. Choose an agent session you run yourself, for example Claude Code in a separate terminal with Callboard on PATH and the same Callboard home. A grant starts no session. In the developer’s shell, grant a named agent the actions it needs. For example, `callboard delegate add orchard-lead --what ready,converged --initiative harvest`. Inspect grants with `callboard delegate list --workspace orchard`. A grant can cover one workspace, initiative or repository. Specify the workspace for a repository shared by several.
2. As the delegate, read `callboard delegated --workspace orchard`. For a ready task in scope, use its displayed plan and start commands with `--as orchard-lead`. Post progress with `callboard note harvest.1 "Waiting for review" --as orchard-lead`. Sessions share a Unix user. Use the same suffix for other granted actions, for example `callboard ack harvest.1 --as orchard-lead` and `callboard close harvest.1 --as orchard-lead` after merge. The name records responsibility. Any session with the same access can supply that name.
3. As developer, open Attention for a PR-body approval or other question. Answering returns follow-up work to the delegate. When the item says it **waits on your merge of PR #N**, the PR is open at the reviewed commit with no conflict, failing check, read error or unread review. If checks are pending, the item mentions them first. This wait suppresses stale reminders. New feedback or failures can require another delegate update.
4. An actionable item without a status returns to your list after `delegate-stale` (default 30 minutes). To take it back now, use `callboard delegated take harvest.1`. A later delegate status can reclaim it. Revoke the grant with `callboard delegate rm orchard-lead --initiative harvest`.

| Grant | What the delegate can do |
| --- | --- |
| ready | `plan` and `start` a **[ready]** task if free memory allows. Use `retry` for a failed launch the delegate started or `launch abandon L12` to give up its launch. No `--force`. |
| converged | `ack` a converged pair and `close` it after merge. For docs, neither waits for your `docs helped` response. You approve the PR body and decide who may merge on GitHub. |
| own-holds | Use `say` to send a tagged message or `typing` before typing by hand. Use `release` to lift the delivery hold the delegate caused, as soon as it is done typing. |
| park | `park` or `resume` a covered task without `--force`. |
| cleanup | `close` an ended task’s idle sessions. Only a workspace-wide grant allows `cleanup temp PATH` for listed session files in that workspace. |
| tests | Move a covered task’s waiting or next run to the front with `tests first` or undo the request with `--undo` (see [Waiting](waiting.md)). |

Workspace bindings, preference changes, answers, verdicts and grants require the developer.

### Release your own prompt

For this example the developer includes `own-holds` in the step 1 grant with `callboard delegate add orchard-lead --what ready,converged,own-holds --initiative harvest`.

As **orchard-lead**, make sure nobody else types into the session while your announcement is open. Until you release, Callboard counts every prompt dated in the ten minutes after your announcement as yours, even one the developer types. Your release could then clear the hold caused by the developer’s prompt.

`callboard say` announces its message for you and immediately holds delivery to the session. Use `callboard typing` to announce a prompt you type by hand. Release the same way after either.

- **Idle with an empty input box.** Prefer a tagged message such as `callboard say harvest.1.author --as orchard-lead "Check the setup example too."`.
- **Busy.** Use the **open it** command from `callboard probe harvest.1.author` to attach in a second terminal. In your shell, run `callboard typing harvest.1.author --as orchard-lead`, then submit the prompt by hand in the attached session. Announce again before typing another prompt.

If the developer also typed while your announcement was open, leave the release to the developer. Otherwise, immediately after submitting, run `callboard release harvest.1.author --as orchard-lead`. This lifts your recorded hold. If the session hasn’t reported your announced prompt yet, success means the release covers it even if Claude drains its queue or Codex finishes its turn much later.

If refused, check the participant ID and whether you have an open announcement or a hold of your own. Look in `callboard status` or Agents for `--as <delegate>` to see which lead owns a hold. If the release command there has no `--as`, the hold belongs to the developer. Never drop `--as` to bypass a refusal.

**If a hold surprises you**, compare the times in `callboard log harvest.1`. Look for the announcement (`typing-claim`), a tagged message (`said`) or a prompt typed by hand (`typed`), and the release (`released`). In a `typed` entry, read the report time after **typed into at**. A `typed-released` entry means the prompt was already covered by a release. If you need more than the last 40 events, add `-n 100`.

If announcements overlap, the latest one before the prompt counts. Callboard dates a prompt by when you queued it in Claude or when Codex took it into the session. If Callboard can’t determine that time, it uses the report time. For example, suppose Callboard can see that Codex took your prompt a minute after you announced it. If you released just after that, your release still covers the prompt even if the turn ends 45 minutes later.

Suppose you released before Callboard saw your announced prompt. Consider the first prompt in the ten minutes after your announcement. If Callboard dates it at or before release, or up to 30 seconds afterward, that prompt won’t hold delivery. If Callboard dates it more than 30 seconds after release, it can leave you a hold. Check the owner and run the same release command again if it’s yours.

If the report that starts a hold also includes a developer prompt no announcement covers, the developer owns the hold. A later report doesn’t change an existing hold’s owner.

Source evidence · [callboard@0c4e016:src/delegate.ts:17](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/delegate.ts#L17) · [callboard@0c4e016:src/view.ts:551](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/view.ts#L551) · [callboard@0c4e016:src/cli.ts:447](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L447) · [callboard@0c4e016:src/delegate.ts:421](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/delegate.ts#L421) · [callboard@0c4e016:src/delegate.ts:722](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/delegate.ts#L722) · [callboard@0c4e016:src/delegate.ts:648](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/delegate.ts#L648) · [callboard@0c4e016:src/speakers.ts:339](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/speakers.ts#L339) · [callboard@0c4e016:src/delegate.ts:293](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/delegate.ts#L293) · [callboard@0c4e016:src/delegate.ts:338](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/delegate.ts#L338) · [callboard@0c4e016:src/cli.ts:3740](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L3740) · [callboard@0c4e016:src/engine.ts:380](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/engine.ts#L380) · [callboard@0c4e016:src/cli.ts:565](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L565) · [callboard@0c4e016:src/agents.ts:770](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/agents.ts#L770) · [callboard@0c4e016:src/view.ts:156](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/view.ts#L156) · [callboard@0c4e016:src/cli.ts:4414](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L4414) · [callboard@0c4e016:src/delegate.ts:257](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/delegate.ts#L257) · [callboard@0c4e016:src/speakers.ts:375](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/speakers.ts#L375) · [callboard@0c4e016:src/engine.ts:387](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/engine.ts#L387) · [callboard@0c4e016:src/engine.ts:411](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/engine.ts#L411) · [callboard@0c4e016:src/delegate.ts:346](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/delegate.ts#L346) · [callboard@0c4e016:src/engine.ts:377](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/engine.ts#L377) · [callboard@0c4e016:src/delegate.ts:313](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/delegate.ts#L313) · [callboard@0c4e016:src/adapters/harness.ts:571](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/adapters/harness.ts#L571) · [callboard@0c4e016:src/adapters/harness.ts:625](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/adapters/harness.ts#L625) · [callboard@0c4e016:src/engine.ts:221](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/engine.ts#L221)
