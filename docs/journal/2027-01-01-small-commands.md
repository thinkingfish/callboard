---
status: shipped
opened: 2027-01-01
updated: 2027-01-01
prs: [257]
---

# Small faults in commands and prompts

Callboard task `callboard.283`, from ideas I554, I542, I544, I151 (with I94), I158,
I161, and I524. Single-PR lifecycle for the branch `small-commands`, which merges
this entry.

## Goal

Seven small faults go, each in a commit of its own. Each was checked on main
(`109d66b0`) first. Six were there. I542 was not.

## Changes

- **I554.** `callboard cleanup temp PATH` removed a directory inside a running
  session's temp directory without asking. It now refuses a path that is, holds, or
  lies inside one, and names the participant and launch. `liveTempAt` in `src/gate.ts`
  compares real paths, and judges a link twice: by where it is, which is what a removal
  takes away, and by where it leads. It also refuses a folder that holds a link the
  recorded path goes through: the first version looked only at where the path ends, and
  removed such a folder, which main refused (round 1 of the review). The guide's warning
  is gone.
- **I544.** The rebase prompt reads the files changed below with `-z`, so `é.md` is
  named as it is.
- **I151, I94.** The help of the `converged` delegation said it covers "the PR once you
  approve its body". It now says that the author writes the text, the developer approves
  it, and Callboard pushes and opens the PR: after the approval, or before it, as a
  draft, where `pr.draft-at-convergence` is on.
- **I158.** In a lane, an advisor's `advisor item` was refused with "Your prompts carry
  what you need". A prompt gives that command only when the lane is off, so the lane was
  turned off after the session started. The refusal now says so, and names
  `callboard advisor restart`. The lane cannot read the setting, so the text also covers
  a prompt that named a file. It tells the advisor to send a check's answer as a finding,
  as the guide does: `--none` would let the approval go.
- **I161.** `handoff list` shows `trigger=consult:C9`.
- **I524.** When `plan` updates a role that had failed, it also prints
  `callboard retry <participant>`. A failed role that the plan leaves alone gets no line.

## I542 is no fault

The report: after `workspace rename iop callboard`, a session that passed
`--workspace iop` was refused. The log shows why. `workspace forget iop` ran 16 seconds
after the rename, so `iop` was no longer a former name, and a refusal is right.

With a former name still in force, 19 commands that read were run with
`--workspace <old name>`, each as an author, the advisor, the memory-maker, and the
writer of the renamed workspace. All worked and gave the new name. The same commands
from another workspace's session were all refused, and none gave the new name. In a
lane, the commands are refused whatever the workspace, since the database is not there.
A late signal in the old name's spool folder is taken as the workspace's
(`test/cli-workspace-rename.test.ts`). Nothing was changed.

What did go wrong is that a schedule's saved brief still named `iop`, and nothing said
so. That is proposed as an idea.

## Results

Each test failed before its change:

| Test | Failure before |
| --- | --- |
| `cli-cleanup-temp`, "cleanup temp refuses…" | `removed …/sessions/live/scratch (4 KiB)` |
| the same, a folder with a link on the recorded path (fails on `63330be7`) | `removed …/holder (0 B)` |
| `cli-stack-rebase`, "the files that changed below…" | the prompt said `In "\"\\303\\251.md\""` |
| `cli-lanes`, "advisor item refused in an advisor's lane…" | the refusal said "Your prompts carry what you need" |
| `cli-submit`, "handoff list shows what triggered…" | no `trigger=` in the line |
| `cli-launch`, "planning a role that failed…" | no `callboard retry demo.1.reviewer` in the output |

I151 changes text alone and has no test.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: a failing test before each fix.
- `engineering-journal`: this entry.
