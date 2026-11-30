---
status: shipped
opened: 2026-11-29
updated: 2026-11-29
prs: [18]
---

# Docs tasks, stage 1: the docs template and requested docs tasks

## Goal

Give documentation a task shape in Callboard. Design overviews, READMEs,
tutorials, and code comments drift, and no task owns fixing them; docs can
also describe several repositories, live outside them, and be wanted with
no code change behind them. The developer asked for this on 2026-11-29.
This is Callboard task `callboard.19`, stage 1 of two: a `docs` template
(Codex writes, Claude edits) and requested docs tasks. Stage 2, docs
tracks and change triggers, is a later task. Lifecycle mode: single-PR.

## Decision Criteria

From the task brief, written before the work (kept outside the
repository; summarized here). Good docs are correct, accessible, and
helpful (the developer, 2026-11-29); correctness is checked mechanically
where possible, and the developer's read is the final judgment on the
other two. Stage 1 is done when:

- a `docs` task launches Codex as author and Claude as editor, with the
  charter and skill lists in their briefings;
- it can track a repository other than its target;
- tests show that a comment-only change converges, a code change fails
  the text-only check until the developer accepts it, a missing `always`
  skill holds convergence, and a change to a tracked repository is
  flagged;
- the end-to-end tests use the fake harness, which reports skills both
  observed and declared, submits text-only and code changes, and
  modifies a tracked worktree;
- `npm run check` passes, and `docs/design-m1.md` and `docs/design.html`
  describe it.

## Scope

