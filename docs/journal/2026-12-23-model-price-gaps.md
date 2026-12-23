---
status: shipped
opened: 2026-12-23
updated: 2026-12-23
prs: [161]
beta_skills: [pr-guide]
---

# Refresh the built-in model prices and flag a model with none

Callboard task `callboard.184`, branch `price-table-refresh`. Intent-first
lifecycle: this entry opens with the plan, which is reviewed before any
code is written, and closes in the revision that merges.

## Goal

Sessions moved to gpt-6.2-astra, gpt-6.3-astra, and claude-opus-5-6 while
the built-in price table (`DEFAULT_PRICES`, `src/core/usage.ts`) stopped at
gpt-6-astra and the Claude 5.5 models. For weeks `callboard usage` showed
about 1.2 billion tokens (from the brief) with no cost, and nobody noticed.
The table gets the current list prices, and the developer is told the first
time sessions use a model that has no price.

## Decision Criteria

Each one is a test that fails before the change, except where noted:

1. gpt-6.3-astra, gpt-6.2-astra, gpt-6.2-sol, claude-opus-5-6, and
   claude-sonnet-5-6 each resolve through `priceFor` to an entry of their
   own, with the figures below. Three guards, which already hold:
   gpt-6.2-astra does not resolve to gpt-6-astra, and in a table that has
   only one of gpt-6.2-sol and gpt-6.2-astra, the other has no price.
2. Usage read for a model with no price raises one attention item, which
   names the model, the profile, the command that adds a price, and the
   provider's pricing page.
3. More calls, a second session, and a second profile on the same model
   raise no second item, and its key does not change, so nothing is pushed
   again.
4. `config set price` clears the item. So does a built-in entry.
5. A dismissed model stays quiet, whatever sessions use it later.
6. A workspace's view does not list a model that only another workspace's
   sessions used, and does not name another workspace's profile.
7. Models whose calls were recorded before the upgrade raise the item too.

## Scope

