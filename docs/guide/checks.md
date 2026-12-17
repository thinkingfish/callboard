---
id: "checks"
kind: "troubleshooting"
requires: ["review"]
teaches: ["check", "status"]
for: ["operator"]
---

# Decide whether a passing check covers this PR

## Steps

1. **If you are the reviewer**, read the commit, scope, command and recorded result in the review request. If the repository declares no recognized check and has no record, follow the repository’s own review instructions. The request still names the code and how to sign. A missing record says nothing about whether tests passed.
2. **If the request names a required check and no passing record covers it**, run its exact `callboard check --task` command on that commit before signing.
3. **If several runs cover one commit**, use the latest **started** clean run covering the required scope. A dirty failure after a clean pass leaves the clean pass standing. A later clean covering failure supersedes it. Two overlapping runs can finish in reverse order. A request composed before either finished is a snapshot. Read `callboard status` and the named log before signing.
4. **If you are ready to merge**, open the task’s **Check** line. Suppose the task was created against main but the PR now targets release. Confirm the live PR head and target using the command on that line. Query the tip of **release**. To rely on CI, the latest run of the [check workflow](#set-up-hosted-checks) must end in `success`. Every counted job must pass and name the live head merged with that target tip. Even a green run falls short if a counted job was skipped, neutral, failed or missing its notice.

   - **Running** means a visible job is unfinished. **Has not ended as last polled** means the visible jobs passed, but a dependent job may still start or Callboard may lack the completed job list. Wait for another watcher poll in either case.
   - **Ended** with a conclusion other than `success` means you need to inspect and resolve the run or check the merge locally.
   - **Not read yet** means the watcher will retry reading the job’s annotations on the next poll. **Names no commits** means it read them and found no valid notice. Inspect and fix that job’s notice.

   After you choose **Re-run failed jobs**, group jobs by display name. There are no required names. For each name, count every job separately from the latest attempt that ran that name. Suppose `build` passed without a notice and `test` failed. Even if `test` passes with a notice on attempt 2, the original `build` still blocks using CI.

   If two jobs shared the name `build` and only one ran again, which job it replaced is **unclear**. Re-run all jobs if the head and base still match, or check the merge locally. If either moved, use a fresh run or a local check on the current combination.
5. **If release advanced**, a run naming the old tip cannot verify the new combination. Re-running the old Actions run checks the old combination again. Use a fresh CI run on the current combination or run the indicated check on the PR merged locally with the current target.
6. **If the record covers the PR head**, confirm the same head still stands. For full scope, follow the line’s ancestry check that the head contains the current base. For quick scope, confirm the measured base still matches. If it moved, let the watcher poll again and read the new scope and file list. Reuse a clean covering pass only when the live conditions on the new line hold.

## Set up hosted checks

In the repository’s `.github/workflows/check.yml`, name the workflow `check` and run the repository’s pre-merge checks on GitHub’s default PR merge checkout. This example assumes `make check` runs the full check on the runner. Substitute your setup and check commands.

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

Even a shallow checkout has the merge object. Its first parent is the base and its second is the PR head. Emit `::notice title=callboard check::head <sha> merged with base <sha>` with those full lowercase IDs in **every job**. Keep optional helpers that can skip or omit the notice in another workflow.

Source evidence · [callboard@17ba149:src/core/check.ts:150](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/check.ts#L150) · [callboard@17ba149:src/core/check.ts:245](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/check.ts#L245) · [callboard@8fc4cb6:src/core/ci.ts:233](https://github.com/thinkingfish/callboard/blob/8fc4cb69a70dc765aba5eb6a32d2d10c00faf151/src/core/ci.ts#L233) · [callboard@0c4e016:.github/workflows/check.yml:12](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/.github/workflows/check.yml#L12) · [callboard@0c4e016:.github/name-checked.sh:7](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/.github/name-checked.sh#L7) · [callboard@0c4e016:src/core/ci.ts:86](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/ci.ts#L86) · [callboard@0c4e016:src/core/ci.ts:146](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/core/ci.ts#L146) · [callboard@0c4e016:src/prwatch.ts:219](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/prwatch.ts#L219) · [callboard@0c4e016:test/cli-ci.test.ts:83](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/test/cli-ci.test.ts#L83)
