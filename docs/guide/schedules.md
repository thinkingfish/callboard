---
id: "schedules"
kind: "extension"
requires: ["solo"]
teaches: ["schedule add", "schedule list", "schedule show", "schedule pause", "schedule resume", "schedule rm"]
for: ["operator", "lead"]
---

# Move a weekly report onto a schedule

## Steps

1. In the initiative repository, write `weekly.md` with the old routine’s cutoff, the last published report and what counts as success. For example, “Summarize changes from {{since}} through {{until}}. Use {{previous}} for continuity. Return the summary as your report.” Choose the first window’s start date and disable the old trigger at cutover.
2. Create the schedule with your actual dates and base. This example queues a solo task for manual start.

   ```sh
   callboard schedule add weekly --initiative harvest --every week --on mon --after 09:00 --tz UTC --from 2026-12-07 --base main --branch-prefix weekly --brief-file weekly.md
   ```

3. Read `callboard schedule show weekly --workspace orchard` and `callboard schedule list --workspace orchard`. After the due time, check that one task has the intended window, branch and base. Keep the watcher running. Add `--start` at creation to authorize automatic start. A due time while the last task remains open is skipped. The default catch-up takes the latest missed due time.
4. If the routine opens a PR, choose who merges it. Keep `--pr review` (default) for human review. To permit an automatic merge after success and passing checks only when the run asked no questions, choose `--pr auto-merge-unless-asked` and turn off any separate merge in your script.
5. To suspend new runs use `callboard schedule pause weekly --workspace orchard`. Resume with `schedule resume`; the window still begins at the last successful cutoff. Removing the schedule keeps its history and already queued run.

Source evidence · [callboard@17ba149:src/cli.ts:144](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L144) · [callboard@17ba149:src/schedule.ts:1](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/schedule.ts#L1)
