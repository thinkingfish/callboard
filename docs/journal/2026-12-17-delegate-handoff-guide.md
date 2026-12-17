---
status: open
opened: 2026-12-17
updated: 2026-12-17
prs: []
beta_skills: [sharable-artifact]
---

# Resume a lead’s work across harnesses

Callboard task `callboard.173` (I266), branch `delegate-handoff-guide`.

## Goal

Help a developer audit a lead’s instructions and answer a question before a
task exists. Help a fresh lead session find that answer, stop following a
withdrawn instruction and keep a promise.

## Decision criteria

A reader following [the extension](../guide/delegate-handoff.md) can
distinguish command authority from recorded direction and predict what
survives two previews and two recorded handoffs.

## Evidence and design

[Lead state](2026-12-14-lead-state.md) covers the implementation.
At `callboard@0c4e016:src/standing.ts:342`, the handoff compares gathered
IDs with the last recording. The first recording skips old withdrawals.
The walkthrough therefore establishes a baseline before the developer
withdraws G1. It keeps F1 open across both later recordings so a reader
can compare it with the one-time notices for G1 and Q1.

## Outcome

In an isolated test home at `0c4e016`, both previews and the next recorded
handoff showed the answer and withdrawal. The following recording showed
only the promise of those three. Editor review remains open.

The first reader trials exposed a risk when the developer replies in the
old conversation. Without `--note`, `answered` saves a placeholder
(`callboard@0c4e016:src/cli.ts:3855`). The guide now preserves the reply
and compares previews and recordings in a table.

## Skill feedback

The design page already has a delegation section and theme styles. The
walkthrough links from that section so the page keeps its existing structure.

## Appendix: Skills Invoked

- `review-exchange` for the response to the editor’s reader trials.
- `technical-prose` for the developer and delegate instructions.
- `sharable-artifact` (beta) for the design page.
- `engineering-journal` for this entry.
