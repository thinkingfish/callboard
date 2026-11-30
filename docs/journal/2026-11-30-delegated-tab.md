---
status: shipped
opened: 2026-11-30
updated: 2026-11-30
prs: [28]
---

# Delegated items get their own list, and attention keeps what needs you

## Goal

Give delegated items their own console tab and CLI listing, and leave
attention to what needs the developer. This is Callboard task
`callboard.36`, requested by the developer on 2026-11-29, after the first
delegation (`lead`) was set: "I think Delegated should be a separate tab."

The same task makes a `[round-changed]` item clearable. Before this
change nothing cleared it: attention listed the task's latest
`round-changed` event with no acknowledgement check (`src/view.ts`), so
the item stayed until the task closed.

Mode: single-PR. The entry opens and closes in the implementation PR.

## Decision Criteria

From the task brief, written before the work. The change ships when:

- with a `lead` delegation and four delegated items, attention shows the
  developer's items and one summary line;
- the delegated tab shows the four with their notes;
- a stale item moves back to attention;
- `callboard ack` clears a `[round-changed]` item, and a later change to
  the same round shows it again;
- `npm run check` passes.

## Scope

In: the console's `5 delegated` view, the attention view's summary pane,
`:take`, and the tab title's count and sign; `callboard delegated`,
`attention --delegated`, and `delegated take`; take-backs; the summary
line in `callboard attention`; `ack` of a `[round-changed]` item;
`docs/design-m1.md` and `docs/design.html`.

Out: what a delegation covers, and how stale is counted (both from #20);
notify-command, which already pushes a delegated item only once it is the
developer's again.

## Evidence

- `markDelegated` (`src/delegate.ts`) already marked each covered item
  with its delegate, kind, latest note, and staleness; `isYours` already
  decided which items count. The new list reads the same marks, so the
  attention list, the delegated list, and the console cannot disagree.
- The engine logs `round-changed` when a round's hash differs from the
  one Callboard recorded (`recordRounds` in `src/engine.ts`), once per
  change, so an event ID names one change.
- `callboard.20` (#25) numbered the views with `VIEWS` in
  `src/console.html`; `delegated` takes the next number, 5.

## Design and Implementation

**Attention.** `callboard attention` prints the developer's items and
idle turns, then one line: "4 delegated to lead: see callboard delegated"
(`delegatedSummary`). With more than one delegate it names each, and it
adds "(1 comes back to you within 3 min)" when an item is near going
stale. The console's attention view ends with one pane carrying the same
line, "…: see :5", which `Enter` or `a` opens.

**The delegated list.** `callboard delegated`, or `callboard attention
--delegated`, lists every item a delegate holds, grouped by delegate:
the item, the delegate's latest status and its age, the minutes until it
comes back to the developer, the command the delegate would run
(`delegateCommand`), and how to take it back. Both are reads; from a
launched session they run with the session's client, as `attention`
does. The console's `5 delegated` view shows one pane per item, grouped
the same way; the tab title counts the items and shows ⚠ while one is
near. `a` on an item shows the delegate's last three notes and the
command it would run.

**Near going stale.** Within `min(5, delegate-stale / 3)` minutes, at
least 1, of coming back. With the default 30 minutes, that is the last
5 minutes.

**Taking an item back.** `callboard delegated take <task>|<item>`, or
`:take` in the console, records a take-back per item key and delegate
(`take_backs`). `markDelegated` leaves such an item unmarked until the
delegate posts a note on the task after the take-back, so attention lists
it as the developer's, labeled "you took it back from lead". A task names
all its held items; the listing offers the item's key when a task has
more than one. Keying by item means a new item on the task, such as a
later convergence, is delegated as usual. It is never delegated
(`NEVER_DELEGATED`) and is logged as a `take-back` event. The console's
`take` action scopes an item key by the item's own task, or for a
Callboard session's temp files, by the finding's client.

**`[round-changed]`.** `pendingRoundChange` returns the task's latest
`round-changed` event unless `round_change_acks` holds it. `callboard
ack <task>` records that event, alone or with a convergence or report
the task also has. A later change is a new event, so it is listed again.
A delegate's `ack` never records one: reading a changed round is the
developer's. `ack --all` stays limited to convergences and reports. The
item's action says what to do: read the round with the observer's
`review-feedback --peek`, then `callboard ack <task>`. In the console,
`a` puts `:ack <task>` on the command line.

## Outcome

Shipped on branch `delegated-tab`, which merges it. Agent review
converged at round 1 on `067ac47` (codex-reviewer, no findings). The
reviewer ran the page tests (32 passed) and `git diff --check`; its own
full `npm run check` did not get the shared test slot, so its review
rests on the author's end-to-end results below, which it did not rerun.
The console was checked with the page tests' VM, not in a real browser.

The four behavioral criteria hold, each shown by
`test/e2e-delegated-tab.test.ts`: with a `lead` delegation and four
delegated items, attention lists the developer's question and one
summary line; `callboard delegated` lists the four with their notes; a
stale item returns to attention and leaves the list; `callboard ack`
clears a `[round-changed]` item, and a later change to the same round
lists it again.

The fifth criterion, a passing `npm run check`, was not met: no full run
passed on the reviewed revision (see below). One `e2e-docs.test.ts` test
failed in every run, and fails the same way on `main`. The developer
decided on 2026-11-30 (Q32) to submit for review with that failure
recorded rather than wait for a passing run. Nobody, author or reviewer,
has rerun the full suite on `067ac47` since.

Tests added:

- `test/e2e-delegated-tab.test.ts`: the brief's criteria (four items
  delegated to `lead` and a question; one summary line; the list with
  each note; a near item, then a stale one returning to attention);
  take-back and its refusal under `--as`; `[round-changed]` cleared by
  `ack` and listed again after a later change to the same round, made by
  appending to the round file.
- `test/e2e-console.test.ts`: the board's delegated fields, and `take`
  refused for another client's item by task and by key.
- `test/console-page.test.ts`: the summary pane, the delegated view's
  panes, tab title, `a`, `:take`, and `a` on a `[round-changed]` item.
- `test/e2e-lanes.test.ts`: `delegated` and `attention --delegated` are
  scoped reads; `delegated take` is the developer's.
- `test/e2e-delegation.test.ts` follows the new layout.

`npm run check` on the first revision (measured 2026-11-30, load average
about 23): typecheck clean, 196 unit tests passed, 92 of 95 end-to-end
tests passed. Of the three failures, one was this change's: `ack`'s
refusal text had gained a clause that `e2e-ack-close-all.test.ts`
matches, and the clause is reverted (`e2e-ack-close-all.test.ts` and the new
tests then passed in a rerun of those files). `e2e-solo.test.ts` passed when
rerun. `e2e-docs.test.ts` keeps failing one test under this load, with
handoffs left unsubmitted in the fake harness's input box; the same test
fails on `main` (`5f31fc3`) in a worktree of its own under the same load,
so it is not this change's.

## Derived Documents

- `docs/design-m1.md`: "Delegations" (attention, the delegated list,
  taking an item back, the console), `[round-changed]` under converged
  and finished tasks, the console's views and commands, and stored data.
- `docs/design.html`: Delegation, the news list, the console, the lanes
  table, and stored data.

## Deferred or Reopen Items

- None yet.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
