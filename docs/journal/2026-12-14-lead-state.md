---
status: shipped
opened: 2026-12-14
updated: 2026-12-14
prs: [130]
beta_skills: [pr-guide]
---

# Keep the lead's standing instructions and handoff in Callboard

Callboard task `callboard.152`, on the branch `lead-state`. Intent-first:
this entry opens with the plan, which is reviewed before any code, and
closes in the PR that lands the work.

## Goal

The lead agent works by state that lives outside Callboard: standing
instructions in its harness's private memory, and a handoff file it writes
by hand. Move both into Callboard, so the developer can see and revoke
each instruction, any harness can read them, and a fresh session resumes
from one command's output. Give the lead a way to ask the developer a
question that names no task, so the question reaches attention instead of
staying in the lead's own conversation.

This is the first stage of shipping the lead as a session Callboard
manages, like the writer. Wake events, the lifecycle, and onboarding are
later tasks. Delegation kinds made from frequent grants are I175's.

## Decision Criteria

Written before the work, from the brief:

1. A delegate records a standing instruction with `--because` quoting the
   developer; the developer adds, changes, and ends any; every change is
   in a log with who made it and why.
2. A delegate records a use of an instruction against a task; the CLI and
   the console show each instruction's count and last use.
3. `callboard delegate handoff --as <agent>` prints, from the database
   alone (refuted in review, round 4: a task's stage comes from its review
   thread, so the handoff reads Callboard's records, the database and those
   threads; still no harness's files), everything a fresh session needs: its delegations, standing
   instructions, working notes, the items it holds, its open questions and
   the answers since its last handoff, and the tasks it follows.
4. `callboard ask --as <agent>` without `--task` raises a question that
   appears in attention, is answered with `callboard answer`, and is listed
   in the handoff.
5. Nothing of one workspace appears in another workspace's views: lists,
   the handoff, attention, and the console. A test shows each.
6. Nothing depends on one harness: every piece is a CLI command over
   database state.

## Scope

In: the schema, the commands, the handoff render, the task-less question,
the console's delegated view, `docs/design-m1.md`, and `AGENTS.md`'s
layout. Out: waking the lead, a lead lifecycle or session, onboarding, and
new delegation kinds.

## Plan

### Who is a delegate

A delegate is an agent name that holds at least one delegation in a
workspace (`delegations.client`). Everything below is per workspace and
per delegate: the pair (workspace, agent). An agent with delegations in two
workspaces has two separate sets, and names the workspace with
`--workspace` when it holds delegations in more than one; with one, the
workspace is inferred.

The lead today runs in the developer's shell and names itself with `--as`,
which `delegateGate` in `src/cli.ts` handles. A session Callboard launched
whose agent name holds a delegation (`agentDelegateGate`) gets the same
commands, within its own workspace, so the managed lead of a later task
needs no new gate.

These commands are not delegation kinds. `checkDelegated` only allows
developer actions under a kind; the new commands are the delegate's own
record. So both gates send them to a new check, `delegateSelf(db, argv,
agent, client?)`, before `checkDelegated`. It confirms the agent holds a
delegation in the workspace, resolves the workspace, and sets a
module-level `self: { agent, client } | null` that the command reads, the
way `acting` is read today. This keeps `Acting.kind` a real kind and
`byWhom` truthful.

The commands `delegateSelf` serves (`SELF_COMMANDS`): every `instruction`
sub, every `worknote` sub, `delegate handoff`, and `ask` without
`--task`. All are in the developer lane, list included, so no caller
reaches them through the read lane's `workspaceScope`, which would ignore
`--as` and serve any launched session its workspace. The callers, and what
each gets:

- **The developer's shell, no `--as`**: the developer. `delegateGate`
  returns before `delegateSelf`; `self` stays null and the command sees
  every workspace, or those named.
- **The developer's shell, `--as A`**: `delegateGate` strips `--as` and
  calls `delegateSelf`, which refuses unless A holds a delegation in the
  workspace (inferred, or named with `--workspace`; a workspace where A
  holds none is refused in the words used for one that does not exist).
  `self` is set, and the command reads only that workspace.
- **A launched session whose agent holds a delegation**:
  `agentDelegateGate` calls `delegateSelf` with the session's workspace;
  `--workspace` naming another is refused.
- **A launched session whose agent holds none**: the developer lane's
  plain refusal, as today: raise it with `callboard ask`.

`DELEGATE_ONLY` becomes a list of command words, not of first words:
`note`, `say`, `typing`, `worknote add`, `worknote change`, and `worknote
done`. So the developer's `worknote list --agent A` and `delegate handoff
A` run, and the developer's `worknote add` is told it is the delegate's.

### Schema

New tables in `src/db.ts` (`SCHEMA`; each `CREATE TABLE IF NOT EXISTS`):

```sql
-- A standing instruction the developer gave a delegate, beyond the
-- delegation kinds. Only the developer, or the delegate quoting the
-- developer, changes it; each change is in standing_log.
CREATE TABLE IF NOT EXISTS standing (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client      TEXT NOT NULL REFERENCES clients(name),
  agent       TEXT NOT NULL,
  kind        TEXT NOT NULL,         -- grant | rule | preference | setup
  topic       TEXT NOT NULL,         -- one line, at most 60 characters
  text        TEXT NOT NULL,         -- at most 600 characters
  source      TEXT NOT NULL,         -- the developer's words it came from
  source_on   TEXT NOT NULL,         -- the date they said them, YYYY-MM-DD
  ends_at     TEXT,                  -- an expiry (ISO time), or NULL
  tasks_json  TEXT NOT NULL DEFAULT '[]', -- "these tasks only": the task IDs, or []
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  ended_at    TEXT,                  -- revoked or retired by hand
  ended_by    TEXT                   -- developer | the agent
);

CREATE TABLE IF NOT EXISTS standing_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client      TEXT NOT NULL,
  standing_id INTEGER NOT NULL REFERENCES standing(id),
  action      TEXT NOT NULL,         -- add | change | end
  by          TEXT NOT NULL,         -- developer | the agent's name
  because     TEXT NOT NULL,         -- why: the developer's words, quoted by the delegate
  before      TEXT,
  after       TEXT,
  at          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS standing_uses (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  standing_id INTEGER NOT NULL REFERENCES standing(id),
  agent       TEXT NOT NULL,
  task_id     TEXT REFERENCES tasks(id), -- NULL: a use that concerns no task
  note        TEXT,                  -- what it did, at most 300 characters
  at          TEXT NOT NULL
);

-- A delegate's working notes: what it follows and why.
CREATE TABLE IF NOT EXISTS worknotes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client      TEXT NOT NULL REFERENCES clients(name),
  agent       TEXT NOT NULL,
  kind        TEXT NOT NULL,         -- waiting | promise | check | note
  task_id     TEXT REFERENCES tasks(id),
  text        TEXT NOT NULL,         -- at most 300 characters
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  done_at     TEXT,
  done_note   TEXT
);

