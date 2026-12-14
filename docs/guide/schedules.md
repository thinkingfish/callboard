---
id: "schedules"
kind: "extension"
requires: ["solo"]
teaches: ["schedule add", "schedule list", "schedule show", "schedule pause", "schedule resume", "schedule rm", "pr", "close", "start", "lanes show"]
for: ["operator"]
---

# Run a report on a schedule

## Steps

1. In the initiative repository, write `weekly.md` with the work and what counts as success. For example, “Summarize changes from {{since}} through {{until}}. Use {{previous}} for continuity. Return the summary as your report.” If you are replacing an existing routine, include its last report, use its cutoff for the first window and disable the old trigger at cutover.
2. Create the schedule with your actual dates and base. This queues a solo task for manual start on Mondays at 09:00 UTC. `--from` gives the past date where coverage begins. For a nightly run replace `--every week --on mon --after 09:00` with `--every day --after 23:00`. Add `--start` to authorize automatic starts.

   ```sh
   callboard schedule add weekly --initiative harvest --every week --on mon --after 09:00 --tz UTC --from 2026-12-07 --base main --brief-file weekly.md
   ```

3. Keep the watcher running. Inspect `callboard schedule list --workspace orchard` and `callboard schedule show weekly --workspace orchard`. Check the task’s window, branch and base after the due time. For manual start, run `callboard start TASK` with its printed ID. The watcher skips a due time if the previous task is still open. After watcher downtime the default queues the latest missed run.
4. Choose how to handle PRs when creating the schedule. For author and reviewer work, add `--template pair` and write a brief asking for a committed change. You approve the PR body as in [First pair](first-pair.md). If a solo routine itself opens a PR from the task branch into the task base, the worker immediately records it with `callboard pr --task TASK --url URL` before reporting done.

   For a worker in a [lane](lanes.md), inspect `callboard lanes show orchard` first. Without access to Git and GitHub credentials, the worker cannot push or open a PR. Use a pair for Callboard-managed publication.
5. Under `--pr review` (default), review and merge any PR yourself and run `callboard close TASK`. For automatic merge and close, use `--pr auto-merge` and disable any separate merge script. Use `--pr auto-merge-unless-asked` to retain manual review if the run asked you an ordinary question. PR-body approval does not count.

   **A run can merge without CI.** Callboard waits for successful work and passing checks, but if a fresh poll after ten minutes still finds no checks on that head, it can merge anyway. A successful solo report without a PR can close automatically under an automatic policy.
6. Suspend new runs with `callboard schedule pause weekly --workspace orchard`. Run `callboard schedule resume weekly --workspace orchard` to resume. Paused due times queue nothing. The window still starts at the last successful cutoff. To stop permanently, use `callboard schedule rm weekly --workspace orchard`. History and queued work remain.

Source evidence · [callboard@17ba149:src/cli.ts:151](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L151) · [callboard@17ba149:src/core/schedule.ts:259](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/schedule.ts#L259) · [callboard@17ba149:src/schedule.ts:345](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/schedule.ts#L345) · [callboard@17ba149:src/schedule.ts:377](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/schedule.ts#L377) · [callboard@17ba149:src/schedule.ts:709](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/schedule.ts#L709) · [callboard@17ba149:src/schedule.ts:731](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/schedule.ts#L731) · [callboard@17ba149:src/lanes.ts:845](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/lanes.ts#L845)
