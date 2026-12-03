---
status: shipped
opened: 2026-12-03
updated: 2026-12-03
prs: [73]
---

# Deliver new initiatives by default, through a preference

## Goal

The developer, 2026-12-03: "let's turn delivery on by default for any new
initiatives added to callboard."

`initiative add` created every initiative in shadow, and the developer
turned delivery on for each with `callboard delivery on <initiative>`. On
2026-12-03 two new initiatives sat in shadow until the developer noticed,
and a docs task's writer and editor could not exchange rounds until
delivery was turned on. Callboard task `callboard.86`. Lifecycle mode:
single-PR.

## Scope

- A preference, `delivery.default` (`on` or `shadow`, default `on`), set
  globally or per client.
- `initiative add --delivery on|off`, which overrides it for one
  initiative.
- `initiative add` output that names the delivery chosen, why, and the
  command that changes it.
- Out of scope: initiatives that already exist (nothing migrates), and the
  advisor's and writer's initiatives, which Callboard has always created
  with delivery on.

## Design and Implementation

- `delivery.default` is in `PREF_KEYS` (`src/core/prefs.ts`), limited by
  `ONLY_ON` to the global and client layers: it is read once, when an
  initiative is added, so an initiative or repository layer would never
  apply. No briefing carries it.
- `deliveryDefault()` in `src/prefs.ts` resolves it for a client and says
  which layer it came from. `initiative add` in `src/cli.ts` takes
  `--delivery on|off` first, else that value, inserts the initiative with
  it, and logs a `delivery` event naming the value and its source
  ("delivery off for two when it was added (delivery.default, client
  acme)"). The event's detail differs from `delivery on|off`'s, so the
  migration that backfills old predictions' delivery
  (`backfillPredictionDelivery` in `src/db.ts`) does not read it; it only
  fills predictions recorded before the column existed.
- The output reads "initiative one added, delivery on (the default;
  callboard delivery off one keeps prompts for you to paste)", or, in
  shadow, "delivery off: Callboard predicts and you paste its prompts
  (delivery.default for client acme; callboard delivery on two turns
  delivery on)".
- The console's new-task form passes no `--delivery`, so its initiatives
  follow the preference.
- The end-to-end helper `basicInitiative` (`test/helpers.ts`) and the
  two-client setups in `test/e2e-lanes.test.ts` and
  `test/e2e-namespace.test.ts` add their initiatives with `--delivery
  off`: their tests turn delivery on at the step they mean to, as they did
  before. The first full run without this found the two lane tests that
  assume shadow (one checks that a refused `delivery on` left delivery
  off; one expects a derive held because its initiative is in shadow).
- Docs: the design note's delivery section and preferences list, the
  design page (`docs/design.html`: its delivery fact and its "Shadow mode
  and delivery" section, which review round 1 found still said every
  initiative starts in shadow), the help text for `initiative add` and
  `delivery`, the README, and demo 1
  (`docs/demo-m1.md`), which now adds `demo-a` with `--delivery off` so
  demo 2 still turns delivery on.

## Outcome

Shipped on branch `delivery-default`, which merges it, in PR #73. A new initiative
is delivered unless `delivery.default` says `shadow` for its client or
globally, or `initiative add --delivery off` says so for that one; existing
initiatives and Callboard's own are unchanged.

Review: round 1 found that `docs/design.html` still said every initiative
starts in shadow; fixed in `2ca5d0b`, and round 3 converged on that
commit.

Verification: a new test in `test/e2e-task-create.test.ts` adds
initiatives with no preference (delivered), a client's and a global
`shadow` (shadow, and only for that client), `--delivery on` and `off`
over either, refuses `--delivery shadow`, the preference on an initiative
layer, and the value `off`, and checks that changing the preference
leaves every initiative already added as it was. `npm run check` passed
on the first revision: typecheck, 515 unit and 179 end-to-end tests, no
failures.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
