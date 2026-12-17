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
4. **If you are ready to merge**, open the task’s **Check** line. Suppose the task was created against main but the PR now targets release. Confirm the live PR head and target using the command on that line. Query the tip of **release**. A green hosted run counts when the run of the repository’s workflow named `check` ended in success, every job GitHub lists for it passed, and each job names the live head merged with that base tip. The job names do not matter: Callboard counts every job of that run, even two with the same name.
5. **If release advanced**, a run naming the old tip cannot verify the new combination. Re-running the old Actions run checks the old combination again. Use a fresh CI run on the current combination or run the indicated check on the PR merged locally with the current target.
6. **If the record covers the PR head**, confirm the same head still stands. For full scope, follow the line’s ancestry check that the head contains the current base. For quick scope, confirm the measured base still matches. If it moved, let the watcher poll again and read the new scope and file list. Reuse a clean covering pass only when the live conditions on the new line hold.

Source evidence · [callboard@17ba149:src/core/check.ts:150](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/check.ts#L150) · [callboard@17ba149:src/core/check.ts:245](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/check.ts#L245) · [callboard@8fc4cb6:src/core/ci.ts:233](https://github.com/thinkingfish/callboard/blob/8fc4cb69a70dc765aba5eb6a32d2d10c00faf151/src/core/ci.ts#L233)
