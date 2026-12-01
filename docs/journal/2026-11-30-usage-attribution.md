---
status: shipped
opened: 2026-11-30
updated: 2026-11-30
prs: [44]
---

# Show what sessions use and roughly cost, by task, role, model, and phase

## Goal

Show the developer where the spend goes: what Callboard's sessions use and
roughly cost, broken down by task, initiative, client, role, agent,
profile, harness, model, template, and phase, per day or week. This is
Callboard task `callboard.47`, idea I6, decided by the developer on
2026-11-30 after reading [brayniac/ccost](https://github.com/brayniac/ccost)
(Apache-2.0), a Rust tool that estimates Claude Code spend from local
transcripts: "build it when its turn comes". Lifecycle mode: single-PR.

The agents view kept one number per launch, `total`: input, cache reads,
cache writes, and output added together. Cache reads are most of those
tokens but cost a tenth or less of fresh input, so the total overstates
long-context sessions and cannot be compared with a quota or a bill.
Subagents' transcripts were never read, and the model was kept per
session, so use could not be split by model.

## Decision Criteria

From the task brief, written before the work. The change ships when:

1. Each response's tokens are kept by class (Claude: input, cache read,
   cache write 5-minute and 1-hour, output; Codex: input, cached input,
   output, reasoning) with the response's model, and the per-launch total
   still feeds the context and quota panes.
2. A Claude response written to several lines or files counts once: by
   `message.id` (else `requestId`), the largest value of each count, in the
   file with its earliest line (a main session's on a tie).
3. Subagents' transcripts are read and attributed to the launch, with their
   `agentType` and `description`.
4. Cost comes from an editable price table, shipped with dated list
   prices; it is labeled an estimate wherever it shows, with tokens beside
   it, and a model with no price shows tokens and "no price".
5. Use splits by phase: implementation, each review round, follow-up.
6. `callboard usage` takes `--by` (twice for two levels), `--per`,
   `--since`/`--until`, `--client` (lanes as every read), and `--json`.
7. The agents tab has a usage pane with the same breakdowns.
8. The watcher stores what it reads incrementally, so a report reads no
   transcript.
9. Tests cover dedup across files with partial output counts, subagent
   attribution, Codex classes, the phase split against recorded rounds,
   pricing and "no price", lanes, and the CLI and console output, from
   fixture transcripts. `npm run check` passes.

## Scope

In: `src/core/usage.ts` and `src/usage.ts` (new), `src/agents.ts` (the
reading), `src/db.ts` (`usage_calls`, `usage_subagents`), `src/cli.ts`
(`usage`, `config set|unset price`, `config show`), `src/console.ts`
(`GET /api/usage`), `src/console.html` (the usage pane and `:usage`),
tests, `docs/design-m1.md`, `docs/design.html`, and `AGENTS.md`.

Out: billing data from a provider (Callboard calls no provider API);
long-context price tiers (below); Codex's subagents (below).

## Evidence

- **Claude Code's subagent layout** (2.1.332 and 2.1.333 on this machine,
  checked by key names only): a subagent's transcript is
  `<transcript dir>/<session id>/subagents/agent-<id>.jsonl`, beside
  `agent-<id>.meta.json`, whose keys include `agentType` and
  `description`. Its assistant lines carry `isSidechain: true`,
  `agentId`, and the session's `sessionId`. The layout matches ccost's
  README. In the session checked, no subagent message ID also appeared in
  the main transcript; ccost's dedup across files covers older layouts,
  where sidechain lines were in the main transcript.
- **Claude Code's cache write split**: `message.usage.cache_creation`
  carries `ephemeral_5m_input_tokens` and `ephemeral_1h_input_tokens`
  (observed in 2.1.332 transcripts); the main session's writes were 1-hour,
  a Haiku subagent's 5-minute. One response written as several lines
  repeats `message.id`, and the repeats observed carried the same
  `output_tokens` (`[410, 410, 410]`, `[93, 93]`); the brief's partial
  counts are covered by keeping the largest.
