---
status: open
opened: 2026-12-23
updated: 2026-12-23
---

# Explain how to resolve a missing model price

Task `callboard.185` on `model-price-guidance` uses the single-PR lifecycle.

## Goal and scope

Help operators check rates across upgrades and help developers decide
whether to dismiss a reminder. The [price refresh](2026-12-23-model-price-gaps.md)
introduced the reminder. The guide’s “leave it unpriced for good” could
discourage someone from pricing a dismissed model later.

## Evidence and design

At callboard@a17e10a, `src/core/usage.ts:162` matches variants by prefix,
while `src/usage.ts:95` dismisses an exact ID. The same two fictional dates
in [Attention](../guide/attention.md) and [Usage](../guide/usage.md#check-the-model-price)
show why one rate can cover two reminders while one dismissal cannot.
The procedure also checks the report because `src/core/usage.ts:189` counts
unpriced classes even when the model matches. The seven-day example can
miss older calls that raised a reminder. Verification therefore groups all
recorded calls by model and token class (callboard@a17e10a:src/usage.ts:197).

## Outcome

The guide changes await review. No pricing behavior changes.

## Appendix: Skills Invoked

- `technical-prose` — separate the estimate example from the pricing procedure.
- `engineering-journal` — record the evidence and the scope of the correction.
- `review-exchange` — check the editor’s findings against the pricing and reporting code.
