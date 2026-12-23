---
id: "usage"
kind: "extension"
requires: ["first-pair"]
teaches: ["agents", "usage", "usage export", "task skills-off", "task add", "gc", "pref show", "pref set", "pref unset", "status", "log", "config set price", "price dismiss"]
for: ["operator"]
---

# Read usage, quotas and skill comparisons

## Steps

1. Run `callboard agents --workspace orchard`. Read each profile’s reported quota windows, percentage used and reset time where available. Callboard’s observed use is only part of an account that also runs sessions elsewhere. An absent reading is unknown.
2. Run `callboard usage --workspace orchard --since 7d --rows task --cols role --top 3`. The headline and profile line cover the entire filtered selection. The table groups smaller rows under **other**. With a column dimension, read the totals row for each column. For example, a $4 estimate with 2,000 unpriced tokens and profiles at $3 and $1 means 75% and 25% of priced spend. The estimate excludes those 2,000 tokens. When sessions use a model that has no price, a **[price]** item in `callboard attention` names it and links its provider’s price page. Set the price with `callboard config set price MODEL input=4 output=20`, in dollars per million tokens, with `cache-read=`, `cache-write=`, `cache-write-1h=` and `reasoning=` for the other classes: a class you leave out stays unpriced. Or run `callboard price dismiss MODEL` to leave it unpriced for good, in every workspace.
3. To compare skill use, queue two tasks with the same brief, base revision, template, roles and profiles on distinct branches. Pin the same base with `--base` and the same commit ID on both `task add` commands. Before starting the off task, run `callboard task skills-off harvest.4 exact-skill-name` with the name shown by the harness. Confirm the switch in the plan, status and launch log. Run both. Inspect `callboard usage --workspace orchard --rows task --cols skill --measure coverage`. A denied attempt in the transcript shows that the restriction mattered. If the on task never invoked the skill, the pair compares availability only.
4. For one skill, if one profile has 3 hits in 4 turns and the other 1 in 6, overall coverage is 4 in 10 (40%). Compare hit and turn counts. For token or cost breakdowns, one turn can count under each skill it used.
5. Run `callboard usage export --workspace orchard --csv` for call and token-class rows, or add `--turns` for turn records. To combine exports across the workspace rename, read the CSV header or JSON key. For example, old `{"client":"client"}` and current `{"workspace":"client"}` both name the workspace **client**. Select the current key when present and preserve the value.
6. [Manage session logs](#manage-session-logs) to reclaim disk space while keeping recorded usage.

## Manage session logs

**Set retention.** The watcher automatically deletes eligible logs. By default, logs become eligible 30 days after the task closes. Run `callboard pref show --workspace orchard` to check the current setting before changing it.

**Before lowering retention**, remember that even a preview stops watcher passes while it runs. Run `callboard status` without a workspace filter. If you see a line like `handoff H7 (…) pending` in any workspace, wait for a quieter time. Then preview at the current setting as described below.

Lowering retention can reclaim space sooner. The change applies immediately to closed tasks. The watcher could delete newly eligible logs before you preview again. To estimate which tasks would qualify, read **Not yet due**. Changing from 60 days to 14 moves each eligibility date 46 days earlier. The preview lists file paths only for launches already due.

Choose 1–99999 whole days without leading zeros, or `off` to keep logs. There’s no initiative or task setting. Run only the command you need.

Set the global value for workspaces without an override.

```sh
callboard pref set sessions.keep-days 30
```

Override it for `orchard` alone. With this setting, even a manual sweep waits 60 days after close.

```sh
callboard pref set --workspace orchard sessions.keep-days 60
```

To return `orchard` to the global value, run `callboard pref unset --workspace orchard sessions.keep-days`. The watcher then applies the global value to closed tasks too.

Use `off` to prevent automatic deletion while you decide. It also hides those launches from preview. Once you set a number again, the watcher can delete eligible logs on its next sweep without waiting for you to preview them.

To preview dates from `off`, run `callboard pref set --workspace orchard sessions.keep-days 99999` and preview as described below. Tasks closed less than 99,999 days ago stay ineligible. Under **Not yet due**, subtract 99,939 days from each date to estimate eligibility at 60 days. To keep the logs afterward, restore the previous setting. If `orchard` inherited `off`, unset the temporary override.

**Check which launches qualify.** Callboard checks every launch of a closed pair (including docs) or solo task. Scheduled runs follow their template. No participant may still be active and no task session may still be running. Close must finish. Tasks closed before Callboard began tracking close progress also qualify.

- Open and parked tasks stay out. Reopening clears the close time until the next close. It neither requires nor restores deleted logs.
- External participants, agy, standing advisors, the memory-maker and the writer stay out. Developer and lead sessions started outside task launches stay untouched.

**Choose when to sweep.** To avoid delaying the watcher, run neither the preview nor the manual sweep. Let the watcher clear the backlog in small passes. It starts a new sweep once 24 hours have passed since the previous sweep finished. It saves its place between passes, processing up to 10 launches and 256 MiB of transcripts per pass. An oversized launch runs alone. The watcher skips waiting launches and retries them next sweep.

For manual cleanup, check all workspaces for pending handoffs with `callboard status` first. Preview and deletion both hold the tick lock, which stops watcher passes until the command ends. Neither has the watcher’s pass limits, so a large backlog can delay handoffs. Both can update usage by rereading eligible transcripts from the start. Without `--workspace`, your own `callboard gc` covers **all workspaces**, so name the one you mean: `callboard gc --dry-run --workspace orchard`. If either command reports `nothing swept` because the lock is busy, retry later.

**Preview from a developer shell.** Preview deletes nothing and marks no launch complete.

```sh
callboard gc --dry-run --workspace orchard
```

**From a lead or a launched session**, only the preview is available. A lead in a terminal you started runs `callboard gc --dry-run --as orchard-lead`, which lists the workspaces where it holds a delegation. Without `--as`, Callboard takes the lead for you and lists every workspace. A session Callboard launched sees its own workspace. Deleting logs stays yours.

| Preview | What to check |
| --- | --- |
| **Would delete** | Check each task’s total size, then each launch’s file count, paths and any `kept` reasons against **Check paths under each harness profile**. |
| **Not yet due** | Read the task’s earliest eligible time in UTC. |
| **Waiting** | Find the launch’s reason below, act on it, then preview again. Other launches can proceed. |
| **Nothing to delete for N sessions** | Files were missing or all kept. A real sweep marks those launches complete and never revisits them. |

**Before a real sweep**, read each `kept` reason. Callboard skips links, outside or noncanonical paths, files of the wrong type and rollouts it can’t match to the launch. Most need no action. If a link hides logs you want collected, verify they belong to this launch before restoring the real files at that path. Preview again after any change.

Callboard never revisits a completed launch, even if it kept some files. Remove a kept file yourself only after checking that nothing else uses it and you no longer need it for usage reporting.

**Clear a waiting launch.**

- **Close unfinished or session still running.** Let the named participant or session finish. If it stays open after an exit request, follow `[close-left]` in [Resolve a PR alert or a task left after merge](publication.md).
- **Usage not read to the end.** Let changing files settle and fix any access errors. Each preview reads the file again from the start. If the problem persists, leave the file in place. Deleting it yourself can lose usage. You can leave the launch in **Waiting** indefinitely. The file still takes up space and later sweeps retry the read.
- **Cannot read a path or root is a link.** Check permissions on the named path. If `projects/` or `sessions/` is a link, verify where it points and preserve its contents when restoring a real directory at the root.
- **Several rollouts name one thread.** Each listed file already matches the thread ID in both its filename and `session_meta`. Compare the files. If they’re identical, move all but one outside `sessions/`. Moving copies on the same disk frees no space. Once the sweep deletes the remaining rollout, you can remove the identical extras. If the files differ, leave them all in place. The launch can stay in **Waiting** without blocking others, but the files still take up space.

**Check paths under each harness profile.**

- **Claude Code** under `projects/` includes hook-reported `.jsonl` transcripts, their `subagents/agent-*.jsonl` transcripts and matching `.meta.json` files. Claude’s `tool-results/` stays.
- **Codex** under `sessions/` requires exactly one rollout matching the launched thread ID in both its filename and `session_meta`. Codex subagent rollouts stay.
- **Both harnesses.** Callboard can remove directories left empty below the root. Callboard skips links below the root, paths through them, noncanonical paths (such as ones containing `..`) and outside paths. A linked `projects/` or `sessions/` root defers the whole launch. Unrelated files, Callboard home data and Git data stay.

**Delete and verify.** After the last preview, run `callboard usage --workspace orchard --rows task --measure tokens` and note the task’s token count. This covers all recorded calls in the workspace. Without `--top`, each task with calls gets its own row.

Preview cannot guarantee permission to remove files. Once you’ve checked the paths, run the sweep.

```sh
callboard gc --workspace orchard
```

- Compare **Deleted** and each `kept` reason with the preview. Check **Waiting** for files Callboard couldn’t delete. An interruption can leave some files already gone. Rerun the sweep to finish the rest.
- Run `callboard log harvest.1`. Each `logs-collected` event gives the launch’s deleted file count and size or says nothing remained. It also lists reasons for keeping files.
- `callboard agents --all` and the console’s Agents view show **logs deleted** for each participant’s latest launch only. `callboard usage --workspace orchard` and the usage pane count launches with calls in the selected workspace and time range.
- Both views count a launch only once collection finishes and Callboard has deleted at least one file, even an empty one.
- Repeat `callboard usage --workspace orchard --rows task --measure tokens`. Deletion removes no recorded usage. Callboard reads each transcript or rollout to the end before deleting it, so the task’s token count can rise. If it falls, check that you compared the same task and report settings. Deletion alone should never lower the count. A later version of Callboard cannot recalculate usage from a deleted log.

Source evidence · [callboard@d718245:src/cli.ts:145](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/cli.ts#L145) · [callboard@d718245:src/cli.ts:523](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/cli.ts#L523) · [callboard@d718245:src/cli.ts:544](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/cli.ts#L544) · [callboard@d718245:src/cli.ts:3207](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/cli.ts#L3207) · [callboard@d718245:src/cli.ts:516](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/cli.ts#L516) · [callboard@d718245:src/view.ts:99](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/view.ts#L99) · [callboard@d718245:src/usage.ts:319](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/usage.ts#L319) · [callboard@d718245:src/usage.ts:421](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/usage.ts#L421) · [callboard@d718245:src/core/usage.ts:500](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/core/usage.ts#L500) · [callboard@d718245:src/usage.ts:523](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/usage.ts#L523) · [callboard@d718245:src/core/prefs.ts:57](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/core/prefs.ts#L57) · [callboard@d718245:src/core/prefs.ts:295](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/core/prefs.ts#L295) · [callboard@d718245:src/prefs.ts:75](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/prefs.ts#L75) · [callboard@d718245:src/core/sessionlogs.ts:11](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/core/sessionlogs.ts#L11) · [callboard@d718245:src/sessionlogs.ts:502](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/sessionlogs.ts#L502) · [callboard@d718245:src/sessionlogs.ts:541](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/sessionlogs.ts#L541) · [callboard@d718245:src/close.ts:829](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/close.ts#L829) · [callboard@d718245:src/sessionlogs.ts:143](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/sessionlogs.ts#L143) · [callboard@d718245:src/sessionlogs.ts:260](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/sessionlogs.ts#L260) · [callboard@d718245:src/sessionlogs.ts:357](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/sessionlogs.ts#L357) · [callboard@d718245:src/sessionlogs.ts:401](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/sessionlogs.ts#L401) · [callboard@d718245:src/engine.ts:2034](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/engine.ts#L2034) · [callboard@d718245:src/sessionlogs.ts:609](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/sessionlogs.ts#L609) · [callboard@d718245:src/cli.ts:1101](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/cli.ts#L1101) · [callboard@d718245:src/cli.ts:3677](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/cli.ts#L3677) · [callboard@d718245:src/sessionlogs.ts:626](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/sessionlogs.ts#L626) · [callboard@d718245:src/agents.ts:821](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/agents.ts#L821) · [callboard@d718245:src/agents.ts:433](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/agents.ts#L433) · [callboard@d718245:src/console.html:1705](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/console.html#L1705) · [callboard@d718245:src/usage.ts:302](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/usage.ts#L302)
