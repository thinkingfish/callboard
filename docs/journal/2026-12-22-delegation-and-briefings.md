---
status: open
opened: 2026-12-22
updated: 2026-12-22
prs: []
---

# Recover delegated work and follow a briefing through approval

A developer rotating a lead needs to know which work returns and what
the next lead can read. At `callboard@df89c64:src/delegate.ts:164` removal
deletes matching grants. The audit lists also look up names in instructions
and worknotes (`callboard@df89c64:src/standing.ts:182`). The delegation guide
now puts those lists before reuse of a name. The design page separates
docs feedback from closing a task and explains when typing starts in
**Your answer** (`callboard@df89c64:src/console.html:3271`).

Demo 5 and the advisor guide follow the same short briefing from writing
through reading. The developer can retrieve validation even when the
console shows a pointer (`callboard@df89c64:src/core/advisor.ts:266`).
The publication guide explains how the server selects judgment calls
at check request time (`callboard@df89c64:src/advisor.ts:2547`). The
Attention guide shows how two kinds of action count as one briefing
(`callboard@df89c64:src/core/digest.ts:99`). These are documentation
changes only, checked against the pinned implementation and its tests.

Reader trials exposed missing steps for retiring a note, reporting a
blocked check and saving validation before close. The guide now separates
the check’s writing deadline from posting. Posting selects a round by
creation time and looks for written text on each pass
(`callboard@df89c64:src/briefingpost.ts:49`, `callboard@df89c64:src/briefingpost.ts:122`).

Further trials prompted explicit keyboard steps for sending an answer and
a warning to save evidence before the next convergence. The latest round
changes before the advisor writes its briefing
(`callboard@df89c64:src/advisor.ts:439`). The publication guide also
explains how to act on findings without losing an edited body.

## Appendix: Skills Invoked

- technical-prose for the operator and advisor instructions
- sharable-artifact for the design page
- engineering-journal for this entry
- review-exchange for the response to the editor’s findings
