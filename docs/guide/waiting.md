---
id: "waiting"
kind: "troubleshooting"
requires: ["attention"]
teaches: ["probe", "tests", "tests first", "resources", "watch", "attention"]
for: ["operator"]
---

# Diagnose a waiting session or watcher

If a message still says **delivering**, [check what holds it up and whether you can withdraw it](attention.md#track-or-withdraw-a-message).

## Steps

1. **If a session looks idle on its turn**, check **Waiting on work they started** in `callboard attention`. While its work makes progress, it can stay there for up to 120 minutes by default (`waiting-after`), measured from when the session went quiet. After that it moves to the idle list. If it went quiet ten minutes into a run, only 115 minutes count at minute 125.
2. **If a session keeps polling**, use `callboard probe harvest.1.author` to attach. Verify the intended process’s PID, command and progress. A shell polling by name can match itself long after the job exited. Alert the agent if that happened.
3. **If a task has yet to start**, check `callboard resources --workspace orchard` for launches waiting on available memory. For a queued Callboard test run use `callboard tests` instead. Parking or closing a task stops the test runs its sessions left waiting, so they leave the queue. A parked task with nothing new is not in `callboard attention`. Its **Parked** line in `callboard status` says what it waits on.
4. **If another watcher blocks startup**, inspect the reported PID with `ps -p PID -o pid,lstart,args`. Confirm the process and its home. Leave a working watcher running or stop the confirmed old watcher and retry `callboard watch`.
5. **If a tick-lock alert spans midnight**, read the full date. This lock protects one watcher pass. Its file’s modification time marks acquisition. For an older watcher that made a pass during the hold, the latest pass advances the reported start of the stall.

### Only for tasks on Callboard itself

Callboard’s own test runner reports runs to `callboard tests`. In other repositories look for the test process in the session.

6. **If the first run in the queue waits**, check whether the maximum number of simultaneous end-to-end runs is already running. A unit-only run behind it can still start. Estimates use the median time of recent finished runs of the same size. Without such history or with an older runner active, the estimate can be unknown. A workspace filter limits details. Allow a watcher pass for session status to catch up.
7. **If a run needs priority**, use `callboard tests first 12345` with its PID or `callboard tests first harvest.1` for a task’s waiting or next run. Add `--undo` before it starts to withdraw the request. Priority cannot increase capacity or change an older runner.
8. **If a quick check reports held files**, it runs outside the queue. The CPU limit reduces how many files run at once. Overlapping waits share wall time in the summary. “At the busiest” gives the fewest files running concurrently while others waited.
9. **If you read `callboard tests --json`**, a null `workspace` means the run maps to no task. Use `client` only for older records lacking the `workspace` key.

Source evidence · [callboard@17ba149:src/view.ts:1073](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/view.ts#L1073) · [callboard@17ba149:src/background.ts:82](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/background.ts#L82) · [callboard@17ba149:src/gate.ts:773](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/gate.ts#L773) · [callboard@17ba149:src/testqueue.ts:778](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/testqueue.ts#L778) · [callboard@17ba149:src/core/testqueue.ts:211](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/testqueue.ts#L211) · [callboard@17ba149:src/testqueue.ts:868](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/testqueue.ts#L868) · [callboard@17ba149:src/ticklock.ts:236](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/ticklock.ts#L236)