In scope: the five entries (the lead added gpt-6.2-sol, which sessions
already use, to the brief's four), `PRICES_AS_OF`, the comment above the table,
the attention item, its dismissal, and the docs that describe prices.

Out of scope, from the brief: downloading prices, long-context and 12-hour
cache-write rates, billing-period reports. Also out: an item for a model
that has an entry which leaves out a class its calls use. `priceFor`
matches it, and `callboard usage` already counts those tokens as unpriced.

## Evidence

Prices, US dollars per million tokens, standard tier, short context, read
on 2026-12-23 from <https://developers.openai.com/api/docs/pricing> and
<https://platform.claude.com/docs/en/about-claude/pricing>:

| Model | input | cache read | cache write | 1-hour cache write | output |
|---|---|---|---|---|---|
| gpt-6.3-astra | 8 | 0.40 | 10 (30-minute) | not listed | 40 |
| gpt-6.2-astra | 8 | 0.40 | 10 (30-minute) | not listed | 40 |
| gpt-6.2-sol | 2 | 0.10 | 2.50 (30-minute) | not listed | 10 |
| claude-opus-5-6 | 4 | 0.20 | 5 | 8 | 20 |
| claude-sonnet-5-6 | 2 | 0.10 | 2.50 | 4 | 10 |

- Both pages match the brief's table and the lead's figures for
  gpt-6.2-sol; nothing changed.
- The six existing entries match the pages too, so `PRICES_AS_OF` can move
  to 2026-12-23 for the whole table. gpt-6-astra's cache write is $12.50,
  the page's 30-minute write.
- OpenAI also lists a 12-hour write ($20 for gpt-6.3-astra and
  gpt-6.2-astra, $5 for gpt-6.2-sol) and higher
  rates for a request over 272,000 input tokens. Its page does not say how
  reasoning tokens are billed.
- `readOne` (`src/agents.ts:461`) is the only writer of `usage_calls`. It
  runs in the watcher's `collectUsage` and in the session-log sweep.
- A line that names no model is recorded as `unknown` (`src/agents.ts:170`
  and `:249`).

## Design and Implementation

### 1. The attention item: `[price]`, under "Something looks wrong"

The setup items there are `[profile]` (a workspace binding to fix) and
`[writer-repo]` (a tracked repository to fix), both in `WRONG`
(`src/core/attention.ts`). `[price]` joins them, named after the thing to
set, as `[profile]` is. Its key is `price:<model>`. For example:

```
- [price] Model prices · -
   gpt-6.4-astra has no price, so callboard usage shows its tokens with no
   cost. It was seen in workspace acme on profile ~/.codex-acme. OpenAI
   publishes its prices at https://developers.openai.com/api/docs/pricing
   → callboard config set price gpt-6.4-astra input=… output=… (dollars per
   million tokens; also cache-read=…, cache-write=…, cache-write-1h=…,
   reasoning=…); or leave
   it with no price: callboard price dismiss gpt-6.4-astra
```

The harness of the session decides the page: Codex names OpenAI's, Claude
names Anthropic's. The `fake` harness has no publisher and raises nothing,
and agy's usage is not read. `unknown` raises nothing, since it is not a
model ID a price could be set for.

### 2. Where the check runs

- **Recording.** `readOne` adds each batch's distinct models to a new table
  in the transaction that keeps the calls:
  `usage_models (client, model, profile, harness, seen_at, PRIMARY KEY (client, model))`,
  with `INSERT OR IGNORE`. The row keeps the first profile read for the
  model, and the item says the model was seen on it, not that it was the
  first to use it: sessions are not read in the order they ran (review
  round 1, finding 1). It records every model, priced or not, so the reader makes no price
  decision, and a price the developer later unsets shows as a gap again. It
  records only harnesses with a pricing page, so a fake session cannot take
  a model's one row from a real one (review round 3, finding 1).
- **Deciding.** `priceItems(db, client)` in `src/usage.ts`, called from
  `attention()`, lists the recorded models that `priceFor(prices(db), …)`
  does not match and that are not dismissed. The item is derived on each
  read, so a price from either source clears it with nothing to reconcile.
  It reads this small table, never `usage_calls`, because attention runs on
  every pass.
- **Upgrade.** `collectUsage` fills the table once from `usage_calls`,
  behind a settings flag, as its existing backfill does. Without this, a
  model whose sessions have ended stays an unflagged gap. The cost is that an
  upgrade can raise several items at once, one per old unpriced model.

### 3. One item per model

- The primary key holds one row per workspace and model, whatever the
  number of calls, sessions, or profiles.
- In a workspace's view, only its own rows count, so it sees neither the
  models nor the profiles of another workspace.
- In the developer's unscoped view, which pushes also read, the rows of
  one model become one item naming each workspace with its profile.
  The key is the same, so a second workspace pushes nothing new.
- Model IDs are compared as recorded: two dated IDs of one unpriced model
  are two items until a price for the undated ID covers both.

### 4. Dismissing

`callboard price dismiss <model>` follows `private-name dismiss` and
`digest skip`: the developer's own command, in the `developer` lane, listed
in `NEVER_DELEGATED`, logged as an event. It writes the model to
`price_dismissals (model PRIMARY KEY, at)`. It covers every workspace, as a
price does. It refuses a model with no item, so a typo is reported. A
dismissal outlives a price: once dismissed, a model stays quiet even if its
price is set and later unset.

### 5. The price table

The five entries go in, `PRICES_AS_OF` becomes 2026-12-23, and the comment
gains the unmodeled 12-hour write, the 272K threshold, and the assumption
that reasoning bills as output. There is no fallback to a related model.

### 6. Docs

`docs/design-m1.md` (*Cost*), `docs/guide/usage.md`, the help text, and
`docs/guide/attention.md` for the new item. The guide does not quote the
table's date today; the tests in `test/usage.test.ts` do.

### 7. Tests, written first

- `test/usage.test.ts`: criteria 1 to 7, with transcripts read by
  `collectUsage`.
- `test/attention-sections.test.ts`: `[price]` is placed.
- `test/cli-price.test.ts`: `price dismiss`, its refusals, and `config set price`
  clearing the item in `callboard attention`.

The schema change needs the full check.

## Outcome

Shipped in PR #161, which merges the branch `price-table-refresh`. The
built-in table has the five new models at their 2026-12-23 list prices, and
a model that sessions use and no price covers raises one `[price]` item.

- **Review.** `codex-reviewer` converged in round 5 on 13ace97. It raised one
  finding on the plan (the item credited a profile with the first use) and
  two on the implementation (a fake session could hide a real one on the
  same model; the guide implied that dismissing an item completes the
  estimate). All three are fixed.
- **Check (measured).** `npm run check` passed on a clean tree of 13ace97 in
  8m 58s, recorded by `callboard check`.
- **Criteria.** Tests in `test/usage.test.ts` and `test/cli-price.test.ts`
  cover all seven, with two limits. For 4, a model with a built-in entry is
  shown to raise nothing; an entry added by a later version is not
  simulated. For 5, a dismissed model is shown to stay quiet through another
  pass and a price set and unset, but not through a later session.
- **Failing first.** Before the change, `priceFor` gave no entry for
  gpt-6.3-astra, `attention` listed no `[price]` item (`[]` where
  `price:gpt-6-astra-mini` was due), and the section, delegation, and
  command were not there.
- **Not checked.** The item in the web console, in a browser.

The checks for this change also failed twice, under load, on
`test/cli-db-lock.test.ts`, which this change does not touch. The cause was
the test's lock holder (`test/lock-holder.ts`): nothing referred to its
database connection once it said "ready", so a garbage collection closed the
connection and let the lock go. Forcing a collection in a scratch copy
released the lock every time the connection was unreferenced and never when
it was referenced. The holder now keeps a reference. Eight copies of the file
at a time failed 2 of 24 runs before the fix and 0 of 48 after.

## Deferred or Reopen Items

- Long-context rates and OpenAI's 12-hour cache write are not modeled.
  Reopen if sessions often send requests over 272,000 input tokens, or use
  the 12-hour write.
- Reasoning tokens are assumed to bill as output. Reopen if OpenAI's page
  says otherwise.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: its rule to name the gaps that affect the claims kept
  "nobody has looked at the item in the web console" in the PR body, beside
  the passing checks.

## Appendix: Skills Invoked

The effort ran in two sessions; the first one's list may be incomplete.

- `engineering-journal`: this entry.
- `review-exchange`: the rounds with the reviewer.
- `superpowers:receiving-code-review`: checking round 1's finding.
- `pr-guide` (beta): the PR body.
