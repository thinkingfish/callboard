---
id: "usage"
kind: "extension"
requires: ["first-pair"]
teaches: ["agents", "usage", "usage export", "task skills-off", "task add", "gc", "pref set", "log"]
for: ["operator"]
---

# Read usage, quotas and skill comparisons

## Steps

1. Run `callboard agents --workspace orchard`. Read each profile’s reported quota windows, percentage used and reset time where available. Callboard’s observed use is only part of an account that also runs sessions elsewhere. An absent reading is unknown.
2. Run `callboard usage --workspace orchard --since 7d --rows task --cols role --top 3`. The headline and profile line cover the entire filtered selection. The table groups smaller rows under **other**. With a column dimension, read the totals row for each column. For example, a $4 estimate with 2,000 unpriced tokens and profiles at $3 and $1 means 75% and 25% of priced spend. The estimate excludes those 2,000 tokens.
3. To compare skill use, queue two tasks with the same brief, base revision, template, roles and profiles on distinct branches. Pin the same base with `--base` and the same commit ID on both `task add` commands. Before starting the off task, run `callboard task skills-off harvest.4 exact-skill-name` with the name shown by the harness. Confirm the switch in the plan, status and launch log. Run both. Inspect `callboard usage --workspace orchard --rows task --cols skill --measure coverage`. A denied attempt in the transcript shows that the restriction mattered. If the on task never invoked the skill, the pair compares availability only.
4. For one skill, if one profile has 3 hits in 4 turns and the other 1 in 6, overall coverage is 4 in 10 (40%). Compare hit and turn counts. For token or cost breakdowns, one turn can count under each skill it used.
5. Run `callboard usage export --workspace orchard --csv` for call and token-class rows, or add `--turns` for turn records. To combine exports across the workspace rename, read the CSV header or JSON key. For example, old `{"client":"client"}` and current `{"workspace":"client"}` both name the workspace **client**. Select the current key when present and preserve the value.
6. [Manage session logs](#manage-session-logs) to reclaim disk space while keeping recorded usage.

## Manage session logs

**Set retention.** The default is 30 days. The first command sets the global value. The second overrides it for the `orchard` workspace.

```sh
callboard pref set sessions.keep-days 30
callboard pref set --workspace orchard sessions.keep-days 60
```

Use 1–99999 whole days without leading zeros, or `off` to keep logs. There’s no initiative or task setting. In `orchard`, logs become **eligible** 60 days after close. Even a manual sweep waits that long. Deletion can happen later.

**Check which launches qualify.** Callboard checks every launch of a closed pair (including docs) or solo task. Scheduled runs follow their template. Close must finish, with no active participant or live task session. Older closes without progress records qualify too.

- Open and parked tasks stay out. Reopening clears the close time until the next close. It neither requires nor restores deleted logs.
- External participants, agy, standing advisors, the memory-maker and the writer stay out. Developer and lead sessions started outside task launches stay untouched.

**Choose when to sweep.** If the watcher is busy, let it work through the backlog. It starts a new sweep once 24 hours have passed since the previous sweep finished. It saves its place between passes, processing up to 10 launches and 256 MiB of transcripts per pass. An oversized launch runs alone. The watcher skips waiting launches and retries them next sweep.

For manual cleanup, choose a quiet time. Both preview and deletion take the tick lock and can delay the watcher. Neither has the watcher’s pass limits. Both can update usage by rereading eligible transcripts from the start. Omitting `--workspace orchard` covers **all workspaces**. If either command reports `nothing swept` because the lock is busy, retry later.

**Preview from a developer shell.** Preview deletes nothing and marks no launch complete.

```sh
callboard gc --dry-run --workspace orchard
```

| Preview | What to check |
| --- | --- |
| **Would delete** | Check each task’s total size, then each launch’s file count, paths and any `kept` reasons against the list below. |
| **Not yet due** | Read the task’s earliest eligible time in UTC. |
| **Waiting** | Follow the launch’s reason. Let close and sessions finish, inspect the named root and permissions, or let changing files settle. For duplicate Codex rollouts, verify each listed file against the thread ID. Never guess which copy to delete. Preview again. |
| **Nothing to delete for N sessions** | Files were missing or all kept. A real sweep records completion even then and stops checking those launches. |

Check paths under each harness profile before deleting anything.

- **Claude Code** under `projects/` includes hook-reported `.jsonl` transcripts, their `subagents/agent-*.jsonl` transcripts and matching `.meta.json` files. Claude’s `tool-results/` stays.
- **Codex** under `sessions/` requires exactly one rollout matching the launched thread ID in both its filename and `session_meta`. Codex subagent rollouts stay.
- **Both harnesses.** Callboard can remove directories left empty below the root. Callboard skips links below the root, paths through them, noncanonical paths (such as ones containing `..`) and outside paths. A linked `projects/` or `sessions/` root defers the whole launch. Unrelated files, Callboard home data and Git data stay.

**Delete and verify.** Run `callboard usage --workspace orchard --rows task` and note the task’s totals. Omit step 2’s `--since 7d` to include older calls.

Preview cannot guarantee permission to remove files. An interruption can leave some files already gone. Once you’ve checked the paths, run the sweep and compare **Deleted** with the preview.

```sh
callboard gc --workspace orchard
```

- Run `callboard log harvest.1` for the task’s `logs-collected` events with file counts and sizes or a record that nothing remained.
- `callboard agents --all` and the console’s Agents view show **logs deleted** for each participant’s latest launch only. `callboard usage --workspace orchard` and the usage pane count launches with calls in the selected workspace and time range. Both indicators require completed collection with at least one deletion. Even a zero-byte file counts.
- Repeat the usage command and compare totals. Recorded usage stays, but an upgraded usage reader cannot reread deleted logs.

Source evidence · [callboard@d718245:src/cli.ts:145](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/cli.ts#L145) · [callboard@d718245:src/cli.ts:523](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/cli.ts#L523) · [callboard@d718245:src/cli.ts:544](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/cli.ts#L544) · [callboard@d718245:src/usage.ts:319](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/usage.ts#L319) · [callboard@d718245:src/usage.ts:421](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/usage.ts#L421) · [callboard@d718245:src/usage.ts:523](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/usage.ts#L523) · [callboard@d718245:src/core/prefs.ts:57](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/core/prefs.ts#L57) · [callboard@d718245:src/core/prefs.ts:295](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/core/prefs.ts#L295) · [callboard@d718245:src/prefs.ts:75](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/prefs.ts#L75) · [callboard@d718245:src/core/sessionlogs.ts:11](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/core/sessionlogs.ts#L11) · [callboard@d718245:src/sessionlogs.ts:502](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/sessionlogs.ts#L502) · [callboard@d718245:src/close.ts:829](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/close.ts#L829) · [callboard@d718245:src/sessionlogs.ts:143](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/sessionlogs.ts#L143) · [callboard@d718245:src/sessionlogs.ts:260](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/sessionlogs.ts#L260) · [callboard@d718245:src/sessionlogs.ts:401](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/sessionlogs.ts#L401) · [callboard@d718245:src/engine.ts:2034](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/engine.ts#L2034) · [callboard@d718245:src/sessionlogs.ts:609](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/sessionlogs.ts#L609) · [callboard@d718245:src/cli.ts:1101](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/cli.ts#L1101) · [callboard@d718245:src/cli.ts:3677](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/cli.ts#L3677) · [callboard@d718245:src/sessionlogs.ts:626](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/sessionlogs.ts#L626) · [callboard@d718245:src/agents.ts:821](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/agents.ts#L821) · [callboard@d718245:src/console.html:1705](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/console.html#L1705) · [callboard@d718245:src/usage.ts:302](https://github.com/thinkingfish/callboard/blob/d71824532e11b1b0cce1ac7e526e9a76df2a248b/src/usage.ts#L302)
