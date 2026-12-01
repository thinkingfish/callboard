---
status: shipped
opened: 2026-11-30
updated: 2026-12-01
prs: [47]
---

# Slice usage, cost, and skill invocations by any attributes, as a pivot

## Goal

Let the developer slice what Callboard's sessions used, their estimated
cost, and the skills they invoked by any combination of attributes, in
`callboard usage` and in the console's usage pane, instead of the fixed
two-level list `callboard.47` shipped (#44). This is Callboard task
`callboard.52`, asked for by the developer on 2026-11-30: "I'm less
interested in seeing a detailed line than doing multi-faceted
slice-and-dice. E.g. cost by agent [harness: Claude versus Codex], cost by
model, cost by input/output/cache, etc", and "I am mostly curious about
consistency of skill invocation." Lifecycle mode: single-PR.

The per-call records (`usage_calls`) already carried every attribute;
token class was only a column of percentages, and nothing tied a call or
a skill use to the prompt it answered.

## Decision Criteria

From the task brief, written before the work. The change ships when:

1. Every dimension (task, initiative, client, role, profile, harness,
   model, template, phase, subagent, day, week, token class, skill) can
   group rows, run across as the column, or filter.
2. `--rows` nests any number of dimensions with subtotals, `--cols` puts
   one across with a total column, `--by` stays as `--rows`; rows sort by
   the measure; `--top N` per level folds the rest into "other".
3. `--where D=V[,V…]` filters, beside `--since`, `--until`, and
   `--client` (lanes as every read).
4. `--measure cost|tokens|calls|coverage`, cost by default and labeled an
   estimate.
5. `callboard usage export --csv|--json` gives one row per call and token
   class with every attribute, and no message content.
6. The console's usage pane is a pivot: rows, column, filters, and measure
   chosen by keys and `:` commands with Tab completion; a cell drills
   down by adding its values as filters, a breadcrumb shows the slice,
   and Esc or `-` backs out the last filter.
7. Codex's skill calls (MCP tools of the skills server, in its rollout)
   are recorded as Claude's are; a turn is a unit, from the prompt that
   started it to its next signal or round, labeled with task, role,
   phase, and round; coverage is the share of turns in a slice that
   invoked a skill; `--list-missing <skill>` lists those that did not;
   cost by skill counts a turn's calls under each skill invoked in it,
   and says so.
8. Tests cover the brief's list; `npm run check` passes.

## Scope

In: `src/core/usage.ts` (turns, the pivot), `src/usage.ts` (turns from
the database, the report, its text, `--list-missing`, the export),
`src/cli.ts` (`usage`, `usage export`, help), `src/console.ts`
(`GET /api/usage`), `src/console.html` (the pivot pane, its keys,
`:usage`, completion, help), `src/agents.ts` and `src/core/docs.ts`
(Codex's skill calls), `src/docs.ts` (the shared parser), tests,
`docs/design-m1.md`, `docs/design.html`, and `AGENTS.md`.

Out: listing the missing turns in the console (the CLI has it; the
pane's coverage note names the command); declared skills (below).

## Evidence

- **Codex's MCP calls** (0.172.0 rollouts on this machine, checked by key
  names and the server and tool fields only): each call is an
  `event_msg` whose payload is `item_completed` with an `item` of type
  `McpToolCall`, carrying `id`, `server`, `tool`, `status`, `arguments`,
  and `result`. The skills server is named `skills`; its tools seen were
  skill names such as `review-exchange`, `technical-prose`,
  `review-guide`, `engineering-journal`, and `sweep-comments`. This is
  the shape `syncCodexSkills` (`src/docs.ts`) already parsed for a docs
  task's skills check; it was read only there, so a code task's Codex
  reviewer was never counted.
- **The skills server's other tools**: skills-mcp also serves
  `skill_catalog`, `skill_template_get`, and `vault_*` tools, which are
  not skills. Claude's hook already turned `mcp__skills-mcp__<tool>` into
  a skill use for any tool, so a `vault_search` counted as a skill.

## Design and Implementation

**One pivot over facts.** `pivot()` (`src/core/usage.ts`) turns each call
into one fact per token class it used, and groups facts recursively: at
each row level it partitions the facts by the dimension's values, keeps
the top N by the measure (when `--top` is set) and folds the rest into
"other", then recurses; the column dimension partitions each row's facts
again. A dimension can have several values for one fact (skill: each
skill of the call's turn), so a fact can sit in several sibling groups
but is added once to any one group, and "other" is the union of the
folded groups' facts, counted once. Calls are counted as distinct keys,
so a call that used three classes is one call in a row and one in each
class column. Days, weeks, phases, rounds, and classes keep their own
order; the rest sort by the measure, then tokens.

**Turns.** `turnSpans()` builds a participant's turns from its starts
(each launch, and each handoff sent to it, by kind: first-review,
findings, re-review, catch-up, answer, journal, pr-body, …) and labels
each with the first round, submission, or report inside it. The brief
says a turn ends at "its next signal or round"; a turn here runs until
the next prompt instead, so every call and skill use falls in exactly
one turn, and the signal labels it (`ended`). A participant does little
between its signal and its next prompt; with the span ending at the
signal, a late hook or a call after the signal would fall in no turn. The
turn's round is the round it wrote, else the one its prompt names; its
phase is the task's phase when it started. A turn with no call and no
skill is left out of coverage: a launch whose first prompt was a handoff
sent a moment later is two starts, and the first did nothing.

**Coverage.** Coverage counts turns rather than calls. Under the skill
dimension every turn sits in each skill's group, and the group's hits are
the turns that invoked that skill, so "authors invoked pr-guide in 2 of 3
follow-up turns" reads straight off a `rows=role,phase cols=skill` pivot.
A `skill=` filter with coverage names the skill rather than dropping the
turns that skipped it; above the skill level, and in the total column, a
turn counts when it invoked any of the skills shown. Coverage refuses
model, subagent, and class, which turns do not have. Only observed skill
uses count; a skill a round declares is a claim the docs check accepts,
not evidence of the invocation.

**Codex's skills.** `codexSkillCall()` (`src/core/docs.ts`) parses one
rollout line; the watcher calls it on each line it already reads for
token counts, and `syncCodexSkills` uses the same parser. Both Claude's
and Codex's MCP calls count only a skills server's kebab-case tools
(`skillOfMcp`), so catalog and vault tools are no longer skill uses.
`USAGE_VERSION` is 3, so rollouts are read again from the start, and the
backfill cursor is kept per version, so launches older than a week are
read once more; both are idempotent (calls upsert, skill uses are keyed
by the call's ID).

**Console.** The pane keeps its place among the agents view's panes;
Enter zooms into it alone. There j and k move the cursor's row, h and l
its column (the columns, then the total), Enter drills into the cell (its
row's and column's values become one filter step), and Esc or `-` pops
the last step, then leaves the zoom. `m` cycles the measure; `r`, `c`, and
`f` open `:usage` to change rows, the column, or filters. `:usage
D=V[,V…]` adds a step; a word with no `=` continues the value before it,
so `phase=review 1` works on the space-split command line; Tab completes
settings, dimensions, and the values in the current slice, which
`/api/usage` returns with the report. A click on a cell drills into it.

## Outcome

Shipped on branch `usage-pivot`, which merges this entry. Review
converged at round 3 (codex-reviewer, commit cfbd83a) after four findings
in round 1, all fixed (below). Every decision criterion is met; listing
the skipped turns stays in the CLI (Deferred). Verification: `npm run
check` at 341b89f passed in full; at cfbd83a it passed except the
e2e-say midnight match (below), which then passed alone, and the
reviewer's targeted runs passed. The tests cover pivots with token
class across, nested rows with subtotals, filters on several dimensions, each measure, `--top` folding
(counted once in "other"), cost by skill counted under each skill and
once in the total, turns built from launches, handoffs, rounds, and
submissions, Codex's MCP skill calls (not the server's other tools, not a
failed call, not twice on a reread), coverage by role and phase,
`--list-missing`, the export's columns and its CSV, the console pane's
cursor, drill-down, and back-out, Tab completion, the API's errors, and
lanes (an agent's `usage`, `usage export`, and `--list-missing` show only
its own client).

Run against this machine's database (`--since 2d`), the report and the
export each took under a second. Its Codex reviewers showed 0% coverage
because the running watcher predates this change and has not read their
rollouts' MCP calls; a watcher with `USAGE_VERSION` 3 reads them again.

Review round 1 (codex-reviewer, on 341b89f) found four gaps, all fixed:

- A handoff's turn started at `COALESCE(sent_at, sending_at)`. A delivery
  that Callboard recovered after stopping mid-send is stamped `sent_at`
  at recovery, so the session's work between the send and the recovery
  fell in the turn before. Turns now start at `sending_at`, as the
  engine's own delivered event does. The fixture's findings handoff is now
  sent at 10:39 and recovered at 10:52, with a reply at 10:50.
- A participant with no call in range was skipped before its skill uses
  were read, so a turn whose skill the hook recorded but whose transcript
  was not yet read was left out, against the pivot's own rule (only a turn
  with neither calls nor skills is left out).
- A console drill into a cell under an "other" row, or in an "other"
  column, dropped the fold and widened the slice: under a folded task,
  `model=x` alone also covers the top task. Such a drill is now refused,
  with the hint to show every value (`:usage top=none`).
- `usage export --turns` let `model`, `subagent`, and `class` filters pass
  every turn; turns have none of them, so such a filter is now refused.

The agent lane gate puts `--client <own>` before a command's arguments,
so `usage export` takes `export` from the positionals, not the first
argument; the first revision did, and failed for an agent.

`test/e2e-agents.test.ts` matched the `[stopped]` item's time with `\S+`;
the test moves the clock 32 minutes on, so from 23:28 local the time
carries its date and the match failed. It now accepts the date, as does
the same match in `test/e2e-say.test.ts`, which failed the same way at
23:57.

## Derived Documents

`docs/design-m1.md` (Usage and estimated cost: the pivot, turns, and
skills), `docs/design.html` (the agents view), and `AGENTS.md` (Layout).

## Deferred or Reopen Items

- Listing the turns that skipped a skill in the console itself.

## Appendix: Skills Invoked

- `engineering-journal` — this entry, opened and closed.
- `review-exchange` — answering review round 1.
