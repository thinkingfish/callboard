---
id: "waiting"
kind: "troubleshooting"
requires: ["attention"]
teaches: ["probe", "log", "tests", "tests first", "resources", "watch"]
for: ["operator", "lead"]
---

# Diagnose a waiting session or watcher

## Steps

1. Match the participant in status to its work in **Waiting on work they started**. Check the idle-since time. At the default 120-minute limit a progressing run can still be listed as waiting 125 minutes after it joined the queue if its session went idle ten minutes later. When the quiet turn exceeds the limit it returns to the idle list.
2. If the session is polling for a job, open the session using its displayed inspection command. Identify the intended process and verify its PID, command and progress independently. A shell polling by name can match its own command long after the job exited. Prompt the agent if its wait has lost its subject.
3. For a check, run `callboard tests` in the developer’s shell. When all end-to-end slots are occupied, even the first full run waits. A unit-only run behind it can still start. Estimates depend on timings from running and waiting checks. An older runner with missing data can leave the time unknown. A workspace-filtered view shows only the details in scope. Compare the queue on the next watcher pass if session status lags.
4. To give a particular waiting run the next eligible place, use `callboard tests first 12345` with its PID. To prioritize a task’s waiting or next run, use `callboard tests first harvest.1`. Add `--undo` before admission to withdraw the request. Priority neither frees a slot nor changes an older runner that cannot honor the request. Quick checks run outside the queue. Their held-file count describes a CPU limit within the run. Overlapping file waits share wall time in the summary, and “at the busiest” gives the fewest files the run executed concurrently while the gate held another back.
5. When consuming `callboard tests --json`, read a run’s `workspace` key if present (including null for unknown). Read `client` only for an older record lacking that key. Use `callboard resources --workspace orchard` to distinguish a task waiting to launch from a check waiting for admission.
6. For a watcher refusing to start during an upgrade, inspect the reported PID with `ps -p PID -o pid,lstart,args`. Confirm the process, its home and whether you intended to replace it. Leave a working watcher in service or stop the confirmed old watcher and retry `callboard watch`. For a tick-lock alert spanning midnight, read the full date as well as the time. The lock file’s modification time marks acquisition. For an older watcher that made a pass during the hold, the latest pass advances the reported start of the stall.

Source evidence · [callboard@17ba149:src/view.ts:250](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/view.ts#L250) · [callboard@17ba149:src/background.ts:67](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/background.ts#L67) · [callboard@17ba149:src/testqueue.ts:778](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/testqueue.ts#L778) · [callboard@17ba149:src/core/testqueue.ts:139](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/testqueue.ts#L139) · [callboard@17ba149:src/ticklock.ts:236](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/ticklock.ts#L236)
