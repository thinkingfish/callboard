---
status: shipped
opened: 2027-01-01
updated: 2027-01-01
prs: [262]
---

# Where the demo waits and what Codex recorded

Single-PR effort for callboard.291 on `guide-small`. I checked six reader
reports against main at `0080f65c`. The branch changes documentation only.

## What still needed an edit

- **I549 was covered.** [Accounts, step 2](../guide/accounts.md#steps)
  already distinguishes an old name that shares a folder from a reserved
  former name, shows how to update profiles and links to rename.
  See `callboard@0080f65c:src/cli/preferences.ts:118`,
  `src/core/rename.ts:111` and `src/rename.ts:99`. I left it alone.
- **I537.** Usage already gave the threshold. I passed synthetic command
  records with a named header to `codexSkillUses`
  (`callboard@0080f65c:src/core/docs.ts:190-244`). Four body lines with
  a heading and five without one each gave zero hits. Appending an
  unrelated heading to the latter gave one, as did five lines including
  a heading. The guide now explains both errors. I left out the parser's
  handling of numbered lines and file separators.
- **I110 and I150.** Demo 5 already covered skipped reads and refused
  submissions. I added checks for a missing first briefing, stalled review
  and a silent assigned advisor. The advisor guide keeps the restart
  details. Demo 6 now walks through approval even if a draft already
  exists. See `callboard@0080f65c:src/advisor.ts:3020`, `src/view.ts:285`,
  `src/view.ts:1162`, `src/cli/questions.ts:22` and `src/publish.ts:1`.
- **I93.** The delegate passage already pointed to today's publisher.
  Its example and the decision dialog still lacked the required title
  (`callboard@0080f65c:src/cli/questions.ts:144`). I corrected both and
  moved the author's privacy check before the request in the design
  account (`src/core/prompts.ts:1073`, `src/core/prompts.ts:1117`).

## I304 and the limits of the probe

The writer guide already located the rollout and linked to the
[recorded denials](../agent-harnesses.md#9-sandbox-and-protected-paths).
I kept the evidence there. A scratch spool write succeeded under Codex
0.179.0's filesystem sandbox. That command had no model deciding what to
run. I couldn't safely reproduce the old rejection with a live writer
without risking a real queue decision. The trigger remains unknown.

The guide now distinguishes a call result from the writer's account and
gives a way to continue after repeated denials. A fresh writer picks up
the workspace harness and model and takes queued work again
(`callboard@0080f65c:src/writer.ts:142-181`, `src/writer.ts:1434`).
Round 1 exposed two gaps in recovery. A long briefing can be in a file
(`callboard@0080f65c:src/launch.ts:923`), and a configured model carries
over when switching harnesses. The guide now covers both, including when
to restart the watcher after an upgrade. I added `workspace list` and
`pref show` to the writer page’s `teaches`. The demo has no such list.

The same review moved the demo home warning ahead of workspace setup
and made the watcher’s GitHub login and default ready state explicit
before approval (`callboard@0080f65c:src/publish.ts:919`). The harness
reference now gives the same skill read threshold as Usage.

In round 3 a reader had to guess what a restart loses. The guide now
puts repeated denials before prompting and tells readers to copy what
they need from the conversation. Recorded notes survive. Callboard files
any new idea and task together with the decision, so retrying an undecided
input cannot duplicate them (`callboard@0080f65c:src/writer.ts:1041-1067`,
`src/writer.ts:1434-1454`, `src/core/writer.ts:265-315`).

## Appendix: Skills Invoked

- `technical-prose` for the guide, demo and design corrections.
- `engineering-journal` for the evidence and omissions.
- `review-exchange` for the editor’s findings and replies.
