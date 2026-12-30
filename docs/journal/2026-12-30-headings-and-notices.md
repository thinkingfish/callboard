---
status: shipped
opened: 2026-12-30
updated: 2026-12-30
prs: [210]
---

# Match headings to commands and read concurrent notices

Callboard task `callboard.246`, branch `headings-and-notices`.

## Goal

Help operators and delegates choose the right command argument and return
to the board after reading all warnings by keyboard.

## Evidence and changes

[Attention, step 1](../guide/attention.md#steps) follows the commands at
`callboard@b1e70c9`. The [launch correction](2026-12-29-console-identifiers-and-notice.md#numbers)
records why two launch alerts show an L number in the heading and a failed
launch shows it only in the text.

The short notice shows the first warning. The guide now explains how to
open the full list and reach Reload when available. The keyboard test at
`callboard@b1e70c9:test/console-page.test.ts:1335` checks that Enter acts
on the board again after the notice closes.

## Appendix: Skills Invoked

- `technical-prose` for the command examples and keyboard instructions.
- `engineering-journal` for this entry and the dated correction.