-- Each handoff a delegate took (delegate handoff --as, without --peek):
-- the next one lists the answers since this one.
CREATE TABLE IF NOT EXISTS delegate_handoffs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client      TEXT NOT NULL,
  agent       TEXT NOT NULL,
  at          TEXT NOT NULL
);

-- The files a task-less question carries (ask --file, more than one):
-- Callboard's read-only copy of each, as it was when asked.
CREATE TABLE IF NOT EXISTS question_files (
  question_id INTEGER NOT NULL REFERENCES questions(id),
  n           INTEGER NOT NULL,
  source      TEXT NOT NULL,         -- the path the asker named
  path        TEXT NOT NULL,         -- Callboard's copy
  text        TEXT NOT NULL,
  PRIMARY KEY (question_id, n)
);
```

`questions` changes: `task_id` becomes nullable, and a new `client TEXT`
column names the workspace of a question that has no task. A CHECK keeps
one of them set (`task_id IS NOT NULL OR client IS NOT NULL`). SQLite
cannot drop NOT NULL in place, so `relaxQuestions(db)` rebuilds the table
once, as `relaxAdvisorQuestions` already does: foreign keys off, one
`BEGIN IMMEDIATE`, a re-check inside it, copy every column (including
those `addColumn` added: `kind`, `commit_sha`, `title`, `round`,
`approved_doc`), drop, rename. It runs after the `addColumn` calls for
`questions`. `documents`, `writer_questions`, and the advisor's tables
refer to `questions(id)` by name, and the ids are kept, so they still
resolve. A fresh database gets the new definition from `SCHEMA`.

Ids are shown as `G<n>` for a standing instruction and `F<n>` for a
working note (what the delegate follows). Both letters are unused as
prefixes today; `N`, `W`, `S`, and `I` are the writer's notes and inputs,
submissions, and ideas.

An instruction is in force while `ended_at` is NULL, `ends_at` is NULL or
ahead, and `tasks_json` is empty or names a task that is still open. Its
state is computed when read (`in force`, `expired`, `tasks done`, `ended`),
in `src/core/standing.ts`, so nothing has to sweep it.

### Commands, and who runs each

`src/standing.ts` holds the commands' logic; `src/core/standing.ts` the
kinds, limits, the in-force rule, and the handoff render, all pure.

| Command | The developer | A delegate (`--as A`, or its launched session) |
| --- | --- | --- |
| `instruction add --kind K --topic T "<text>" [--because "<words>"] [--on DATE] [--until WHEN \| --tasks a,b]` | yes, with `--agent A` and `--workspace W` (W inferred when A holds delegations in one). `--because` defaults to "set by the developer" | yes, for itself; `--because` is required and quotes the developer; `--on` defaults to today |
| `instruction change G<n> [--kind] [--topic] [--text] [--until \| --tasks \| --no-end] [--because]` | any instruction | its own, with `--because` quoting the developer |
| `instruction end G<n> [--because]` | any (this is revoking) | its own, with `--because` quoting the developer |
| `instruction use G<n> [--task T] [--note "<what>"]` | no: a use is the delegate's | its own, in force; T must be its workspace's, and among the instruction's tasks when it names some |
| `instruction list [--workspace W] [--agent A] [--all] [--log]` | every workspace, or those named | its own workspace, every delegate's |
| `worknote add [--kind waiting\|promise\|check\|note] [--task T] "<text>"` | no | yes |
| `worknote change F<n> "<text>"`, `worknote done F<n> [--note]` | no | its own |
| `worknote list [--all]` | yes, with `--agent A` | its own |
| `delegate handoff [A] [--peek]` | yes, naming A; never recorded | yes; recorded unless `--peek` |
| `ask --as A [--workspace W] [--file F]... "<question>"` (no `--task`) | no | from the developer's shell only (see below) |
| `answer Q<n> "<text>"`, `answered Q<n>` | yes, as for any question | no: `answer` and `answered` stay in `NEVER_DELEGATED` |

Lanes: `instruction` and `worknote` are DEV, every sub included, and
`delegate handoff` a new sub of `delegate`, DEV (see "Who is a delegate"
for each caller). `test/cli-lanes.test.ts` checks only that each top-level
command has a lane, so the tests below run each sub as each caller.

Each change to an instruction writes a `standing_log` row and a
`standing` event (task NULL) naming who and why, in one transaction. A
developer change of a delegate's instruction is logged as the developer's.
A delegate may not change or end another delegate's instruction.

`delegate list` adds, under each delegate of the listed workspace, one line:
"3 standing instructions in force (callboard instruction list --agent A)".

### The handoff

`delegate handoff` gathers, for one (workspace, agent), and renders as
Markdown that any harness can read:

1. **Who and when**: the agent, the workspace, now, and the last recorded
   handoff.
2. **Delegations**: each kind and scope it holds (`delegations`).
3. **Standing instructions** in force, grouped by kind, each with its id,
   topic, text, source quote and date, end, and uses ("used 7 times, last
   2026-12-12 on demo.12"). Then those that ended since the last handoff,
   one line each, so the delegate stops following them.
4. **Working notes** open, grouped by kind (waiting, promise, check, note),
   each with its task and that task's one-line state as `status` shows it.
5. **Items it holds**: attention's items with `delegated.agent` = A
   (`attention()` then `markDelegated`, as `callboard delegated` lists
   them), with the command it would run; and items of its that went stale
   or were taken back, which are the developer's now.
6. **Questions**: its open questions to the developer (task-less ones, and
   any task question it raised as A), and those answered since the last
   handoff with the answer.
7. **Tasks it follows**: the union of its working notes' tasks, the tasks
   of the items it holds, and open tasks of the workspace it posted a
   status `note` on in the last 7 days; each with its state.
8. **To resume**: the commands that refresh each part.

Gathering lives in `src/standing.ts`; the render in
`src/core/standing.ts`, a pure function over a plain object, unit-tested
on its own. A delegate's run records a `delegate_handoffs` row after it
renders, so a failed render records nothing. `--peek` and the developer's
run record nothing.

### The task-less question

`callboard ask --as A "<question>" [--workspace W] [--file F]...`:

- The CLI checks, before writing the spool, that the caller is the
  developer's shell (not a launched session: those ask on their own task,
  as today), that A holds a delegation in W, and that each file is
  readable, non-empty, at most `DOC_LIMIT`, and at most 5 files. It reads
  the files then, as `--kind pr-body` does.
- `--file` without `--kind` is refused today; it becomes allowed only
  without `--task`. `--kind pr-body` still needs a task.
- The spool payload carries `workspace`, `as`, the text, and the files.
  `ingestAsk` takes a payload with no task, re-checks the delegation, and
  inserts the question with `task_id` NULL, `client` W, and `raised_by` A,
  stores each file in `question_files` with a read-only copy under the
  question's document directory, and logs a `question` event.
- **Attention**: a new loop in `attention()` lists open task-less
  questions of the scoped workspace as `[decision]` items, key
  `decision:Q<n>`, task `-`, initiative label "Delegate A of W", text
  "Q<n> from A, delegate in W: <question> (attached: <copies>)", action
  `callboard answer Q<n> "<answer>"`, or reply in A's conversation, then
  `callboard answered Q<n>`. `markDelegated` already skips decisions. The
  section is "questions for you".
- **Answering**: `answer` and `answered` work unchanged for a task-less
  question, except the branches that need a task (`no-pr`, `pr-body`),
  which a task-less question never reaches. Engine delivery reads answered
  questions by task, so a task-less one is never delivered to a session;
  the reply says "A reads it in callboard delegate handoff".
- **Console**: the question dialog shows the question and each attached
  file, rendered as the PR body dialog renders its document, and in place
  of the attach line says the delegate is not a session Callboard
  launched.

- **Console scope**: the console refuses an action whose target is not in
  its workspace (`checkScope`, `workspaceOf` in `src/console.ts`), and it
  finds a question's workspace through an inner join to `tasks`, which
  finds no row for a task-less question, so `:answer` and `:answered`
  would be refused as unknown in every console. `workspaceOf` reads the
  question with `LEFT JOIN`s and takes `COALESCE(i.client, x.client)`:
  a task question resolves as before, a task-less one by its own
  `client`.

`QuestionRow.task_id` becomes `string | null`. `tsc` lists the TypeScript
reads that assume a task, but not SQL that joins on it, so every `FROM
questions` in `src/` at 17ba149 was read. The inner join above is the only
one to `tasks`. The reads by id, and what each does with a task-less
question:

- `answer` and `answered` in `src/cli.ts`: unchanged, as said above.
- `questionView` in `src/board.ts`: the asker is no participant, so it
  shows the delegate and the attached files, as said above.
- `GET /api/diff` in `src/console.ts`, the PR body dialog's diff: it
  refuses a question that is not `pr-body` before reading its task.
  A task-less question is never `pr-body`.
- the advisor's `pr-body` item in `src/advisor.ts`: reached only for
  `pr-body` questions.

The rest read by `task_id = ?` or `raised_by = ?`, which a task-less
question never matches unless it should.

### The console

In the delegated view, after the held items and before the waiting
sessions, one pane per delegate of the workspace in view: "Standing
instructions: A". It lists the instructions in force, each with its kind,
topic, text, quote and date, end, and use count with the last use; then a
dim line counting those ended, with the command that lists them. A
delegate with instructions and no held items still gets its pane, and the
view's "Nothing is delegated right now" line then says it has standing
instructions. `a` on the pane puts `callboard instruction end G` on the
command line; the console command table gains `:instruction end G<n>
[because]` (the developer's revoke). Its target is a new kind,
`{ kind: 'standing', id: n }`, which `workspaceOf` resolves from
`standing.client`, so `checkScope` refuses another workspace's
instruction, and a missing one, with the same 404. The pane carries the open working
notes count, and the handoff command, so the developer can read what the
delegate would resume from.

The board builds these panes per workspace from `src/standing.ts`, with
the same client filter as the rest of the board.

### Tests first

Each behavior starts with a failing test:

- `test/standing.test.ts` (unit): the in-force rule (expiry, tasks done,
  ended), limits, and the handoff render from a fixed object.
- `test/cli-standing.test.ts` (CLI): add, change, end, use, and list by
  the developer and by a delegate; a delegate refused without `--because`,
  on another delegate's instruction, without a delegation, and in another
  workspace; the log's rows; worknotes; the handoff's sections, recording,
  `--peek`, and answers since the last handoff; the task-less question
  through ask, a tick, attention, answer, and the handoff; and isolation:
  workspace B's instructions, notes, and questions appear in none of
  workspace A's lists, handoff, attention, or board.
- `test/db.test.ts` or its neighbor: a database with the old `questions`
  definition and rows, with documents, migrates to the new one with ids
  and rows kept.
- `test/cli-standing.test.ts`, the callers of "Who is a delegate", each on
  `instruction list`, `instruction add`, `worknote list`, `worknote add`,
  and `delegate handoff`: the developer without `--as` (every workspace;
  `worknote list --agent A` runs; `worknote add` is the delegate's); a
  shell delegate with `--as` (its own workspace only, and `--workspace B`
  refused as unknown when it holds no delegation in B); a launched session
  whose agent holds a delegation (its workspace); and one whose agent holds
  none (the developer lane's refusal).
- `test/cli-console.test.ts`: `:answer Q<n>` and `:answered Q<n>` on a
  task-less question run in its workspace's console and in an unfiltered
  one, and are refused with the unknown question's 404 in another
  workspace's console; likewise `:instruction end G<n>`; and `GET
  /api/diff` on a task-less question is refused, not crashed.
- `test/cli-lanes.test.ts:45` already fails until every new top-level
  command has a lane. It checks no subcommand, hence the callers' tests
  above.

The schema change needs the full check (`callboard check --task
callboard.152`).

### Docs

`docs/design-m1.md` gains a section "Lead state: standing instructions,
working notes, and the handoff", after "Delegations". `AGENTS.md`'s layout
gains `src/standing.ts` and `src/core/standing.ts`. Examples use made-up
names (`demo`, `claude-lead`).

## Evidence

- Delegations, `delegateGate`, `agentDelegateGate`, and `checkDelegated`:
  `src/cli.ts` and `src/delegate.ts` at 17ba149.
- The writer's memory, the model for the log: `writer_notes` and
  `writer_memory_log` in `src/db.ts`, `ingestWriterMemory` in
  `src/writer.ts`.
- `questions.task_id` is `NOT NULL REFERENCES tasks(id)` in `src/db.ts`;
  `relaxAdvisorQuestions` is the precedent for a rebuild.

## Outcome

Shipped: the branch `lead-state` merges it, in PR #130. The plan
converged at review round 3 (b0574e7), and the implementation at round 8
(7b1334c), after two rounds of findings (round 4's six, round 6's two),
each fixed with a test that failed first.

Against the decision criteria:

1. Met. `instruction add|change|end` with `--because` for a delegate,
   any change by the developer, each logged in `standing_log`
   (test/cli-standing.test.ts, the first two tests).
2. Met. `instruction use`; `instruction list` and the console's delegated
   view show each count and last use. `delegate list` shows the number in
   force and the command that lists them.
3. Met, with the wording corrected above: `delegate handoff` gathers every
   part named, and each handoff records what it saw, so the next lists
   what changed since, at any timing (round 4's finding 2, round 6's
   finding 1).
4. Met. `ask --as` without `--task`, from the developer's shell only (a
   lane's spool entry is rejected at ingest), with up to 5 files; answered
   with `answer`, `answered`, or the console's dialog; listed in the
   handoff.
5. Met. Tests in test/cli-standing.test.ts and test/cli-console.test.ts
   check the lists, the handoff, attention, and the console between two
   workspaces.
6. Met. Every piece is a CLI command over Callboard's records.

Verification: `callboard check --task callboard.152` (the full check)
passed on a clean tree of 7b1334c: 82 unit, 26 CLI, and 39 end-to-end
files (6m 02s, recorded under the common git directory). The reviewer
reused that run before converging.

Where the implementation settled what the plan left open, or differs:

- A first handoff lists no instructions as "ended since the last
  handoff": with no handoff before it, there is nothing the delegate was
  following from Callboard.
- What a handoff lists as new is measured by what the last one saw, not
  by time (round 4's finding 2): each record keeps the IDs of the
  instructions not in force and the questions answered when it was
  gathered. An answer or end in the same millisecond, or between gathering
  and recording, is in the next handoff, and none is listed twice. Each
  instruction is classified once, at one reference time, and the in-force
  list, the stopped list, and the record all come from that (round 6), so
  one that expires during gathering is never shown in force and recorded
  as stopped.
- Every command the handoff, `ask --as`, `answer`, and the console print
  names the workspace (round 4's finding 5).
- A task-less ask found in a lane's spool directory is rejected
  (`ownWorkspaceOnly`), as the CLI already refused one from a session
  (round 4's finding 1).
- `--tasks` with no ID, and a blank `--because` on `end`, are refused
  (round 4's findings 3 and 4).
- A change with `--because` makes the quote the instruction's source (and
  `--on` its day); a developer's change without it keeps the source and is
  logged as "changed by the developer".
- `--until` must be ahead, as `note --until`'s: an instruction cannot be
  added already expired.
- `questionTask()` in `src/store.ts` gives the task of a question that
  must have one (PR body, no-PR), and throws for a task-less one, instead
  of a non-null assertion at each such read.
- The page's pane function is `instructionsPane`: `standingPane` was
  already the advisor standby's.
- The console's `GET /api/diff` answers 404 "Q<n> carries no PR body" for
  any question that is not a PR body, a task-less one included.

## Deferred or Reopen Items

- Waking the lead to refresh its notes; the lead's lifecycle and
  onboarding (later tasks).
- Delegation kinds from frequent grants (I175).

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: "Re-read the source behind a section before
  rewriting that section" held. The body's first draft said the handoff
  renders "from the database alone"; when round 4's finding 6 refuted
  that in the docs, re-reading `gatherHandoff` showed the body made the
  same claim, and the corrected body was asked again before approval.
- **Friction**: the skill says not to impose a fixed word count, while
  the developer's standing preference for this repository is a body
  under about 400 words. The first draft ran 555 words; it was cut to
  416, and later 438, keeping the decisions and the places to review
  closely. The developer's preference was followed.

## Appendix: Skills Invoked

The record of the implementation sessions is incomplete: a context
compaction came between the plan and the implementation.

- `engineering-journal` — the entry's shape and lifecycle.
- `review-exchange` — the review rounds on the thread.
- `superpowers:test-driven-development` — failing tests first for the
  implementation and each round's fixes.
- `pr-guide` (beta) — the PR body.
