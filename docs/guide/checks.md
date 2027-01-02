---
id: "checks"
kind: "troubleshooting"
requires: ["review"]
teaches: ["check", "status", "config set", "ci run", "delivery on", "pref set", "pref show", "pref unset", "pref keep"]
for: ["operator"]
---

# Decide whether a passing check covers this PR

## Steps

1. **If you are the reviewer**, run no tests. Judge the author’s evidence in the review request, the submission’s note or the author’s round: the command, the test files and the result, for the exact commit under review. Missing evidence, a failure or a risk the tests don’t cover is a finding. To show a bug you suspect, you may run an experiment of your own with only the files it needs. Undo it before you sign, and say in the round what you ran and what it showed. If the repository declares no recognized check and has no record, follow the repository’s own review instructions.
2. **If you see `Only docs changed since`**, run the quick check named for the new commit, for example `callboard check --task harvest.1 --quick --base main`. Match the earlier commit and full run in `submit`, the review request, the status **Check** line and the quick summary. A full pass on engine work can still cover that work after a journal edit.

   Callboard uses this shortcut when all of these hold.

   - The nearest full check that counts on this branch passed on a clean tree and left nothing out. A clean full failure there or on an intervening commit blocks looking further back.
   - That earlier commit contains the current merge base.
   - Both copies of `check-scope.json`, at the merge base and the earlier commit, classify the net changes since that commit as docs. The quick check can skip only files both copies allow it to skip.

   If code changes again or the target advances outside the PR head, read **Check** afresh for the whole change. The engine example needs full again. A docs-only branch can still need just quick.

   **Upgrade the installed Callboard first** if sandboxed agents use runners that return zero for partial success. An old CLI provides no report path and can record a whole pass. An old watcher skips records with result `partial`.