- **Codex's classes** (0.172.0 rollouts): `total_token_usage` has
  `input_tokens`, `cached_input_tokens`, `cache_write_input_tokens`,
  `output_tokens`, `reasoning_output_tokens`, and `total_tokens`, with
  `total_tokens = input_tokens + output_tokens` in every rollout checked
  (for example 2491137 + 6417 = 2497554, reasoning 364), so cached input is
  part of input and reasoning part of output.
- **Codex's subagents**: its auto-review runs as separate rollouts
  (`thread_source: guardian_review`, with `parent_thread_id`), on model
  `codex-auto-review`. None of the five checked carried a `token_count`
  with counts, so there is nothing to count.
- **Prices**, per million tokens, as of 2026-11-30. Claude: from Claude
  Code's bundled `claude-api` skill (2.1.333, its model table cached
  2026-11-03, and its prompt-caching and models notes): Opus 5.5 $4 / $20,
  cache read $0.20; Sonnet 5.5 $2 / $10, $0.10; Haiku 5.5 $0.10 / $0.50
  (prompts up to 100k); Fable 5.2 $8 / $40, $0.20, 5-minute write $10,
  1-hour $16; Fable 5.1 $10 / $50, $0.25. Cache writes are 1.25× input for
  5 minutes and 2× for an hour; Haiku 5.5's cache read is taken at the
  general 0.1×, which the notes do not state for it (unverified). OpenAI:
  GPT-6 Astra from its model page on developers.openai.com: $10 input, $1
  cached, $12.50 cache writes, $50 output; the page does not say how
  reasoning is billed, and it is taken at the output price.

## Design and Implementation

