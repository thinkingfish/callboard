---
id: "schedules"
kind: "extension"
requires: ["solo"]
teaches: ["schedule add", "schedule list", "schedule show", "schedule pause", "schedule resume", "schedule rm", "pr", "close", "start", "lanes show", "report show"]
for: ["operator"]
---

# Run a report on a schedule

## Steps

1. In the initiative repository, write `weekly.md` with the work and what counts as success. For example, “Summarize changes from {{since}} through {{until}}. Use {{previous}} for continuity. Return the summary as your report.” If you are replacing an existing routine, include its last report, use its cutoff for the first window and disable the old trigger at cutover.
2. Decide what the run should produce. For a report alone, keep the default solo template. If the solo routine should open a PR, say so in the brief. The run’s prompt already tells the worker to open it from the task branch into the task base and record it immediately with `callboard pr --task TASK --url URL`.

   For a worker in a lane, inspect `callboard lanes show orchard` first. To let the worker push and open a PR, [bind credentials for its workspace](lanes.md) with `lanes.paths` and check the account inside the lane. A solo worker’s own push bypasses Callboard’s automatic private-name checks. For Callboard to publish a reviewed change, add `--template pair` and ask for a committed change in the brief. You approve the PR body as in [First pair](first-pair.md).

3. Choose a policy before creating the schedule. **If a run stays open, the watcher skips the next due time.** The automatic close after merge in [First pair](first-pair.md) excludes scheduled runs.

   - **Manual close** is the default (`--pr review`). Review and merge any PR yourself. Run `callboard close TASK` after each run, even for a report without a PR.
   - **Automatic close** uses `--pr auto-merge`. A successful solo report without a PR closes automatically. This policy also authorizes Callboard to merge a PR if the run opens one. Disable any separate merge script.
   - **Manual review after a question** uses `--pr auto-merge-unless-asked`. An ordinary question from the run leaves the work for you to review and close. PR-body approval does not count. Otherwise the same automatic policy applies.

   **A run can merge without CI.** Callboard waits for successful work and passing checks. If a poll begun after ten minutes still finds no checks on that head, it can merge anyway.

   **If auto-merge waits**, check for a fresh GitHub read. A write such as a push or merge can invalidate the previous result. Callboard waits while a required read is due or unanswered, and after a failed read until a poll succeeds.

   If Callboard recorded a successful merge, it waits for GitHub to show that head as merged. After an interrupted merge, Callboard reads the PR again first. A merged PR can proceed to close. If the PR is still open and eligible, Callboard can try merging the same head again.

4. Create the schedule with your actual dates and base. This queues a solo task for manual start and close on Mondays at 09:00 UTC. `--from` gives the past date where coverage begins. For a nightly run replace `--every week --on mon --after 09:00` with `--every day --after 23:00`. Add `--start` to authorize automatic starts. For an unattended nightly report, add both `--start` and `--pr auto-merge`.

   ```sh
   callboard schedule add weekly --initiative harvest --every week --on mon --after 09:00 --tz UTC --from 2026-12-07 --base main --brief-file weekly.md
   ```

5. Keep the watcher running. Inspect `callboard schedule list --workspace orchard` and `callboard schedule show weekly --workspace orchard`. Check the task’s window, branch and base after the due time. Under **History** in `schedule show`, find the due date and copy the task ID. A skipped date has no new task. After watcher downtime the default queues the latest missed run.

   For manual start, run `callboard start TASK` with that ID. After the run, follow the close policy in step 3. Read a solo worker’s report with `callboard report show TASK`, even if the run already closed itself.
6. Suspend new runs with `callboard schedule pause weekly --workspace orchard`. Run `callboard schedule resume weekly --workspace orchard` to resume. Paused due times queue nothing. The window still starts at the last successful cutoff. To stop permanently, use `callboard schedule rm weekly --workspace orchard`. History and queued work remain.

Recovery evidence · [callboard@6fc295d:src/schedule.ts:368](https://github.com/thinkingfish/callboard/blob/6fc295dcdbaabdcd4a3ee9735fec93093b7d0563/src/schedule.ts#L368) · [callboard@6fc295d:src/schedule.ts:391](https://github.com/thinkingfish/callboard/blob/6fc295dcdbaabdcd4a3ee9735fec93093b7d0563/src/schedule.ts#L391) · [callboard@6fc295d:src/schedule.ts:441](https://github.com/thinkingfish/callboard/blob/6fc295dcdbaabdcd4a3ee9735fec93093b7d0563/src/schedule.ts#L441) · [callboard@6fc295d:test/cli-schedule.test.ts:416](https://github.com/thinkingfish/callboard/blob/6fc295dcdbaabdcd4a3ee9735fec93093b7d0563/test/cli-schedule.test.ts#L416) · [callboard@6fc295d:test/cli-schedule.test.ts:483](https://github.com/thinkingfish/callboard/blob/6fc295dcdbaabdcd4a3ee9735fec93093b7d0563/test/cli-schedule.test.ts#L483) · [callboard@6fc295d:test/cli-schedule.test.ts:528](https://github.com/thinkingfish/callboard/blob/6fc295dcdbaabdcd4a3ee9735fec93093b7d0563/test/cli-schedule.test.ts#L528)

Source evidence · [callboard@17ba149:src/cli.ts:151](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L151) · [callboard@17ba149:src/core/schedule.ts:259](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/schedule.ts#L259) · [callboard@17ba149:src/schedule.ts:345](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/schedule.ts#L345) · [callboard@17ba149:src/schedule.ts:377](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/schedule.ts#L377) · [callboard@17ba149:src/schedule.ts:709](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/schedule.ts#L709) · [callboard@17ba149:src/schedule.ts:731](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/schedule.ts#L731) · [callboard@17ba149:src/lanes.ts:845](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/lanes.ts#L845) · [callboard@17ba149:src/schedule.ts:358](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/schedule.ts#L358) · [callboard@17ba149:src/schedule.ts:416](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/schedule.ts#L416) · [callboard@17ba149:src/close.ts:154](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/close.ts#L154) · [callboard@17ba149:src/schedule.ts:496](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/schedule.ts#L496) · [callboard@17ba149:src/schedule.ts:566](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/schedule.ts#L566) · [callboard@17ba149:src/cli.ts:3932](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L3932)