3. **If you are the author**, record a check of the exact commit you submit with `callboard check --task harvest.1`, or with `--quick` where the change’s scope or [CI](#choose-where-the-full-check-runs) allows it. Otherwise, give the command, the test files and the result in `--note` or your round. A run that **passed in part** left tests out because the agent’s sandbox refuses sockets, so it covers nothing. Run the command outside the sandbox. A run that **was stopped** counts as neither a pass nor a failure. A clean quick pass “leaving out … unit and CLI files” can cover the same head if all omissions are still allowed and every required end-to-end file ran. Older readers ignore that narrower pass. A reporting CLI without a pick path falls back to ordinary quick selection. Without an exclusions path the runner includes all unit and CLI files. Use the current CLI and recheck coverage in step 7.

   From the repository root, for example, use `callboard check --task harvest.1 --quick --base main test/e2e-cleanup.test.ts` with the actual base branch and affected paths. Closing a pipe reader early only loses output. It doesn’t cancel the check. Ordinary quick scope adds required end-to-end files. For full scope with CI and no [automatic picks](#let-the-quick-check-pick-its-tests), name the end-to-end files yourself. With automatic picks, name a file only if the pick misses one the change affects. You can add declared unit and CLI paths too. Inspect the files run. “Leaving the rest to CI” records what ran for review. Even a pass with that label can’t release the PR body or authorize a merge. A recorded baseline tells the picker where to start comparing changes. It doesn’t prove coverage of this head. [Waiting step 11](waiting.md#only-for-tasks-on-callboard-itself) explains exclusions and older runners.

   Among clean runs on this commit covering the required scope, use **start order**. A later failure counts even with omissions. A later partial pass replaces neither a counted pass nor a counted failure. Dirty runs never count. If only partial passes qualify, `submit`, the review request and status warn **passed in part**. The author checks the run log and reruns the indicated command on that commit where nothing required is omitted. A review request is a snapshot. Check status again before signing. See [which run counts](../design-m1.md#recorded-checks-callboard99-requested-by-yao-on-2026-12-03).
4. **Before merging**, heed `Not to merge yet:` even without check evidence. Wait for [approved text and ready status](publication.md#steps). A qualifying `pull_request` run from the draft can still count after ready with unchanged head and base. Don’t assume CI ran or will rerun. Apply all the live checks below. A hosted partial rerun replaces particular jobs, independently of local omissions.
5. **If you are ready to merge**, run `callboard status harvest.1` and read **Check**. Suppose the task was created against main but the PR now targets release. The line might say “CI passed on it merged with release at … (run 9010 …)”. Run both commands from that line in the repository. For PR #4 in `acme/demo` they look like this.

   ```sh
   gh pr view 4 --json headRefOid,baseRefName
   gh api repos/acme/demo/git/ref/heads/release --jq .object.sha
   ```

   Match the first result to the full PR head ID and target name (`release`) on the line. Match the second to the full target tip ID. If either command fails or anything differs, don’t merge on that evidence. Check again after the next poll.

   To rely on CI, the latest run of the [check workflow](#set-up-hosted-checks) on this head must end in `success`. Every job must pass and name the live head merged with that target tip. After a partial rerun, Callboard finds the latest attempt for each display name and counts every job with that name in that attempt. A skipped, neutral, failed or notice-free job that still counts rules out relying on CI, even if the run is green.

   - **Conflicts with open PR** names another open PR in your workspace, into the same target, whose head conflicts with this one, and the files. Nobody else is told. Either can merge first. The other may then conflict with the target, depending on where each branch left it. If it does, Callboard asks its author to fix it once GitHub reports the conflict. Both tasks must be open in active initiatives, with both polled heads available locally in the same repository. It skips PRs already conflicting with their target and those on the same stack line. A stack move uses the eventual base. Status names up to five files per conflict. Missing objects or an inconclusive merge can leave no warning.
   - **Running** means GitHub shows an unfinished job. **Has not ended as last polled** means the jobs seen so far passed, but a dependent job may still start or Callboard may lack the completed job list. In either case, wait for another PR poll. The normal interval is 120 seconds (`callboard config set pr-poll <seconds>`). Repeated poll failures can extend the wait.
   - **The merge need not wait for CI** explicitly permits a manual merge while head CI is outstanding or unstarted. Run **both** live SHA checks shown and require both to match. Full CI must have passed on an ancestor merged with the same polled target tip. The nonempty diff must be confined to `docs/journal/` and the latest local head check clean, passing and complete. Review carry alone grants nothing. **The merge waits for CI** names what’s missing. Follow the line’s command. Quick works for quick scope or an eligible extension of a recorded local full pass (the docs class must declare its tests). Draft CI alone can’t supply that local record. For full scope run the indicated full check or wait for head CI. [Scheduled merges](schedules.md#why-a-scheduled-merge-waits) get no journal shortcut.
   - **Ended** with a conclusion other than `success` means you need to inspect and resolve the run or check the merge locally.
   - **Not read yet** means the watcher will retry reading the job’s annotations on the next poll. **Names no commits** means it read them and found no valid notice. Check the merge locally. On a pair PR that Callboard opened, Callboard pushes the workflow fix after review converges. [A rerun](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs) reuses its original commit and workflow file.
   - **no job of it is part 6 of 6** means a part is missing. Also check for repeated numbers even under different names, conflicting totals or out-of-range parts. Compare display names with the intended matrix. Polling or rerunning the unchanged matrix can’t repair numbering. Check the current merge locally or fix the workflow and verify a fresh run against both live commits. To check locally, merge the current target tip into a checkout of the PR head and run the command the **Check** line gives there.

   After **Re-run failed jobs**, jobs that didn’t run again still count. Suppose attempt 1’s `build` passed without a notice and `test` failed. Attempt 2 reruns only `test`, which passes with a notice. The original `build` still lacks a notice, so the run cannot replace the local check.

   Two jobs with the same display name still count as two jobs. If two jobs shared the name `build` and the latest attempt for that name reran only one, which one it replaced is **unclear**. If the head and base still match, choose **Re-run all jobs** or check the merge locally. If either moved, check the current merge locally. A push to the PR branch starts a fresh run. A change to the target alone starts one only where [CI runs the full check](#choose-where-the-full-check-runs) and the PR is ready to merge.
6. **If release advanced**, check for a [matching two-PR run](#ask-ci-to-test-the-current-target) first. An ordinary old-base pass won’t cover the new combination. A rerun checks the original merge again. If the line says Callboard asks CI by itself, wait for that. Otherwise ask CI to test the new combination with [`callboard ci run harvest.1`](#ask-ci-to-test-the-current-target), or run the indicated check on the PR merged locally with the current **release** tip. This holds for a commit that only changes the journal too. After the next push to the PR branch, reassess CI against both live commits.
7. **If the record covers the PR head**, confirm the same head still stands. For full scope, follow the line’s ancestry check that the head contains the current base. For quick scope, confirm the measured base still matches. If it moved, let the watcher poll again and read the new scope and file list. Reuse a clean covering pass only when the live conditions on the new line hold.

## Choose where the full check runs

By default your machine runs a pair task’s full check. For one repository, you can have CI run it on the draft PR Callboard opens when the review converges. Agents then run only the tests their change affects, and you’re asked to approve the PR body after CI passes or a full local check covers the commit. A round ineligible for a draft has no such pre-approval wait.

| | Your machine | CI |
| --- | --- | --- |
| **Cost** | Your hardware, and the tasks each run holds up | Free on standard runners for public repositories. Private ones use a monthly allowance, then [pay by the minute](https://docs.github.com/en/billing/concepts/product-billing/github-actions) |
| **Speed** | Runs queue for the machine. A failure shows before the review converges | [Several jobs at once](https://docs.github.com/en/actions/reference/limits). A failure shows after convergence and costs another round |
| **Coverage** | Your hardware, system and logged-in services | The runner’s systems, and only the secrets you give the workflow |

**Example for CI.** A public repository’s suite takes 20 minutes here and 5 minutes in six hosted jobs. Three tasks often wait for one another’s runs. Choose CI.

**Example for your machine.** A private repository’s tests need a GPU that hosted runners lack, or its suite would use up the monthly minutes. Keep `local`.

To choose CI, first [set up the hosted check](#set-up-hosted-checks). Callboard doesn’t look for the workflow. Then [check the repository’s destination](workspace.md#check-a-repository-before-publishing). Setting any repository preference confirms a changed origin.

**Turning on drafts lets Callboard push commits before you approve the PR body.** On a public repository, that publishes the commits as soon as an eligible review converges. If that’s what you want, turn on drafts and set the choice with your reason. Only you see the reason.

```sh
callboard pref set --repo PATH pr.draft-at-convergence on
callboard pref set --repo PATH check.full ci --because "WHY"
```

- **While CI runs**, `callboard status` shows how it stands on the task’s **Check** line. Review can converge and an eligible placeholder draft can open. Before approval the author’s PR draft and selected advice wait for CI to pass on the converged commit, in the PR’s own run or [one you ask for](#ask-ci-to-test-the-current-target), or for qualifying local evidence. After approval look for a merge wait instead. With delivery on, the author gets the failed jobs and tests when a failure blocks progress. Check which run counts before you wait.
- **If CI passed on an older target tip**, the task goes on, but the PR can’t merge on that run. Once you’ve approved its title and body, and its journal entry is closed if it has one, Callboard asks CI to test it on the new tip by itself, in the order you approved the PRs. It also tests the second PR on top of the first, so that result is often there when the first merges. The **Check** line shows the result, or what the run waits for.
- **If such a run fails**, the author is told, with the target it failed on. If it was cancelled, can’t be found or takes far too long, or GitHub refused to start it, `[ci]` gives you the command that tries again. Callboard doesn’t repeat it for the same commits.
- **To go back**, run `callboard pref unset --repo PATH check.full`. This restores local checks but leaves drafts on. To stop early publication too, [turn drafts off](workspace.md#check-a-repository-before-publishing). Even with `check.full ci` set, Callboard uses local checks when drafts are off or delivery is off for a task with no open PR. The **Check** line says so.

Look again when you get a new machine, the repository changes between public and private, or the suite grows. Callboard asks you after three months. `callboard pref show --repo PATH` shows how long CI and your machine have taken. Both `ci` and explicit `local` require `--because`. To keep local checks, for example, use `callboard pref set --repo PATH check.full local --because "Tests need our GPU"`. See [policy reminders](attention.md#other-alerts).

## When CI holds up a task

Under **Something looks wrong**, look for **[ci]**. If GitHub is unreachable, follow **[github]** in [Publication](publication.md#github-is-unreachable) instead.

- **No draft or no run.** Allow 10 minutes after convergence or push, whichever came later. Follow the item to check task status or list runs for that commit.
- **Read errors.** After 10 minutes since the last good poll (or the first error if none succeeded), try the displayed `gh pr view` command to check access.
- **Still running.** Expect an alert after 30 minutes or three times the usual duration, whichever is longer. For a long or unusable run, inspect it with the item’s `gh run view` command before deciding whether to repair or rerun it.
- **Delivery off.** Callboard can flag a failed run, conflict or unpushed commit immediately. To resume automatic prompts and pushes for the initiative, use the command in the item, for example `callboard delivery on harvest`.

Before approval, you can also check out the converged commit in a clean tree and run `callboard check --task harvest.1`. A full pass releases the CI hold. Before merging, [verify both live commits](#steps) (step 5).

## Ask CI to test the current target

When the target moves, CI’s pass on the PR no longer shows what a merge would produce. Where [CI runs the full check](#choose-where-the-full-check-runs), Callboard asks for a new run by itself. Elsewhere, or to try again, ask yourself. `callboard ci run harvest.1` asks GitHub to run the check workflow on the PR’s branch, merged in the runner with the target as it is now. Nothing is pushed. You can run it, or a lead whose `converged` [delegation](delegation.md) covers the task. Solo tasks qualify too. Wait for the first GitHub read of the recorded open PR. Its branch must exist in the repository itself. A matching request already under way needs no duplicate.

- **Read the result** on the task’s **Check** line. GitHub doesn’t list this run among the PR’s own checks. If every job passed and named the commits you asked about, the run counts like the PR’s own, and the line gives the commands that confirm both commits before you merge. For **merge**, use the latest applicable result for the live head and current target tip (steps 5–6). A later failure on that combination replaces a pass. To repeat a run that has ended, use the command again: Callboard doesn’t see a rerun started on GitHub after that.
- **Before approval**, look for `checks failing; requested CI run 812 passed on this commit` on the **PR** line in status and beside the question in Attention. Here the PR’s own checks failed, but run 812 lets you review the text now. Even if the line adds `, and requested run 813 failed`, that later requested failure leaves the question open and sends the author no new prompt. A newer PR run whose failure supersedes the pass puts the question back on hold and tells the author with delivery on. If the target has moved, rerunning an older PR run against its old base doesn’t supersede a pass on the current one. An open question alone never establishes that the merge is safe. For the merge, follow the **Check** line. If run 813 failed on the same head and target tip, it replaces run 812’s pass.
- **After a move or close**, cancellation of obsolete requests is best effort. Follow **Check** before repeating. A sent two-PR run can survive while Callboard inspects the new target tip.
- **Test two distinct recorded open PRs** with `callboard ci run harvest.1 --after harvest.2`. Both must meet the branch and read requirements in the same repository. Normally both target the same branch. For a [stack](ideas.md#build-on-a-task-that-has-not-merged) use the actual task branches. Rebase and push the named branch first if refused. Testing the upper branch already containing the lower work against the common base never decides merge.
- **Only if the jobs actually merged harvest.2 first**, where CI runs the full check, a pass or failure can count after the same target moves. Keep harvest.1’s head unchanged. The new target tip must have the tested base as its sole parent and exactly the tree the jobs reported after merging harvest.2. Even identical files in a two-parent merge miss. Otherwise watch for an ordinary run once eligible.
- **If the run failed**, was cancelled or can’t be found, the line says so. Run the command again to retry. If GitHub’s answer to the request was lost, Callboard looks for the run by an ID in its title. If a successful listing begun at least five minutes after dispatch still finds none, it asks once more. Failed reads don’t establish absence or trigger that repeat. After an hour of failures the run can be marked lost or unreadable.
- **If GitHub refused**, the line gives its reason. Most often the workflow doesn’t accept requests yet. Callboard then asks for none in that repository by itself until one you ask for starts. `No ref found` is different: GitHub no longer has that PR’s branch, usually because it merged. Callboard reads the PR again, drops the request if it merged or closed, and goes on testing the others.

At most two of these runs are in progress in a repository. Others wait their turn.

The workflow must be in `.github/workflows/check.yml`, and must accept `workflow_dispatch` on the default branch and on the PR’s branch. Copy the `workflow_dispatch` inputs, `run-name` and the merge step from [Callboard’s workflow](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/.github/workflows/check.yml), with its [merge script](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/.github/merge-checked.sh). The script fetches without credentials, so it works as is only for a public repository. In [one live dispatch on PR #224](../journal/2026-12-30-ci-retest.md#the-live-run), the tmux restore step identified the branch workflow. Keep dispatch enabled on both branches.

## Let the quick check pick its tests

Where CI runs the full check, your quick command can choose its own test files, such as those that bear on what changed since the last pass. Add `"picks": true` to `check-scope.json`. It takes effect for changes whose merge base has it. `callboard check --task harvest.1 --quick` then runs the command without the files the scope would give, and takes the names of any test files you want added.

The command reports what it did in two files, before it returns. In `CALLBOARD_CHECK_PICK` it writes the commit it measured from and the end-to-end files it ran, such as `{"from":"<full commit ID>","e2e":["test/e2e-one.test.ts"]}`. In `CALLBOARD_CHECK_LEFT` it lists the unit and CLI files it left out. The record then reads “picked for what changed since” that commit. Follow those commits back to see what each run covered.

With an older runner that supplies no pick report, check the explicitly named end-to-end paths in the record. There is no recorded pick baseline. A pick is a guess, so it counts only as far as it ran what the change needs. The rest waits for CI. Where your machine runs the full check, `picks` changes nothing.

## Report local omissions

If you maintain a repository check, leave the per-run `CALLBOARD_CHECK_PARTIAL` path absent for a whole run. For omissions, even on failure, write JSON such as `{"why":"no sockets","tests":["a.test.ts: listens"],"files":["e2e.test.ts"]}` there before returning. Fail if you can’t write it. Even an unreadable or malformed report marks the run partial. Callboard retains no coverage map for it.

For example, outside CI Callboard’s runner skips selected end-to-end files and tests guarded by `noSockets(t)` only for socket permission refusals (`EPERM` or `EACCES` with no other probe error). In CI or on other errors a failed probe warns and the selection runs. The summary names omissions. Without omissions there’s no partial report. Runnable failures, selecting only omitted end-to-end files or failing to write the requested report fail the run. See [Waiting, step 11](waiting.md#only-for-tasks-on-callboard-itself).

## Set up hosted checks

If `npm test` runs your full suite, add `"check": "npm test"` under `scripts` in `package.json` and use `npm run check` in place of `make check` below. Callboard recognizes a local `check` script or Makefile target. Without a declaration or a record, **Check** can be absent.

Callboard matches the workflow’s `name: check` regardless of the file name. The example below runs on `pull_request` alone. For automatic retests when the target moves, also configure [`workflow_dispatch` and its inputs](#ask-ci-to-test-the-current-target). A `push` run on a PR branch checks out the pushed commit. It can become the latest run on the PR head and fail the example’s two-parent check or name the wrong merge.

If you also trigger on `push`, limit it to your default branch. For `main`, replace `on: pull_request` below with `on: {pull_request: {}, push: {branches: [main]}}`. Guard the merge notice step with `if: github.event_name == 'pull_request'`, or check the event as [Callboard’s script](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/.github/name-checked.sh#L7) does.

In a file such as `.github/workflows/check.yml`, run the repository’s pre-merge checks on GitHub’s default PR merge checkout. This example assumes `make check` runs the full check on the runner. Substitute your setup and check commands.

```yaml
name: check
on: pull_request
jobs:
  build:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v5
      - run: |
          set -- $(git cat-file -p HEAD | sed -n '/^$/q; s/^parent //p')
          if [ "$#" -ne 2 ]; then
            echo "::error::Expected a two-parent PR merge"
            exit 1
          fi
          echo "::notice title=callboard check::head $2 merged with base $1"
      - run: make check
```

Even a shallow checkout has the merge object. Its first parent is the base and its second is the PR head. Emit `::notice title=callboard check::head <sha> merged with base <sha>` with those full lowercase IDs in **every job**. A job skipped by `if:` or missing its notice blocks use of CI. Put optional jobs that can skip or omit the notice in another workflow. Give matrix jobs distinct display names such as `build (a)` and `build (b)` to avoid ambiguity on partial reruns.

To name the failing test in the author’s prompt, emit a static error annotation and fail the step.

```sh
echo "::error title=test/example.test.ts::expected two rows"
exit 1
```

Callboard keeps up to ten failure annotations per failed job, each title and message together on one line up to 200 characters. It removes control and directional marks and skips the generic exit-code message. Inspect job logs for the rest.

If matrix jobs divide one test suite, end each job’s name with its part, such as `tests (part 2 of 6)`. Write the total out, because `strategy.job-total` shrinks when someone drops a part. Only an exact lowercase suffix with one to three digits per number counts. `build on linux (part 1 of 6)` matches. `build (part 1 of 6) on linux` doesn’t. After job and commit checks, Callboard requires one sequence across all matching jobs in that run, across matrices and prefixes. Number every part exactly once with the same total. Unnumbered jobs still must pass and name the commits. If every suffix is misplaced, no name matches and Callboard silently skips the completeness check.

Callboard checks job results and notices. It doesn’t inspect the commands each job ran. A workflow that only runs lint can pass those checks, so make sure the jobs together run your full pre-merge check.

Source evidence · [callboard@17ba149:src/core/check.ts:150](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/check.ts#L150) · [callboard@17ba149:src/core/check.ts:245](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/check.ts#L245) · [callboard@8fc4cb6:src/core/ci.ts:233](https://github.com/thinkingfish/callboard/blob/8fc4cb69a70dc765aba5eb6a32d2d10c00faf151/src/core/ci.ts#L233) · [callboard@0c4e016:.github/workflows/check.yml:12](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/.github/workflows/check.yml#L12) · [callboard@0c4e016:.github/name-checked.sh:7](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/.github/name-checked.sh#L7) · [callboard@0c4e016:src/core/ci.ts:86](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/ci.ts#L86) · [callboard@0c4e016:src/core/ci.ts:146](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/ci.ts#L146) · [callboard@0c4e016:src/prwatch.ts:219](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/prwatch.ts#L219) · [callboard@0c4e016:test/cli-ci.test.ts:83](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/test/cli-ci.test.ts#L83) · [callboard@0c4e016:src/cli.ts:196](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L196) · [callboard@0c4e016:src/prwatch.ts:360](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/prwatch.ts#L360) · [callboard@0c4e016:src/prwatch.ts:374](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/prwatch.ts#L374) · [callboard@0c4e016:src/core/ci.ts:101](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/ci.ts#L101) · [callboard@0c4e016:src/core/ci.ts:250](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/ci.ts#L250) · [callboard@0c4e016:src/core/ci.ts:262](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/ci.ts#L262) · [callboard@0c4e016:src/publish.ts:1](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/publish.ts#L1) · [callboard@0c4e016:src/core/ci.ts:169](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/ci.ts#L169) · [callboard@0c4e016:AGENTS.md:369](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/AGENTS.md#L369)

Source evidence · [callboard@b1e70c9:src/scope.ts:193](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/scope.ts#L193) · [callboard@b1e70c9:src/core/scope.ts:329](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/core/scope.ts#L329) · [callboard@b1e70c9:src/core/scope.ts:393](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/core/scope.ts#L393) · [callboard@b1e70c9:src/core/check.ts:239](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/core/check.ts#L239) · [callboard@b1e70c9:src/check.ts:464](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/check.ts#L464) · [callboard@b1e70c9:src/check.ts:522](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/check.ts#L522) · [callboard@b1e70c9:test/run.ts:469](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/test/run.ts#L469) · [callboard@b1e70c9:test/run.ts:663](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/test/run.ts#L663) · [callboard@b1e70c9:test/sockets.ts:34](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/test/sockets.ts#L34) · [callboard@b1e70c9:src/prwatch.ts:538](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/prwatch.ts#L538) · [callboard@b1e70c9:src/core/ci.ts:213](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/core/ci.ts#L213) · [callboard@b1e70c9:src/core/ci.ts:226](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/core/ci.ts#L226) · [callboard@b1e70c9:src/core/ci.ts:268](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/core/ci.ts#L268) · [callboard@b1e70c9:test/ci.test.ts:240](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/test/ci.test.ts#L240) · [callboard@b1e70c9:.github/workflows/check.yml:38](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/.github/workflows/check.yml#L38)

Source evidence · [callboard@b1e70c9:src/core/check.ts:223](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/core/check.ts#L223) · [callboard@b1e70c9:src/scope.ts:256](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/scope.ts#L256) · [callboard@b1e70c9:test/sockets.ts:56](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/test/sockets.ts#L56) · [callboard@b1e70c9:test/run.ts:925](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/test/run.ts#L925)

Source evidence · [callboard@b1e70c9:src/core/check.ts:42](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/core/check.ts#L42)

Operator decisions · [callboard@fe26427:src/cli.ts:5459](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/cli.ts#L5459) · [callboard@fe26427:src/scope.ts:302](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/scope.ts#L302) · [callboard@fe26427:src/core/ci.ts:425](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/core/ci.ts#L425) · [callboard@fe26427:src/core/ci.ts:280](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/core/ci.ts#L280) · [callboard@fe26427:src/cigate.ts:92](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/cigate.ts#L92) · [callboard@fe26427:src/cigate.ts:305](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/cigate.ts#L305) · [callboard@fe26427:src/conflicts.ts:58](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/conflicts.ts#L58) · [callboard@fe26427:src/cirun.ts:117](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/cirun.ts#L117) · [callboard@fe26427:src/cirun.ts:226](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/cirun.ts#L226) · [callboard@fe26427:src/core/retest.ts:70](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/core/retest.ts#L70) · [callboard@fe26427:src/retest.ts:167](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/retest.ts#L167)

Approval and merge · [callboard@eda5656:src/prwatch.ts:611](https://github.com/thinkingfish/callboard/blob/eda5656444b728d3f3c609608ffea4efb236c7eb/src/prwatch.ts#L611) · [callboard@eda5656:src/cirun.ts:459](https://github.com/thinkingfish/callboard/blob/eda5656444b728d3f3c609608ffea4efb236c7eb/src/cirun.ts#L459) · [callboard@eda5656:src/cigate.ts:94](https://github.com/thinkingfish/callboard/blob/eda5656444b728d3f3c609608ffea4efb236c7eb/src/cigate.ts#L94) · [callboard@eda5656:src/cigate.ts:257](https://github.com/thinkingfish/callboard/blob/eda5656444b728d3f3c609608ffea4efb236c7eb/src/cigate.ts#L257) · [callboard@eda5656:src/cigate.ts:316](https://github.com/thinkingfish/callboard/blob/eda5656444b728d3f3c609608ffea4efb236c7eb/src/cigate.ts#L316) · [callboard@eda5656:test/cli-ci-gate.test.ts:163](https://github.com/thinkingfish/callboard/blob/eda5656444b728d3f3c609608ffea4efb236c7eb/test/cli-ci-gate.test.ts#L163) · [callboard@eda5656:test/cli-ci-gate.test.ts:204](https://github.com/thinkingfish/callboard/blob/eda5656444b728d3f3c609608ffea4efb236c7eb/test/cli-ci-gate.test.ts#L204)

Guide sources · [callboard@0080f65:src/retest.ts:175](https://github.com/thinkingfish/callboard/blob/0080f65c28c480255234ab854f72825b3347ed9e/src/retest.ts#L175)

Guide sources · [callboard@0080f65:src/core/check.ts:164](https://github.com/thinkingfish/callboard/blob/0080f65c28c480255234ab854f72825b3347ed9e/src/core/check.ts#L164) · [callboard@0080f65:src/core/check.ts:351](https://github.com/thinkingfish/callboard/blob/0080f65c28c480255234ab854f72825b3347ed9e/src/core/check.ts#L351) · [callboard@0080f65:test/cli-ci.test.ts:167](https://github.com/thinkingfish/callboard/blob/0080f65c28c480255234ab854f72825b3347ed9e/test/cli-ci.test.ts#L167) · [callboard@0080f65:src/conflicts.ts:58](https://github.com/thinkingfish/callboard/blob/0080f65c28c480255234ab854f72825b3347ed9e/src/conflicts.ts#L58) · [callboard@0080f65:src/cigate.ts:188](https://github.com/thinkingfish/callboard/blob/0080f65c28c480255234ab854f72825b3347ed9e/src/cigate.ts#L188) · [callboard@0080f65:src/cigate.ts:257](https://github.com/thinkingfish/callboard/blob/0080f65c28c480255234ab854f72825b3347ed9e/src/cigate.ts#L257)
