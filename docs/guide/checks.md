---
id: "checks"
kind: "troubleshooting"
requires: ["review"]
teaches: ["check", "status", "config set"]
for: ["operator"]
---

# Decide whether a passing check covers this PR

## Steps

1. **If you are the reviewer**, run no tests. Judge the author’s evidence in the review request, the submission’s note or the author’s round: the command, the test files and the result, for the exact commit under review. Missing evidence, a failure or a risk the tests don’t cover is a finding. To show a bug you suspect, you may run an experiment of your own with only the files it needs. Undo it before you sign, and say in the round what you ran and what it showed.
2. **If the line says only docs changed since an earlier commit**, that commit’s full check passed and the new commit needs only the quick check the line names. Don’t queue another full run.
3. **If you are the author**, record a check of the exact commit you submit with `callboard check --task harvest.1`, or with `--quick` where the change’s scope or [CI](#choose-where-the-full-check-runs) allows it. Otherwise, give the command, the test files and the result in `--note` or your round. A run that **passed in part** left tests out because the agent’s sandbox refuses sockets, so it covers nothing. Run the command outside the sandbox. A run that **was stopped** counts as neither a pass nor a failure.
4. **If several runs cover one commit**, use the latest **started** clean run covering the required scope. A dirty failure after a clean pass leaves the clean pass standing. A later clean covering failure supersedes it. Two overlapping runs can finish in reverse order. A request composed before either finished is a snapshot. Read `callboard status` and the named log.
5. **If you are ready to merge**, open the task’s **Check** line. Suppose the task was created against main but the PR now targets release. Confirm the live PR head and target using the command on that line. Query the tip of **release**. To rely on CI, the latest run of the [check workflow](#set-up-hosted-checks) on this head must end in `success`. Every job must pass and name the live head merged with that target tip. After a partial rerun, Callboard finds the latest attempt for each display name and counts every job with that name in that attempt. A skipped, neutral, failed or notice-free job that still counts rules out relying on CI, even if the run is green.

   - **Running** means GitHub shows an unfinished job. **Has not ended as last polled** means the jobs seen so far passed, but a dependent job may still start or Callboard may lack the completed job list. In either case, wait for another PR poll. The normal interval is 120 seconds (`callboard config set pr-poll <seconds>`). Repeated poll failures can extend the wait.
   - **The merge need not wait for CI** means only `docs/journal/` changed since an earlier commit that CI passed on in full, merged with the current target tip, and the latest recorded check of the live head passed. Run both commands on the line. If both match, you can merge while CI still runs. **The merge waits for CI** names the condition that is missing. If it is the head’s own check, run `callboard check --task harvest.1 --quick`. A [scheduled auto-merge](schedules.md) always waits for CI on the head.
   - **Ended** with a conclusion other than `success` means you need to inspect and resolve the run or check the merge locally.
   - **Not read yet** means the watcher will retry reading the job’s annotations on the next poll. **Names no commits** means it read them and found no valid notice. Check the merge locally. On a pair PR that Callboard opened, Callboard pushes the workflow fix after review converges. [A rerun](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs) reuses its original commit and workflow file.

   After **Re-run failed jobs**, jobs that didn’t run again still count. Suppose attempt 1’s `build` passed without a notice and `test` failed. Attempt 2 reruns only `test`, which passes with a notice. The original `build` still lacks a notice, so the run cannot replace the local check.

   Two jobs with the same display name still count as two jobs. If two jobs shared the name `build` and the latest attempt for that name reran only one, which one it replaced is **unclear**. If the head and base still match, choose **Re-run all jobs** or check the merge locally. If either moved, check the current merge locally. A push to the PR branch starts a fresh run. A change to the target alone doesn’t.
6. **If release advanced**, a run naming the old tip cannot verify the new combination. A rerun checks the original merge again. Run the indicated check on the PR merged locally with the current **release** tip. This holds for a commit that only changes the journal too. After the next push to the PR branch, reassess CI against both live commits.
7. **If the record covers the PR head**, confirm the same head still stands. For full scope, follow the line’s ancestry check that the head contains the current base. For quick scope, confirm the measured base still matches. If it moved, let the watcher poll again and read the new scope and file list. Reuse a clean covering pass only when the live conditions on the new line hold.

## Choose where the full check runs

By default your machine runs a pair task’s full check. For one repository, you can have CI run it on the draft PR Callboard opens when the review converges. Agents then run only the tests their change affects, and you’re asked to approve the PR body only after CI passes.

| | Your machine | CI |
| --- | --- | --- |
| **Cost** | Your hardware, and the tasks each run holds up | Free on standard runners for public repositories. Private ones use a monthly allowance, then [pay by the minute](https://docs.github.com/en/billing/concepts/product-billing/github-actions) |
| **Speed** | Runs queue for the machine. A failure shows before the review converges | [Several jobs at once](https://docs.github.com/en/actions/reference/limits). A failure shows after convergence and costs another round |
| **Coverage** | Your hardware, system and logged-in services | The runner’s systems, and only the secrets you give the workflow |

**Example for CI.** A public repository’s suite takes 20 minutes here and 5 minutes in six hosted jobs. Three tasks often wait for one another’s runs. Choose CI.

**Example for your machine.** A private repository’s tests need a GPU that hosted runners lack, or its suite would use up the monthly minutes. Keep `local`.

To choose CI, first [set up the hosted check](#set-up-hosted-checks). Callboard doesn’t look for the workflow. Then turn on drafts and set the choice with your reason. Only you see the reason.

```sh
callboard pref set --repo PATH pr.draft-at-convergence on
callboard pref set --repo PATH check.full ci --because "WHY"
```

- **While CI runs**, `callboard status` shows how it stands on the task’s **Check** line. The briefing and the PR body wait. If CI fails, the author gets the failed jobs and tests.
- **If attention shows `[ci]`**, CI didn’t start, is taking far too long, ended without a usable result or can’t be read. Follow the item to rerun or repair it. Or check out the converged commit and run `callboard check --task harvest.1`. A full pass there also lets the task go on.
- **If CI passed on an older target tip**, the task goes on, but the PR can’t merge on that run. See step 6.
- **To go back**, run `callboard pref unset --repo PATH check.full`. Turning drafts off has the same effect. So does turning delivery off for a task with no PR open yet, since no draft would open. The **Check** line says so.

Look again when you get a new machine, the repository changes between public and private, or the suite grows. Callboard asks you after three months. `callboard pref show --repo PATH` shows how long CI and your machine have taken.

## Set up hosted checks

Callboard matches the workflow’s `name: check` regardless of the file name. Trigger it on `pull_request`. A `push` run on a PR branch checks out the pushed commit. It can become the latest run on the PR head and fail the example’s two-parent check or name the wrong merge.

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

If matrix jobs divide one test suite, end each job’s name with its part, such as `tests (part 2 of 6)`. Write the total out, because `strategy.job-total` shrinks when someone drops a part. Once one name has a part, Callboard relies on CI only when each part from 1 to the total appears exactly once with that total. Jobs without a part can run beside them.

Callboard checks job results and notices. It doesn’t inspect the commands each job ran. A workflow that only runs lint can pass those checks, so make sure the jobs together run your full pre-merge check.

Source evidence · [callboard@17ba149:src/core/check.ts:150](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/check.ts#L150) · [callboard@17ba149:src/core/check.ts:245](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/check.ts#L245) · [callboard@8fc4cb6:src/core/ci.ts:233](https://github.com/thinkingfish/callboard/blob/8fc4cb69a70dc765aba5eb6a32d2d10c00faf151/src/core/ci.ts#L233) · [callboard@0c4e016:.github/workflows/check.yml:12](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/.github/workflows/check.yml#L12) · [callboard@0c4e016:.github/name-checked.sh:7](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/.github/name-checked.sh#L7) · [callboard@0c4e016:src/core/ci.ts:86](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/ci.ts#L86) · [callboard@0c4e016:src/core/ci.ts:146](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/ci.ts#L146) · [callboard@0c4e016:src/prwatch.ts:219](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/prwatch.ts#L219) · [callboard@0c4e016:test/cli-ci.test.ts:83](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/test/cli-ci.test.ts#L83) · [callboard@0c4e016:src/cli.ts:196](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L196) · [callboard@0c4e016:src/prwatch.ts:360](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/prwatch.ts#L360) · [callboard@0c4e016:src/prwatch.ts:374](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/prwatch.ts#L374) · [callboard@0c4e016:src/core/ci.ts:101](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/ci.ts#L101) · [callboard@0c4e016:src/core/ci.ts:250](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/ci.ts#L250) · [callboard@0c4e016:src/core/ci.ts:262](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/ci.ts#L262) · [callboard@0c4e016:src/publish.ts:1](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/publish.ts#L1) · [callboard@0c4e016:src/core/ci.ts:169](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/ci.ts#L169) · [callboard@0c4e016:AGENTS.md:369](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/AGENTS.md#L369)