In: items 1 to 6 of the brief and its "What good docs are" section
(readers, the charter's accuracy and reader-trial rules, recording the
developer's read). Out: stage 2 (`docs track`, `[docs-drift]`, `docs
update`, `docs request`), which builds on the pins, the recorded
revisions, and the `docs` command namespace added here.

## Evidence

- Codex 0.172.0 records MCP tool calls in its rollout: an `event_msg`
  whose payload is `item_completed` with an item of type `McpToolCall`
  carrying `server`, `tool`, and `status` (checked against local rollouts
  under `~/.codex/sessions` on 2026-11-29: 158 such items, in files from
  August to November, the latest written by 0.172.0). So Codex's skill
  use is read as observed, and declaring is the fallback for skills used
  another way.
- Claude sessions launched by Callboard already run a `PostToolUse` hook
  for every tool (`buildLaunch` in `src/adapters/harness.ts`).

## Design and Implementation

- `Template` (`src/launch.ts`) gains optional `labels`, `charter`,
  `skills`, and `docs`; the built-in `docs` template sets them
  (`src/core/docs.ts`). A template without them behaves as before;
  `template set docs` keeps the built-in charter, labels, and skills.
- `task add` takes `--template`, `--track <repo>[@rev][:paths]`, and
  `--reader`; `plan` defaults to the task's template. The first plan pins
  each tracked repository; each session gets a detached worktree of it
  at the pin, listed in its briefing as read-only (`src/docs.ts`).
- Checks, cached in `docs_checks`: `[docs-scope]` at each submission;
  `[text-only]` by a comment lexer (`src/core/textonly.ts`), or by
  comparing `transpileModule` output when the target has `typescript`,
  run in a child process (`src/transpile.ts`); `[skills]` per round and
  submission from observed and declared invocations (`skill_uses`).
- Fixed in review round 1 (codex-reviewer), besides the acceptance
  identity below: the text-only check applies when the merge base or the
  commit has a source file, so deleting the last one cannot switch it
  off; the lexer keeps every character of a multiline string, so a
  whitespace change inside one is a code change; and each docs task's
  convergence is recorded (`docs_converged`) whether or not it tracks a
  repository, so `docs helped` works for one that tracks none.
- A failed text-only or skills check holds the editor's converged round
  (`waiting-on-yao`, `docs-check`); `callboard verdict <task>
  text-only|skills accept|return` decides it, and a return is a
  `docs-return` turn for the role that fixes it.
- At convergence, the pins are recorded with the round (`docs_checked`);
  `status` and `[converged]` show "Checked against ...", and the
  `[converged]` item asks the developer whether it helped the readers;
  `callboard docs helped` records the answer.

Choices made here that the brief left open or worded differently:

- No second hook for skills. The existing catch-all `PostToolUse` hook
  extracts the skill name; a separate hook matching
  `mcp__skills-mcp__.*|Skill` would fire twice for those tools.
- A skill counts for a round when the session that wrote the round
  invoked it before writing it, not only within that round, because a
  skill's instructions stay in the session's context.
- `return` is available only once the editor has converged; before that
  nobody waits on the check, so attention offers `accept` and says when
  `return` becomes available.
- An acceptance of code changes carries over to a later commit whose
  changes are exactly the same: a hash of each changed source file's
  code (its comment-stripped skeleton at the merge base and at the
  commit) and of the blobs of every other changed file. Comment edits and
  moved lines leave it equal. The first revision compared attention's
  shortened text (review round 1), and the second hashed only the hunks
  attention shows, which miss a comment opener on a line of its own that
  turns other code into comment (review round 3).
- With `typescript` available, the transpile comparison decides for
  TypeScript and JavaScript files, both ways. A change to a type alone
  therefore passes, as the brief's rule ("identical output passes")
  implies.
- The figure in `docs/design.html` departs from the `dataflow-diagram`
  skill's default of a generator that derives nodes from the program:
  the page's figures are hand-written inline SVG on its color tokens, so
  this one follows the page, and its caption names the files it was read
  from. It keeps the skill's encodings: rounded boxes run, square boxes
  hold data, a dotted line is a read-only dependency. Rendered with
  headless Chromium and read once by the author; the developer's read is
  still needed.
- The PR body of a docs task states what the docs were checked against.
  After rebasing onto #17, which gives every author's briefing the PR-body
  steps (`ask --kind pr-body`), a docs task's author briefing adds one
  line naming each tracked repository at its pin.

## Outcome

Shipped on branch `docs-template`, PR #18: the `docs` template (Codex author,
Claude editor), docs tasks with readers and tracked repositories, the
`[docs-scope]`, `[text-only]`, and `[skills]` checks with `callboard
verdict <task> text-only|skills accept|return`, the recorded "checked
against" revisions, and `callboard docs readers|show|helped`. Rebased onto
agent lanes (#16): `docs show` is a read scoped to the session's client,
and the other docs commands are the developer's.

Every stage-1 criterion above is met:

- `test/e2e-docs.test.ts` launches a docs task with the fake harness in
  both roles (the template itself names Codex and Claude; `plan` shows
  them), checks that the briefings carry the charter, the readers, the
  tracked worktree, and each role's skills, and that the task tracks a
  repository other than its target. A comment-only change converges, with
  one skill observed and one declared.
- The same file shows a code change held as `[text-only]` until accepted,
  a missing `always` skill holding the editor's convergence until sent
  back and fixed, and a changed tracked worktree raising `[docs-scope]`.
- `test/docs.test.ts` covers the lexer, the text-only check (with and
  without `typescript`), carried-over acceptances, templates, the
  briefing, and the hold.
- The codex-reviewer review converged at round 5, after two rounds of
  findings (round 1: four; round 3: one), all fixed.
- `npm run check` passed on the rebased branch.

Not verified: live Claude and Codex sessions recording skills (the
rollout format was checked against local Codex 0.172 rollouts; the
Claude hook path only with the fake harness).

## Derived Documents

- `docs/design-m1.md`, section "Docs tasks (decided with Yao)".
- `docs/design.html`, section "Docs tasks", with a dataflow figure.

## Deferred or Reopen Items

- Stage 2: docs tracks, `[docs-drift]`, `docs update`, and `docs
  request` (a separate task).
- The first docs task: this repository tracking itself (README,
  `docs/design-m1.md`, `docs/design.html`, comments in `src/`); a CLI and
  console tutorial is a good first request.

## Appendix: Skills Invoked

- `engineering-journal` — this entry and its index row.
- `technical-prose` — the design sections and this entry.
- `dataflow-diagram` — the figure in `docs/design.html`.
