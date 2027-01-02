---
id: "usage"
kind: "extension"
requires: ["first-pair"]
teaches: ["agents", "usage", "usage export", "task skills-off", "task add", "gc", "pref show", "pref set", "pref unset", "status", "log", "attention", "config show", "config set price", "config unset price", "price dismiss"]
for: ["operator"]
---

# Read usage, quotas and skill comparisons

## Steps

1. Run `callboard agents --workspace orchard`. Read each profile’s reported quota windows, percentage used and reset time where available. Callboard’s observed use is only part of an account that also runs sessions elsewhere. An absent reading is unknown.
2. Run `callboard usage --workspace orchard --since 7d --rows task --cols role --top 3`. The headline and profile line cover the entire filtered selection. The table groups smaller rows under **other**. With a column dimension, read the totals row for each column. For example, a $4 estimate with 2,000 unpriced tokens and profiles at $3 and $1 means 75% and 25% of priced spend. The estimate excludes those 2,000 tokens. If tokens have no price, [check the model price](#check-the-model-price).

   Run `callboard usage --workspace orchard --rows phase`. A typical [plan review](review.md#steps) goes from implementation to review 1 (plan submission), back to implementation at plan convergence, then review 2 (code submission) and follow-up at code convergence. The table groups both stretches of implementation in one **implementation** row. Review numbers count submissions before follow-up, independently of signed rounds. Time answering findings remains in review.

   Follow-up begins at the first convergence after the last findings or converged plan. A later catch-up submission alone doesn’t end it. If code was already submitted, its review continues across the plan verdict, even for a revised plan at an author reply. Callboard recalculates phases on read for past tasks too.
3. To compare skill use, queue two tasks with the same brief, base revision, template, roles and profiles on distinct branches. Pin the same base with `--base` and the same commit ID on both `task add` commands. Before starting the off task, run `callboard task skills-off harvest.4 exact-skill-name` with the name shown by the harness. Confirm the switch in the plan, status and launch log. Run both. Inspect `callboard usage --workspace orchard --rows task --cols skill --measure coverage`. A denied attempt in the transcript shows that the restriction mattered. If the on task never invoked the skill, the pair compares availability only.
4. For one skill, if one profile has 3 hits in 4 turns and the other 1 in 6, overall coverage is 4 in 10 (40%). Compare hit and turn counts. A Codex session that reads a skill’s `SKILL.md` with a shell command counts as a hit too, and the total says how many hits were only that: `(3 of 4 turns, 1 by reading the skill's file)`. The command must name `SKILL.md` and show the skill’s complete header with its name, then at least five nonblank lines including a Markdown heading such as `# Setup`. A search can show enough to count. Even a full read can go uncounted if the body is shorter or has no heading. Mixed output can inflate coverage if unrelated text after the header supplies the missing lines or heading. In a `--turns` export, `skills_read` names the skills only read that way. For token or cost breakdowns, one turn can count under each skill it used.
5. Run `callboard usage export --workspace orchard --csv` for call and token-class rows, or add `--turns` for turn records. To combine exports across the workspace rename, read the CSV header or JSON key. For example, old `{"client":"client"}` and current `{"workspace":"client"}` both name the workspace **client**. Select the current key when present and preserve the value.

   Read the CSV `phase` column using call time for calls and start time for turns.
6. [Manage session logs](#manage-session-logs) to reclaim disk space while keeping recorded usage.

## Check the model price

Use a **developer shell**. Launched sessions and delegates can’t configure prices or dismiss reminders. Price changes and dismissals affect **all workspaces**, even if you found the item with `callboard attention --workspace orchard`. Setting or removing a price also changes how Callboard estimates past calls. The date on a rate is never a start date. Quote IDs containing brackets, as in `'cedar[1m]'`.

1. **Inspect the rates.** Run `callboard config show`. Each effective price entry gives its rates and a dated source. Look for `published list price as of` for a built-in entry or `set by you on` for an override.
2. **Find the matching entry.** An exact ID wins. Otherwise Callboard uses the longest matching prefix followed immediately by a hyphen and a digit, `[` or `@`. A custom base price can’t override a more specific match.

   Suppose the only entry is for the fictional model `cedar`.

   | Recorded ID | Does the `cedar` rate apply? |
   | --- | --- |
   | `cedar-20261101`, `cedar-20261201` | Yes, both dates match. |
   | `cedar[1m]`, `cedar@v2` | Yes, the context and provider suffixes match. |
   | `cedar-2`, `cedar-2-mini` | Yes, even for different models. No **[price]** item warns you. Give each its own entry if rates differ. |
   | `cedar-mini` | No. A letter follows the hyphen, so it needs its own entry. |

3. **Check the provider’s rates.** Follow the pricing link in the **[price]** item. If there’s no item, open [Anthropic’s](https://platform.claude.com/docs/en/about-claude/pricing) or [OpenAI’s](https://developers.openai.com/api/docs/pricing) pricing page. If rates differ, set prices for the exact IDs. If all matching variants share rates, one base entry can cover both dates. Each set replaces the entire entry for that ID and survives built-in price updates. Omitted classes stay unpriced even if the built-in entry includes them.
4. **Set the price.** Include every token class your sessions use in one command. Give each rate in dollars per million tokens.

   | Sessions | Rates to include |
   | --- | --- |
   | Claude Code | `input=`, `output=`, `cache-read=`, `cache-write=` (5 minutes) and `cache-write-1h=` (1 hour) |
   | Codex | `input=`, `output=`, `cache-read=`, `cache-write=` and `reasoning=` |

   Callboard counts Codex cache reads and writes separately from input, and reasoning separately from output. If you have no separate reasoning rate, you can estimate it at the output rate, as Callboard’s built-in prices do. The built-in Codex prices use the 30-minute cache write rate.

   For example, suppose both dated IDs use these fictional Codex rates. One command prices all five classes for both IDs if neither has a more specific match.

   ```sh
   callboard config set price cedar input=4 output=20 cache-read=0.4 cache-write=5 reasoning=20
   ```

5. **Verify the estimate.** Run `callboard usage --rows model --cols class`. With no workspace or date filters, it covers all recorded calls across all workspaces. Look for **no price** in each model’s row. A matching entry clears **[price]** even if it omits a class.

   To check which rate each recorded ID uses, run `callboard usage --rows model --json`. Under `prices`, find the ID in `model`. Its `entry` names the matching price or shows `null` if none matches. For a match, `source` tells you whether the rate is built in or set by you.

**Remove an override after an upgrade.** An override hides the built-in entry for the same ID. You can’t see both in `callboard config show`.

1. Run `callboard config show` and save the override’s rates.
2. Run `callboard config unset price MODEL` with the override’s ID. The command prints the matching entry’s ID, source and rates, whether it falls back to a built-in price or another override. If nothing matches, it says the model has no price.
3. Compare the result with your saved rates and the provider’s pricing page. To restore the override, set its rates again.
4. Repeat for each override you want to remove. Removing `cedar` leaves an override for `cedar-20261101` in place.
5. Repeat `callboard usage --rows model --cols class` to check the estimate. Run `callboard usage --rows model --json` again to see the `entry` and `source` for each recorded ID. A recorded ID that loses its last match returns to Attention unless you dismissed it.

**Dismiss a reminder permanently.** Dismissal takes effect across all workspaces without asking for confirmation. No command undoes it.

1. Find the exact ID in `callboard attention`. From a developer shell, run `callboard price dismiss MODEL` with that ID.
2. Look for `stays with no price` in the reply. If the ID has no current **[price]** item in any workspace, Callboard refuses the command. This includes IDs already priced or dismissed and IDs no session has used.

Dismissing `cedar-20261101` leaves `cedar-20261201` alone. A later matching price still counts toward estimates. Removing the last match leaves tokens unpriced again without restoring the reminder.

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

Before manual cleanup, the developer checks all workspaces for pending handoffs with `callboard status`. Preview and deletion both hold the tick lock, which stops watcher passes until the command ends. Neither has the watcher’s pass limits, so a large backlog can delay handoffs. Both can update usage by rereading eligible transcripts from the start. Without `--workspace`, your own `callboard gc` covers **all workspaces**, so name the one you mean: `callboard gc --dry-run --workspace orchard`. If either command reports `nothing swept` because the lock is busy, retry later.

**Preview from a developer shell.** Preview deletes nothing and marks no launch complete.

```sh
callboard gc --dry-run --workspace orchard
```

**As a lead in a terminal the developer started**, ask the developer to check for pending handoffs. When no handoff is pending, run `callboard gc --dry-run --as orchard-lead --workspace orchard`. Without `--workspace`, the preview covers every workspace where you hold a grant. See [the lead’s steps](delegation.md#steps).

**Keep both `--as` and `--dry-run`.** Without `--as`, Callboard treats the command as the developer’s. The preview then lists every workspace unless you name one. Dropping `--dry-run` too **deletes eligible logs**. Leave deletion to the developer.

**In a session Callboard launched**, you can only preview logs in your own workspace.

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

**Delete and verify as developer.** After the last preview, run `callboard usage --workspace orchard --rows task --measure tokens` and note the task’s token count. This covers all recorded calls in the workspace. Without `--top`, each task with calls gets its own row.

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

Source evidence · [callboard@a17e10a:src/cli.ts:1095](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/cli.ts#L1095) · [callboard@a17e10a:src/cli.ts:1153](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/cli.ts#L1153) · [callboard@a17e10a:src/cli.ts:1372](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/cli.ts#L1372) · [callboard@a17e10a:src/cli.ts:3336](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/cli.ts#L3336) · [callboard@a17e10a:src/cli.ts:3346](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/cli.ts#L3346) · [callboard@a17e10a:src/cli.ts:3361](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/cli.ts#L3361) · [callboard@a17e10a:src/cli.ts:4253](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/cli.ts#L4253) · [callboard@a17e10a:src/usage.ts:40](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/usage.ts#L40) · [callboard@a17e10a:src/usage.ts:48](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/usage.ts#L48) · [callboard@a17e10a:src/usage.ts:66](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/usage.ts#L66) · [callboard@a17e10a:src/usage.ts:95](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/usage.ts#L95) · [callboard@a17e10a:src/usage.ts:616](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/usage.ts#L616) · [callboard@a17e10a:src/core/usage.ts:149](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/core/usage.ts#L149) · [callboard@a17e10a:src/core/usage.ts:162](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/core/usage.ts#L162) · [callboard@a17e10a:src/core/usage.ts:189](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/core/usage.ts#L189) · [callboard@a17e10a:src/delegate.ts:52](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/delegate.ts#L52) · [callboard@a17e10a:src/delegate.ts:741](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/delegate.ts#L741) · [callboard@a17e10a:test/usage.test.ts:68](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/test/usage.test.ts#L68) · [callboard@a17e10a:test/cli-price.test.ts:20](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/test/cli-price.test.ts#L20) · [callboard@a17e10a:test/cli-lanes.test.ts:292](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/test/cli-lanes.test.ts#L292) · [callboard@a17e10a:test/cli-lanes.test.ts:300](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/test/cli-lanes.test.ts#L300) · [callboard@a17e10a:test/delegate.test.ts:180](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/test/delegate.test.ts#L180) · [callboard@a17e10a:src/core/usage.ts:117](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/core/usage.ts#L117) · [callboard@a17e10a:src/usage.ts:197](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/usage.ts#L197) · [callboard@a17e10a:src/usage.ts:366](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/usage.ts#L366) · [callboard@a17e10a:src/usage.ts:395](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/usage.ts#L395) · [callboard@a17e10a:src/usage.ts:518](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/usage.ts#L518) · [callboard@a17e10a:src/core/usage.ts:540](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/core/usage.ts#L540) · [callboard@a17e10a:src/core/usage.ts:37](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/core/usage.ts#L37) · [callboard@a17e10a:src/core/usage.ts:62](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/core/usage.ts#L62) · [callboard@a17e10a:src/core/usage.ts:90](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/core/usage.ts#L90) · [callboard@a17e10a:src/core/usage.ts:110](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/src/core/usage.ts#L110) · [callboard@a17e10a:test/usage.test.ts:55](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/test/usage.test.ts#L55) · [callboard@a17e10a:test/usage.test.ts:63](https://github.com/thinkingfish/callboard/blob/a17e10a5b2aa2a23d3476e3e77d5a283af317853/test/usage.test.ts#L63)

Source evidence · [callboard@386f12f:src/cli.ts:3748](https://github.com/thinkingfish/callboard/blob/386f12fc18fb1eaaff060dd1b25f08305102a652/src/cli.ts#L3748) · [callboard@386f12f:src/ticklock.ts:3](https://github.com/thinkingfish/callboard/blob/386f12fc18fb1eaaff060dd1b25f08305102a652/src/ticklock.ts#L3) · [callboard@386f12f:test/cli-scoped-views.test.ts:114](https://github.com/thinkingfish/callboard/blob/386f12fc18fb1eaaff060dd1b25f08305102a652/test/cli-scoped-views.test.ts#L114) · [callboard@386f12f:test/cli-scoped-views.test.ts:120](https://github.com/thinkingfish/callboard/blob/386f12fc18fb1eaaff060dd1b25f08305102a652/test/cli-scoped-views.test.ts#L120) · [callboard@386f12f:test/cli-scoped-views.test.ts:136](https://github.com/thinkingfish/callboard/blob/386f12fc18fb1eaaff060dd1b25f08305102a652/test/cli-scoped-views.test.ts#L136) · [callboard@386f12f:test/cli-scoped-views.test.ts:156](https://github.com/thinkingfish/callboard/blob/386f12fc18fb1eaaff060dd1b25f08305102a652/test/cli-scoped-views.test.ts#L156)

Source evidence · [callboard@b1e70c9:src/core/usage.ts:236](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/core/usage.ts#L236) · [callboard@b1e70c9:src/core/usage.ts:262](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/core/usage.ts#L262) · [callboard@b1e70c9:src/usage.ts:207](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/usage.ts#L207) · [callboard@b1e70c9:src/usage.ts:242](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/usage.ts#L242) · [callboard@b1e70c9:test/cli-review-context.test.ts:40](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/test/cli-review-context.test.ts#L40)

Source evidence · [callboard@b1e70c9:src/core/usage.ts:541](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/core/usage.ts#L541)