**Calls, kept as they are read.** `collectUsage` already read what each
launch appended to its transcript or rollout. It now also hands each
response to `usage_calls`, keyed by the response's own ID, in the same
transaction as the offset. An upsert keeps the largest value of each
count and moves the response to the earlier line's file and launch, so a
response seen twice, in any order, counts once. Rows from the earlier
version (no `v` in their state) are read again from the start; launches
older than the eight-day window are read once, five per pass, behind a
cursor in `settings`. `callboard usage` and the console read only the
table. The agents view's "tokens used" and the quota panes' shares are
added up from the same table (`launchUsage`); `session_usage` keeps only
the latest reading (model, effort, context, Codex's limits). In the first
revision each file still kept its own total, so a response in both a
session's transcript and its subagent's counted twice there while the
report counted it once (review round 1: 75,443 against 75,293 tokens on
the test fixture).

**Classes.** `claudeTokens` and `codexTokens` (`src/core/usage.ts`) split
usage into six disjoint classes, so their sum is every token used. Codex's
calls are deltas of its cumulative count, each at the model of the latest
`turn_context`, and each is keyed by its place among the rollout's counts
with new tokens. The first revision keyed it by the cumulative total, so a
resumed thread whose count started again and reached a total seen before
merged into the earlier call (review round 1: counts 100, 200, 100 gave
200 tokens, not 300). A count whose classes do not add up to its new
total (one naming only `total_tokens`) is counted as input. A sidechain line in a session's own transcript counts as a
subagent's, with the subagent's 5-minute default, so the older layout and
the newer one agree on its classes.

**Subagents.** `sessionFiles` adds each transcript's `subagents/agent-*.jsonl`
under the profile. A subagent file has its own `session_usage` row, and
its meta is read until it names a type. Its tokens now also count in the
session's "tokens used" and the quota panes' share, which they were
missing.

**Prices.** `DEFAULT_PRICES`, dated `PRICES_AS_OF`, with the developer's
entries from `callboard config set price` stored in `settings` on top; an
entry replaces the model's whole built-in one. A model's entry also covers
its IDs followed by a date or version (`-<digit>`), a context size (`[`),
or a provider version (`@`), so `gpt-6-astra-mini` does not take
`gpt-6-astra`'s price. A class with no price is counted apart and shown
as "no price"; a row with no priced tokens has no share ("—").

**Phases.** `phaseTimeline` from the task's submissions and reviewer
rounds (each round at its written time, else when Callboard saw it):
implementation until the first submission; each submission starts review
round k until the review converges; follow-up from the first converged
round after the last with findings. A catch-up submission after
convergence stays in the follow-up, and findings after a convergence move
the follow-up's start to the next convergence. Phases are computed at
report time, so a later round re-labels earlier calls.

**Output.** `callboard usage` prints a nested table (a group's subtotal,
then its subgroups) with share, estimated cost (`~$0.15`), calls, tokens,
and each class's share of the cost, under a line saying costs are
estimates from list prices. `--json` gives the same rows with tokens and
cost by class. The console's usage pane reads `GET /api/usage` when its
choice changes and at most every 30 s; `:usage by=D[,D] since=… per=…`
chooses. A `--client` console and an agent's `callboard usage` see only
their client's calls (`usage` is in the read lane).

**Credit.** The approach follows ccost: the transcript fields it reads,
the subagent layout, dedup by message ID across files with the largest
counts, and the 1-hour/5-minute default. Callboard reimplements it in
TypeScript with no dependency, and attributes by launch rather than by
working directory, from what Callboard recorded about each launch.

## Outcome

Shipped on branch `usage-attribution`, which merges this entry. Review
converged at round 3 (codex-reviewer, commit 3630cf2) after two findings in
round 1, both fixed: Codex calls keyed by cumulative total merged after a
reset, and the agents view and quota panes double-counted a response found
in two files (see Design and Implementation).

Against the criteria:

1. Classes per response, with its model: met. `claudeTokens` and
   `codexTokens` in `src/core/usage.ts`; the per-launch total for the
   agents view and the quota panes now comes from the same calls
   (`launchUsage`).
2. Counted once: met. `usage_calls` keyed by message ID (else request ID)
   with the largest of each count, in the file with the earliest line;
   `test/usage.test.ts` covers partial output across lines and files and
   the tie.
3. Subagents: met for Claude Code, with `agentType` and `description` in
   `usage_subagents`. Codex's auto-review subagents write no token counts
   and are not counted.
4. Cost: met. Dated list prices built in, `config set|unset price`, "no
   price" for a model or class without one, and every cost labeled an
   estimate beside its tokens.
5. Phases: met. `phaseTimeline`, tested against recorded submissions and
   rounds, including a catch-up and findings after a convergence.
6. `callboard usage`: met, with all the flags; it is in the read lane, and
   `test/e2e-lanes.test.ts` checks that an agent sees only its client.
7. Agents tab: met. The usage pane and `:usage`, through `GET /api/usage`,
   in `test/console-page.test.ts` and `test/e2e-console.test.ts`.
8. Incremental store: met. The watcher writes calls as it reads appended
   bytes; the report and the console read only tables.
9. Tests and check: met. `npm run check` at 3630cf2 passed (322 unit, 118
   end-to-end). In the first revision's full run, `e2e-agents` failed once
   on its existing background-work assertion under load, and passed alone
   twice; the next full run passed.

No cost or performance figure was a criterion; none was measured.

## Derived Documents

- `docs/design-m1.md`: "Usage and estimated cost" under Agents, and the
  stored data.
- `docs/design.html`: the agents view's usage pane.
- `AGENTS.md`: layout notes for `src/usage.ts` and `src/core/usage.ts`.

## Deferred or Reopen Items

- Long-context price tiers: Claude Haiku 5.5 bills prompts over 100k
  tokens at $0.50 / $2.50 and GPT-6 Astra over 272k at higher rates. The
  table has one price per class, so such calls are underestimated. Reopen
  if Haiku subagents with long prompts become a large share.
- A subagent's description is stored but shown nowhere yet; a per-run view
  of subagents could use it.
- Codex's auto-review subagents carry no token counts; reopen if a later
  Codex writes them.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
- `claude-api` — the published Claude prices and cache multipliers.
